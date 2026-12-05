# Lab Studio on iPhone

The iPhone app uses the same studio screens, reels, and print previews as the desktop workspace. An isolated demo lets you try the libraries, palette recipes, swatch exports, and simulated printer status with sample data.

## Run the demo on your Mac

From the repository, use Python 3.10 or later with the printer and swatch dependencies.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-printers.txt -r requirements-swatches.txt
.venv/bin/python -m labstudio.phone_demo
```

Open [the iPhone demo](http://127.0.0.1:18777/) on the Mac. The server listens on loopback by default. Changes to the demo last until the server stops.

## Open it from the iPhone Home Screen

With the iPhone and the Mac on the same private Wi-Fi network, stop the loopback demo and pass the Mac's Wi-Fi IPv4 address to `--listen`. Replace `192.168.1.20` with the Mac's address.

```sh
.venv/bin/python -m labstudio.phone_demo --listen 192.168.1.20
```

Open the address printed in the terminal in Safari on the iPhone. In Safari, choose **Share → Add to Home Screen**, turn on **Open as Web App** if it appears, and tap **Add**. Keep the demo running on the Mac while using the Home Screen app. The local HTTP preview uses sample records and simulated printers. Use photo upload for label photos on the HTTP preview.

## Run the native iPhone app

Open `iOS/LabStudio.xcodeproj` in Xcode 26 or later and select the **LabStudio** scheme. The target supports iOS 17 and later. Use an iPhone simulator with the loopback demo, or select a connected iPhone and choose your team in **Signing & Capabilities**. Run the app and enter the demo address under **Connect to a studio**. Use the Mac's Wi-Fi address on a physical iPhone. The device may ask for Local Network access when connecting.

The native app also accepts an HTTPS address for a Studio already served through a trusted HTTPS origin. The phone uses that host's data while connected. Existing Linux loopback installations remain reachable from the Mac's SSH tunnel. The iPhone preview has its own disposable demo and requires a running host for studio data.
