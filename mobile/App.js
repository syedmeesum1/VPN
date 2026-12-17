import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  DeviceEventEmitter,
  FlatList,
  Image,
  Linking,
  Modal,
  NativeModules,
  PermissionsAndroid,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';

const { VpnModule } = NativeModules;

const APP_VERSION = '1.0.0';
const GITHUB_REPO = 'syedmeesum1/VPN';
const MIRROR_API_BASE = 'https://ais-pre-dfmlbvfto3oqzpe7ktad6y-1033730977882.asia-southeast1.run.app';
const PROFILES_KEY = 'myvpn_profiles_v1';
const AUTO_RECONNECT_KEY = 'myvpn_auto_reconnect_v1';
const EXCLUDED_APPS_KEY = 'myvpn_excluded_apps_v1';
const DNS_MODE_KEY = 'myvpn_dns_mode_v2';

function isWarpProfileConfig(config) {
  return /\b(162\.159\.|188\.114\.|cloudflareclient\.com)/i.test(config || '');
}

function applyDnsToConfig(config, dnsMode) {
  // Never overwrite Cloudflare WARP's native internal 1.1.1.1, 1.0.0.1 DNS
  if (isWarpProfileConfig(config)) {
    return config;
  }
  const pair = dnsMode === 'adblock' ? ['94.140.14.14', '94.140.15.15'] : ['1.1.1.1', '8.8.8.8'];
  if (isOpenVpn(config)) {
    const cleaned = (config || '')
      .split('\n')
      .filter((l) => !/^\s*dhcp-option\s+dns\b/i.test(l))
      .join('\n');
    return `${cleaned}\ndhcp-option DNS ${pair[0]}\ndhcp-option DNS ${pair[1]}\n`;
  }
  const dnsStr = `${pair[0]}, ${pair[1]}`;
  if (/^\s*DNS\s*=/im.test(config || '')) {
    return config.replace(/^\s*DNS\s*=.*$/im, `DNS = ${dnsStr}`);
  }
  return (config || '').replace(/\[Interface\]/i, `[Interface]\nDNS = ${dnsStr}`);
}

const COLORS = {
  bg: '#0B0F19',
  surface: '#131A2A',
  surfaceAlt: '#1A2236',
  border: '#1F293D',
  accent: '#00D2B4',
  blue: '#60A5FA',
  amber: '#FBBF24',
  red: '#F87171',
  text: '#F8FAFC',
  muted: '#94A3B8',
};

function countryFlag(cc) {
  if (!cc || cc.length !== 2) return '🌐';
  return cc.toUpperCase().replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)));
}

function isOpenVpn(config) {
  return !/\[Interface\]/i.test(config || '') && (/\bremote\s+/i.test(config || '') || /<ca>/i.test(config || ''));
}

// "# wg-tls:" = Stealth (WireGuard hidden inside HTTPS on 443), "# wg-tcp:" = plain WireGuard over TCP.
function bridgeInfo(config) {
  const m = (config || '').match(/^\s*#\s*wg-(tcp|tls):\s*([^\s:]+):(\d+)/im);
  return m ? { mode: m[1].toLowerCase(), host: m[2], port: m[3] } : null;
}

function protocolLabel(config) {
  if (isOpenVpn(config)) return 'OpenVPN';
  const b = bridgeInfo(config);
  if (b?.mode === 'tls') return 'Stealth (TLS 443)';
  if (b?.mode === 'tcp') return 'WireGuard TCP';
  return 'WireGuard';
}

function parseEndpoint(config) {
  const b = bridgeInfo(config);
  if (b) return `${b.host}:${b.port}`;
  if (isOpenVpn(config)) {
    const m = (config || '').match(/^\s*remote\s+([^\s]+)(?:\s+(\d+))?/im);
    return m ? `${m[1]}:${m[2] || '443'}` : 'OpenVPN';
  }
  return parseWgField(config, 'Endpoint') || 'WireGuard';
}

function decodeBase64(b64) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
  const clean = (b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  let out = '';
  for (let i = 0; i < clean.length; i += 4) {
    const e1 = chars.indexOf(clean[i]);
    const e2 = chars.indexOf(clean[i + 1]);
    const e3 = chars.indexOf(clean[i + 2]);
    const e4 = chars.indexOf(clean[i + 3]);
    const c1 = (e1 << 2) | (e2 >> 4);
    const c2 = ((e2 & 15) << 4) | (e3 >> 2);
    const c3 = ((e3 & 3) << 6) | e4;
    out += String.fromCharCode(c1);
    if (e3 !== 64 && e3 !== -1) out += String.fromCharCode(c2);
    if (e4 !== 64 && e4 !== -1) out += String.fromCharCode(c3);
  }
  return out;
}

function parseWgField(config, key) {
  const target = key.toLowerCase();
  for (const raw of (config || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('[')) continue;
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    if (line.slice(0, idx).trim().toLowerCase() === target) {
      return line.slice(idx + 1).trim();
    }
  }
  return null;
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(sec / 3600)).padStart(2, '0');
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatSpeed(bps) {
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 ** 2) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${(bps / 1024 ** 2).toFixed(2)} MB/s`;
}

function isNewerVersion(remote, local) {
  const r = remote.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const l = local.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    if ((r[i] || 0) > (l[i] || 0)) return true;
    if ((r[i] || 0) < (l[i] || 0)) return false;
  }
  return false;
}

export default function App() {
  const [tab, setTab] = useState('connect');
  const [profiles, setProfiles] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [dnsMode, setDnsMode] = useState('cloudflare');
  const [substatus, setSubstatus] = useState('Tap the button to secure your connection');

  const [elapsedMs, setElapsedMs] = useState(0);
  const [rxSpeed, setRxSpeed] = useState(0);
  const [txSpeed, setTxSpeed] = useState(0);
  const [totalRx, setTotalRx] = useState(0);
  const [totalTx, setTotalTx] = useState(0);

  // Server editor modal
  const [editorVisible, setEditorVisible] = useState(false);
  const [editId, setEditId] = useState(null);
  const [editName, setEditName] = useState('');
  const [editRegion, setEditRegion] = useState('Personal VPS');
  const [editConfig, setEditConfig] = useState('');

  // Auto-update modal
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updating, setUpdating] = useState(false);
  const [updatePct, setUpdatePct] = useState(0);

  // Public IP, Split Tunneling & QR Scanner
  const [ipText, setIpText] = useState('Checking IP...');
  const [excludedApps, setExcludedApps] = useState([]);
  const [splitVisible, setSplitVisible] = useState(false);
  const [installedApps, setInstalledApps] = useState([]);
  const [appSearch, setAppSearch] = useState('');
  const [loadingApps, setLoadingApps] = useState(false);
  const [qrVisible, setQrVisible] = useState(false);
  const [batteryOptimized, setBatteryOptimized] = useState(false);
  const [camPerm, requestCamPerm] = useCameraPermissions();

  const shouldBeConnectedRef = useRef(false);
  const connectedAtRef = useRef(null);
  const lastRxRef = useRef(0);
  const lastTxRef = useRef(0);
  const reconnectingRef = useRef(false);
  const busyRef = useRef(false);
  const downCountRef = useRef(0);
  const appStateRef = useRef(AppState.currentState || 'active');

  const activeProfile =
    profiles.find((p) => p.id === selectedId) || profiles[0] || null;

  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(PROFILES_KEY);
        let loaded = [];
        let loadedSel = null;
        if (raw) {
          const parsed = JSON.parse(raw);
          loaded = parsed.profiles || [];
          loadedSel = parsed.selectedId || loaded[0]?.id || null;
          setProfiles(loaded);
          setSelectedId(loadedSel);
        }
        const ar = await AsyncStorage.getItem(AUTO_RECONNECT_KEY);
        if (ar !== null) setAutoReconnect(ar !== 'false');
        const dm = await AsyncStorage.getItem(DNS_MODE_KEY);
        if (dm === 'cloudflare' || dm === 'adblock') setDnsMode(dm);
        const ex = await AsyncStorage.getItem(EXCLUDED_APPS_KEY);
        if (ex) setExcludedApps(JSON.parse(ex));
        refreshPublicIp();
        let isUp = false;
        if (VpnModule) {
          const st = await VpnModule.status();
          if (st === 'UP') {
            isUp = true;
            setConnected(true);
            shouldBeConnectedRef.current = true;
            connectedAtRef.current = Date.now();
          }
        }
        // Prefer Cloudflare WARP+ Clean-IP (WireGuard) first — never drops on YouTube & unblocks Telegram/18+
        if (!isUp && loaded.length === 0) {
          let seeded = [];
          try {
            if (VpnModule?.registerWarp) {
              const warp = await VpnModule.registerWarp();
              if (warp?.config) seeded.push(warp);
            }
          } catch {
            // fallback to VPNGate
          }
          try {
            const vg = await fetchVpnGateServers();
            seeded = [...seeded, ...vg];
          } catch {
            // ignore offline on startup
          }
          if (seeded.length > 0) {
            await persistProfiles(seeded, seeded[0].id);
          }
        }
        if (Platform.OS === 'android' && Platform.Version >= 33) {
          try {
            await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
          } catch {
            // ignore
          }
        }
        if (VpnModule?.isBatteryOptimized) {
          try {
            setBatteryOptimized(Boolean(await VpnModule.isBatteryOptimized()));
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore storage init error
      }
      checkForUpdates();
    })();

    const appSub = AppState.addEventListener('change', async (nextState) => {
      appStateRef.current = nextState;
      if (nextState === 'active') {
        checkForUpdates();
        if (VpnModule?.isBatteryOptimized) {
          try {
            setBatteryOptimized(Boolean(await VpnModule.isBatteryOptimized()));
          } catch {
            // ignore
          }
        }
        if (VpnModule) {
          try {
            const st = await VpnModule.status();
            if (st === 'UP') {
              downCountRef.current = 0;
              setConnected(true);
              if (!connectedAtRef.current) connectedAtRef.current = Date.now();
            }
          } catch {
            // ignore
          }
        }
      }
    });
    const progSub = DeviceEventEmitter.addListener('updateProgress', (ev) => {
      if (typeof ev?.percent === 'number') setUpdatePct(ev.percent);
    });

    return () => {
      appSub.remove();
      progSub.remove();
    };
  }, []);

  // Poll stats ONLY while app is in foreground so JS never disrupts the tunnel while YouTube is open
  useEffect(() => {
    if (!connected && !shouldBeConnectedRef.current) return;
    const timer = setInterval(async () => {
      if (!VpnModule || appStateRef.current !== 'active') return;
      try {
        const st = await VpnModule.status();
        if (st !== 'UP') {
          downCountRef.current += 1;
          // Require 3 consecutive DOWN ticks in foreground to ignore brief Wi-Fi/4G handoffs
          if (downCountRef.current < 3) return;
          if (connected) {
            setConnected(false);
            setRxSpeed(0);
            setTxSpeed(0);
          }
          if (autoReconnect && shouldBeConnectedRef.current && !reconnectingRef.current && !busyRef.current && activeProfile) {
            reconnectingRef.current = true;
            setBusy(true);
            setSubstatus('Connection lost — reconnecting...');
            try {
              await VpnModule.connect(applyDnsToConfig(activeProfile.config, dnsMode), excludedApps);
              const after = await VpnModule.status();
              if (after === 'UP') {
                downCountRef.current = 0;
                setConnected(true);
                connectedAtRef.current = Date.now();
                setSubstatus(`Encrypted via ${protocolLabel(activeProfile.config)}`);
              }
            } catch {
              // retry on next tick
            } finally {
              setBusy(false);
              reconnectingRef.current = false;
            }
          }
          return;
        }

        downCountRef.current = 0;
        const s = await VpnModule.stats();
        const rx = s?.rx || 0;
        const tx = s?.tx || 0;
        const dRx = Math.max(0, rx - lastRxRef.current);
        const dTx = Math.max(0, tx - lastTxRef.current);
        setRxSpeed(lastRxRef.current === 0 && rx > 0 ? 0 : dRx);
        setTxSpeed(lastTxRef.current === 0 && tx > 0 ? 0 : dTx);
        lastRxRef.current = rx;
        lastTxRef.current = tx;
        setTotalRx(rx);
        setTotalTx(tx);
        if (connectedAtRef.current) {
          setElapsedMs(Date.now() - connectedAtRef.current);
        }
      } catch {
        // ignore transient error
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [connected, autoReconnect, activeProfile, dnsMode, excludedApps]);

  async function persistProfiles(nextProfiles, nextSelectedId) {
    setProfiles(nextProfiles);
    setSelectedId(nextSelectedId);
    await AsyncStorage.setItem(
      PROFILES_KEY,
      JSON.stringify({ profiles: nextProfiles, selectedId: nextSelectedId })
    );
  }

  async function checkForUpdates(manual = false) {
    let rel = null;
    try {
      const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (res.ok) rel = await res.json();
    } catch {
      // fallback to Singapore mirror below
    }
    if (!rel) {
      try {
        const mRes = await fetch(`${MIRROR_API_BASE}/api/releases/latest`);
        if (mRes.ok) {
          const mData = await mRes.json();
          if (mData?.tagName && mData?.apkUrl) {
            rel = {
              tag_name: mData.tagName,
              assets: [{ name: 'MyVPN.apk', browser_download_url: mData.apkUrl }],
            };
          }
        }
      } catch {
        // ignore offline
      }
    }
    if (!rel?.tag_name) {
      if (manual) Alert.alert('Update Check', `Current version: v${APP_VERSION}. Could not reach update server.`);
      return;
    }
    const tag = rel.tag_name;
    if (!isNewerVersion(tag, APP_VERSION)) {
      if (manual) Alert.alert('Up to Date', `You already have the latest version (v${APP_VERSION}).`);
      return;
    }
    const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name || ''));
    if (apk?.browser_download_url) {
      setUpdateInfo({ tag, url: apk.browser_download_url });
    }
  }

  async function handleInstallUpdate() {
    if (!updateInfo) return;
    if (!VpnModule?.installUpdate) {
      Linking.openURL(updateInfo.url);
      return;
    }
    setUpdating(true);
    setUpdatePct(0);
    try {
      await VpnModule.installUpdate(updateInfo.url);
    } catch (err) {
      Alert.alert('Update', err?.message || String(err));
    } finally {
      setUpdating(false);
    }
  }

  const [loadingFree, setLoadingFree] = useState(false);

  async function fetchVpnGateServers() {
    // Try Cloud Run Singapore mirror first (unblocked in Pakistan & pre-sorted for TCP 443), fallback to direct VPNGate
    try {
      const mirrorRes = await fetch(`${MIRROR_API_BASE}/api/servers/vpngate`);
      if (mirrorRes.ok) {
        const payload = await mirrorRes.json();
        if (Array.isArray(payload?.servers) && payload.servers.length > 0) {
          return payload.servers.slice(0, 18);
        }
      }
    } catch {
      // fallback to direct vpngate
    }

    const res = await fetch('https://www.vpngate.net/api/iphone/');
    if (!res.ok) throw new Error(`VPNGate failed (HTTP ${res.status})`);
    const text = await res.text();
    const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith('*') && !l.startsWith('#'));
    const tcp443 = [];
    const tcpOther = [];
    const other = [];
    for (const line of lines) {
      const cols = line.split(',');
      if (cols.length < 15) continue;
      const ip = cols[1];
      const ping = cols[3] || '?';
      const speed = ((parseInt(cols[4], 10) || 0) / 1e6).toFixed(1);
      const country = cols[5] || 'Unknown';
      const cc = cols[6] || 'VPN';
      const b64 = cols[14];
      if (!b64) continue;
      const cfg = decodeBase64(b64);
      if (!cfg.includes('remote ') || !cfg.includes('<ca>')) continue;
      const isTcp = /^\s*proto\s+tcp/im.test(cfg);
      const is443 = /^\s*remote\s+\S+\s+443\b/im.test(cfg);
      const item = {
        id: `vpngate-${ip.replace(/\./g, '-')}`,
        name: `${country} (${ip})`,
        region: `${cc} • ${isTcp ? (is443 ? 'TCP 443' : 'TCP') : 'UDP'} • ${speed} Mbps`,
        countryCode: cc,
        speedNum: parseFloat(speed) || 0,
        pingNum: parseInt(ping, 10) || 9999,
        config: cfg,
      };
      if (isTcp && is443) tcp443.push(item);
      else if (isTcp) tcpOther.push(item);
      else other.push(item);
    }
    const list = [...tcp443, ...tcpOther, ...other].slice(0, 18);
    if (list.length === 0) throw new Error('No free VPNGate servers available right now.');
    return list;
  }

  async function addWarpCleanServer() {
    if (connected) {
      Alert.alert('Connected', 'Disconnect first to switch to Cloudflare WARP+.');
      return;
    }
    setLoadingFree(true);
    try {
      let warpItem = null;
      if (VpnModule?.registerWarp) {
        warpItem = await VpnModule.registerWarp();
      } else {
        const r = await fetch(`${MIRROR_API_BASE}/api/warp/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpointPreset: 'pk-4500', dnsMode }),
        });
        if (!r.ok) throw new Error('WARP registration failed');
        const d = await r.json();
        warpItem = d.profile;
      }
      const withoutOldWarp = profiles.filter((p) => !String(p.id).startsWith('warp-'));
      const next = [warpItem, ...withoutOldWarp];
      await persistProfiles(next, warpItem.id);
      setTab('connect');
    } catch (err) {
      Alert.alert('WARP Error', err?.message || String(err));
    } finally {
      setLoadingFree(false);
    }
  }

  async function refreshPublicIp() {
    try {
      const res = await fetch('https://ipwho.is/');
      if (!res.ok) return;
      const d = await res.json();
      if (d?.ip) {
        setIpText(`${countryFlag(d.country_code)} ${d.country || 'Unknown'} • ${d.ip}`);
      }
    } catch {
      // ignore offline
    }
  }

  async function openSplitTunnel() {
    setSplitVisible(true);
    if (installedApps.length > 0 || !VpnModule?.getInstalledApps) return;
    setLoadingApps(true);
    try {
      const list = await VpnModule.getInstalledApps();
      setInstalledApps(list || []);
    } catch (err) {
      Alert.alert('Apps', err?.message || String(err));
    } finally {
      setLoadingApps(false);
    }
  }

  async function toggleExcludedApp(pkg) {
    const next = excludedApps.includes(pkg)
      ? excludedApps.filter((p) => p !== pkg)
      : [...excludedApps, pkg];
    setExcludedApps(next);
    await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify(next));
  }

  async function resetExcludedApps() {
    setExcludedApps([]);
    await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify([]));
  }

  async function openQrScanner() {
    if (!camPerm?.granted) {
      const res = await requestCamPerm();
      if (!res.granted) {
        Alert.alert('Camera Permission', 'Allow camera access to scan WireGuard QR codes.');
        return;
      }
    }
    setQrVisible(true);
  }

  function handleBarCodeScanned({ data }) {
    setQrVisible(false);
    const text = (data || '').trim();
    if (!text.includes('[Interface]') && !isOpenVpn(text)) {
      Alert.alert('Invalid QR', 'Scanned QR code is not a valid WireGuard/OpenVPN config.');
      return;
    }
    setEditId(null);
    setEditName('Scanned Server');
    setEditRegion('QR Import');
    setEditConfig(text);
    setEditorVisible(true);
  }

  async function connectFastest() {
    if (connected) {
      Alert.alert('Connected', 'Disconnect first to switch to fastest server.');
      return;
    }
    setLoadingFree(true);
    try {
      const list = await fetchVpnGateServers();
      const sorted = [...list].sort((a, b) => (b.speedNum - a.speedNum) || (a.pingNum - b.pingNum));
      const customOnly = profiles.filter((p) => !String(p.id).startsWith('vpngate-'));
      const merged = [...sorted, ...customOnly];
      await persistProfiles(merged, sorted[0].id);
      setTab('connect');
    } catch (err) {
      Alert.alert('Error', err?.message || String(err));
    } finally {
      setLoadingFree(false);
    }
  }

  async function addFreeServers() {
    setLoadingFree(true);
    try {
      const list = await fetchVpnGateServers();
      const customOnly = profiles.filter((p) => !String(p.id).startsWith('vpngate-'));
      const merged = [...list, ...customOnly];
      await persistProfiles(merged, list[0].id);
      Alert.alert('Ready', `Loaded ${list.length} free VPNGate servers!`);
    } catch (err) {
      Alert.alert('Error', err?.message || String(err));
    } finally {
      setLoadingFree(false);
    }
  }

  async function toggleVpn() {
    if (!VpnModule) {
      Alert.alert('Error', 'Native VPN module is not available in Expo Go. Build APK first.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      if (connected) {
        shouldBeConnectedRef.current = false;
        await VpnModule.disconnect();
        setConnected(false);
        connectedAtRef.current = null;
        lastRxRef.current = 0;
        lastTxRef.current = 0;
        setElapsedMs(0);
        setRxSpeed(0);
        setTxSpeed(0);
        setTotalRx(0);
        setTotalTx(0);
        setSubstatus('Tap the button to secure your connection');
        refreshPublicIp();
      } else {
        shouldBeConnectedRef.current = true;
        let target = activeProfile;
        let currentProfiles = profiles;
        if (!target) {
          setSubstatus('Loading free VPNGate servers...');
          const list = await fetchVpnGateServers();
          await persistProfiles(list, list[0].id);
          currentProfiles = list;
          target = list[0];
        }

        // Build smart candidate chain with real YouTube/Google HTTPS verification on every server:
        // - Try up to 5 VPNGate TCP-443 servers so dead volunteer servers are skipped automatically
        // - If WARP+ UDP is blocked by ISP DPI, automatically fall back to up to 4 verified TCP-443 servers
        const isVg = String(target.id).startsWith('vpngate-');
        const isWarpTarget = String(target.id).startsWith('warp-') || isWarpProfileConfig(target.config);
        let candidates = isVg
          ? [target, ...currentProfiles.filter((p) => p.id !== target.id && String(p.id).startsWith('vpngate-')).slice(0, 4)]
          : [target];

        if (isWarpTarget) {
          const vgBackups = currentProfiles.filter((p) => String(p.id).startsWith('vpngate-')).slice(0, 4);
          candidates = [target, ...vgBackups];
        }

        let lastErr = null;
        let connectedProfile = null;
        for (let i = 0; i < candidates.length; i++) {
          const cand = candidates[i];
          setSubstatus(
            i === 0
              ? `Connecting & verifying internet (${cand.name})...`
              : `Server #${i} had no internet — trying ${cand.name}...`
          );
          try {
            await VpnModule.connect(applyDnsToConfig(cand.config, dnsMode), excludedApps);
            connectedProfile = cand;
            break;
          } catch (e) {
            lastErr = e;
          }
        }
        if (!connectedProfile && (isWarpTarget || isVg)) {
          try {
            setSubstatus('Fetching fresh TCP-443 servers & verifying internet...');
            const vgList = await fetchVpnGateServers();
            const customKeep = currentProfiles.filter((p) => !String(p.id).startsWith('vpngate-'));
            currentProfiles = [...customKeep, ...vgList];
            for (let j = 0; j < Math.min(4, vgList.length); j++) {
              setSubstatus(`Testing TCP-443 server #${j + 1} (${vgList[j].name})...`);
              try {
                await VpnModule.connect(applyDnsToConfig(vgList[j].config, dnsMode), excludedApps);
                connectedProfile = vgList[j];
                break;
              } catch (e2) {
                lastErr = e2;
              }
            }
          } catch (e3) {
            lastErr = e3;
          }
        }
        if (!connectedProfile) throw lastErr || new Error('Failed to verify internet on available VPN servers.');
        await persistProfiles(currentProfiles, connectedProfile.id);

        const st = await VpnModule.status();
        const isUp = st === 'UP';
        setConnected(isUp);
        if (isUp) {
          connectedAtRef.current = Date.now();
          setSubstatus(`Encrypted via ${protocolLabel(connectedProfile.config)}`);
          refreshPublicIp();
        } else {
          shouldBeConnectedRef.current = false;
        }
      }
    } catch (err) {
      shouldBeConnectedRef.current = false;
      Alert.alert('VPN Error', err?.message || String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function openEditor(existing = null) {
    setEditId(existing ? existing.id : null);
    setEditName(existing ? existing.name : '');
    setEditRegion(existing ? existing.region : 'Personal VPS');
    setEditConfig(existing ? existing.config : '');
    setEditorVisible(true);
  }

  async function saveServer() {
    const cfg = editConfig.trim();
    if (!editName.trim()) {
      Alert.alert('Required', 'Please enter a server name.');
      return;
    }
    const wgValid = cfg.includes('[Interface]') && cfg.includes('[Peer]');
    if (!wgValid && !isOpenVpn(cfg)) {
      Alert.alert('Invalid Config', 'Paste a valid WireGuard (.conf) or OpenVPN (.ovpn) config.');
      return;
    }
    const id = editId || String(Date.now());
    const item = {
      id,
      name: editName.trim(),
      region: editRegion.trim() || 'Personal VPS',
      config: cfg,
    };
    const next = editId
      ? profiles.map((p) => (p.id === id ? item : p))
      : [...profiles, item];
    await persistProfiles(next, selectedId || id);
    setEditorVisible(false);
  }

  async function deleteServer(item) {
    if (connected && activeProfile?.id === item.id) {
      Alert.alert('Active Server', 'Disconnect before deleting the active server.');
      return;
    }
    const next = profiles.filter((p) => p.id !== item.id);
    const nextSel = selectedId === item.id ? (next[0]?.id || null) : selectedId;
    await persistProfiles(next, nextSel);
  }

  const statusColor = busy
    ? COLORS.amber
    : connected
      ? COLORS.accent
      : COLORS.muted;
  const statusLabel = busy
    ? connected ? 'DISCONNECTING' : 'CONNECTING'
    : connected ? 'PROTECTED' : 'DISCONNECTED';

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <View style={styles.brand}>
          <Image source={require('./assets/icon.png')} style={styles.logo} />
          <View>
            <Text style={styles.brandText}>MyVPN</Text>
            <TouchableOpacity onPress={() => checkForUpdates(true)} activeOpacity={0.7}>
              <Text style={{ color: COLORS.muted, fontSize: 10, fontFamily: 'monospace' }}>
                v{APP_VERSION} • Check Update ↻
              </Text>
            </TouchableOpacity>
          </View>
        </View>
        <View style={[styles.pill, { borderColor: statusColor }]}>
          <View style={[styles.dot, { backgroundColor: statusColor }]} />
          <Text style={[styles.pillText, { color: statusColor }]}>{statusLabel}</Text>
        </View>
      </View>

      {tab === 'connect' ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.powerWrap}>
            <TouchableOpacity
              activeOpacity={0.85}
              disabled={busy}
              onPress={toggleVpn}
              style={[
                styles.powerRing,
                connected && styles.powerRingConnected,
                busy && styles.powerRingBusy,
              ]}
            >
              <View style={[styles.powerBtn, connected && styles.powerBtnConnected]}>
                {busy ? (
                  <ActivityIndicator size="large" color="#fff" />
                ) : (
                  <>
                    <View style={styles.powerIconWrap}>
                      <View
                        style={[
                          styles.powerCircle,
                          { borderColor: connected ? '#06201C' : COLORS.text },
                        ]}
                      />
                      <View
                        style={[
                          styles.powerStem,
                          {
                            backgroundColor: connected ? '#06201C' : COLORS.text,
                            borderColor: connected ? COLORS.accent : COLORS.surface,
                          },
                        ]}
                      />
                    </View>
                    <Text style={[styles.powerLabel, connected && { color: '#06201C' }]}>
                      {connected ? 'TAP TO STOP' : 'CONNECT'}
                    </Text>
                  </>
                )}
              </View>
            </TouchableOpacity>

            <Text style={[styles.timer, connected && { color: COLORS.text }]}>
              {connected ? formatDuration(elapsedMs) : '00:00:00'}
            </Text>
            <Text style={styles.substatus}>{substatus}</Text>
          </View>

          {batteryOptimized && (
            <TouchableOpacity
              style={[
                styles.card,
                styles.rowBetween,
                { marginBottom: 12, borderColor: COLORS.amber, backgroundColor: 'rgba(251,191,36,0.10)' },
              ]}
              onPress={async () => {
                if (VpnModule?.requestBatteryExemption) {
                  await VpnModule.requestBatteryExemption();
                  setTimeout(async () => {
                    try {
                      setBatteryOptimized(Boolean(await VpnModule.isBatteryOptimized()));
                    } catch {
                      // ignore
                    }
                  }, 1500);
                }
              }}
              activeOpacity={0.8}
            >
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={[styles.serverName, { color: COLORS.amber, fontSize: 13.5 }]}>
                  Step 1: Disable Battery Saver for MyVPN
                </Text>
                <Text style={styles.serverMeta}>
                  Tap here &amp; select &quot;Allow / Unrestricted&quot; so YouTube never pauses VPN
                </Text>
              </View>
              <Text style={{ color: COLORS.amber, fontWeight: '700', fontSize: 12 }}>Allow ›</Text>
            </TouchableOpacity>
          )}

          {!connected && activeProfile && String(activeProfile.id).startsWith('vpngate-') && (
            <TouchableOpacity
              style={[
                styles.card,
                styles.rowBetween,
                { marginBottom: 12, borderColor: COLORS.accent, backgroundColor: 'rgba(0,210,180,0.08)' },
              ]}
              onPress={addWarpCleanServer}
              disabled={loadingFree}
              activeOpacity={0.8}
            >
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={[styles.serverName, { color: COLORS.accent, fontSize: 13.5 }]}>
                  ⚡ Switch to WARP+ (Best for YouTube, Telegram &amp; 18+)
                </Text>
                <Text style={styles.serverMeta}>
                  Free volunteer OpenVPN servers can drop heavy YouTube video. Tap for fast non-stop WARP+!
                </Text>
              </View>
              <Text style={{ color: COLORS.accent, fontWeight: '700', fontSize: 12 }}>
                {loadingFree ? '...' : 'Use ›'}
              </Text>
            </TouchableOpacity>
          )}

          {excludedApps.length > 0 && (
            <TouchableOpacity
              style={[
                styles.card,
                styles.rowBetween,
                { marginBottom: 12, borderColor: COLORS.amber, backgroundColor: 'rgba(251,191,36,0.10)' },
              ]}
              onPress={resetExcludedApps}
              activeOpacity={0.8}
            >
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={[styles.serverName, { color: COLORS.amber, fontSize: 13.5 }]}>
                  ⚠️ {excludedApps.length} App(s) VPN Se Bahar Hain (Split Tunneling)
                </Text>
                <Text style={styles.serverMeta}>
                  Tap here to reset so YouTube, Telegram, Chrome &amp; ALL apps use VPN
                </Text>
              </View>
              <Text style={{ color: COLORS.amber, fontWeight: '700', fontSize: 12 }}>Reset ›</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[styles.card, styles.rowBetween, { marginBottom: 12, paddingVertical: 11 }]}
            onPress={refreshPublicIp}
            activeOpacity={0.8}
          >
            <Text style={{ color: COLORS.muted, fontSize: 12.5 }}>{ipText}</Text>
            <Text style={{ color: COLORS.accent, fontWeight: '700', fontSize: 14 }}>↻</Text>
          </TouchableOpacity>

          <View style={styles.statsRow}>
            <View style={[styles.card, styles.statCard]}>
              <Text style={styles.statTitle}>↓ DOWNLOAD</Text>
              <Text style={styles.statValue}>{formatSpeed(rxSpeed)}</Text>
              <Text style={styles.statTotal}>Total: {formatBytes(totalRx)}</Text>
            </View>
            <View style={[styles.card, styles.statCard]}>
              <Text style={styles.statTitle}>↑ UPLOAD</Text>
              <Text style={styles.statValue}>{formatSpeed(txSpeed)}</Text>
              <Text style={styles.statTotal}>Total: {formatBytes(totalTx)}</Text>
            </View>
          </View>

          <TouchableOpacity
            style={styles.card}
            onPress={() => setTab('servers')}
            activeOpacity={0.8}
          >
            {activeProfile ? (
              <View>
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.serverName}>{activeProfile.name}</Text>
                    <Text style={styles.serverMeta}>
                      {activeProfile.region} • {parseEndpoint(activeProfile.config)}
                    </Text>
                  </View>
                  <Text style={styles.switchText}>Switch ›</Text>
                </View>
                <View style={styles.divider} />
                <View style={styles.rowBetween}>
                  <Text style={styles.chipText}>
                    {`Protocol: ${protocolLabel(activeProfile.config)}`}
                  </Text>
                  <Text style={styles.chipText}>
                    {isOpenVpn(activeProfile.config)
                      ? 'Auth: Certificate'
                      : `DNS: ${parseWgField(activeProfile.config, 'DNS') || '1.1.1.1 (auto)'}`}
                  </Text>
                </View>
              </View>
            ) : (
              <View style={styles.rowBetween}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.serverName}>Auto-Setup Ready (Free VPNGate)</Text>
                  <Text style={styles.serverMeta}>Tap Connect, or tap here to pick a country</Text>
                </View>
                <Text style={styles.switchText}>Servers ›</Text>
              </View>
            )}
          </TouchableOpacity>

          <View style={[styles.card, styles.rowBetween, { marginTop: 12 }]}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.serverName}>Auto-Reconnect</Text>
              <Text style={styles.serverMeta}>Automatically reconnect if connection drops</Text>
            </View>
            <Switch
              value={autoReconnect}
              onValueChange={async (v) => {
                setAutoReconnect(v);
                await AsyncStorage.setItem(AUTO_RECONNECT_KEY, String(v));
              }}
              trackColor={{ false: '#273248', true: COLORS.accent }}
              thumbColor="#fff"
            />
          </View>

          <TouchableOpacity
            style={[styles.card, styles.rowBetween, { marginTop: 12 }]}
            onPress={async () => {
              const next = dnsMode === 'adblock' ? 'cloudflare' : 'adblock';
              setDnsMode(next);
              await AsyncStorage.setItem(DNS_MODE_KEY, next);
            }}
            activeOpacity={0.8}
          >
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.serverName}>
                {dnsMode === 'adblock' ? 'Unfiltered + AdBlock DNS' : 'Cloudflare 1.1.1.1 Unfiltered'}
              </Text>
              <Text style={styles.serverMeta}>
                {dnsMode === 'adblock'
                  ? 'Blocks popup ads on restricted sites; unblocks Telegram & 18+'
                  : 'Direct 1.1.1.1 encrypted tunnel DNS (no content filtering)'}
              </Text>
            </View>
            <Text style={styles.switchText}>Switch ›</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.card, styles.rowBetween, { marginTop: 12 }]}
            onPress={() => VpnModule?.openVpnSettings && VpnModule.openVpnSettings()}
            activeOpacity={0.8}
          >
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.serverName}>Always-On VPN Lock (Phone Settings)</Text>
              <Text style={styles.serverMeta}>
                Infinix / Tecno / Xiaomi / Vivo me MyVPN ⚙️ khol kar &quot;Always-on VPN&quot; ON karein
              </Text>
            </View>
            <Text style={styles.switchText}>Open ›</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.card, styles.rowBetween, { marginTop: 12 }]}
            onPress={openSplitTunnel}
            activeOpacity={0.8}
          >
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.serverName}>Split Tunneling (App Bypass)</Text>
              <Text style={styles.serverMeta}>
                {excludedApps.length === 0
                  ? 'Default: YouTube, Telegram, Chrome & ALL apps use VPN'
                  : `${excludedApps.length} app(s) kept OUTSIDE VPN (tap to edit or reset)`}
              </Text>
            </View>
            <Text style={styles.switchText}>Configure ›</Text>
          </TouchableOpacity>
        </ScrollView>
      ) : (
        <View style={styles.content}>
          <View style={[styles.rowBetween, { marginBottom: 14 }]}>
            <Text style={styles.pageTitle}>Servers</Text>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <TouchableOpacity
                disabled={loadingFree}
                style={styles.btnSecondary}
                onPress={addWarpCleanServer}
              >
                <Text style={{ color: COLORS.accent, fontWeight: '700', fontSize: 12 }}>
                  WARP+
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={loadingFree}
                style={styles.btnSecondary}
                onPress={connectFastest}
              >
                <Text style={{ color: COLORS.accent, fontWeight: '700', fontSize: 12 }}>
                  {loadingFree ? '...' : '⚡ TCP 443'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.btnSecondary} onPress={openQrScanner}>
                <Text style={{ color: COLORS.text, fontWeight: '700', fontSize: 12 }}>📷 QR</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.btnPrimary} onPress={() => openEditor()}>
                <Text style={styles.btnPrimaryText}>+ Add</Text>
              </TouchableOpacity>
            </View>
          </View>
          <FlatList
            data={profiles}
            keyExtractor={(item) => item.id}
            ListEmptyComponent={
              <View style={{ alignItems: 'center', marginTop: 48 }}>
                <Text style={styles.serverName}>No Servers Added</Text>
                <Text style={[styles.serverMeta, { textAlign: 'center', marginTop: 6 }]}>
                  Tap 📷 QR to scan the Stealth config from your VPS (setup-stealth.sh), or + Add to paste it.
                </Text>
              </View>
            }
            renderItem={({ item }) => {
              const isSelected = activeProfile?.id === item.id;
              return (
                <TouchableOpacity
                  style={[styles.card, { marginBottom: 10 }, isSelected && { borderColor: COLORS.accent }]}
                  onPress={async () => {
                    if (connected && !isSelected) {
                      Alert.alert('Connected', 'Disconnect first before switching servers.');
                      return;
                    }
                    await persistProfiles(profiles, item.id);
                    setTab('connect');
                  }}
                >
                  <View style={styles.rowBetween}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.serverName}>
                        {countryFlag(item.countryCode)} {item.name}
                      </Text>
                      <Text style={styles.serverMeta}>
                        {item.region} • {parseEndpoint(item.config)}
                      </Text>
                    </View>
                    {!(isSelected && connected) && (
                      <View style={{ flexDirection: 'row', gap: 10 }}>
                        <TouchableOpacity onPress={() => openEditor(item)}>
                          <Text style={{ color: COLORS.accent, fontWeight: '600' }}>Edit</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => deleteServer(item)}>
                          <Text style={{ color: COLORS.red, fontWeight: '600' }}>Delete</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                </TouchableOpacity>
              );
            }}
          />
        </View>
      )}

      {/* Bottom Nav */}
      <View style={styles.bottomNav}>
        <TouchableOpacity style={styles.navItem} onPress={() => setTab('connect')}>
          <Text style={[styles.navText, tab === 'connect' && { color: COLORS.accent }]}>
            🛡 Connect
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.navItem} onPress={() => setTab('servers')}>
          <Text style={[styles.navText, tab === 'servers' && { color: COLORS.accent }]}>
            🖥 Servers
          </Text>
        </TouchableOpacity>
      </View>

      {/* Server Editor Modal */}
      <Modal visible={editorVisible} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={styles.modal}>
            <Text style={styles.pageTitle}>{editId ? 'Edit Server' : 'Add Server'}</Text>
            <TextInput
              style={styles.input}
              placeholder="Server Name (e.g. My VPS)"
              placeholderTextColor={COLORS.muted}
              value={editName}
              onChangeText={setEditName}
            />
            <TextInput
              style={styles.input}
              placeholder="Region / Tag (e.g. SG)"
              placeholderTextColor={COLORS.muted}
              value={editRegion}
              onChangeText={setEditRegion}
            />
            <TextInput
              style={[styles.input, { height: 140, textAlignVertical: 'top', fontFamily: 'monospace' }]}
              placeholder="Paste WireGuard [Interface] ... [Peer] ... config"
              placeholderTextColor={COLORS.muted}
              multiline
              value={editConfig}
              onChangeText={setEditConfig}
            />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
              <TouchableOpacity
                style={[styles.btnSecondary, { flex: 1 }]}
                onPress={() => setEditorVisible(false)}
              >
                <Text style={{ color: COLORS.muted, fontWeight: '600', textAlign: 'center' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.btnPrimary, { flex: 2 }]} onPress={saveServer}>
                <Text style={[styles.btnPrimaryText, { textAlign: 'center' }]}>Save Server</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Split Tunneling Modal */}
      <Modal visible={splitVisible} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modal, { maxHeight: '82%' }]}>
            <View style={[styles.rowBetween, { marginBottom: 8 }]}>
              <Text style={styles.pageTitle}>Split Tunneling</Text>
              <TouchableOpacity onPress={() => setSplitVisible(false)}>
                <Text style={{ color: COLORS.accent, fontWeight: '700' }}>Done</Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.serverMeta, { marginBottom: 8, lineHeight: 17 }]}>
              Default me YouTube, Telegram, Chrome aur SARI apps VPN pe chalti hain. Yahan sirf wo apps ON karein jinhe VPN se BAHAR (normal internet pe) rakhna ho — jaise Banking / JazzCash / EasyPaisa.
            </Text>
            {excludedApps.length > 0 && (
              <TouchableOpacity
                style={[styles.btnSecondary, { marginBottom: 10, borderColor: COLORS.accent }]}
                onPress={resetExcludedApps}
              >
                <Text style={{ color: COLORS.accent, fontWeight: '700', fontSize: 12, textAlign: 'center' }}>
                  ✓ Reset: Sab Apps VPN Pe Chalayein ({excludedApps.length} excluded)
                </Text>
              </TouchableOpacity>
            )}
            <TextInput
              style={[styles.input, { marginTop: 0, marginBottom: 10 }]}
              placeholder="Search apps..."
              placeholderTextColor={COLORS.muted}
              value={appSearch}
              onChangeText={setAppSearch}
            />
            {loadingApps ? (
              <ActivityIndicator size="large" color={COLORS.accent} style={{ marginVertical: 24 }} />
            ) : (
              <FlatList
                data={installedApps.filter((a) =>
                  a.label.toLowerCase().includes(appSearch.toLowerCase()) ||
                  a.packageName.toLowerCase().includes(appSearch.toLowerCase())
                )}
                keyExtractor={(item) => item.packageName}
                renderItem={({ item }) => {
                  const bypassed = excludedApps.includes(item.packageName);
                  return (
                    <View style={[styles.rowBetween, { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: COLORS.border }]}>
                      <View style={{ flex: 1, paddingRight: 10 }}>
                        <Text style={{ color: COLORS.text, fontSize: 13.5, fontWeight: '600' }}>{item.label}</Text>
                        <Text style={{ color: COLORS.muted, fontSize: 11 }}>{item.packageName}</Text>
                      </View>
                      <Switch
                        value={bypassed}
                        onValueChange={() => toggleExcludedApp(item.packageName)}
                        trackColor={{ false: '#273248', true: COLORS.accent }}
                        thumbColor="#fff"
                      />
                    </View>
                  );
                }}
              />
            )}
          </View>
        </View>
      </Modal>

      {/* QR Scanner Modal */}
      <Modal visible={qrVisible} transparent={false} animationType="slide">
        <SafeAreaView style={{ flex: 1, backgroundColor: '#000' }}>
          <View style={[styles.rowBetween, { padding: 16, backgroundColor: COLORS.bg }]}>
            <Text style={styles.pageTitle}>Scan WireGuard QR</Text>
            <TouchableOpacity onPress={() => setQrVisible(false)}>
              <Text style={{ color: COLORS.accent, fontWeight: '700' }}>Close</Text>
            </TouchableOpacity>
          </View>
          <CameraView
            style={{ flex: 1 }}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleBarCodeScanned}
          />
        </SafeAreaView>
      </Modal>

      {/* Auto-Update Modal */}
      <Modal visible={!!updateInfo} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modal, { alignItems: 'center' }]}>
            <Text style={[styles.pageTitle, { marginBottom: 6 }]}>
              Update Available ({updateInfo?.tag})
            </Text>
            <Text style={[styles.serverMeta, { textAlign: 'center', marginBottom: 14 }]}>
              You are on v{APP_VERSION}. Tap Update Now to download and install.
            </Text>
            {updating && (
              <View style={{ width: '100%', marginBottom: 16 }}>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: `${Math.max(5, updatePct)}%` }]} />
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <ActivityIndicator size="small" color={COLORS.accent} />
                  <Text style={{ color: COLORS.accent, fontSize: 12, fontWeight: '600' }}>
                    {updatePct >= 100 ? 'Opening Android Installer...' : `Downloading ${updatePct}%`}
                  </Text>
                </View>
              </View>
            )}
            <View style={{ flexDirection: 'row', gap: 10, width: '100%' }}>
              <TouchableOpacity
                disabled={updating}
                style={[styles.btnSecondary, { flex: 1 }]}
                onPress={() => setUpdateInfo(null)}
              >
                <Text style={{ color: COLORS.muted, fontWeight: '600', textAlign: 'center' }}>Later</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={updating}
                style={[styles.btnPrimary, { flex: 2 }]}
                onPress={handleInstallUpdate}
              >
                <Text style={[styles.btnPrimaryText, { textAlign: 'center' }]}>
                  {updating ? `Downloading... ${updatePct}%` : 'Update Now'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.bg,
    paddingTop: Platform.OS === 'android' ? RNStatusBar.currentHeight || 28 : 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  logo: { width: 28, height: 28, borderRadius: 6 },
  brandText: { color: COLORS.text, fontSize: 17, fontWeight: '700' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    backgroundColor: 'rgba(19,26,42,0.8)',
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  pillText: { fontSize: 10, fontWeight: '700', letterSpacing: 0.7 },
  content: { flexGrow: 1, paddingHorizontal: 18, paddingBottom: 20 },
  powerWrap: { alignItems: 'center', paddingVertical: 20 },
  powerRing: {
    width: 190,
    height: 190,
    borderRadius: 95,
    backgroundColor: 'rgba(148,163,184,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  powerRingConnected: { backgroundColor: 'rgba(0,210,180,0.16)' },
  powerRingBusy: { backgroundColor: 'rgba(251,191,36,0.14)' },
  powerBtn: {
    width: 146,
    height: 146,
    borderRadius: 73,
    backgroundColor: COLORS.surface,
    borderWidth: 2,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  powerBtnConnected: {
    backgroundColor: COLORS.accent,
    borderColor: '#5EEAD4',
  },
  powerIconWrap: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  powerCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 3.5,
  },
  powerStem: {
    position: 'absolute',
    top: 1,
    width: 10,
    height: 20,
    borderRadius: 4,
    borderLeftWidth: 3,
    borderRightWidth: 3,
  },
  powerLabel: { fontSize: 11, fontWeight: '800', color: COLORS.muted, marginTop: 4, letterSpacing: 1 },
  timer: { fontSize: 28, fontWeight: '700', color: COLORS.muted, marginTop: 16, fontFamily: 'monospace' },
  substatus: { fontSize: 12, color: COLORS.muted, marginTop: 4 },
  statsRow: { flexDirection: 'row', gap: 12, marginBottom: 12 },
  statCard: { flex: 1 },
  statTitle: { fontSize: 11, fontWeight: '700', color: COLORS.muted },
  statValue: { fontSize: 17, fontWeight: '700', color: COLORS.text, marginTop: 8, fontFamily: 'monospace' },
  statTotal: { fontSize: 12, color: COLORS.muted, marginTop: 4 },
  card: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 16,
    padding: 15,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  serverName: { color: COLORS.text, fontSize: 15, fontWeight: '600' },
  serverMeta: { color: COLORS.muted, fontSize: 12, marginTop: 2 },
  switchText: { color: COLORS.accent, fontSize: 12, fontWeight: '600' },
  divider: { height: 1, backgroundColor: COLORS.border, marginVertical: 10 },
  chipText: { color: COLORS.muted, fontSize: 12, fontFamily: 'monospace' },
  pageTitle: { color: COLORS.text, fontSize: 19, fontWeight: '700' },
  btnPrimary: { backgroundColor: COLORS.accent, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10 },
  btnPrimaryText: { color: '#06201C', fontWeight: '700', fontSize: 13 },
  btnSecondary: {
    backgroundColor: COLORS.surfaceAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
  },
  bottomNav: {
    flexDirection: 'row',
    height: 60,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  navText: { color: COLORS.muted, fontSize: 13, fontWeight: '600' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5,8,15,0.8)',
    justifyContent: 'center',
    padding: 18,
  },
  modal: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 18,
    padding: 18,
  },
  input: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    color: COLORS.text,
    padding: 10,
    marginTop: 10,
    fontSize: 13,
  },
  progressTrack: {
    width: '100%',
    height: 8,
    backgroundColor: COLORS.bg,
    borderRadius: 999,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.accent,
    borderRadius: 999,
  },
});
