"""Stage a signed APT suite in a checkout of the linux-updates branch."""
import argparse
import gzip
import hashlib
import io
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile


def field(deb, name):
    return subprocess.check_output(["dpkg-deb", "-f", deb, name], text=True).strip()


def index(deb, repo, signer):
    version = field(deb, "Version")
    if field(deb, "Package") != "lab-studio" or field(deb, "Architecture") != "amd64":
        raise ValueError("Expected a Lab Studio Ubuntu amd64 package")
    channel = "beta" if "~beta." in version else "stable"
    pool = Path("pool") / channel
    target = repo / pool / f"lab-studio_{version}_amd64.deb"
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() and target.read_bytes() != deb.read_bytes():
        raise ValueError(f"Version {version} already exists with different contents")
    if not target.exists():
        shutil.copyfile(deb, target)
    with tempfile.TemporaryDirectory() as temporary:
        folder = Path(temporary)
        suite = folder / "dists" / channel
        binary = suite / "main/binary-amd64"
        binary.mkdir(parents=True)
        packages = subprocess.check_output(["apt-ftparchive", "packages", str(pool)], cwd=repo)
        (binary / "Packages").write_bytes(packages)
        (binary / "Packages.gz").write_bytes(gzip.compress(packages, mtime=0))
        args = ["apt-ftparchive"]
        for name, value in {"Origin": "Lab Studio", "Label": "Lab Studio", "Suite": channel,
                "Codename": channel, "Architectures": "amd64", "Components": "main",
                "Acquire-By-Hash": "yes"}.items():
            args.extend(["-o", f"APT::FTPArchive::Release::{name}={value}"])
        release = subprocess.check_output([*args, "release", str(suite)])
        (suite / "Release").write_bytes(release)
        subprocess.run(["gpg", "--batch", "--local-user", signer, "--digest-algo", "SHA512",
                        "--output", suite / "InRelease", "--clearsign", suite / "Release"], check=True)
        # Verify with the exact trust anchor delivered to clients, never the builder's keyring.
        with tarfile.open(fileobj=io.BytesIO(subprocess.check_output(["dpkg-deb", "--fsys-tarfile", deb]))) as payload:
            key = payload.extractfile(f"./usr/share/keyrings/lab-studio-{channel}.asc").read()
        keyring = folder / "verify.gpg"
        subprocess.run(["gpg", "--batch", "--dearmor", "--output", keyring], input=key, check=True)
        subprocess.run(["gpgv", "--keyring", keyring, suite / "InRelease"], check=True)
        for path in (binary / "Packages", binary / "Packages.gz"):
            data = path.read_bytes()
            for algo in ("SHA256", "SHA512"):
                dest = binary / "by-hash" / algo / hashlib.new(algo.lower(), data).hexdigest()
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
        # Retain prior by-hash indexes and versioned packages for clients updating mid-publication.
        shutil.copytree(suite, repo / "dists" / channel, dirs_exist_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("deb", type=Path)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--signer", required=True, help="Full release signing fingerprint")
    args = parser.parse_args()
    index(args.deb.resolve(), args.repo.resolve(), args.signer)
