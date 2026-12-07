# Lab Studio Mac releases

The Mac app uses Sparkle 2 for **Lab Studio → Check for Updates…** and the automatic-check preference in Settings. Ordinary developer builds embed Sparkle and keep update checks unavailable until a signed release configures a feed. The build downloads the official checksum-pinned Sparkle binary anonymously. When using SwiftPM directly, run `swift build --disable-keychain --disable-netrc` to keep dependency downloads anonymous. Run `swift test --disable-keychain --disable-netrc` with the full Xcode toolchain for the Mac test suite.

## Release credentials and versions

Use an Apple silicon Mac with a **Developer ID Application** identity and an Apple notarytool Keychain profile. Set up Sparkle’s release signing key with the official `generate_keys` tool. Keep the private key in the release Keychain or in the release system’s protected secret storage. Back it up securely. Only the public key belongs in the app bundle. [Sparkle signing setup](https://sparkle-project.org/documentation/)

Set the following environment variables before running `macOS/build-app.sh`:

| Variable | Value |
| --- | --- |
| `LAB_STUDIO_UPDATE_CHANNEL` | `stable` or `beta` |
| `LAB_STUDIO_RELEASE_VERSION` | The public version, such as `1.0.0` |
| `LAB_STUDIO_BUILD_NUMBER` | A positive integer greater than every previously distributed Mac build |
| `LAB_STUDIO_SIGN_IDENTITY` | The installed Developer ID Application identity |
| `LAB_STUDIO_SPARKLE_PUBLIC_KEY` | The base64 public key reported by Sparkle |

The build uses the existing bundle identifier and stamps the source revision. Keep the same Developer ID team across releases so macOS can recognize the updated app when it reads its saved Studio pairing. A Mac migrating from an ad-hoc build may ask for Keychain approval on the first signed install.

## Prepare the app and installer

Build the app and submit a temporary copy of its archive to Apple for notarization. Staple the ticket to the app before preparing the update archive. `LAB_STUDIO_NOTARY_PROFILE` below is the name of your existing notarytool Keychain profile. [Apple notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

```sh
macOS/build-app.sh macOS/.build/public-app
app="$PWD/macOS/.build/public-app/Lab Studio.app"
notary_dir=$(mktemp -d)
/usr/bin/ditto -c -k --sequesterRsrc --keepParent "$app" "$notary_dir/LabStudio-notarize.zip"
xcrun notarytool submit "$notary_dir/LabStudio-notarize.zip" --keychain-profile "$LAB_STUDIO_NOTARY_PROFILE" --wait
xcrun stapler staple "$app"
xcrun stapler validate "$app"
```

For the first download and subsequent full installers, create a disk image with the stapled app and an Applications shortcut. Then sign, notarize, and staple the disk image.

```sh
installer_dir=$(mktemp -d)
/usr/bin/ditto "$app" "$installer_dir/Lab Studio.app"
ln -s /Applications "$installer_dir/Applications"
dmg="$PWD/macOS/.build/LabStudio-${LAB_STUDIO_RELEASE_VERSION}-${LAB_STUDIO_BUILD_NUMBER}.dmg"
hdiutil create -volname "Lab Studio" -srcfolder "$installer_dir" -format UDZO "$dmg"
codesign --timestamp --sign "$LAB_STUDIO_SIGN_IDENTITY" "$dmg"
xcrun notarytool submit "$dmg" --keychain-profile "$LAB_STUDIO_NOTARY_PROFILE" --wait
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
```

## Prepare and publish updates on GitHub

Each binary archive uses a versioned release tag. The long-lived `mac-stable` and `mac-beta` releases each hold a single replaceable `appcast.xml` asset. Keep beta releases marked as prereleases and both feed releases off the repository’s Latest release slot. Keep the feed releases mutable so their appcast assets can be replaced. [GitHub release assets](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)

Set `LAB_STUDIO_SPARKLE_TOOLS` to the `bin` directory from the [official Sparkle 2.10.1 distribution](https://github.com/sparkle-project/Sparkle/releases/tag/2.10.1). The preparation script uses Sparkle’s Keychain key by default. Set `LAB_STUDIO_SPARKLE_KEY_ACCOUNT` to select a named Sparkle key or `LAB_STUDIO_SPARKLE_PRIVATE_KEY_FILE` to point to a protected key file.

Run `macOS/prepare-update.sh` with the stapled app, a new versioned release tag, and a new output directory. Use `--initial` for the first appcast on a channel. For subsequent releases, download that channel’s existing appcast and use `--previous-appcast /path/to/appcast.xml` to retain its history. The script prepares and signs both the ZIP and appcast locally. [Sparkle publishing](https://sparkle-project.org/documentation/publishing/)

```sh
release_tag="mac-${LAB_STUDIO_UPDATE_CHANNEL}-${LAB_STUDIO_RELEASE_VERSION}-${LAB_STUDIO_BUILD_NUMBER}"
update_dir="$PWD/macOS/.build/$release_tag"
macOS/prepare-update.sh "$app" "$release_tag" "$update_dir" --initial
```

The archive is named `Lab-Studio-macOS-<channel>-<build>-arm64.zip`. For later updates, use `gh release download "mac-$LAB_STUDIO_UPDATE_CHANNEL" --repo rustyameadows/lab-studio-app --pattern appcast.xml` to retrieve the current appcast in a temporary directory.


Publish the versioned archive and DMG first. Check that the archive is publicly downloadable at the exact URL in the generated appcast. Then publish the appcast to the matching channel release. Update the LAB website’s installer link after verifying the first stable installer.

## Verify the first beta upgrade

Install the signed beta on a supported Mac, pair it with a disposable Linux Studio, and save a design. Publish the next beta with a higher build number. Use **Check for Updates…** to install it and confirm the version, design, and existing pairing survive the relaunch. Run the same check with automatic checks enabled. Confirm a stable install stays on the stable feed and an altered update archive is rejected. Record the results in [issue #3](https://github.com/rustyameadows/lab-studio-app/issues/3).
