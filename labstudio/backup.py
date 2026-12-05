"""Copy an owner database or restore it while the target studio is stopped."""

import argparse
from contextlib import closing, contextmanager
import errno
import fcntl
import os
from pathlib import Path
import sqlite3
import tempfile
import time
from uuid import uuid4


class BackupError(ValueError):
    """The requested database operation could not be performed safely."""


class DatabaseLease:
    """A server holds a shared lease for its lifetime, including idle periods."""

    def __init__(self, database, *, exclusive=False):
        path = Path(database).resolve()
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        lock = path.with_name(path.name + ".studio-lock")
        flags = os.O_CREAT | os.O_RDWR | os.O_CLOEXEC | os.O_NOFOLLOW
        self._fd = os.open(lock, flags, 0o600)
        mode = fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH
        try:
            fcntl.flock(self._fd, mode | fcntl.LOCK_NB)
        except OSError as error:
            self.close()
            if error.errno in (errno.EACCES, errno.EAGAIN):
                message = ("Quit Lab Studio on the destination computer before restoring this database."
                           if exclusive else "A database restore is in progress for this studio.")
                raise BackupError(message) from None
            raise

    def close(self):
        if self._fd is not None:
            fd, self._fd = self._fd, None
            os.close(fd)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


CORE_COLUMNS = {
    "records": {"id", "kind", "version", "updated", "body", "photo"},
    "palette_members": {"palette_id", "position", "spool_id", "role", "parts"},
    "device_loads": {"device_id", "slot", "filament_id"},
    "filament_prints": {"id", "filament_id", "name", "printed_on", "photo"},
    "custom_swatches": {"id", "name", "width", "depth", "thickness", "mesh"},
    "stand_style": {"id", "body", "version"},
    "swatch_style": {"id", "style", "label", "sticker", "version"},
}
SYNC_COLUMNS = {
    "sync_studio": {"id", "studio_id"},
    "sync_changes": {"sequence", "collection", "record_id", "action"},
    "sync_receipts": {"operation_id", "fingerprint", "record"},
}
# SQLite's SQLITE_BUSY and SQLITE_LOCKED result codes. Python 3.10 does not export them.
LOCK_RESULTS = (5, 6)


def _connect(path, mode):
    db = sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True, timeout=0.3)
    db.execute("PRAGMA trusted_schema=OFF")
    return db


def _verify(db):
    tables = {name for name, sql in db.execute("SELECT name, sql FROM sqlite_schema WHERE type='table'")
              if sql and not sql.upper().startswith("CREATE VIRTUAL TABLE")}
    if not CORE_COLUMNS.keys() <= tables:
        raise BackupError("Choose a Lab Studio SQLite database or backup.")
    for table, columns in (CORE_COLUMNS | SYNC_COLUMNS).items():
        if table in tables:
            present = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
            if not columns <= present:
                raise BackupError("The Lab Studio database has an unsupported table layout.")
    if db.execute("PRAGMA integrity_check(1)").fetchone() != ("ok",):
        raise BackupError("The Lab Studio database failed its integrity check.")
    if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
        raise BackupError("The Lab Studio database contains broken record references.")
    return tables


@contextmanager
def _staged(destination):
    fd, name = tempfile.mkstemp(prefix=".lab-studio-", suffix=".sqlite3", dir=destination.parent)
    os.close(fd)
    stage = Path(name)
    try:
        yield stage
    finally:
        for suffix in ("", "-journal", "-shm", "-wal"):
            stage.with_name(stage.name + suffix).unlink(missing_ok=True)


def _snapshot(source, stage):
    busy_since = None

    def progress(status, *_):
        nonlocal busy_since
        if (status & 0xff) not in LOCK_RESULTS:
            busy_since = None
        elif busy_since is None:
            busy_since = time.monotonic()
        elif time.monotonic() - busy_since > 4:
            raise BackupError("The database is busy. Wait for the current write and try again.")

    try:
        with closing(_connect(source, "ro")) as original, closing(_connect(stage, "rw")) as copy:
            original.backup(copy, pages=128, progress=progress, sleep=0.05)
            copy.execute("PRAGMA journal_mode=DELETE")
            _verify(copy)
    except sqlite3.DatabaseError as error:
        raise BackupError(f"Could not read the Lab Studio database. {error}") from error


def _publish(stage, destination, *, replace=False):
    with stage.open("rb") as handle:
        os.fsync(handle.fileno())
    if replace:
        os.replace(stage, destination)
    else:
        try:
            os.link(stage, destination)
        except FileExistsError:
            raise BackupError("The destination already exists. Choose a new filename.") from None
    fd = os.open(destination.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    except OSError as error:
        if error.errno not in (errno.EINVAL, errno.ENOTSUP):
            raise
    finally:
        os.close(fd)


def _paths(source, destination):
    source = Path(source).expanduser().resolve()
    requested = Path(destination).expanduser()
    if requested.is_symlink():
        raise BackupError("Choose a destination that is a regular file path.")
    destination = requested.parent.resolve() / requested.name
    if not source.is_file():
        raise BackupError("The source database does not exist.")
    if source == destination or (destination.exists() and source.samefile(destination)):
        raise BackupError("Choose a source and destination that are different files.")
    if not destination.parent.is_dir():
        raise BackupError("The destination folder does not exist.")
    return source, destination


def backup_database(source, destination):
    """Export a WAL-consistent, standalone SQLite file without pairing credentials."""
    source, destination = _paths(source, destination)
    if destination.exists():
        raise BackupError("The destination already exists. Choose a new filename.")
    with DatabaseLease(source), _staged(destination) as stage:
        _snapshot(source, stage)
        _publish(stage, destination)
    return destination


def _new_identity(stage):
    with closing(_connect(stage, "rw")) as db, db:
        tables = _verify(db)
        db.execute("""CREATE TABLE IF NOT EXISTS sync_studio (
            id INTEGER PRIMARY KEY CHECK(id=1), studio_id TEXT NOT NULL)""")
        db.execute("DELETE FROM sync_studio")
        db.execute("INSERT INTO sync_studio VALUES (1, ?)", (str(uuid4()),))
        if "sync_changes" in tables:
            db.execute("DELETE FROM sync_changes")
            db.execute("DELETE FROM sqlite_sequence WHERE name='sync_changes'")
        if "sync_receipts" in tables:
            db.execute("DELETE FROM sync_receipts")
        _verify(db)


def restore_database(backup, destination, *, allow_replace=False):
    """Validate an owner backup, assign a new studio identity, and install it atomically."""
    source, destination = _paths(backup, destination)
    with DatabaseLease(destination, exclusive=True), _staged(destination) as stage:
        existing = destination.exists()
        if existing and not allow_replace:
            raise BackupError("The destination already exists. Use a new filename or explicitly request replacement.")
        links = destination.with_name(destination.name + ".printer-links")
        if links.is_symlink() or (links.exists() and (not links.is_dir() or next(links.iterdir(), None) is not None)):
            raise BackupError("Printer connections exist at this destination. Restore to a new database location.")
        _snapshot(source, stage)
        _new_identity(stage)
        if existing:
            if not destination.is_file():
                raise BackupError("Choose a Lab Studio database file to replace.")
            try:
                with closing(_connect(destination, "rw")) as previous:
                    _verify(previous)
                    # Flush old WAL pages and exclude direct SQLite connections during publication.
                    previous.execute("PRAGMA locking_mode=EXCLUSIVE")
                    mode, = previous.execute("PRAGMA journal_mode=DELETE").fetchone()
                    if mode != "delete":
                        raise BackupError("Close any programs using the destination database before restoring.")
                    previous.execute("BEGIN EXCLUSIVE")
                    _publish(stage, destination, replace=True)
            except sqlite3.OperationalError as error:
                code = getattr(error, "sqlite_errorcode", 0)
                if (code & 0xff) in LOCK_RESULTS or "locked" in str(error).lower():
                    raise BackupError("Close any programs using the destination database before restoring.") from error
                raise BackupError(f"Could not replace the destination database. {error}") from error
        else:
            for suffix in ("-journal", "-shm", "-wal"):
                if destination.with_name(destination.name + suffix).exists():
                    raise BackupError("Database sidecar files exist at this location. Choose a new filename.")
            _publish(stage, destination)
    return destination


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("export", "restore"):
        command = commands.add_parser(name)
        command.add_argument("source", type=Path)
        command.add_argument("destination", type=Path)
        if name == "restore":
            command.add_argument("--replace", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.command == "export":
            destination = backup_database(args.source, args.destination)
        else:
            destination = restore_database(args.source, args.destination, allow_replace=args.replace)
    except (BackupError, OSError, sqlite3.DatabaseError) as error:
        parser.exit(1, f"Lab Studio backup: {error}\n")
    print(destination)


if __name__ == "__main__":
    main()
