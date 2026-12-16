const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const net = require('net');
const dgram = require('dgram');
const tls = require('tls');

const TUNNEL_NAME = 'myvpn';
const WIREGUARD_EXE = 'C:\\Program Files\\WireGuard\\wireguard.exe';
const WG_EXE = 'C:\\Program Files\\WireGuard\\wg.exe';
const OPENVPN_EXE = 'C:\\Program Files\\OpenVPN\\bin\\openvpn.exe';

let openvpnProc = null;
let openvpnConnected = false;
let wgBridge = null;
let mainWin = null;
let tray = null;
let isQuitting = false;

function execFileAsync(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout: stdout || '',
        stderr: stderr || (error ? error.message : ''),
      });
    });
  });
}

function getProfilesPath() {
  return path.join(app.getPath('userData'), 'profiles.json');
}

function getAppDataDir() {
  const localAppData = process.env.LOCALAPPDATA || app.getPath('temp');
  const dir = path.join(localAppData, 'MyVPN');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getTunnelConfigPath() {
  return path.join(getAppDataDir(), `${TUNNEL_NAME}.conf`);
}

function isOpenVpnConfig(configText) {
  return !/\[Interface\]/i.test(configText) && (/\bremote\s+/i.test(configText) || /\bclient\b/i.test(configText));
}

function ensureOvpnDns(configText) {
  if (/dhcp-option\s+dns/i.test(configText)) return configText;
  return `${configText}\ndhcp-option DNS 1.1.1.1\ndhcp-option DNS 8.8.8.8\n`;
}

async function hasInternetThroughTunnel() {
  try {
    const res = await fetch('https://clients3.google.com/generate_204', {
      signal: AbortSignal.timeout(4500),
    });
    return res.status >= 200 && res.status < 400;
  } catch {
    return false;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 430,
    height: 760,
    minWidth: 380,
    minHeight: 660,
    backgroundColor: '#0B0F19',
    title: 'MyVPN',
    icon: path.join(__dirname, 'www', 'logo.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0B0F19',
      symbolColor: '#94A3B8',
      height: 36,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'www', 'index.html'));
  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      win.hide();
    }
  });
  mainWin = win;
}

function createTray() {
  const iconPath = path.join(__dirname, 'www', 'logo.png');
  const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('MyVPN');
  const menu = Menu.buildFromTemplate([
    {
      label: 'Open MyVPN',
      click: () => {
        if (mainWin) {
          mainWin.show();
          mainWin.focus();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    if (mainWin) {
      mainWin.show();
      mainWin.focus();
    }
  });
}

ipcMain.handle('app:getVersion', () => app.getVersion());

ipcMain.handle('app:openExternal', async (_event, url) => {
  if (typeof url === 'string' && /^https:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
  return true;
});

ipcMain.handle('profiles:load', async () => {
  const file = getProfilesPath();
  if (!fs.existsSync(file)) {
    return { profiles: [], selectedId: null };
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { profiles: [], selectedId: null };
  }
});

ipcMain.handle('profiles:save', async (_event, payload) => {
  const file = getProfilesPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  return true;
});

ipcMain.handle('warp:register', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).slice(-32).toString('base64');
  const priv = privateKey.export({ type: 'pkcs8', format: 'der' }).slice(-32).toString('base64');

  const res = await fetch('https://api.cloudflareclient.com/v0a2158/reg', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'okhttp/3.12.1',
    },
    body: JSON.stringify({
      key: pub,
      install_id: '',
      fcm_token: '',
      tos: new Date().toISOString(),
      model: 'PC',
      serial_number: '',
      locale: 'en_US',
    }),
  });

  if (!res.ok) {
    throw new Error(`Cloudflare WARP registration failed (HTTP ${res.status})`);
  }

  const data = await res.json();
  const v4 = data?.config?.interface?.addresses?.v4 || '172.16.0.2';
  const v6 = data?.config?.interface?.addresses?.v6 || 'fd00:10:8::2';
  const peer = data?.config?.peers?.[0];
  const peerPub = peer?.public_key;
  const endpoint = '188.114.96.3:4500';

  if (!peerPub) {
    throw new Error('Cloudflare WARP response missing peer public key.');
  }

  const config = [
    '[Interface]',
    `PrivateKey = ${priv}`,
    `Address = ${v4}/32, ${v6}/128`,
    'DNS = 1.1.1.1, 1.0.0.1',
    'MTU = 1280',
    '',
    '[Peer]',
    `PublicKey = ${peerPub}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    `Endpoint = ${endpoint}`,
    'PersistentKeepalive = 25',
  ].join('\n');

  return {
    id: `warp-${Date.now()}`,
    name: 'Cloudflare WARP+ (Clean IP)',
    region: 'Free • Anti-Block',
    config,
  };
});

ipcMain.handle('vpngate:fetch', async () => {
  try {
    const mirror = await fetch('https://ais-pre-dfmlbvfto3oqzpe7ktad6y-1033730977882.asia-southeast1.run.app/api/servers/vpngate', {
      signal: AbortSignal.timeout(6000),
    });
    if (mirror.ok) {
      const d = await mirror.json();
      if (Array.isArray(d?.servers) && d.servers.length > 0) {
        return d.servers.slice(0, 14);
      }
    }
  } catch {
    // fallback to direct VPNGate
  }

  const res = await fetch('https://www.vpngate.net/api/iphone/');
  if (!res.ok) {
    throw new Error(`VPNGate API failed (HTTP ${res.status})`);
  }
  const text = await res.text();
  const lines = text
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('*') && !l.startsWith('#'));

  const tcp443Servers = [];
  const tcpServers = [];
  const otherServers = [];

  for (const line of lines) {
    const cols = line.split(',');
    if (cols.length < 15) continue;
    const ip = cols[1];
    const ping = cols[3] || '?';
    const speedMbps = ((Number.parseInt(cols[4], 10) || 0) / 1e6).toFixed(1);
    const country = cols[5] || 'Unknown';
    const cc = cols[6] || 'VPN';
    const b64 = cols[14];
    if (!b64) continue;

    let cfg;
    try {
      cfg = Buffer.from(b64, 'base64').toString('utf8');
    } catch {
      continue;
    }
    if (!cfg.includes('remote ') || !cfg.includes('<ca>')) continue;
    const isTcp = /^\s*proto\s+tcp/im.test(cfg);
    const is443 = /^\s*remote\s+\S+\s+443\b/im.test(cfg);

    const item = {
      id: `vpngate-${ip.replace(/\./g, '-')}`,
      name: `${country} (${ip})`,
      region: `${cc} • ${isTcp ? (is443 ? 'TCP 443' : 'TCP') : 'UDP'} • ${speedMbps} Mbps • ${ping}ms`,
      countryCode: cc,
      config: cfg,
      username: '',
      password: '',
    };

    if (isTcp && is443) {
      tcp443Servers.push(item);
    } else if (isTcp) {
      tcpServers.push(item);
    } else {
      otherServers.push(item);
    }
  }

  const list = [...tcp443Servers, ...tcpServers, ...otherServers].slice(0, 14);
  if (list.length === 0) {
    throw new Error('No working VPNGate servers found right now. Try again.');
  }
  return list;
});

function excludeIpFromAll(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return '0.0.0.0/0';
  }
  const ipNum = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  const cidrs = [];
  for (let bit = 31; bit >= 0; bit--) {
    const flipped = (ipNum ^ (1 << bit)) >>> 0;
    const prefix = 32 - bit;
    const mask = (0xffffffff << bit) >>> 0;
    const netNum = (flipped & mask) >>> 0;
    cidrs.push(`${(netNum >>> 24) & 255}.${(netNum >>> 16) & 255}.${(netNum >>> 8) & 255}.${netNum & 255}/${prefix}`);
  }
  return cidrs.join(', ');
}

function stopWgTcpBridge() {
  if (wgBridge) {
    try { wgBridge.udp.close(); } catch {}
    try { wgBridge.tcp.destroy(); } catch {}
    wgBridge = null;
  }
}

// stealth = { sni, key, pin } for "# wg-tls:" configs: WireGuard hidden inside TLS on port 443,
// so DPI only sees normal HTTPS. The server's self-signed cert is pinned by SHA-256.
function startWgTcpBridge(remoteHost, remotePort, stealth = null) {
  stopWgTcpBridge();
  return new Promise((resolve, reject) => {
    const udp = dgram.createSocket('udp4');
    const tcp = stealth
      ? tls.connect({
          host: remoteHost,
          port: remotePort,
          servername: stealth.sni || 'www.bing.com',
          rejectUnauthorized: false,
          ALPNProtocols: ['http/1.1'],
        })
      : net.createConnection({ host: remoteHost, port: remotePort });
    tcp.setNoDelay(true);
    const readyEvent = stealth ? 'secureConnect' : 'connect';

    let settled = false;
    let clientAddr = null;
    let clientPort = null;
    let buf = Buffer.alloc(0);

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        stopWgTcpBridge();
        reject(new Error(`TCP bridge timeout (${remoteHost}:${remotePort})`));
      }
    }, 6000);

    tcp.on(readyEvent, () => {
      if (stealth) {
        const cert = tcp.getPeerCertificate();
        const fp = cert && cert.raw ? crypto.createHash('sha256').update(cert.raw).digest('hex') : '';
        if (stealth.pin && fp !== stealth.pin) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { tcp.destroy(); } catch {}
            try { udp.close(); } catch {}
            reject(new Error('Stealth server certificate mismatch'));
          }
          return;
        }
        if (stealth.key) tcp.write(Buffer.from(stealth.key, 'hex'));
      }
      udp.bind(0, '127.0.0.1', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const localPort = udp.address().port;
        wgBridge = { udp, tcp };
        resolve(localPort);
      });
    });

    udp.on('message', (msg, rinfo) => {
      clientAddr = rinfo.address;
      clientPort = rinfo.port;
      if (tcp.destroyed) return;
      const hdr = Buffer.allocUnsafe(2);
      hdr.writeUInt16BE(msg.length, 0);
      tcp.write(Buffer.concat([hdr, msg]));
    });

    tcp.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const len = buf.readUInt16BE(0);
        if (len > 4096) { stopWgTcpBridge(); return; }
        if (buf.length < 2 + len) break;
        const pkt = buf.subarray(2, 2 + len);
        buf = buf.subarray(2 + len);
        if (clientAddr && clientPort) {
          udp.send(pkt, clientPort, clientAddr);
        }
      }
    });

    tcp.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        stopWgTcpBridge();
        reject(new Error(`TCP bridge error: ${err.message}`));
      }
    });
  });
}

async function stopTunnelAndWait() {
  await execFileAsync(WIREGUARD_EXE, ['/uninstalltunnelservice', TUNNEL_NAME]);
  for (let i = 0; i < 20; i++) {
    const check = await execFileAsync('sc', ['query', `WireGuardTunnel$${TUNNEL_NAME}`]);
    if (check.code !== 0 || (!check.stdout.includes('RUNNING') && !check.stdout.includes('STOP_PENDING'))) {
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function waitForHandshake(timeoutMs = 3500) {
  if (!fs.existsSync(WG_EXE)) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await execFileAsync(WG_EXE, ['show', TUNNEL_NAME, 'latest-handshakes']);
    if (res.code === 0) {
      for (const line of res.stdout.split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 2 && Number.parseInt(parts[1], 10) > 0) {
          return true;
        }
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function startTunnelWithConfig(confPath, configText) {
  fs.writeFileSync(confPath, configText, 'utf8');
  await stopTunnelAndWait();
  const res = await execFileAsync(WIREGUARD_EXE, ['/installtunnelservice', confPath]);
  if (res.code !== 0) {
    const msg = res.stderr.trim();
    throw new Error(
      msg || `Failed to start tunnel (exit ${res.code}). Run MyVPN as Administrator.`
    );
  }
}

async function stopOpenVpn() {
  if (openvpnProc) {
    const proc = openvpnProc;
    openvpnProc = null;
    openvpnConnected = false;
    try {
      proc.kill();
    } catch {
      // ignore
    }
    if (process.platform === 'win32' && proc.pid) {
      await execFileAsync('taskkill', ['/F', '/T', '/PID', String(proc.pid)]);
    }
  } else {
    openvpnConnected = false;
  }
}

async function connectOpenVpn(config, username, password) {
  if (!fs.existsSync(OPENVPN_EXE)) {
    throw new Error(
      'OpenVPN not found at C:\\Program Files\\OpenVPN\\bin\\openvpn.exe. Install OpenVPN Community first.'
    );
  }

  await stopTunnelAndWait();
  await stopOpenVpn();

  const dir = getAppDataDir();
  const ovpnPath = path.join(dir, `${TUNNEL_NAME}.ovpn`);
  const statusPath = path.join(dir, 'openvpn-status.log');
  const authPath = path.join(dir, 'auth.txt');

  // Remove any bare auth-user-pass line so we can pass our auth file cleanly.
  const cleaned = ensureOvpnDns(
    config
      .split('\n')
      .filter((line) => !/^\s*auth-user-pass(\s|$)/i.test(line))
      .join('\n')
  );
  fs.writeFileSync(ovpnPath, cleaned, 'utf8');
  if (fs.existsSync(statusPath)) fs.unlinkSync(statusPath);

  const args = ['--config', ovpnPath, '--status', statusPath, '1', '--verb', '3'];
  if (username && password) {
    fs.writeFileSync(authPath, `${username}\n${password}\n`, 'utf8');
    args.push('--auth-user-pass', authPath);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let tail = '';
    const proc = spawn(OPENVPN_EXE, args, { windowsHide: true });
    openvpnProc = proc;
    openvpnConnected = false;

    const timer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      await stopOpenVpn();
      reject(new Error('OpenVPN connection timed out (18s). Check your .ovpn config or network.'));
    }, 18000);

    const onData = (chunk) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-1500);
      if (!settled && text.includes('Initialization Sequence Completed')) {
        settled = true;
        clearTimeout(timer);
        openvpnConnected = true;
        setTimeout(async () => {
          if (await hasInternetThroughTunnel()) {
            resolve(true);
          } else {
            await stopOpenVpn();
            reject(new Error('Server connected but internet did not route — try another server.'));
          }
        }, 700);
      } else if (!settled && /AUTH_FAILED/i.test(text)) {
        settled = true;
        clearTimeout(timer);
        stopOpenVpn().then(() => reject(new Error('OpenVPN authentication failed. Check username & password.')));
      }
    };

    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      openvpnConnected = false;
      if (openvpnProc === proc) openvpnProc = null;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`OpenVPN exited (code ${code}). ${tail.trim().split('\n').pop() || ''}`));
      }
    });
  });
}

ipcMain.handle('vpn:connect', async (_event, payload) => {
  const config = typeof payload === 'string' ? payload : payload?.config;
  const username = typeof payload === 'object' ? payload?.username : '';
  const password = typeof payload === 'object' ? payload?.password : '';

  if (!config || !config.trim()) {
    throw new Error('Config is empty. Add or select a server first.');
  }

  if (isOpenVpnConfig(config)) {
    return connectOpenVpn(config, username, password);
  }

  if (!fs.existsSync(WIREGUARD_EXE)) {
    throw new Error(
      'WireGuard for Windows not found at C:\\Program Files\\WireGuard\\wireguard.exe. Please install WireGuard first.'
    );
  }

  await stopOpenVpn();
  stopWgTcpBridge();

  let finalConfig = config;
  const tcpMatch = config.match(/^\s*#\s*wg-(tcp|tls):\s*([^\s:]+):(\d+)([^\n]*)$/im);
  if (tcpMatch) {
    const remoteHost = tcpMatch[2];
    const remotePort = Number.parseInt(tcpMatch[3], 10);
    let stealth = null;
    if (tcpMatch[1].toLowerCase() === 'tls') {
      stealth = {};
      for (const [, k, v] of (tcpMatch[4] || '').matchAll(/(\w+)=(\S+)/g)) {
        stealth[k.toLowerCase()] = k.toLowerCase() === 'pin' ? v.replace(/:/g, '').toLowerCase() : v;
      }
    }
    const localPort = await startWgTcpBridge(remoteHost, remotePort, stealth);
    const allowed = excludeIpFromAll(remoteHost);
    finalConfig = finalConfig
      .replace(/^(Endpoint\s*=\s*).*$/im, `$1127.0.0.1:${localPort}`)
      .replace(/^(AllowedIPs\s*=\s*).*$/im, `$1${allowed}`);
  }

  const confPath = getTunnelConfigPath();
  await startTunnelWithConfig(confPath, finalConfig);

  if (await waitForHandshake(3500)) {
    return true;
  }

  // If Cloudflare WARP endpoint didn't handshake (e.g. ISP blocks UDP 2408), try alternate ports/IPs.
  const isWarp = /Endpoint\s*=\s*(engage\.cloudflareclient\.com|162\.159\.|188\.114\.)/i.test(finalConfig);
  if (isWarp) {
    const fallbacks = [
      '188.114.96.3:4500',
      '188.114.97.3:500',
      '162.159.192.1:854',
      '162.159.192.8:4500',
      '162.159.193.10:2408',
      '162.159.195.1:1701',
    ];
    for (const ep of fallbacks) {
      const altConfig = finalConfig.replace(/^(Endpoint\s*=\s*).*$/im, `$1${ep}`);
      await startTunnelWithConfig(confPath, altConfig);
      if (await waitForHandshake(3000)) {
        return true;
      }
    }
  }

  // Never leave a dead tunnel up (it kills internet).
  await stopTunnelAndWait();
  stopWgTcpBridge();
  throw new Error(
    isWarp
      ? 'Handshake failed — aapka ISP/network Cloudflare WARP UDP ports block kar raha hai. ProtonVPN (.ovpn TCP) ya apna VPS server use karein.'
      : 'WireGuard handshake failed — server reachable nahi hai ya port blocked hai.'
  );
});

ipcMain.handle('vpn:disconnect', async () => {
  await stopOpenVpn();
  stopWgTcpBridge();
  if (!fs.existsSync(WIREGUARD_EXE)) return true;
  await stopTunnelAndWait();
  return true;
});

ipcMain.handle('vpn:status', async () => {
  if (openvpnConnected && openvpnProc) return 'UP';
  const res = await execFileAsync('sc', ['query', `WireGuardTunnel$${TUNNEL_NAME}`]);
  return res.stdout.includes('RUNNING') ? 'UP' : 'DOWN';
});

ipcMain.handle('vpn:stats', async () => {
  if (openvpnConnected && openvpnProc) {
    const statusPath = path.join(getAppDataDir(), 'openvpn-status.log');
    if (fs.existsSync(statusPath)) {
      const text = fs.readFileSync(statusPath, 'utf8');
      const rxMatch = text.match(/TCP\/UDP read bytes,(\d+)/);
      const txMatch = text.match(/TCP\/UDP write bytes,(\d+)/);
      return {
        rx: rxMatch ? Number.parseInt(rxMatch[1], 10) : 0,
        tx: txMatch ? Number.parseInt(txMatch[1], 10) : 0,
      };
    }
    return { rx: 0, tx: 0 };
  }

  if (!fs.existsSync(WG_EXE)) return { rx: 0, tx: 0 };
  const res = await execFileAsync(WG_EXE, ['show', TUNNEL_NAME, 'transfer']);
  if (res.code !== 0) return { rx: 0, tx: 0 };
  let rx = 0;
  let tx = 0;
  for (const line of res.stdout.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 3) {
      rx += Number.parseInt(parts[1], 10) || 0;
      tx += Number.parseInt(parts[2], 10) || 0;
    }
  }
  return { rx, tx };
});

app.whenReady().then(() => {
  createWindow();
  createTray();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  stopWgTcpBridge();
  if (openvpnProc) {
    try { openvpnProc.kill(); } catch {}
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
