#!/bin/bash
# Use private APT and dpkg databases, never the workstation's installed packages.
set -euo pipefail
src=$(git rev-parse --show-toplevel)
scratch=$(mktemp -d)
export GNUPGHOME="$scratch/gnupg"
trap 'gpgconf --kill gpg-agent || true; rm -rf "$scratch"' EXIT
mkdir -m 700 "$GNUPGHOME"
gpg --batch --passphrase '' --quick-generate-key 'Disposable LAB upgrade test' ed25519 sign 1d
signer=$(gpg --with-colons --list-keys | awk -F: '$1=="fpr"{print $10;exit}')
git clone --quiet --no-local "$src" "$scratch/src"
cd "$scratch/src"
git checkout --quiet --detach "$(git -C "$src" rev-parse HEAD)"
git config user.email 'test@localhost'
git config user.name 'Release test'
gpg --armor --export "$signer" > packaging/ubuntu/beta.asc
export XDG_DATA_HOME="$scratch/data" XDG_STATE_HOME="$scratch/state"
root="$scratch/install"
mkdir -p "$root/var/lib/dpkg" "$scratch/lists/partial" "$scratch/cache/archives/partial"
touch "$root/var/lib/dpkg/status"
apt_opts=(-o "Dir::State::lists=$scratch/lists" -o "Dir::State::status=$root/var/lib/dpkg/status"
          -o "Dir::Etc::sourcelist=$scratch/test.sources" -o Dir::Etc::sourceparts=-
          -o "Dir::Cache=$scratch/cache" -o "APT::Sandbox::User=$(id -un)" -o APT::Architecture=amd64
          -o APT::Update::Error-Mode=any)
export DEBIAN_FRONTEND=noninteractive
for build in 1 2; do
    echo "0.0.0-beta.$build" > VERSION
    git add VERSION packaging/ubuntu/beta.asc
    git commit -qm "Test build $build"
    python3 packaging/ubuntu/build.py --output "$scratch/packages"
    deb="$scratch/packages/lab-studio_0.0.0~beta.$build"_amd64.deb
    test "$(dpkg-deb -f "$deb" Installed-Size)" -gt 0
    python3 packaging/ubuntu/index.py "$deb" --repo "$scratch/feed" --signer "$signer"
    if [[ $build == 1 ]]; then
        # Dependencies are provided by the test runner. Use the real package manager
        # but target only the disposable installation root.
        dpkg --root="$root" --force-not-root --force-depends --install "$deb"
        sed -e "s|^URIs: .*|URIs: file:$scratch/feed|" -e "s|^Signed-By: /|Signed-By: $root/|" \
            "$root/etc/apt/sources.list.d/lab-studio.sources" > "$scratch/test.sources"
        python3 packaging/ubuntu/check-state.py "$root/usr/lib/lab-studio" seed "$scratch"
        apt-get "${apt_opts[@]}" update
    else
        apt-get "${apt_opts[@]}" update
        candidate=$(apt-cache "${apt_opts[@]}" policy lab-studio | awk '/Candidate:/{print $2}')
        [[ "$candidate" == "0.0.0~beta.2" ]]
        (cd "$scratch" && apt-get "${apt_opts[@]}" download "lab-studio=$candidate")
        # Exercise the same scoped, signed check and exact download as the desktop menu.
        python3 - "$scratch" "$candidate" "$deb" <<'PYTEST'
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from labstudio import ubuntu_feed as feed

scratch, version, deb = sys.argv[1:]
with TemporaryDirectory() as temp:
    folder = Path(temp)
    actual = feed.refresh(folder, Path(scratch) / "test.sources")
    assert actual == version
    assert feed.newer(actual, "0.0.0~beta.1") and not feed.newer(actual, actual)
    assert feed.download(folder, actual).read_bytes() == Path(deb).read_bytes()
PYTEST
        cmp "$scratch/$(basename "$deb")" "$deb"
        dpkg --root="$root" --force-not-root --force-depends --install "$scratch/$(basename "$deb")"
        python3 packaging/ubuntu/check-state.py "$root/usr/lib/lab-studio" verify "$scratch"
    fi
done
sed -i 's/^Label: Lab Studio$/Label: Altered/' "$scratch/feed/dists/beta/InRelease"
if apt-get "${apt_opts[@]}" update; then
    echo "APT accepted an altered signed index" >&2
    exit 1
fi
python3 - "$scratch/test.sources" <<'PYTEST'
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from labstudio import ubuntu_feed as feed
with TemporaryDirectory() as temp:
    try:
        feed.refresh(Path(temp), Path(sys.argv[1]))
    except RuntimeError:
        pass
    else:
        raise AssertionError("The desktop updater accepted a tampered index")
PYTEST
echo 'Signed upgrade and tampered-feed rejection verified.'
