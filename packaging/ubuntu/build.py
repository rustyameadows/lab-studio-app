"""Build an amd64 .deb from an exact Git revision. No installer-time downloads."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
from urllib.request import urlopen
import zipfile

REPO = Path(__file__).resolve().parents[2]
FEED = "https://raw.githubusercontent.com/rustyameadows/lab-studio-app/linux-updates"


def write(path, data, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data)
    path.chmod(mode)


def vendor_wheels(lock, app, cache):
    cache.mkdir(parents=True, exist_ok=True)
    for line in lock.read_text().splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        target, digest, url = line.split()
        wheel = cache / url.rsplit("/", 1)[1]
        if wheel.exists() and hashlib.sha256(wheel.read_bytes()).hexdigest() == digest:
            data = wheel.read_bytes()
        else:
            with urlopen(url, timeout=60) as response:
                data = response.read()
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f"Checksum mismatch for {wheel.name}")
            wheel.write_bytes(data)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            archive.extractall(app / target)


def build(ref, output, cache):
    revision = subprocess.check_output(["git", "rev-parse", "--verify", ref + "^{commit}"], cwd=REPO, text=True).strip()
    with tempfile.TemporaryDirectory() as temporary:
        folder = Path(temporary)
        root = folder / "package"
        app = root / "usr/lib/lab-studio"
        app.mkdir(parents=True)
        archive = subprocess.check_output(["git", "archive", revision, "VERSION", "labstudio",
            "examples/switchback/Switchback.stl", "examples/switchback/Switchback.swatch.json",
            "packaging/ubuntu", "requirements-mcp.txt"], cwd=REPO)
        with tarfile.open(fileobj=io.BytesIO(archive)) as source:
            source.extractall(app, filter="data")
        package = app / "packaging/ubuntu"
        version = (app / "VERSION").read_text().strip()
        if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-beta\.[1-9]\d*)?", version):
            raise ValueError("Use a release version such as 0.1.0 or 0.1.0-beta.1")
        channel = "beta" if "-beta." in version else "stable"
        deb_version = version.replace("-beta.", "~beta.")
        key = package / (channel + ".asc")
        if not key.is_file():
            raise ValueError(f"An approved {channel} repository public key is required")
        key_name = f"lab-studio-{channel}.asc"
        key_folder = root / "usr/share/keyrings"
        key_folder.mkdir(parents=True)
        shutil.copyfile(key, key_folder / key_name)
        sources = ("Types: deb\n" + f"URIs: {FEED}\nSuites: {channel}\nComponents: main\n"
                   + f"Architectures: amd64\nSigned-By: /usr/share/keyrings/{key_name}\n")
        source_path = "/etc/apt/sources.list.d/lab-studio.sources"
        write(root / source_path[1:], sources)
        write(root / "DEBIAN/conffiles", source_path + "\n")
        control = (package / "control").read_text().replace("@VERSION@", deb_version)
        write(app / "release.json", json.dumps(dict(version=version, channel=channel, revision=revision)) + "\n")
        desktop_id = "io.github.rustyameadows.LabStudio"
        write(root / f"usr/share/applications/{desktop_id}.desktop", (package / "lab-studio.desktop").read_text())
        icon = root / f"usr/share/icons/hicolor/scalable/apps/{desktop_id}.svg"
        icon.parent.mkdir(parents=True)
        shutil.copyfile(app / "labstudio/icons/lab-studio.svg", icon)
        write(root / "usr/bin/lab-studio", '#!/bin/sh\nset -eu\ncd /usr/lib/lab-studio\nexec /usr/bin/python3 -Es -m labstudio "$@"\n', 0o755)
        vendor_wheels(package / "wheels.lock", app, cache)
        shutil.rmtree(app / "packaging")
        # Ubuntu's local-package installer uses this KiB count for its disk-space check.
        installed_size = sum((path.stat().st_size + 1023) // 1024 if path.is_file() else 1
                             for area in (root / "etc", root / "usr") for path in (area, *area.rglob("*")))
        write(root / "DEBIAN/control", control.replace("@INSTALLED_SIZE@", str(installed_size)))
        for path in root.rglob("*"):
            path.chmod(0o755 if path.is_dir() or path == root / "usr/bin/lab-studio" else 0o644)
        root.chmod(0o755)
        output.mkdir(parents=True, exist_ok=True)
        dest = output / f"lab-studio_{deb_version}_amd64.deb"
        epoch = subprocess.check_output(["git", "show", "-s", "--format=%ct", revision], cwd=REPO, text=True).strip()
        subprocess.run(["dpkg-deb", "--root-owner-group", "-Zxz", "--build", root, dest],
                       env={**os.environ, "SOURCE_DATE_EPOCH": epoch}, check=True)
        return dest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ref", default="HEAD")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--wheel-cache", type=Path, default=Path.home() / ".cache/lab-studio-release/wheels")
    args = parser.parse_args()
    build(args.ref, args.output.resolve(), args.wheel_cache.resolve())
