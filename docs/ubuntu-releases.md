# Ubuntu releases

The first public channel is an opt-in amd64 beta. Download the installer from the [Ubuntu beta release](https://github.com/rustyameadows/lab-studio-app/releases/tag/v0.1.0-beta.4). Open the downloaded file with Ubuntu's package installer, or run `sudo apt install ./lab-studio_*.deb` in its download folder. The package installs the launcher, the private geometry and printer libraries, and a signed APT source. The Ubuntu runtime packages install as dependencies. Bambu Studio is a separate installation for slicing. The optional MCP client SDK is installed on the machine running the agent.

Open **☰ → Check for Updates…** in the Lab Studio window. It checks only the signed Lab Studio feed and shows the installed and available versions. Choose **Install update** when offered and approve Ubuntu’s package prompt. Ubuntu’s regular Software Updater can also deliver this package. New processes use the upgraded build. Finish any active Studio operation and save drafts before choosing **Quit Lab Studio** and reopening it. The package has no maintainer script to restart a running desktop or host. If you launch a separate `lab-studio serve` process, restart that process when convenient.

The personal database, pairing identity and grants continue to use the same XDG paths. The package does not install any data into a user's home. An old per-user launcher created by `tools/install-desktop.py` takes precedence over the system launcher. When switching from source, rename that specific `io.github.rustyameadows.LabStudio.desktop` file in your user applications directory to keep a backup, quit the source build, and launch the packaged app. Run `/usr/bin/lab-studio --version` to identify it. Run `lab-studio demo` for a temporary tester.

## Build and verify

Use an Ubuntu amd64 builder with Python 3.12 or later, Git, dpkg, apt-utils and GnuPG. Install the runtime dependencies listed in `packaging/ubuntu/control` before running the upgrade test. Package app code, examples and public keys come from the requested Git commit. The build verifies every vendored wheel against `packaging/ubuntu/wheels.lock`; installation never runs pip.

1. Update the shared `VERSION` file and commit. Use a monotonically increasing version such as `0.1.0-beta.2` or `0.1.0`. Debian uses `~beta.2` so the final release sorts after its betas. Mac can use its own increasing bundle build number. The API protocol version is independent.
2. On the release workstation, run `bash packaging/ubuntu/test-upgrade.sh`. It creates a temporary signing key, package database, populated personal studio and APT client. It exercises the version transition and rejects altered repository metadata. On a disposable Ubuntu desktop, install the candidate with APT and run `dbus-run-session -- xvfb-run -a bash packaging/ubuntu/test-window.sh` with Xvfb, xauth, dbus-x11 and python3-gi-cairo installed.
3. Build with `python3 packaging/ubuntu/build.py --ref HEAD --output /tmp/lab-debs`. The package records its full source commit in About and the health endpoint. Check the output of `dpkg-deb -I` and `sha256sum` before publication.

## Publish

The public APT endpoint is the `linux-updates` branch of the application repository, served over HTTPS by raw.githubusercontent.com. APT fetches by hash; old indexes and package versions remain available. Each channel uses a separate signed suite and scoped public key. The beta fingerprint is `F0AA 0583 1F76 DB7C 3606 A9B5 180C B260 1815 B892`.

1. Clone a fresh copy of the `linux-updates` branch. Set `GNUPGHOME` to the authorized release keyring. For the beta signer on the release workstation this is `$HOME/.local/share/lab-studio-release/beta-gnupg`. Keep an encrypted offline backup of the private key and revocation certificate.
2. Run `python3 packaging/ubuntu/index.py /tmp/lab-debs/<package>.deb --repo /path/to/feed --signer <full-fingerprint>`. The command verifies the signed index against the public key embedded in the installer. Commit the pool and indexes together, then push without force. On a concurrent push, start again from a fresh feed checkout.
3. Check the live HTTPS feed with a fresh APT cache. Download the candidate through APT and compare its checksum with the local installer. Keep the prerelease hidden from the stable channel.
4. Tag the tested source commit, create a GitHub prerelease with the same version, and attach the exact verified installer and SHA-256 checksum. Link the installer from the website. A broken published build gets a higher patch or beta version; existing artifacts are immutable.

To introduce stable, provision its signing key and check in only its public export as `packaging/ubuntu/stable.asc`. Build a stable version and publish its own suite. Existing beta installations stay enrolled in beta. To move deliberately between channels, install the destination package and accept its repository configuration when prompted. Keep the old signing key available when preparing key rotation so existing clients can authenticate the transition.
