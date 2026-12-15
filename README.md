# MyVPN — Personal WireGuard VPN (Windows + Android)

```
server/   setup.sh, add-client.sh   -> run on a Linux VPS
app/      Electron (Windows) + Capacitor-ready web UI (www/) + Android plugin
```

## 1. Server (Ubuntu VPS, ~$5/mo)
Copy `server/` to the VPS, then:
```bash
sudo bash setup.sh
sudo wg-add-client mypc       # prints a config + QR code
```
Open UDP port `51820` in your cloud provider's firewall.

### Stealth mode (recommended in Pakistan / anywhere with DPI blocking)
Plain WireGuard is easy for ISP firewalls (DPI) to spot and throttle. Stealth mode hides
WireGuard inside an ordinary-looking HTTPS (TLS) connection on port **443**, so the ISP
only sees normal web traffic. Anyone probing the port without the secret key gets an
nginx "404 Not Found" page.
```bash
sudo bash setup-stealth.sh                 # client "phone-stealth", port 443, SNI www.bing.com
sudo bash setup-stealth.sh laptop 443      # another device
```
Open **TCP 443** in your cloud provider's firewall. The script prints a config + QR code
that starts with `# wg-tls: <ip>:443 sni=... key=... pin=...`. In the app: **Servers -> 📷 QR**
(or **+ Add** and paste). All traffic, including DNS (1.1.1.1), goes through the tunnel,
so blocked sites and apps (Telegram etc.) work and the ISP cannot see which sites you open.

Tip: on Android, *Settings -> Network -> VPN -> MyVPN -> Always-on VPN + Block connections
without VPN* makes sure nothing leaks if the tunnel drops.

## 2. Windows App (Node.js + Electron)
Prerequisites:
- Node.js (installed)
- [WireGuard for Windows](https://www.wireguard.com/install/) (for `.conf` / WARP tunnels)
- [OpenVPN Community](https://openvpn.net/community-downloads/) (for ProtonVPN `.ovpn` TCP tunnels)

Install & run (open terminal **as Administrator** so tunnel services can start/stop):
```powershell
cd app
npm install
npm start
```
In the app:
1. **WireGuard**: Click **Connect** for free auto-WARP, or add your VPS `.conf` under **Servers**.
2. **ProtonVPN (OpenVPN TCP)**: Download a TCP `.ovpn` file + OpenVPN username/password from `account.protonvpn.com`, go to **Servers -> + Add**, import the `.ovpn`, enter your OpenVPN username/password, save, and click **Connect**.

## 3. Android APK (Optional, via Capacitor + Android Studio)
`app/www/` and `app/capacitor.config.json` are ready for Capacitor:
```powershell
cd app
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap add android
```
Then in Android Studio:
- Copy `app/android-plugin/VpnPlugin.kt` into `android/app/src/main/java/com/example/myvpn/` and register it in `MainActivity.java`/`MainActivity.kt`.
- Set `minSdk = 24` and add `implementation("com.wireguard.android:tunnel:1.0.20230706")` in `android/app/build.gradle`.
