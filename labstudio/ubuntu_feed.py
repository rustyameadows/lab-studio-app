"""Read and download only the Lab Studio package from its configured APT source."""
import os
from pathlib import Path
import re
import subprocess

SOURCE = Path("/etc/apt/sources.list.d/lab-studio.sources")


def _run(args, directory=None, timeout=45):
    try:
        result = subprocess.run(args, cwd=directory, env={**os.environ, "LC_ALL": "C"},
                                capture_output=True, text=True, timeout=timeout, check=True)
    except subprocess.CalledProcessError as exc:
        lines = (exc.stderr or exc.stdout or "").strip().splitlines()
        raise RuntimeError(lines[-1] if lines else "The package manager could not complete the request.") from exc
    return result.stdout


def installed_version():
    fields = _run(["/usr/bin/dpkg-query", "-W", "-f=${Status}\n${Version}", "lab-studio"]).splitlines()
    if len(fields) != 2 or fields[0].split()[-2:] != ["ok", "installed"]:
        raise RuntimeError("The Lab Studio Ubuntu package is not fully installed.")
    return fields[1]


def newer(version, other):
    return subprocess.run(["/usr/bin/dpkg", "--compare-versions", version, "gt", other],
                          check=False).returncode == 0


def display(version):
    return version.replace("~beta.", "-beta.")


def refresh(directory, source=SOURCE):
    if not source.is_file():
        raise RuntimeError("The Lab Studio update source is missing.")
    (directory / "lists" / "partial").mkdir(parents=True)
    # Keep system proxy settings, but never run Ubuntu's global update hooks or use
    # cached system indexes. The empty status file also excludes installed-only versions.
    (directory / "apt.conf").write_text(
        '#clear APT::Update::Pre-Invoke;\n#clear APT::Update::Post-Invoke;\n'
        '#clear APT::Update::Post-Invoke-Success;\n'
        f'Dir::Etc::sourcelist "{source}";\nDir::Etc::sourceparts "-";\n'
        f'Dir::State::lists "{directory}/lists";\nDir::State::status "/dev/null";\n'
        'Dir::Cache::pkgcache "";\nDir::Cache::srcpkgcache "";\n'
        'APT::Update::Error-Mode "any";\nAcquire::Languages "none";\n'
        'Acquire::Retries "1";\nAcquire::https::Timeout "12";\n')
    config = str(directory / "apt.conf")
    _run(["/usr/bin/apt-get", "-c", config, "update"], directory)
    policy = _run(["/usr/bin/apt-cache", "-c", config, "policy", "lab-studio"], directory)
    match = re.search(r"^\s*Candidate:\s*(\d+\.\d+\.\d+(?:~beta\.[1-9]\d*)?)\s*$", policy, re.M)
    if not match:
        raise RuntimeError("The configured Lab Studio feed lists no available version.")
    return match.group(1)


def download(directory, version):
    _run(["/usr/bin/apt-get", "-c", str(directory / "apt.conf"), "download",
          f"lab-studio={version}"], directory, timeout=300)
    package, = directory.glob("*.deb")
    return package
