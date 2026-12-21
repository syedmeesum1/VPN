import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  DeviceEventEmitter,
  FlatList,
  Image,
  KeyboardAvoidingView,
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
  useWindowDimensions,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { BOOTSTRAP_GLOBAL_SERVERS } from './bootstrapServers';

const { VpnModule } = NativeModules;

const APP_VERSION = '1.0.0';
const GITHUB_REPO = 'syedmeesum1/VPN';
const MIRROR_API_BASE = 'https://ais-pre-dfmlbvfto3oqzpe7ktad6y-1033730977882.asia-southeast1.run.app';
const RAW_GLOBAL_SERVERS_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/public/servers-global.json`;
const PROFILES_KEY = 'myvpn_profiles_v1';
const AUTO_RECONNECT_KEY = 'myvpn_auto_reconnect_v1';
const EXCLUDED_APPS_KEY = 'myvpn_excluded_apps_v1';
const DNS_MODE_KEY = 'myvpn_dns_mode_v2';
const CONN_MODE_KEY = 'myvpn_conn_mode_v1';
const SLOW_NET_MODE_KEY = 'myvpn_slow_net_stabilizer_v1';
const TCP443_MIGRATION_KEY = 'myvpn_tcp443_default_v33';
const GLOBAL_MIGRATION_KEY = 'myvpn_global_servers_v37';
const ADBLOCK_DEFAULT_MIGRATION_KEY = 'myvpn_adblock_moviebox_v38';
const STEALTH_BYPASS_AUTO_KEY = 'myvpn_stealth_bypass_v39';
const MOVIEBOX_UNEXCLUDE_MIGRATION_KEY = 'myvpn_unexclude_moviebox_v40';
const MOVIEBOX_ONEROOM_FIX_V41_KEY = 'myvpn_moviebox_oneroom_fix_v41';
const ADSHIELD_CONFIG_MARKER = 'MOVIEBOX_ADSHIELD';
const RISEUP_CERT_CACHE_KEY = 'myvpn_riseup_cert_v1';

const AMERICAS_CODES = new Set(['US', 'CA', 'MX', 'BR', 'AR', 'CL', 'CO']);
const EUROPE_CODES = new Set([
  'DE', 'NL', 'FR', 'GB', 'UK', 'CH', 'RO', 'SE', 'NO', 'FI', 'DK', 'PL', 'CZ', 'AT', 'IT', 'ES', 'PT', 'BE', 'IE', 'BG', 'HU', 'UA',
]);
const ASIA_CODES = new Set([
  'SG', 'TH', 'KR', 'VN', 'TW', 'JP', 'HK', 'MY', 'ID', 'IN', 'PH', 'AU', 'NZ', 'AE', 'TR',
]);

const COLORS = {
  bg: '#090D16',
  surface: '#121929',
  surfaceAlt: '#192236',
  border: '#222F48',
  accent: '#00D2B4',
  accentSoft: 'rgba(0, 210, 180, 0.14)',
  blue: '#60A5FA',
  amber: '#FBBF24',
  red: '#F87171',
  green: '#34D399',
  text: '#F8FAFC',
  muted: '#94A3B8',
};

const MODE_OPTIONS = [
  { id: 'adshield', label: '🎬 AdFree', hint: 'MovieBox Zero-Ad Shield — blocks MovieBox own ad servers at full speed (no foreign IP!)' },
  { id: 'smart', label: '⚡ Smart', hint: 'Stealth HTTPS TCP-443 first — unblocks YouTube, Telegram & all sites on SIM/Wi-Fi' },
  { id: 'stealth', label: '🛡 TCP-443', hint: 'Encrypted TCP Port 443 for Telegram, WhatsApp, Social & 18+ sites' },
  { id: 'warp', label: '🚀 WARP+', hint: 'Cloudflare Dual-Stack MTU 1280 (auto-switches to TCP-443 if UDP blocked)' },
];

function isMovieBoxPkg(text) {
  const hay = String(text || '').toLowerCase();
  return (
    hay.includes('oneroom') ||
    hay.includes('aoneroom') ||
    hay.includes('moviebox') ||
    hay.includes('movie box') ||
    hay.includes('movie.box') ||
    hay.includes('mbox') ||
    hay.includes('inmoviebox') ||
    hay.includes('coihub') ||
    hay.includes('hakunaymatata') ||
    hay.includes('showbox') ||
    hay.includes('febbox') ||
    hay.includes('onstream') ||
    hay.includes('hdobox') ||
    hay.includes('pikashow') ||
    hay.includes('loklok')
  );
}

function isWarpProfileConfig(config) {
  return /\b(162\.159\.|188\.114\.|cloudflareclient\.com)/i.test(config || '');
}

function isOpenVpn(config) {
  return !/\[Interface\]/i.test(config || '') && (/\bremote\s+/i.test(config || '') || /<ca>/i.test(config || ''));
}

function bridgeInfo(config) {
  const m = (config || '').match(/^\s*#\s*wg-(tcp|tls):\s*([^\s:]+):(\d+)/im);
  return m ? { mode: m[1].toLowerCase(), host: m[2], port: m[3] } : null;
}

function isPort80Config(config) {
  if (bridgeInfo(config)?.port === '80') return true;
  return /^\s*remote\s+\S+\s+80\b/im.test(config || '');
}

function isBlockedCarrierPortConfig(config) {
  if (isPort80Config(config)) return true;
  // Pakistani 4G SIM DPI (Jazz/Zong/Telenor/Ufone) sends TCP RST (NETWORK_RECV_ERROR) on standard OpenVPN port 1194
  return /^\s*remote\s+\S+\s+1194\b/im.test(config || '');
}

function isStandardWebPort(config) {
  if (bridgeInfo(config)?.port === '443') return true;
  return /^\s*remote\s+\S+\s+443\b/im.test(config || '');
}

function isStealth443Profile(profile) {
  if (!profile?.config) return false;
  const b = bridgeInfo(profile.config);
  if (b?.mode === 'tls' || b?.mode === 'tcp') return !isPort80Config(profile.config);
  if (isOpenVpn(profile.config)) {
    return /^\s*proto\s+tcp/im.test(profile.config) && !isBlockedCarrierPortConfig(profile.config);
  }
  return false;
}

function isAutoManagedProfile(profile) {
  const id = String(profile?.id || '');
  return (
    id.startsWith('vpngate-') ||
    id.startsWith('riseup-') ||
    id.startsWith('warp-') ||
    isWarpProfileConfig(profile?.config)
  );
}

function hasHealthyMultiCountryMix(list) {
  const autoList = (list || []).filter(
    (p) => isAutoManagedProfile(p) && !isWarpProfileConfig(p?.config)
  );
  if (autoList.length < 8) return false;
  if (autoList.some((p) => isBlockedCarrierPortConfig(p?.config))) return false;
  const countries = new Set(autoList.map((p) => String(p?.countryCode || '').toUpperCase()).filter(Boolean));
  if (countries.size < 5) return false;
  const jpCount = autoList.filter((p) => String(p?.countryCode || '').toUpperCase() === 'JP').length;
  return jpCount <= Math.ceil(autoList.length * 0.45);
}

function applyDnsToConfig(config, dnsMode) {
  const isAdblock = dnsMode === 'adblock';
  if (isOpenVpn(config)) {
    const ovpnPair = isAdblock ? ['94.140.14.14', '94.140.15.15'] : ['1.1.1.1', '8.8.8.8'];
    const cleaned = (config || '')
      .split('\n')
      .filter((l) => !/^\s*dhcp-option\s+dns\b/i.test(l))
      .join('\n');
    return `${cleaned}\ndhcp-option DNS ${ovpnPair[0]}\ndhcp-option DNS ${ovpnPair[1]}\n`;
  }
  const hasV6 = /^\s*Address\s*=.*:/im.test(config || '');
  const dnsStr = isAdblock
    ? hasV6
      ? '94.140.14.14, 94.140.15.15, 2a10:50c0::ad1:ff, 2a10:50c0::ad2:ff'
      : '94.140.14.14, 94.140.15.15'
    : isWarpProfileConfig(config)
      ? hasV6
        ? '1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001'
        : '1.1.1.1, 1.0.0.1'
      : '1.1.1.1, 8.8.8.8';
  if (/^\s*DNS\s*=/im.test(config || '')) {
    return config.replace(/^\s*DNS\s*=.*$/im, `DNS = ${dnsStr}`);
  }
  return (config || '').replace(/\[Interface\]/i, `[Interface]\nDNS = ${dnsStr}`);
}

function countryFlag(cc) {
  if (!cc || cc === 'CF') return '⚡';
  if (cc.length !== 2) return '🌐';
  return cc.toUpperCase().replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)));
}

function protocolBadgeText(config) {
  if (isWarpProfileConfig(config)) return 'WARP+ 1280';
  if (isOpenVpn(config)) {
    const isTcp = /^\s*proto\s+tcp/im.test(config || '');
    const portMatch = (config || '').match(/^\s*remote\s+\S+\s+(\d+)\b/im);
    const port = portMatch ? portMatch[1] : isTcp ? '443' : '1194';
    return isTcp ? `TCP ${port}` : `UDP ${port}`;
  }
  const b = bridgeInfo(config);
  if (b?.mode === 'tls') return 'STEALTH TLS 443';
  if (b?.mode === 'tcp') return 'WG TCP';
  return 'WIREGUARD';
}

function protocolLabel(config) {
  if (isWarpProfileConfig(config)) return 'WARP+ Dual-Stack (MTU 1280)';
  if (isOpenVpn(config)) return 'Stealth OpenVPN TCP';
  const b = bridgeInfo(config);
  if (b?.mode === 'tls') return 'Stealth TLS 443';
  if (b?.mode === 'tcp') return 'WireGuard TCP';
  return 'WireGuard (MTU 1280)';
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

function parseEndpoint(config) {
  const b = bridgeInfo(config);
  if (b) return `${b.host}:${b.port}`;
  if (isOpenVpn(config)) {
    const m = (config || '').match(/^\s*remote\s+([^\s]+)(?:\s+(\d+))?/im);
    return m ? `${m[1]}:${m[2] || '443'}` : 'OpenVPN';
  }
  return parseWgField(config, 'Endpoint') || 'WireGuard';
}

function extractPingTarget(profile) {
  if (!profile?.id || !profile?.config) return null;
  if (isWarpProfileConfig(profile.config)) {
    return { id: profile.id, host: '1.1.1.1', port: 443 };
  }
  const b = bridgeInfo(profile.config);
  if (b) {
    return { id: profile.id, host: b.host, port: parseInt(b.port, 10) || 443 };
  }
  if (isOpenVpn(profile.config)) {
    const m = (profile.config || '').match(/^\s*remote\s+([^\s]+)(?:\s+(\d+))?/im);
    if (m?.[1]) {
      return { id: profile.id, host: m[1].trim(), port: parseInt(m[2] || '443', 10) || 443 };
    }
    return null;
  }
  const ep = parseWgField(profile.config, 'Endpoint');
  if (ep) {
    const idx = ep.lastIndexOf(':');
    if (idx > 0) {
      const host = ep.slice(0, idx).replace(/^\[|\]$/g, '').trim();
      const port = parseInt(ep.slice(idx + 1), 10) || 443;
      if (host) return { id: profile.id, host, port };
    }
  }
  return null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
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
  const { width: winW, height: winH } = useWindowDimensions();
  const isCompact = winW < 368 || winH < 720;
  const isTiny = winW < 342;
  const isTablet = winW >= 600;
  const ringSize = isCompact ? 148 : isTablet ? 196 : 172;
  const btnSize = ringSize - (isCompact ? 32 : 38);

  const [tab, setTab] = useState('connect');
  const [profiles, setProfiles] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [connMode, setConnMode] = useState('adshield');
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [slowNetMode, setSlowNetMode] = useState(true);
  const [dnsMode, setDnsMode] = useState('adblock');
  const dnsModeRef = useRef('adblock');
  const [substatus, setSubstatus] = useState('Ready • MovieBox Zero-Ad Shield ON • Full Speed & No Foreign IP');

  const [elapsedMs, setElapsedMs] = useState(0);
  const [rxSpeed, setRxSpeed] = useState(0);
  const [txSpeed, setTxSpeed] = useState(0);
  const [totalRx, setTotalRx] = useState(0);
  const [totalTx, setTotalTx] = useState(0);
  const [adShieldActive, setAdShieldActive] = useState(false);
  const [blockedAdsCount, setBlockedAdsCount] = useState(0);
  const [dnsQueriesCount, setDnsQueriesCount] = useState(0);
  const [lastBlockedHost, setLastBlockedHost] = useState('');

  // Live service diagnostics (YouTube, Telegram, Web + Exit IP)
  const [diagRunning, setDiagRunning] = useState(false);
  const [diag, setDiag] = useState({
    checked: false,
    youtubeOk: false,
    youtubeMs: -1,
    telegramOk: false,
    telegramMs: -1,
    webOk: false,
    webMs: -1,
    ip: '',
    countryCode: '',
  });
  const [ipText, setIpText] = useState('Checking network IP...');

  // Server browser search, region filter & live ISP ping scanner
  const [serverSearch, setServerSearch] = useState('');
  const [serverFilter, setServerFilter] = useState('all');
  const [loadingFree, setLoadingFree] = useState(false);
  const [livePings, setLivePings] = useState({});
  const [scanningPings, setScanningPings] = useState(false);
  const livePingsRef = useRef({});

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

  // Anti-VPN Detection (Stealth Bypass), Private DNS & QR Scanner
  const [excludedApps, setExcludedApps] = useState([]);
  const excludedAppsRef = useRef([]);
  const splitDirtyRef = useRef(false);
  const [splitVisible, setSplitVisible] = useState(false);
  const [installedApps, setInstalledApps] = useState([]);
  const [appSearch, setAppSearch] = useState('');
  const [loadingApps, setLoadingApps] = useState(false);
  const [privateDnsInfo, setPrivateDnsInfo] = useState({
    mode: '',
    hostname: '',
    isAdguardActive: false,
  });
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
        const sn = await AsyncStorage.getItem(SLOW_NET_MODE_KEY);
        if (sn !== null) setSlowNetMode(sn !== 'false');
        const migratedAdblock = await AsyncStorage.getItem(ADBLOCK_DEFAULT_MIGRATION_KEY);
        const dm = await AsyncStorage.getItem(DNS_MODE_KEY);
        if (!migratedAdblock) {
          setDnsMode('adblock');
          dnsModeRef.current = 'adblock';
          await AsyncStorage.setItem(DNS_MODE_KEY, 'adblock');
          await AsyncStorage.setItem(ADBLOCK_DEFAULT_MIGRATION_KEY, '1');
        } else if (dm === 'cloudflare' || dm === 'adblock') {
          setDnsMode(dm);
          dnsModeRef.current = dm;
        }
        const cm = await AsyncStorage.getItem(CONN_MODE_KEY);
        const fixedOneroomV41 = await AsyncStorage.getItem(MOVIEBOX_ONEROOM_FIX_V41_KEY);
        if (!fixedOneroomV41) {
          // Default to MovieBox Zero-Ad Shield on v1.0.41 upgrade so Quick Connect blocks 100% of MovieBox ads
          setConnMode('adshield');
          await AsyncStorage.setItem(CONN_MODE_KEY, 'adshield');
          setDnsMode('adblock');
          dnsModeRef.current = 'adblock';
          await AsyncStorage.setItem(DNS_MODE_KEY, 'adblock');
        } else if (cm === 'adshield' || cm === 'smart' || cm === 'stealth' || cm === 'warp') {
          setConnMode(cm);
        }

        const ex = await AsyncStorage.getItem(EXCLUDED_APPS_KEY);
        let initialExcluded = [];
        if (ex) {
          try {
            initialExcluded = JSON.parse(ex) || [];
          } catch {
            initialExcluded = [];
          }
        }

        // CRITICAL v1.0.41 Auto-Heal: purge com.community.oneroom (COIHUB MovieBox) & any MovieBox variant from excludedApps!
        let installedList = [];
        if (VpnModule?.getInstalledApps) {
          try {
            installedList = (await VpnModule.getInstalledApps()) || [];
            setInstalledApps(installedList);
          } catch {
            installedList = [];
          }
        }
        const movieBoxPkgSet = new Set(
          installedList
            .filter((a) => a?.category === 'moviebox' || isMovieBoxPkg(a?.packageName) || isMovieBoxPkg(a?.label))
            .map((a) => a.packageName)
        );
        const cleanedEx = initialExcluded.filter((pkg) => !isMovieBoxPkg(pkg) && !movieBoxPkgSet.has(pkg));
        if (cleanedEx.length !== initialExcluded.length || !fixedOneroomV41) {
          initialExcluded = cleanedEx;
          await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify(initialExcluded));
          await AsyncStorage.setItem(MOVIEBOX_UNEXCLUDE_MIGRATION_KEY, '1');
        }
        setExcludedApps(initialExcluded);
        excludedAppsRef.current = initialExcluded;

        // Auto-detect ONLY Banking/Payment apps (JazzCash, EasyPaisa, SadaPay, HBL, Meezan) for VPN bypass — NEVER MovieBox!
        const stealthMigrated = await AsyncStorage.getItem(STEALTH_BYPASS_AUTO_KEY);
        if (!stealthMigrated && installedList.length > 0) {
          const detectedBanks = installedList
            .filter((a) => a?.category === 'banking' && a?.packageName && !isMovieBoxPkg(a.packageName) && !movieBoxPkgSet.has(a.packageName))
            .map((a) => a.packageName);
          if (detectedBanks.length > 0) {
            const mergedEx = Array.from(new Set([...initialExcluded, ...detectedBanks]));
            initialExcluded = mergedEx;
            setExcludedApps(mergedEx);
            excludedAppsRef.current = mergedEx;
            await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify(mergedEx));
          }
          await AsyncStorage.setItem(STEALTH_BYPASS_AUTO_KEY, '1');
        }

        refreshPrivateDnsStatus();

        let isUp = false;
        let startupShield = false;
        if (VpnModule) {
          const st = await VpnModule.status();
          if (st === 'UP') {
            isUp = true;
            setConnected(true);
            shouldBeConnectedRef.current = true;
            connectedAtRef.current = Date.now();
            try {
              const initStats = await VpnModule.stats();
              if (initStats?.adShieldActive) {
                startupShield = true;
                setAdShieldActive(true);
                setBlockedAdsCount(Math.floor(initStats.blockedAds || 0));
                setDnsQueriesCount(Math.floor(initStats.dnsQueries || 0));
                setLastBlockedHost(initStats.lastBlockedDomain || '');
                setSubstatus('MovieBox Zero-Ad Shield Active • Full Speed • No Foreign IP');
              } else {
                setSubstatus('Protected • Active across YouTube, Social & all apps');
              }
            } catch {
              setSubstatus('Protected • Active across YouTube, Social & all apps');
            }
          }
        }

        // If upgrading to v1.0.41 while an older v1.0.40 session (which had com.community.oneroom excluded or WARP+)
        // is already UP, hot-reload into the upgraded Dual-Stack MovieBoxShieldService immediately!
        if (!fixedOneroomV41) {
          await AsyncStorage.setItem(MOVIEBOX_ONEROOM_FIX_V41_KEY, '1');
          if (isUp && VpnModule) {
            try {
              await VpnModule.connect(ADSHIELD_CONFIG_MARKER, initialExcluded);
              startupShield = true;
              setAdShieldActive(true);
              setSubstatus('MovieBox Zero-Ad Shield v2 Active • MiniGame & Pre-Roll Ads Blocked');
            } catch {
              // ignore if permission prompt needed
            }
          }
        }

        const migratedV33 = await AsyncStorage.getItem(TCP443_MIGRATION_KEY);
        const migratedV35 = await AsyncStorage.getItem(GLOBAL_MIGRATION_KEY);

        if (!migratedV33 && !isUp) {
          try {
            if (VpnModule) await VpnModule.disconnect();
          } catch {
            // ignore
          }
        }

        // Instant 0ms multi-country v37 upgrade: purge broken port-1194 / port-80 cache & upgrade WARP to clean 188.114.96.3:4500
        if (!migratedV35 || !hasHealthyMultiCountryMix(loaded)) {
          const customOnly = loaded.filter((p) => !isAutoManagedProfile(p));
          const existingWarp = loaded
            .filter((p) => String(p?.id || '').startsWith('warp-') || isWarpProfileConfig(p?.config))
            .map((w) => ({
              ...w,
              config: String(w.config || '').replace(
                /^\s*Endpoint\s*=\s*162\.159\.192\.\d+:\d+\s*$/im,
                'Endpoint = 188.114.96.3:4500'
              ),
            }));
          const nextList = [...customOnly, ...BOOTSTRAP_GLOBAL_SERVERS, ...existingWarp];
          if (nextList.length > 0) {
            loaded = nextList;
            const keepCurrent = isUp && loadedSel && nextList.some((p) => p.id === loadedSel);
            loadedSel = keepCurrent ? loadedSel : (BOOTSTRAP_GLOBAL_SERVERS[0] || nextList[0]).id;
            await persistProfiles(loaded, loadedSel);
            await AsyncStorage.setItem(GLOBAL_MIGRATION_KEY, '1');
          }
          await AsyncStorage.setItem(TCP443_MIGRATION_KEY, '1');
        }

        if (!isUp && loaded.length === 0) {
          loaded = [...BOOTSTRAP_GLOBAL_SERVERS];
          loadedSel = loaded[0]?.id || null;
          if (loadedSel) {
            await persistProfiles(loaded, loadedSel);
          }
        }

        // Start fast parallel ping scan immediately in background so 1-tap Connect needs 0ms pre-scan
        if (loaded.length > 0) {
          scanServerPings(loaded, true).catch(() => {});
        }

        // Silent non-blocking refresh from unblocked GitHub Raw CDN & WARP registration
        if (!isUp) {
          (async () => {
            try {
              const freshGlobal = await fetchVpnGateServers();
              if (Array.isArray(freshGlobal) && hasHealthyMultiCountryMix(freshGlobal) && !busyRef.current) {
                const customOnly = loaded.filter((p) => !isAutoManagedProfile(p));
                let existingWarp = loaded.filter(
                  (p) => String(p?.id || '').startsWith('warp-') || isWarpProfileConfig(p?.config)
                );
                if (existingWarp.length === 0 && VpnModule?.registerWarp) {
                  try {
                    const w = await VpnModule.registerWarp();
                    if (w?.config) existingWarp = [w];
                  } catch {
                    // ignore if WARP registration blocked on current ISP
                  }
                }
                const mergedBg = [...customOnly, ...freshGlobal, ...existingWarp];
                const nextSelBg =
                  loadedSel && mergedBg.some((p) => p.id === loadedSel)
                    ? loadedSel
                    : mergedBg[0]?.id || null;
                if (mergedBg.length > 0 && !shouldBeConnectedRef.current && !busyRef.current) {
                  await persistProfiles(mergedBg, nextSelBg);
                  scanServerPings(mergedBg, true).catch(() => {});
                }
              }
            } catch {
              // keep embedded multi-country bootstrap servers
            }
          })();
        }

        if (isUp) {
          const dRes = await runLiveDiagnostics();
          // Self-heal dead/zombie startup tunnels (skip when local AdShield mode is active)
          if (!startupShield && dRes && !dRes.youtubeOk && !dRes.webOk && !busyRef.current) {
            setSubstatus('ISP blocked previous UDP session — switching to Stealth TCP-443...');
            connectWithEngine(null, 'smart');
          }
        } else {
          refreshPublicIp();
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
        refreshPrivateDnsStatus();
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

  // Poll stats ONLY while app is in foreground so JS never disrupts the tunnel while YouTube/MovieBox is open
  useEffect(() => {
    if (!connected && !shouldBeConnectedRef.current) return;
    const timer = setInterval(async () => {
      if (!VpnModule || appStateRef.current !== 'active') return;
      try {
        const st = await VpnModule.status();
        if (st !== 'UP') {
          downCountRef.current += 1;
          const patienceTicks = slowNetMode ? 5 : 3;
          if (downCountRef.current < patienceTicks) return;
          if (connected) {
            setConnected(false);
            setRxSpeed(0);
            setTxSpeed(0);
          }
          if (autoReconnect && shouldBeConnectedRef.current && !reconnectingRef.current && !busyRef.current && (connMode === 'adshield' || activeProfile)) {
            reconnectingRef.current = true;
            setBusy(true);
            setSubstatus('Network changed — restoring protection...');
            try {
              if (connMode === 'adshield') {
                await VpnModule.connect(
                  ADSHIELD_CONFIG_MARKER,
                  (excludedAppsRef.current || excludedApps).filter((p) => !isMovieBoxPkg(p))
                );
              } else if (activeProfile) {
                await VpnModule.connect(
                  applyDnsToConfig(activeProfile.config, dnsModeRef.current || dnsMode),
                  excludedAppsRef.current || excludedApps
                );
              }
              const after = await VpnModule.status();
              if (after === 'UP') {
                downCountRef.current = 0;
                setConnected(true);
                connectedAtRef.current = Date.now();
                setSubstatus(
                  connMode === 'adshield'
                    ? 'MovieBox Zero-Ad Shield Active • Full Speed • No Foreign IP'
                    : `Protected via ${protocolLabel(activeProfile.config)}`
                );
                runLiveDiagnostics();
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
        if (typeof s?.adShieldActive === 'boolean') {
          setAdShieldActive(s.adShieldActive);
        }
        if (typeof s?.blockedAds === 'number') {
          setBlockedAdsCount(Math.floor(s.blockedAds));
        }
        if (typeof s?.dnsQueries === 'number') {
          setDnsQueriesCount(Math.floor(s.dnsQueries));
        }
        if (typeof s?.lastBlockedDomain === 'string' && s.lastBlockedDomain) {
          setLastBlockedHost(s.lastBlockedDomain);
        }
        if (connectedAtRef.current) {
          setElapsedMs(Date.now() - connectedAtRef.current);
        }
      } catch {
        // ignore transient error
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [connected, autoReconnect, slowNetMode, connMode, activeProfile, dnsMode, excludedApps]);

  async function persistProfiles(nextProfiles, nextSelectedId) {
    setProfiles(nextProfiles);
    setSelectedId(nextSelectedId);
    await AsyncStorage.setItem(
      PROFILES_KEY,
      JSON.stringify({ profiles: nextProfiles, selectedId: nextSelectedId })
    );
  }

  async function changeConnectionMode(nextMode) {
    setConnMode(nextMode);
    await AsyncStorage.setItem(CONN_MODE_KEY, nextMode);
  }

  async function refreshPrivateDnsStatus() {
    if (!VpnModule?.getPrivateDnsStatus) return;
    try {
      const info = await VpnModule.getPrivateDnsStatus();
      if (info) {
        setPrivateDnsInfo({
          mode: info.mode || '',
          hostname: info.hostname || '',
          isAdguardActive: Boolean(info.isAdguardActive),
        });
      }
    } catch {
      // ignore
    }
  }

  function promptDisableCustomPrivateDns() {
    Alert.alert(
      'Set Private DNS to Automatic',
      `Aapke phone me Private DNS "${privateDnsInfo.hostname || 'Custom'}" set hai, jo MovieBox ke custom ad servers (ads.aoneroom.com & hisavana.com) ko filter hone se rokta hai.\n\n1. Settings open hone par "Private DNS" par tap karein.\n2. "Automatic" ya "Off" select kar ke Save karein.\n3. Phir MovieBox ki App Info me ek dafa "Clear Cache" kar dein — 100% ads khatam ho jayenge!`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Open DNS Settings',
          onPress: () => {
            if (VpnModule?.openPrivateDnsSettings) {
              VpnModule.openPrivateDnsSettings();
            }
          },
        },
      ]
    );
  }

  async function activateMovieBoxZeroAdMode() {
    await changeConnectionMode('adshield');
    if (dnsModeRef.current !== 'adblock') {
      setDnsMode('adblock');
      dnsModeRef.current = 'adblock';
      await AsyncStorage.setItem(DNS_MODE_KEY, 'adblock');
    }
    const cleaned = (excludedAppsRef.current || excludedApps).filter((p) => !isMovieBoxPkg(p));
    if (cleaned.length !== (excludedAppsRef.current || excludedApps).length) {
      setExcludedApps(cleaned);
      excludedAppsRef.current = cleaned;
      await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify(cleaned));
    }
    await connectWithEngine(null, 'adshield', 'adblock', cleaned);
  }

  function promptCleanMovieBoxCache() {
    Alert.alert(
      'Clean MovieBox Pre-Cached Video Ads',
      'MovieBox purane downloaded video ads (27s game ads & MiniGame banners) phone ke cache me save rakhta hai.\n\n1. "Open MovieBox Info" dabayein.\n2. Pehle "Force Stop" par tap karein.\n3. Phir "Storage & Cache" → "Clear Cache" par tap karein (Clear Data nahi karna).\n4. Ab MovieBox open karein — 0% ads ayenge!',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Open MovieBox Info',
          onPress: () => {
            if (VpnModule?.openMovieBoxAppInfo) {
              VpnModule.openMovieBoxAppInfo('com.community.oneroom');
            }
          },
        },
      ]
    );
  }

  async function toggleAdBlocker(forceEnabled = null) {
    const next =
      typeof forceEnabled === 'boolean'
        ? forceEnabled
          ? 'adblock'
          : 'cloudflare'
        : dnsModeRef.current === 'adblock'
          ? 'cloudflare'
          : 'adblock';
    setDnsMode(next);
    dnsModeRef.current = next;
    await AsyncStorage.setItem(DNS_MODE_KEY, next);
    if (connected && !busyRef.current) {
      if (connMode === 'adshield' && next === 'cloudflare') {
        await changeConnectionMode('smart');
        await connectWithEngine(activeProfile, 'smart', next, excludedAppsRef.current);
      } else if (connMode === 'adshield') {
        await connectWithEngine(null, 'adshield', 'adblock', excludedAppsRef.current);
      } else if (activeProfile) {
        await connectWithEngine(activeProfile, connMode, next, excludedAppsRef.current);
      }
    }
  }

  async function runLiveDiagnostics() {
    if (!VpnModule?.runDiagnostics) {
      refreshPublicIp();
      return null;
    }
    setDiagRunning(true);
    try {
      const res = await VpnModule.runDiagnostics();
      if (res) {
        const nextDiag = {
          checked: true,
          youtubeOk: Boolean(res.youtubeOk),
          youtubeMs: typeof res.youtubeMs === 'number' ? res.youtubeMs : -1,
          telegramOk: Boolean(res.telegramOk),
          telegramMs: typeof res.telegramMs === 'number' ? res.telegramMs : -1,
          webOk: Boolean(res.webOk),
          webMs: typeof res.webMs === 'number' ? res.webMs : -1,
          ip: res.ip || '',
          countryCode: res.countryCode || '',
        };
        setDiag(nextDiag);
        if (res.ip) {
          const cc = (res.countryCode || '').toUpperCase();
          const warpTag = res.warp === 'on' || res.warp === 'plus' ? ' • WARP+' : '';
          setIpText(`${countryFlag(cc)} ${cc || 'VPN'} • ${res.ip}${warpTag}`);
        } else {
          refreshPublicIp();
        }
        return nextDiag;
      }
    } catch {
      refreshPublicIp();
    } finally {
      setDiagRunning(false);
    }
    return null;
  }

  async function refreshPublicIp() {
    const traceEndpoints = [
      'https://www.cloudflare.com/cdn-cgi/trace',
      'https://1.1.1.1/cdn-cgi/trace',
    ];
    for (const ep of traceEndpoints) {
      try {
        const traceRes = await fetch(ep);
        if (traceRes.ok) {
          const txt = await traceRes.text();
          const ipM = txt.match(/^ip=(.+)$/m);
          const locM = txt.match(/^loc=(.+)$/m);
          if (ipM?.[1]) {
            const cc = (locM?.[1] || '').trim().toUpperCase();
            setIpText(`${countryFlag(cc)} ${cc || 'Online'} • ${ipM[1].trim()}`);
            return;
          }
        }
      } catch {
        // try next endpoint
      }
    }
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

  async function checkForUpdates(manual = false) {
    let rel = null;
    try {
      const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (res.ok) rel = await res.json();
    } catch {
      // fallback below
    }
    if (!rel) {
      try {
        const mRes = await fetch(`${MIRROR_API_BASE}/api/releases/latest`);
        if (mRes.ok) {
          const mData = await mRes.json();
          const dlUrl = mData?.apkDownloadUrl || mData?.apkUrl;
          if (mData?.tagName && dlUrl) {
            rel = {
              tag_name: mData.tagName,
              assets: [{ name: mData.apkName || 'MyVPN.apk', browser_download_url: dlUrl }],
            };
          }
        }
      } catch {
        // fallback to direct GitHub release redirect below
      }
    }
    if (!rel) {
      try {
        const htmlRes = await fetch(`https://github.com/${GITHUB_REPO}/releases/latest`);
        const finalUrl = htmlRes?.url || '';
        const tagMatch = finalUrl.match(/\/releases\/tag\/([^/?#]+)/);
        if (tagMatch?.[1]) {
          const tag = decodeURIComponent(tagMatch[1]);
          rel = {
            tag_name: tag,
            assets: [
              {
                name: 'MyVPN.apk',
                browser_download_url: `https://github.com/${GITHUB_REPO}/releases/download/${tag}/MyVPN.apk`,
              },
            ],
          };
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

  async function scanServerPings(listToScan = profiles, silent = false) {
    if (!VpnModule?.pingServers) return livePingsRef.current;
    const targets = (listToScan || [])
      .slice(0, 36)
      .map(extractPingTarget)
      .filter(Boolean);
    if (targets.length === 0) return livePingsRef.current;

    if (!silent) setScanningPings(true);
    try {
      const res = await VpnModule.pingServers(targets);
      if (res && typeof res === 'object') {
        const merged = { ...livePingsRef.current, ...res };
        livePingsRef.current = merged;
        setLivePings(merged);
        return merged;
      }
    } catch {
      // ignore ping scan error
    } finally {
      if (!silent) setScanningPings(false);
    }
    return livePingsRef.current;
  }

  async function fetchRiseupDedicatedServers() {
    try {
      let certObj = null;
      try {
        const rawCache = await AsyncStorage.getItem(RISEUP_CERT_CACHE_KEY);
        if (rawCache) {
          const parsed = JSON.parse(rawCache);
          if (
            parsed?.caPem &&
            parsed?.certPem &&
            parsed?.keyPem &&
            Date.now() - (parsed.fetchedAt || 0) < 6 * 60 * 60 * 1000
          ) {
            certObj = parsed;
          }
        }
      } catch {
        // ignore cache parse
      }

      if (!certObj) {
        const [caRes, certRes] = await Promise.all([
          fetchWithTimeout('https://black.riseup.net/ca.crt', {}, 4200),
          fetchWithTimeout('https://api.black.riseup.net/3/cert', { method: 'POST' }, 4200),
        ]);
        if (!caRes.ok || !certRes.ok) return [];
        const caPem = (await caRes.text()).trim();
        const bundle = await certRes.text();
        const keyMatch = bundle.match(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/);
        const certMatch = bundle.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
        if (!caPem.includes('BEGIN CERTIFICATE') || !keyMatch || !certMatch) return [];
        certObj = {
          fetchedAt: Date.now(),
          caPem,
          certPem: certMatch[0].trim(),
          keyPem: keyMatch[0].trim(),
        };
        await AsyncStorage.setItem(RISEUP_CERT_CACHE_KEY, JSON.stringify(certObj));
      }

      const eipRes = await fetchWithTimeout('https://api.black.riseup.net/3/config/eip-service.json', {}, 4200);
      if (!eipRes.ok) return [];
      const eip = await eipRes.json();
      const locs = eip?.locations || {};
      const perLocCount = {};
      const out = [];

      const countryLabels = {
        US: 'United States',
        NL: 'Europe (NL / Germany Hub)',
        FR: 'France • Europe',
        DE: 'Germany • Europe',
        CA: 'Canada',
        GB: 'United Kingdom',
      };

      for (const gw of eip?.gateways || []) {
        const ip = (gw?.ip_address || '').trim();
        const locKey = gw?.location || 'Global';
        const locInfo = locs[locKey] || {};
        const cc = String(locInfo.country_code || 'US').toUpperCase();
        const city = locInfo.name || locKey;
        if (!ip) continue;

        const ovpnTransport = (gw?.capabilities?.transport || []).find(
          (t) => t?.type === 'openvpn' && Array.isArray(t?.protocols) && t.protocols.includes('tcp')
        );
        if (!ovpnTransport) continue;

        perLocCount[locKey] = (perLocCount[locKey] || 0) + 1;
        if (perLocCount[locKey] > 3) continue;

        // Strictly require Port 443 — Pakistani 4G SIMs send TCP RST (NETWORK_RECV_ERROR) on Port 1194 & proxy Port 80
        const ports = Array.isArray(ovpnTransport.ports) ? ovpnTransport.ports.map(String) : [];
        if (!ports.includes('443')) continue;
        const chosenPort = 443;
        const countryTitle = countryLabels[cc] || city;
        const idx = perLocCount[locKey];

        const ovpnCfg = [
          'client',
          'dev tun',
          'proto tcp',
          `remote ${ip} ${chosenPort}`,
          'resolv-retry infinite',
          'nobind',
          'persist-key',
          'remote-cert-tls server',
          'cipher AES-256-GCM',
          'data-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305',
          'auth SHA512',
          'tls-version-min 1.2',
          'keepalive 10 45',
          `<ca>\n${certObj.caPem}\n</ca>`,
          `<cert>\n${certObj.certPem}\n</cert>`,
          `<key>\n${certObj.keyPem}\n</key>`,
        ].join('\n');

        out.push({
          id: `riseup-${cc.toLowerCase()}-${ip.replace(/\./g, '-')}-${chosenPort}`,
          name: `${countryTitle} — ${city} #${idx}`,
          region:
            cc === 'NL'
              ? `NL / DE Germany Hub • TCP ${chosenPort} • 10 Gbps`
              : `${cc} • TCP ${chosenPort} • 10 Gbps Dedicated`,
          countryCode: cc,
          speedNum: 1000,
          pingNum: cc === 'NL' || cc === 'FR' || cc === 'DE' ? 138 : 190,
          sessions: 1,
          config: ovpnCfg,
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  async function fetchVpnGateServers() {
    // Fast parallel fetch from unblocked GitHub Raw CDN + Dedicated US/Europe gateways + Global VPNGate
    const [rawGithubOutcome, riseupOutcome, vgOutcome] = await Promise.allSettled([
      fetchWithTimeout(RAW_GLOBAL_SERVERS_URL, {}, 3800),
      fetchRiseupDedicatedServers(),
      fetchWithTimeout('https://www.vpngate.net/api/iphone/', {}, 4500),
    ]);

    let rawCatalog = [];
    if (rawGithubOutcome.status === 'fulfilled' && rawGithubOutcome.value.ok) {
      try {
        const json = await rawGithubOutcome.value.json();
        const arr = Array.isArray(json) ? json : Array.isArray(json?.servers) ? json.servers : [];
        rawCatalog = arr.filter((s) => s?.config && !isBlockedCarrierPortConfig(s.config));
      } catch {
        // ignore JSON parse
      }
    }

    const dedicatedList = riseupOutcome.status === 'fulfilled' ? riseupOutcome.value : [];
    const parsed = [];

    if (vgOutcome.status === 'fulfilled' && vgOutcome.value.ok) {
      const text = await vgOutcome.value.text();
      const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith('*') && !l.startsWith('#'));
      for (const line of lines) {
        const cols = line.split(',');
        if (cols.length < 15) continue;
        const ip = (cols[1] || '').trim();
        const pingNum = parseInt(cols[3], 10) || 400;
        const speedNum = parseFloat(((parseInt(cols[4], 10) || 0) / 1e6).toFixed(1)) || 0;
        const country = (cols[5] || 'Unknown').trim();
        const cc = (cols[6] || 'UN').trim().toUpperCase();
        const sessions = parseInt(cols[7], 10) || 0;
        const b64 = (cols[14] || '').trim();
        if (!ip || !b64 || speedNum < 2) continue;
        const cfg = decodeBase64(b64);
        if (!cfg.includes('remote ') || !cfg.includes('<ca>')) continue;
        const isTcp = /^\s*proto\s+tcp/im.test(cfg);
        const portM = cfg.match(/^\s*remote\s+\S+\s+(\d+)\b/im);
        const port = portM ? parseInt(portM[1], 10) || 443 : isTcp ? 443 : 1194;
        if (!isTcp || port === 80 || port === 1194 || isBlockedCarrierPortConfig(cfg)) continue;
        const qualityScore =
          (isTcp && port === 443 ? 1200 : isTcp ? 650 : 0) +
          Math.min(speedNum, 450) -
          pingNum * 0.6 -
          Math.min(sessions, 400) * 0.3;
        parsed.push({
          id: `vpngate-${ip.replace(/\./g, '-')}-${port}`,
          name: `${country} (${ip})`,
          region: `${cc} • ${isTcp ? `TCP ${port}` : `UDP ${port}`} • ${speedNum} Mbps`,
          countryCode: cc,
          speedNum,
          pingNum,
          sessions,
          qualityScore,
          config: cfg,
        });
      }
    }

    parsed.sort((a, b) => b.qualityScore - a.qualityScore);

    const nonJpByCountry = {};
    const jpServers = [];
    for (const srv of parsed) {
      if (srv.countryCode === 'JP') {
        jpServers.push(srv);
      } else {
        nonJpByCountry[srv.countryCode] = nonJpByCountry[srv.countryCode] || [];
        if (nonJpByCountry[srv.countryCode].length < 3) {
          nonJpByCountry[srv.countryCode].push(srv);
        }
      }
    }
    const diverseNonJp = Object.values(nonJpByCountry).flat();
    diverseNonJp.sort((a, b) => b.qualityScore - a.qualityScore);

    // Deduplicate across live dedicated + live non-JP + GitHub Raw CDN + embedded wire-verified bootstrap
    const seenEndpoints = new Set();
    const mergedNonJp = [];
    const mergedJp = [];

    const addUnique = (srv) => {
      if (!srv?.config || isBlockedCarrierPortConfig(srv.config)) return;
      const epKey = parseEndpoint(srv.config);
      if (!epKey || seenEndpoints.has(epKey)) return;
      seenEndpoints.add(epKey);
      if (String(srv.countryCode || '').toUpperCase() === 'JP') {
        if (mergedJp.length < 4) mergedJp.push(srv);
      } else {
        mergedNonJp.push(srv);
      }
    };

    dedicatedList.forEach(addUnique);
    diverseNonJp.forEach(addUnique);
    rawCatalog.forEach(addUnique);
    BOOTSTRAP_GLOBAL_SERVERS.forEach(addUnique);
    jpServers.slice(0, 4).forEach(addUnique);

    const combined = [...mergedNonJp, ...mergedJp].slice(0, 36);
    return combined.length > 0 ? combined : [...BOOTSTRAP_GLOBAL_SERVERS];
  }

  async function ensureWarpProfile(currentList) {
    let warpItem = currentList.find((p) => String(p.id).startsWith('warp-') || isWarpProfileConfig(p.config));
    if (warpItem) {
      const upgradedCfg = String(warpItem.config || '').replace(
        /^\s*Endpoint\s*=\s*162\.159\.192\.\d+:\d+\s*$/im,
        'Endpoint = 188.114.96.3:4500'
      );
      if (upgradedCfg !== warpItem.config) {
        warpItem = { ...warpItem, config: upgradedCfg };
        const replaced = currentList.map((p) => (p.id === warpItem.id ? warpItem : p));
        return { warpItem, nextList: replaced };
      }
      return { warpItem, nextList: currentList };
    }
    try {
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
    } catch {
      warpItem = {
        id: `warp-${Date.now()}`,
        name: 'Cloudflare WARP+ (Ultra Fast • YouTube & All Apps)',
        region: 'Dual-Stack • MTU 1280 • QUIC Ready',
        countryCode: 'CF',
        config: [
          '[Interface]',
          'PrivateKey = UPHusURjUBKA4AMku+Fn37EjrBUucOr+d2WVokmdoHs=',
          'Address = 172.16.0.2/32, 2606:4700:110:8a12:e616:b5e8:cf99:d1bf/128',
          'DNS = 1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001',
          'MTU = 1280',
          '',
          '[Peer]',
          'PublicKey = bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=',
          'AllowedIPs = 0.0.0.0/0, ::/0',
          'Endpoint = 188.114.96.3:4500',
          'PersistentKeepalive = 20',
        ].join('\n'),
      };
    }
    const nextList = [warpItem, ...currentList];
    return { warpItem, nextList };
  }

  function sortCandidatesByLivePing(list, pingMap) {
    return [...list].sort((a, b) => {
      const pa = pingMap?.[a.id];
      const pb = pingMap?.[b.id];
      const a443 = isStandardWebPort(a.config);
      const b443 = isStandardWebPort(b.config);
      const aOk = typeof pa === 'number' && pa > 0;
      const bOk = typeof pb === 'number' && pb > 0;
      if (aOk && bOk) {
        // Give true HTTPS Port 443 a strong 250ms advantage over non-443 ports for carrier DPI immunity
        const scoreA = pa - (a443 ? 250 : 0);
        const scoreB = pb - (b443 ? 250 : 0);
        return scoreA - scoreB;
      }
      if (aOk !== bOk) return aOk ? -1 : 1;
      const aDead = pa === -1;
      const bDead = pb === -1;
      if (aDead !== bDead) return aDead ? 1 : -1;
      if (a443 !== b443) return a443 ? -1 : 1;
      return 0;
    });
  }

  function pickDiverseStealthBackups(sortedList, maxCount = 6) {
    const out = [];
    const perCountry = {};
    // First pass: at most 1 server per country so consecutive retries hop continents/ASNs immediately
    for (const item of sortedList) {
      if (out.length >= maxCount) break;
      const cc = String(item?.countryCode || 'UN').toUpperCase();
      if (!perCountry[cc]) {
        perCountry[cc] = 1;
        out.push(item);
      }
    }
    // Second pass: fill remaining slots if needed
    for (const item of sortedList) {
      if (out.length >= maxCount) break;
      if (!out.some((x) => x.id === item.id)) {
        out.push(item);
      }
    }
    return out;
  }

  async function buildCandidateChain(mode, explicitTarget, currentActive, listRef) {
    let current = [...listRef].filter((p) => !isAutoManagedProfile(p) || !isBlockedCarrierPortConfig(p?.config));
    if (mode === 'warp') {
      try {
        const { warpItem, nextList } = await ensureWarpProfile(current);
        current = nextList;
        let tcpBackups = current.filter((p) => isStealth443Profile(p) && !isBlockedCarrierPortConfig(p.config));
        if (tcpBackups.length < 4) {
          current = [...current, ...BOOTSTRAP_GLOBAL_SERVERS.filter((b) => !current.some((x) => x.id === b.id))];
          tcpBackups = current.filter((p) => isStealth443Profile(p) && !isBlockedCarrierPortConfig(p.config));
        }
        tcpBackups = pickDiverseStealthBackups(sortCandidatesByLivePing(tcpBackups, livePingsRef.current), 6);
        return { candidates: [warpItem, ...tcpBackups], updatedList: current };
      } catch {
        // fallback to Stealth TCP below
      }
    }

    let stealthList = current.filter((p) => isStealth443Profile(p) && !isBlockedCarrierPortConfig(p.config));
    if (stealthList.length < 5) {
      const keepCustomAndWarp = current.filter(
        (p) => !isAutoManagedProfile(p) || String(p?.id || '').startsWith('warp-') || isWarpProfileConfig(p?.config)
      );
      current = [...keepCustomAndWarp, ...BOOTSTRAP_GLOBAL_SERVERS];
      stealthList = current.filter((p) => isStealth443Profile(p) && !isBlockedCarrierPortConfig(p.config));
    }

    // Sub-3s Instant Connect: skip blocking ping scan if user picked a server OR background ping cache already has >= 3 live servers
    const cachedReachableCount = stealthList.filter((p) => livePingsRef.current[p.id] > 0).length;
    if (!explicitTarget && cachedReachableCount < 3 && stealthList.length > 0 && VpnModule?.pingServers) {
      setSubstatus('Finding fastest TCP-443 server from Pakistan...');
      const quickBatch = stealthList.slice(0, 14);
      const pings = await scanServerPings(quickBatch, true);
      if (stealthList.length > 14) {
        scanServerPings(stealthList.slice(14), true).catch(() => {});
      }
      stealthList = sortCandidatesByLivePing(stealthList, pings);
    } else {
      stealthList = sortCandidatesByLivePing(stealthList, livePingsRef.current);
    }

    const diverseStealth = pickDiverseStealthBackups(stealthList, 6);

    if (mode === 'stealth') {
      if (explicitTarget && isStealth443Profile(explicitTarget)) {
        return {
          candidates: [explicitTarget, ...diverseStealth.filter((p) => p.id !== explicitTarget.id)].slice(0, 6),
          updatedList: current,
        };
      }
      return { candidates: diverseStealth, updatedList: current };
    }

    const ordered = [];
    const pushUnique = (item) => {
      if (item && !isBlockedCarrierPortConfig(item.config) && !ordered.some((x) => x.id === item.id)) {
        ordered.push(item);
      }
    };

    if (explicitTarget) {
      pushUnique(explicitTarget);
    } else if (currentActive && !isAutoManagedProfile(currentActive)) {
      pushUnique(currentActive);
    }

    diverseStealth.forEach(pushUnique);
    current.filter((p) => isWarpProfileConfig(p.config)).forEach(pushUnique);

    return { candidates: ordered, updatedList: current };
  }

  async function connectWithEngine(
    targetOverride = null,
    modeOverride = null,
    dnsOverride = null,
    excludedOverride = null
  ) {
    if (!VpnModule) {
      Alert.alert('Error', 'Native VPN module is not available in Expo Go. Install the APK.');
      return;
    }
    const effectiveMode = modeOverride || connMode;
    const effectiveDns = dnsOverride || dnsModeRef.current || dnsMode;
    const effectiveExcluded = excludedOverride || excludedAppsRef.current || excludedApps;
    busyRef.current = true;
    setBusy(true);
    try {
      if (connected) {
        setSubstatus('Switching tunnel...');
        try {
          await VpnModule.disconnect();
        } catch {
          // ignore
        }
        setConnected(false);
      }

      shouldBeConnectedRef.current = true;

      // Dedicated On-Device MovieBox Zero-Ad Shield Mode (0ms local DNS sinkhole + MovieBox Ad-IP Firewall, full native speed, zero foreign IP!)
      if (effectiveMode === 'adshield') {
        setSubstatus('Starting MovieBox Zero-Ad Shield (ads.aoneroom & Hisavana sinkhole)...');
        const safeEx = (effectiveExcluded || []).filter((p) => !isMovieBoxPkg(p));
        await VpnModule.connect(ADSHIELD_CONFIG_MARKER, safeEx);
        const stShield = await VpnModule.status();
        const shieldUp = stShield === 'UP';
        setConnected(shieldUp);
        setAdShieldActive(shieldUp);
        if (shieldUp) {
          connectedAtRef.current = Date.now();
          lastRxRef.current = 0;
          lastTxRef.current = 0;
          setSubstatus('MovieBox Zero-Ad Shield Active • Full Speed • No Foreign IP');
          refreshPublicIp();
          runLiveDiagnostics();
        } else {
          shouldBeConnectedRef.current = false;
        }
        return;
      }

      setAdShieldActive(false);
      const { candidates, updatedList } = await buildCandidateChain(
        effectiveMode,
        targetOverride,
        activeProfile,
        profiles
      );
      let currentProfiles = updatedList;

      let lastErr = null;
      let connectedProfile = null;
      let connectRes = null;

      for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[i];
        setSubstatus(
          i === 0
            ? `Connecting & testing YouTube (${cand.name})...`
            : `Trying faster server #${i + 1} (${cand.name})...`
        );
        try {
          connectRes = await VpnModule.connect(
            applyDnsToConfig(cand.config, effectiveDns),
            effectiveExcluded
          );
          connectedProfile = cand;
          break;
        } catch (e) {
          lastErr = e;
        }
      }

      // Fresh relay rescue if cached servers were stale
      if (!connectedProfile) {
        try {
          setSubstatus('Refreshing live global Stealth TCP servers...');
          let freshVg = await fetchVpnGateServers();
          const freshPings = await scanServerPings(freshVg, true);
          freshVg = sortCandidatesByLivePing(freshVg, freshPings);
          const keepCustomAndWarp = currentProfiles.filter(
            (p) => !isAutoManagedProfile(p) || String(p?.id || '').startsWith('warp-') || isWarpProfileConfig(p?.config)
          );
          currentProfiles = [...keepCustomAndWarp, ...freshVg];
          for (let j = 0; j < Math.min(5, freshVg.length); j++) {
            setSubstatus(`Verifying YouTube on server #${j + 1} (${freshVg[j].name})...`);
            try {
              connectRes = await VpnModule.connect(
                applyDnsToConfig(freshVg[j].config, effectiveDns),
                effectiveExcluded
              );
              connectedProfile = freshVg[j];
              break;
            } catch (e2) {
              lastErr = e2;
            }
          }
        } catch (e3) {
          lastErr = e3;
        }
      }

      if (!connectedProfile) {
        throw lastErr || new Error('Could not verify YouTube/internet on available servers. Tap Refresh Servers.');
      }

      // Persist auto-upgraded Dual-Stack MTU-1280 WARP config if native engine upgraded a legacy profile
      if (connectRes?.upgradedConfig) {
        const upgraded = connectRes.upgradedConfig;
        connectedProfile = {
          ...connectedProfile,
          region: 'Dual-Stack • MTU 1280 • QUIC Ready',
          config: upgraded,
        };
        currentProfiles = currentProfiles.map((p) => (p.id === connectedProfile.id ? connectedProfile : p));
      }

      await persistProfiles(currentProfiles, connectedProfile.id);

      const st = await VpnModule.status();
      const isUp = st === 'UP';
      setConnected(isUp);
      if (isUp) {
        connectedAtRef.current = Date.now();
        lastRxRef.current = 0;
        lastTxRef.current = 0;
        setSubstatus(`Protected • ${protocolLabel(connectedProfile.config)}`);
        runLiveDiagnostics();
      } else {
        shouldBeConnectedRef.current = false;
      }
    } catch (err) {
      shouldBeConnectedRef.current = false;
      setConnected(false);
      setSubstatus('Connection failed • Tap Connect or try Stealth 443');
      const rawMsg = String(err?.message || err || '');
      const cleanNotice =
        /NETWORK_RECV_ERROR|TRANSPORT_ERROR|UNREACHABLE/i.test(rawMsg)
          ? 'Mobile SIM firewall blocked this port. Please check 4G/Wi-Fi data and tap Connect in Smart Auto or Stealth 443 mode.'
          : rawMsg;
      Alert.alert('Connection Notice', cleanNotice);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function disconnectVpn() {
    if (!VpnModule) return;
    busyRef.current = true;
    setBusy(true);
    try {
      shouldBeConnectedRef.current = false;
      await VpnModule.disconnect();
      setConnected(false);
      setAdShieldActive(false);
      connectedAtRef.current = null;
      lastRxRef.current = 0;
      lastTxRef.current = 0;
      setElapsedMs(0);
      setRxSpeed(0);
      setTxSpeed(0);
      setTotalRx(0);
      setTotalTx(0);
      setDiag((prev) => ({ ...prev, checked: false }));
      setSubstatus('Ready • Tap 🎬 AdFree for Zero MovieBox Ads or ⚡ Smart for Global VPN');
      refreshPublicIp();
    } catch (err) {
      Alert.alert('VPN Error', err?.message || String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function toggleVpn() {
    if (connected) {
      await disconnectVpn();
    } else {
      await connectWithEngine(null, connMode);
    }
  }

  async function quickHopNextServer() {
    if (busy) return;
    let pool = profiles.filter((p) => p.id !== activeProfile?.id);
    if (pool.length === 0) {
      await refreshAllServersAndConnect();
      return;
    }
    pool = sortCandidatesByLivePing(pool, livePingsRef.current);
    const nextTarget =
      connMode === 'stealth'
        ? pool.find((p) => isStealth443Profile(p)) || pool[0]
        : pool[0];
    await persistProfiles(profiles, nextTarget.id);
    if (connected) {
      await connectWithEngine(nextTarget, 'smart');
    }
  }

  async function refreshWarpIdentity(autoConnectAfter = false) {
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
      const withoutOldWarp = profiles.filter((p) => !String(p.id).startsWith('warp-') && !isWarpProfileConfig(p.config));
      const next = [warpItem, ...withoutOldWarp];
      await persistProfiles(next, warpItem.id);
      setTab('connect');
      if (autoConnectAfter || connected) {
        await connectWithEngine(warpItem, 'warp');
      }
    } catch (err) {
      Alert.alert('WARP+ Error', err?.message || String(err));
    } finally {
      setLoadingFree(false);
    }
  }

  async function refreshAllServersAndConnect(shouldConnect = false) {
    setLoadingFree(true);
    try {
      const customOnly = profiles.filter((p) => !isAutoManagedProfile(p));
      const vgList = await fetchVpnGateServers();
      let freshWarp = [];
      try {
        if (VpnModule?.registerWarp) {
          const w = await VpnModule.registerWarp();
          if (w?.config) freshWarp.push(w);
        }
      } catch {
        // ignore if WARP reg blocked on current ISP
      }
      let merged = [...customOnly, ...vgList, ...freshWarp];
      if (merged.length > 0) {
        const pings = await scanServerPings(merged, false);
        const sortedAuto = sortCandidatesByLivePing(vgList, pings);
        merged = [...customOnly, ...sortedAuto, ...freshWarp];
        await persistProfiles(merged, merged[0].id);
        await AsyncStorage.setItem(GLOBAL_MIGRATION_KEY, '1');
        if (shouldConnect) {
          setTab('connect');
          await connectWithEngine(null, connMode);
        } else {
          const countryCount = new Set(merged.map((s) => s.countryCode).filter(Boolean)).size;
          Alert.alert(
            'Global Servers Updated',
            `Loaded ${merged.length} servers across ${countryCount} countries (US, Europe, Asia & Canada) sorted by lowest ping (ms).`
          );
        }
      }
    } catch (err) {
      Alert.alert('Refresh Error', err?.message || String(err));
    } finally {
      setLoadingFree(false);
    }
  }

  async function openSplitTunnel() {
    splitDirtyRef.current = false;
    setSplitVisible(true);
    refreshPrivateDnsStatus();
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

  async function toggleExcludedApp(pkg, label = '') {
    const curr = excludedAppsRef.current || excludedApps;
    const isCurrentlyBypassed = curr.includes(pkg);
    if (!isCurrentlyBypassed && (isMovieBoxPkg(pkg) || isMovieBoxPkg(label))) {
      Alert.alert(
        'MovieBox AdBlocker Warning',
        'MovieBox ko bypass karne se Android MovieBox ke ads block nahi hone deta!\n\nMovieBox me bina foreign VPN IP detect hue 100% ads khatam karne ke liye "🎬 AdFree" mode use karein.',
        [
          { text: 'Keep AdBlock ON', style: 'cancel' },
          {
            text: 'Use 🎬 AdFree Mode',
            onPress: () => {
              setSplitVisible(false);
              activateMovieBoxZeroAdMode();
            },
          },
          {
            text: 'Bypass Anyway',
            style: 'destructive',
            onPress: async () => {
              const next = [...curr, pkg];
              setExcludedApps(next);
              excludedAppsRef.current = next;
              splitDirtyRef.current = true;
              await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify(next));
            },
          },
        ]
      );
      return;
    }
    const next = isCurrentlyBypassed ? curr.filter((p) => p !== pkg) : [...curr, pkg];
    setExcludedApps(next);
    excludedAppsRef.current = next;
    splitDirtyRef.current = true;
    await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify(next));
  }

  async function autoSelectStealthApps() {
    if (!VpnModule?.getInstalledApps) return;
    setLoadingApps(true);
    try {
      const list = installedApps.length > 0 ? installedApps : (await VpnModule.getInstalledApps()) || [];
      setInstalledApps(list);
      const detectedBanks = list
        .filter((a) => a?.category === 'banking' && a?.packageName && !isMovieBoxPkg(a.packageName))
        .map((a) => a.packageName);
      const cleanedExisting = (excludedAppsRef.current || excludedApps).filter((p) => !isMovieBoxPkg(p));
      const next = Array.from(new Set([...cleanedExisting, ...detectedBanks]));
      setExcludedApps(next);
      excludedAppsRef.current = next;
      splitDirtyRef.current = true;
      await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify(next));
      if (detectedBanks.length === 0) {
        Alert.alert(
          'Banking Stealth Updated',
          'MovieBox ko AdBlocker ke andar rakha gaya hai taake ads 100% block hon. Agar koi banking app chhupani ho to search box se ON kar dein.'
        );
        return;
      }
      Alert.alert(
        'Banking Stealth Updated',
        `${detectedBanks.length} Banking app(s) hidden from VPN, aur MovieBox ko AdBlocker ke andar rakha gaya hai taake ads block rahein!`
      );
    } catch (err) {
      Alert.alert('Scan Error', err?.message || String(err));
    } finally {
      setLoadingApps(false);
    }
  }

  async function resetExcludedApps() {
    setExcludedApps([]);
    excludedAppsRef.current = [];
    splitDirtyRef.current = true;
    await AsyncStorage.setItem(EXCLUDED_APPS_KEY, JSON.stringify([]));
  }

  async function closeSplitTunnelAndApply() {
    setSplitVisible(false);
    if (splitDirtyRef.current) {
      splitDirtyRef.current = false;
      if (connected && !busyRef.current) {
        if (connMode === 'adshield') {
          await connectWithEngine(null, 'adshield', 'adblock', excludedAppsRef.current);
        } else if (activeProfile) {
          await connectWithEngine(activeProfile, connMode, dnsModeRef.current, excludedAppsRef.current);
        }
      }
    }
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
      countryCode: 'VPS',
      config: cfg,
    };
    const next = editId
      ? profiles.map((p) => (p.id === id ? item : p))
      : [item, ...profiles];
    await persistProfiles(next, id);
    setEditorVisible(false);
  }

  async function deleteServer(item) {
    if (connected && activeProfile?.id === item.id) {
      Alert.alert('Active Server', 'Switch to another server or disconnect before deleting.');
      return;
    }
    const next = profiles.filter((p) => p.id !== item.id);
    const nextSel = selectedId === item.id ? (next[0]?.id || null) : selectedId;
    await persistProfiles(next, nextSel);
  }

  const filteredProfiles = profiles
    .filter((item) => {
      if (serverSearch.trim()) {
        const q = serverSearch.toLowerCase();
        const hit =
          (item.name || '').toLowerCase().includes(q) ||
          (item.region || '').toLowerCase().includes(q) ||
          (item.countryCode || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      const cc = String(item.countryCode || '').toUpperCase();
      if (serverFilter === 'americas') return AMERICAS_CODES.has(cc);
      if (serverFilter === 'europe') return EUROPE_CODES.has(cc);
      if (serverFilter === 'asia') return ASIA_CODES.has(cc);
      if (serverFilter === 'warp') return isWarpProfileConfig(item.config) || !isAutoManagedProfile(item);
      if (serverFilter === 'fastest') {
        const ms = livePings[item.id];
        return ms === undefined || ms > 0;
      }
      return true;
    })
    .sort((a, b) => {
      if (connected && serverFilter === 'all') {
        if (activeProfile?.id === a.id) return -1;
        if (activeProfile?.id === b.id) return 1;
      }
      const pa = livePings[a.id];
      const pb = livePings[b.id];
      const aOk = typeof pa === 'number' && pa > 0;
      const bOk = typeof pb === 'number' && pb > 0;
      if (aOk && bOk) return pa - pb;
      if (aOk !== bOk) return aOk ? -1 : 1;
      const aDead = pa === -1;
      const bDead = pb === -1;
      if (aDead !== bDead) return aDead ? 1 : -1;
      return 0;
    });

  const statusColor = busy ? COLORS.amber : connected ? COLORS.accent : COLORS.muted;
  const statusLabel = busy
    ? connected ? 'SWITCHING' : 'VERIFYING'
    : connected ? 'PROTECTED' : 'UNPROTECTED';

  const activeModeObj = MODE_OPTIONS.find((m) => m.id === connMode) || MODE_OPTIONS[0];

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="light" />

      {/* Top Responsive Commercial Header */}
      <View style={styles.headerOuter}>
        <View style={[styles.header, { paddingHorizontal: isCompact ? 13 : 18 }]}>
          <View style={styles.brand}>
            <Image source={require('./assets/icon.png')} style={styles.logo} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.brandText} numberOfLines={1}>
                MyVPN
              </Text>
              <Text style={styles.versionSub} numberOfLines={1}>
                v{APP_VERSION} • Global Fast Engine
              </Text>
            </View>
          </View>
          <View style={[styles.statusBadge, { borderColor: statusColor }]}>
            <View style={[styles.dot, { backgroundColor: statusColor }]} />
            <Text style={[styles.statusBadgeText, { color: statusColor }]} numberOfLines={1}>
              {statusLabel}
            </Text>
          </View>
        </View>
      </View>

      {/* TAB 1: CONNECT */}
      {tab === 'connect' && (
        <ScrollView
          contentContainerStyle={[
            styles.content,
            { paddingHorizontal: isCompact ? 12 : 16, paddingTop: isCompact ? 9 : 12 },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.responsiveShell}>
            {/* Smart Protocol Segmented Selector */}
            <View style={styles.modeWrap}>
              <View style={styles.modeTrack}>
                {MODE_OPTIONS.map((m) => {
                  const active = connMode === m.id;
                  return (
                    <TouchableOpacity
                      key={m.id}
                      disabled={busy}
                      onPress={async () => {
                        await changeConnectionMode(m.id);
                        if (connected) {
                          connectWithEngine(null, m.id);
                        }
                      }}
                      style={[styles.modeBtn, active && styles.modeBtnActive]}
                      activeOpacity={0.85}
                    >
                      <Text
                        style={[styles.modeBtnText, active && styles.modeBtnTextActive]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.8}
                      >
                        {m.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text style={styles.modeHint} numberOfLines={2}>
                {activeModeObj.hint}
              </Text>
            </View>

            {/* Adaptive Hero Shield Ring Button */}
            <View style={[styles.powerWrap, { paddingVertical: isCompact ? 8 : 14 }]}>
              <TouchableOpacity
                activeOpacity={0.86}
                disabled={busy}
                onPress={toggleVpn}
                style={[
                  styles.powerRing,
                  { width: ringSize, height: ringSize, borderRadius: ringSize / 2 },
                  connected && styles.powerRingConnected,
                  busy && styles.powerRingBusy,
                ]}
              >
                <View
                  style={[
                    styles.powerBtn,
                    { width: btnSize, height: btnSize, borderRadius: btnSize / 2 },
                    connected && styles.powerBtnConnected,
                  ]}
                >
                  {busy ? (
                    <>
                      <ActivityIndicator size="large" color={connected ? '#05221D' : COLORS.accent} />
                      <Text style={[styles.powerLabel, { marginTop: 9 }, connected && { color: '#05221D' }]}>
                        CONNECTING...
                      </Text>
                    </>
                  ) : (
                    <>
                      <View style={styles.powerIconWrap}>
                        <View
                          style={[
                            styles.powerCircle,
                            { borderColor: connected ? '#05221D' : COLORS.text },
                          ]}
                        />
                        <View
                          style={[
                            styles.powerStem,
                            {
                              backgroundColor: connected ? '#05221D' : COLORS.text,
                              borderColor: connected ? COLORS.accent : COLORS.surface,
                            },
                          ]}
                        />
                      </View>
                      <Text
                        style={[styles.powerLabel, connected && { color: '#05221D' }]}
                        numberOfLines={1}
                      >
                        {connected ? 'DISCONNECT' : 'QUICK CONNECT'}
                      </Text>
                    </>
                  )}
                </View>
              </TouchableOpacity>

              <Text style={[styles.timer, isCompact && { fontSize: 22, marginTop: 8 }, connected && { color: COLORS.text }]}>
                {connected ? formatDuration(elapsedMs) : '00:00:00'}
              </Text>
              <Text style={styles.substatus} numberOfLines={2}>
                {substatus}
              </Text>
            </View>

            {/* Active Location & 1-Tap Hot-Switch Card */}
            <View style={[styles.card, { marginBottom: 10, padding: isCompact ? 12 : 14 }]}>
              <View
                style={[
                  styles.rowBetween,
                  isTiny && { flexDirection: 'column', alignItems: 'stretch', gap: 10 },
                ]}
              >
                <TouchableOpacity
                  style={{ flex: 1, minWidth: 0, paddingRight: isTiny ? 0 : 10 }}
                  onPress={() => setTab('servers')}
                  activeOpacity={0.8}
                >
                  <Text style={styles.sectionEyebrow}>ACTIVE LOCATION</Text>
                  <Text style={[styles.serverName, { marginTop: 3 }]} numberOfLines={1}>
                    {activeProfile
                      ? `${countryFlag(activeProfile.countryCode)} ${activeProfile.name}`
                      : '⚡ Auto-Select Fastest Server'}
                  </Text>
                  <Text style={styles.serverMeta} numberOfLines={1}>
                    {ipText}
                  </Text>
                </TouchableOpacity>

                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    flexShrink: 0,
                  }}
                >
                  <TouchableOpacity
                    disabled={busy || loadingFree}
                    onPress={quickHopNextServer}
                    style={[styles.hopBtn, isTiny && { flex: 1, alignItems: 'center' }]}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.hopBtnText} numberOfLines={1}>
                      Hop ↻
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setTab('servers')}
                    style={[styles.changeBtn, isTiny && { flex: 1, alignItems: 'center' }]}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.changeBtnText} numberOfLines={1}>
                      Servers ›
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {activeProfile && (
                <>
                  <View style={styles.divider} />
                  <View style={[styles.rowBetween, { gap: 8 }]}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <Text style={styles.protoTag}>{protocolBadgeText(activeProfile.config)}</Text>
                      {livePings[activeProfile.id] > 0 && (
                        <Text
                          style={[
                            styles.protoTag,
                            {
                              color: livePings[activeProfile.id] < 180 ? COLORS.green : COLORS.amber,
                            },
                          ]}
                        >
                          ⚡ {livePings[activeProfile.id]} ms
                        </Text>
                      )}
                    </View>
                    <Text style={[styles.chipText, { flex: 1, textAlign: 'right' }]} numberOfLines={1}>
                      {parseEndpoint(activeProfile.config)}
                    </Text>
                  </View>
                </>
              )}
            </View>

            {/* Private DNS Hostname Conflict Warning (custom Private DNS bypasses on-device MovieBox custom ad rules) */}
            {privateDnsInfo.mode === 'hostname' && (
              <TouchableOpacity
                style={[
                  styles.alertBanner,
                  {
                    backgroundColor: 'rgba(251,191,36,0.12)',
                    borderColor: COLORS.amber,
                  },
                ]}
                onPress={promptDisableCustomPrivateDns}
                activeOpacity={0.85}
              >
                <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                  <Text style={[styles.alertTitle, { color: COLORS.amber }]} numberOfLines={1}>
                    ⚠️ Set Android Private DNS to &quot;Automatic&quot;
                  </Text>
                  <Text style={styles.alertSub} numberOfLines={2}>
                    Private DNS ({privateDnsInfo.hostname || 'Custom'}) skips MovieBox ad filters (ads.aoneroom &amp; Hisavana). Tap to fix!
                  </Text>
                </View>
                <Text style={{ color: COLORS.amber, fontWeight: '800', fontSize: 12, flexShrink: 0 }}>
                  Fix ›
                </Text>
              </TouchableOpacity>
            )}

            {/* 1-Tap MovieBox Zero-Ad Shield & In-App AdBlocker Card */}
            <View
              style={[
                styles.card,
                {
                  marginBottom: 10,
                  paddingVertical: 11,
                  paddingHorizontal: isCompact ? 12 : 14,
                  borderColor:
                    (connected && adShieldActive) || dnsMode === 'adblock'
                      ? 'rgba(0,210,180,0.48)'
                      : COLORS.border,
                },
              ]}
            >
              <View style={styles.rowBetween}>
                <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                  <Text style={styles.serverName} numberOfLines={1}>
                    🎬 MovieBox Zero-Ad Shield v2
                  </Text>
                  <Text style={styles.serverMeta} numberOfLines={2}>
                    {connected && adShieldActive
                      ? `LIVE • ${blockedAdsCount} Ads Blocked • ${dnsQueriesCount} DNS Filtered${lastBlockedHost ? ` (${lastBlockedHost})` : ''}`
                      : connected && !adShieldActive
                        ? '⚠️ Standard VPN active — tap "Switch to AdFree" below to block MovieBox video & MiniGame ads!'
                        : 'Blocks MovieBox video pre-roll ads, MiniGame, Hisavana, Eagllwin & Alibaba HTTPDNS'}
                  </Text>
                </View>
                <Switch
                  disabled={busy}
                  value={dnsMode === 'adblock'}
                  onValueChange={(v) => toggleAdBlocker(v)}
                  trackColor={{ false: '#273248', true: COLORS.accent }}
                  thumbColor="#fff"
                />
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginTop: 9,
                  paddingTop: 9,
                  borderTopWidth: 1,
                  borderTopColor: COLORS.border,
                  gap: 8,
                }}
              >
                {Platform.OS === 'android' && (
                  <TouchableOpacity
                    onPress={promptCleanMovieBoxCache}
                    style={[
                      styles.changeBtn,
                      {
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        minHeight: 34,
                        justifyContent: 'center',
                      },
                    ]}
                    activeOpacity={0.82}
                  >
                    <Text style={styles.changeBtnText} numberOfLines={1}>
                      🧹 Clear Ad Cache
                    </Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  disabled={busy || (connected && adShieldActive)}
                  onPress={activateMovieBoxZeroAdMode}
                  style={[
                    styles.btnPrimarySm,
                    {
                      flex: 1,
                      alignItems: 'center',
                      justifyContent: 'center',
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      minHeight: 34,
                      backgroundColor:
                        connected && adShieldActive
                          ? 'rgba(52,211,153,0.18)'
                          : connected && !adShieldActive
                            ? COLORS.amber
                            : COLORS.accent,
                      borderWidth: connected && adShieldActive ? 1 : 0,
                      borderColor: COLORS.green,
                    },
                  ]}
                  activeOpacity={0.85}
                >
                  <Text
                    style={[
                      styles.btnPrimaryTextSm,
                      connected && adShieldActive && { color: COLORS.green },
                    ]}
                    numberOfLines={1}
                  >
                    {connected && adShieldActive
                      ? `✓ AdFree ON (${blockedAdsCount} Blocked)`
                      : connected && !adShieldActive
                        ? '⚡ Switch to 🎬 AdFree'
                        : '🎬 Start AdFree'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* 1-Tap Anti-VPN Detection Stealth Bypass Card (Banking & Strict Apps) */}
            <TouchableOpacity
              style={[
                styles.card,
                styles.rowBetween,
                {
                  marginBottom: 10,
                  paddingVertical: 11,
                  paddingHorizontal: isCompact ? 12 : 14,
                  borderColor: excludedApps.length > 0 ? 'rgba(0,210,180,0.38)' : COLORS.border,
                },
              ]}
              onPress={openSplitTunnel}
              activeOpacity={0.82}
            >
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName} numberOfLines={1}>
                  🕵️ Hide VPN in Banking &amp; Strict Apps
                </Text>
                <Text style={styles.serverMeta} numberOfLines={2}>
                  {excludedApps.length > 0
                    ? `${excludedApps.length} banking/strict app(s) bypassed • MovieBox stays inside Zero-Ad Shield`
                    : 'Tap to hide VPN from JazzCash, EasyPaisa, SadaPay, HBL & banking apps'}
                </Text>
              </View>
              <Text style={styles.switchText}>
                {excludedApps.length > 0 ? `${excludedApps.length} Apps ›` : 'Manage ›'}
              </Text>
            </TouchableOpacity>

            {/* Live App Unblock & Latency Verification Strip */}
            <View style={[styles.card, { marginBottom: 10, paddingVertical: 11, paddingHorizontal: isCompact ? 11 : 14 }]}>
              <View style={[styles.rowBetween, { marginBottom: 9, gap: 8 }]}>
                <Text style={[styles.sectionEyebrow, { flex: 1 }]} numberOfLines={1}>
                  LIVE APP &amp; STREAMING HEALTH
                </Text>
                <TouchableOpacity
                  onPress={runLiveDiagnostics}
                  disabled={diagRunning}
                  activeOpacity={0.7}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={{ color: COLORS.accent, fontSize: 11.5, fontWeight: '700' }}>
                    {diagRunning ? 'Testing...' : 'Verify Now ↻'}
                  </Text>
                </TouchableOpacity>
              </View>

              <View style={styles.healthRow}>
                <View style={styles.healthItem}>
                  <Text style={styles.healthTitle} numberOfLines={1}>
                    YouTube &amp; Social
                  </Text>
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                    style={[
                      styles.healthVal,
                      {
                        color: diagRunning
                          ? COLORS.amber
                          : diag.checked
                            ? diag.youtubeOk ? COLORS.green : COLORS.red
                            : COLORS.muted,
                      },
                    ]}
                  >
                    {diagRunning
                      ? '...'
                      : diag.checked
                        ? diag.youtubeOk ? `✓ ${diag.youtubeMs}ms` : '✕ Blocked'
                        : connected ? 'Tap Verify' : 'YT • FB • IG'}
                  </Text>
                </View>

                <View style={styles.healthSep} />

                <View style={styles.healthItem}>
                  <Text style={styles.healthTitle} numberOfLines={1}>
                    Telegram
                  </Text>
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                    style={[
                      styles.healthVal,
                      {
                        color: diagRunning
                          ? COLORS.amber
                          : diag.checked
                            ? diag.telegramOk ? COLORS.green : COLORS.amber
                            : COLORS.muted,
                      },
                    ]}
                  >
                    {diagRunning
                      ? '...'
                      : diag.checked
                        ? diag.telegramOk ? `✓ ${diag.telegramMs}ms` : '✕ ISP Block'
                        : connected ? 'Tap Verify' : 'Calls & Media'}
                  </Text>
                </View>

                <View style={styles.healthSep} />

                <View style={styles.healthItem}>
                  <Text style={styles.healthTitle} numberOfLines={1}>
                    18+ &amp; All Sites
                  </Text>
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                    style={[
                      styles.healthVal,
                      {
                        color: diagRunning
                          ? COLORS.amber
                          : diag.checked
                            ? diag.webOk ? COLORS.green : COLORS.red
                            : COLORS.muted,
                      },
                    ]}
                  >
                    {diagRunning
                      ? '...'
                      : diag.checked
                        ? diag.webOk ? `✓ ${diag.webMs}ms` : '✕ Offline'
                        : connected ? 'Tap Verify' : 'Unfiltered'}
                  </Text>
                </View>
              </View>
            </View>

            {/* Live Throughput Meters */}
            <View style={styles.statsRow}>
              <View style={[styles.card, styles.statCard, isCompact && { padding: 11 }]}>
                <Text style={styles.statTitle} numberOfLines={1}>
                  ↓ DOWNLOAD
                </Text>
                <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                  {formatSpeed(rxSpeed)}
                </Text>
                <Text style={styles.statTotal} numberOfLines={1}>
                  Session: {formatBytes(totalRx)}
                </Text>
              </View>
              <View style={[styles.card, styles.statCard, isCompact && { padding: 11 }]}>
                <Text style={styles.statTitle} numberOfLines={1}>
                  ↑ UPLOAD
                </Text>
                <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                  {formatSpeed(txSpeed)}
                </Text>
                <Text style={styles.statTotal} numberOfLines={1}>
                  Session: {formatBytes(totalTx)}
                </Text>
              </View>
            </View>
          </View>
        </ScrollView>
      )}

      {/* TAB 2: SERVERS (Responsive 2-Row Toolbar — Zero Clipping on 320dp–430dp Phones) */}
      {tab === 'servers' && (
        <View style={[styles.contentFixed, { paddingHorizontal: isCompact ? 12 : 16 }]}>
          <View style={[styles.responsiveShell, { flex: 1 }]}>
            <View style={[styles.rowBetween, { marginBottom: 9, gap: 8 }]}>
              <Text style={[styles.pageTitle, { flex: 1, minWidth: 0 }]} numberOfLines={1}>
                Locations ({filteredProfiles.length})
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <TouchableOpacity
                  disabled={scanningPings || loadingFree}
                  style={styles.btnSecondarySm}
                  onPress={() => scanServerPings(profiles, false)}
                  activeOpacity={0.8}
                >
                  <Text style={{ color: COLORS.green, fontWeight: '800', fontSize: 11.5 }}>
                    {scanningPings ? 'Pinging...' : '⚡ Ping'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  disabled={loadingFree}
                  style={styles.btnSecondarySm}
                  onPress={() => refreshAllServersAndConnect(false)}
                  activeOpacity={0.8}
                >
                  <Text style={{ color: COLORS.accent, fontWeight: '700', fontSize: 11.5 }}>
                    {loadingFree ? 'Loading...' : '↻ Refresh'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 9, alignItems: 'center' }}>
              <TextInput
                style={[styles.input, { flex: 1, minWidth: 0, marginTop: 0, minHeight: 40, paddingVertical: 8 }]}
                placeholder="Search US, Germany, Europe, Asia..."
                placeholderTextColor={COLORS.muted}
                value={serverSearch}
                onChangeText={setServerSearch}
              />
              <TouchableOpacity
                style={[styles.btnSecondarySm, { minHeight: 40, justifyContent: 'center' }]}
                onPress={openQrScanner}
                activeOpacity={0.8}
              >
                <Text style={{ color: COLORS.text, fontWeight: '700', fontSize: 11.5 }}>📷 QR</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btnPrimarySm, { minHeight: 40, justifyContent: 'center' }]}
                onPress={() => openEditor()}
                activeOpacity={0.8}
              >
                <Text style={styles.btnPrimaryTextSm}>+ Add</Text>
              </TouchableOpacity>
            </View>

            <View style={{ marginBottom: 10 }}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 7, paddingRight: 6 }}
              >
                {[
                  { id: 'all', label: 'All' },
                  { id: 'fastest', label: '⚡ Fastest' },
                  { id: 'americas', label: '🇺🇸 US & CA' },
                  { id: 'europe', label: '🇪🇺 Europe / DE' },
                  { id: 'asia', label: '🌏 Asia' },
                  { id: 'warp', label: '🚀 WARP+ & VPS' },
                ].map((f) => {
                  const active = serverFilter === f.id;
                  return (
                    <TouchableOpacity
                      key={f.id}
                      onPress={() => {
                        setServerFilter(f.id);
                        if (f.id === 'fastest' && Object.keys(livePings).length === 0) {
                          scanServerPings(profiles, false);
                        }
                      }}
                      style={[styles.filterChipScroll, active && styles.filterChipActive]}
                    >
                      <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                        {f.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
                <TouchableOpacity
                  disabled={loadingFree}
                  onPress={() => refreshWarpIdentity(false)}
                  style={[styles.filterChipScroll, { borderColor: 'rgba(0,210,180,0.4)' }]}
                >
                  <Text style={[styles.filterChipText, { color: COLORS.accent }]}>
                    + New WARP+
                  </Text>
                </TouchableOpacity>
              </ScrollView>
            </View>

            <FlatList
              data={filteredProfiles}
              keyExtractor={(item) => item.id}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: 16 }}
              ListEmptyComponent={
                <View style={{ alignItems: 'center', marginTop: 40, paddingHorizontal: 16 }}>
                  <Text style={styles.serverName}>No Matching Servers</Text>
                  <Text style={[styles.serverMeta, { textAlign: 'center', marginTop: 6 }]}>
                    Tap &quot;↻ Refresh&quot; or switch filter to &quot;All&quot; to see US, Europe / Germany Hub, Canada &amp; Asia servers.
                  </Text>
                </View>
              }
              renderItem={({ item }) => {
                const isSelected = activeProfile?.id === item.id;
                const isLive = isSelected && connected;
                const itemPing = livePings[item.id];
                return (
                  <TouchableOpacity
                    disabled={busy}
                    style={[
                      styles.card,
                      { marginBottom: 9, padding: isCompact ? 11 : 13 },
                      isSelected && { borderColor: COLORS.accent },
                    ]}
                    onPress={async () => {
                      await persistProfiles(profiles, item.id);
                      setTab('connect');
                      await connectWithEngine(item, 'smart');
                    }}
                    activeOpacity={0.82}
                  >
                    <View style={[styles.rowBetween, { alignItems: 'flex-start', gap: 8 }]}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.serverName} numberOfLines={1}>
                          {countryFlag(item.countryCode)} {item.name}
                        </Text>
                        <Text style={styles.serverMeta} numberOfLines={1}>
                          {item.region}
                        </Text>
                      </View>

                      <View style={{ alignItems: 'flex-end', gap: 6, flexShrink: 0 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                          {typeof itemPing === 'number' && itemPing > 0 && (
                            <Text
                              style={[
                                styles.protoTag,
                                {
                                  color:
                                    itemPing < 175
                                      ? COLORS.green
                                      : itemPing < 310
                                        ? COLORS.amber
                                        : COLORS.red,
                                },
                              ]}
                            >
                              ⚡ {itemPing} ms
                            </Text>
                          )}
                          {itemPing === -1 && (
                            <Text style={[styles.protoTag, { color: COLORS.red }]}>Offline</Text>
                          )}
                          <Text style={[styles.protoTag, isLive && { backgroundColor: COLORS.accent, color: '#05221D' }]}>
                            {isLive ? '● LIVE' : protocolBadgeText(item.config)}
                          </Text>
                        </View>
                        {!isLive && (
                          <View style={{ flexDirection: 'row', gap: 12 }}>
                            <TouchableOpacity
                              onPress={() => openEditor(item)}
                              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                            >
                              <Text style={{ color: COLORS.muted, fontSize: 11.5, fontWeight: '600' }}>Edit</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              onPress={() => deleteServer(item)}
                              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                            >
                              <Text style={{ color: COLORS.red, fontSize: 11.5, fontWeight: '600' }}>Delete</Text>
                            </TouchableOpacity>
                          </View>
                        )}
                      </View>
                    </View>
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        </View>
      )}

      {/* TAB 3: SETTINGS & DIAGNOSTICS */}
      {tab === 'settings' && (
        <ScrollView
          contentContainerStyle={[styles.content, { paddingHorizontal: isCompact ? 12 : 16 }]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.responsiveShell}>
            <Text style={[styles.pageTitle, { marginBottom: 12 }]}>Settings &amp; Protection</Text>

            <Text style={[styles.sectionEyebrow, { marginBottom: 8 }]}>TUNNEL &amp; UNBLOCK ENGINE</Text>

            <View style={[styles.card, styles.rowBetween, { marginBottom: 10 }]}>
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>
                  MovieBox &amp; App AdBlocker ({dnsMode === 'adblock' ? 'ON' : 'OFF'})
                </Text>
                <Text style={styles.serverMeta}>
                  {dnsMode === 'adblock'
                    ? 'Strict AdGuard DNS (94.140.14.14) — blocks MovieBox, AdMob, AppLovin, Unity & popup ads on TCP-443 & WARP+'
                    : 'Cloudflare 1.1.1.1 Fast DNS — tap switch to enable MovieBox & website ad blocking'}
                </Text>
              </View>
              <Switch
                disabled={busy}
                value={dnsMode === 'adblock'}
                onValueChange={(v) => toggleAdBlocker(v)}
                trackColor={{ false: '#273248', true: COLORS.accent }}
                thumbColor="#fff"
              />
            </View>

            <TouchableOpacity
              style={[styles.card, styles.rowBetween, { marginBottom: 10 }]}
              onPress={openSplitTunnel}
              activeOpacity={0.8}
            >
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>Hide VPN from MovieBox &amp; Apps (Anti-Detection)</Text>
                <Text style={styles.serverMeta}>
                  {excludedApps.length === 0
                    ? 'Select MovieBox, Banking or other apps so they never detect VPN'
                    : `${excludedApps.length} app(s) stealth-bypassed (zero VPN detection in selected apps)`}
                </Text>
              </View>
              <Text style={styles.switchText}>Manage ›</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.card,
                styles.rowBetween,
                {
                  marginBottom: 10,
                  borderColor: connected && adShieldActive ? 'rgba(52,211,153,0.45)' : COLORS.border,
                },
              ]}
              onPress={async () => {
                setTab('connect');
                await activateMovieBoxZeroAdMode();
              }}
              activeOpacity={0.8}
            >
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>MovieBox Zero-Ad Shield (🎬 AdFree Mode)</Text>
                <Text style={styles.serverMeta}>
                  {connected && adShieldActive
                    ? `Active ✓ (${blockedAdsCount} ads blocked) — blocks ads.aoneroom.com, Hisavana & Eagllwin with 0% foreign IP detection`
                    : '1-Tap local packet sinkhole for MovieBox own ad servers at full Wi-Fi/4G speed'}
                </Text>
              </View>
              <Text
                style={{
                  color: connected && adShieldActive ? COLORS.green : COLORS.accent,
                  fontWeight: '700',
                  fontSize: 12,
                  flexShrink: 0,
                }}
              >
                {connected && adShieldActive ? 'Active ✓' : 'Start ›'}
              </Text>
            </TouchableOpacity>

            <View style={[styles.card, styles.rowBetween, { marginBottom: 10 }]}>
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>Slow Net &amp; Weak Signal Stabilizer</Text>
                <Text style={styles.serverMeta}>
                  MTU 1360 anti-fragmentation + Persist-TUN + TCP_NODELAY keeps VPN stable on slow SIM &amp; Wi-Fi
                </Text>
              </View>
              <Switch
                value={slowNetMode}
                onValueChange={async (v) => {
                  setSlowNetMode(v);
                  await AsyncStorage.setItem(SLOW_NET_MODE_KEY, String(v));
                }}
                trackColor={{ false: '#273248', true: COLORS.accent }}
                thumbColor="#fff"
              />
            </View>

            <View style={[styles.card, styles.rowBetween, { marginBottom: 16 }]}>
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>Auto-Reconnect Watchdog</Text>
                <Text style={styles.serverMeta}>
                  Automatically heals tunnel on Wi-Fi / 4G SIM handoffs
                </Text>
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

            <Text style={[styles.sectionEyebrow, { marginBottom: 8 }]}>BACKGROUND ANTI-KILL LOCK</Text>

            <TouchableOpacity
              style={[
                styles.card,
                styles.rowBetween,
                { marginBottom: 10 },
                batteryOptimized && { borderColor: COLORS.amber },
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
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>Battery Unrestricted Mode</Text>
                <Text style={styles.serverMeta}>
                  {batteryOptimized
                    ? 'Recommended: Tap to allow unrestricted background battery for MyVPN'
                    : 'Active ✓ Android will never put MyVPN to sleep during YouTube'}
                </Text>
              </View>
              <Text style={{ color: batteryOptimized ? COLORS.amber : COLORS.green, fontWeight: '700', fontSize: 12 }}>
                {batteryOptimized ? 'Allow ›' : 'Active ✓'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.card, styles.rowBetween, { marginBottom: 16 }]}
              onPress={() => VpnModule?.openVpnSettings && VpnModule.openVpnSettings()}
              activeOpacity={0.8}
            >
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>Android Always-On VPN Lock</Text>
                <Text style={styles.serverMeta}>
                  Open system VPN settings &amp; enable &quot;Always-on VPN&quot; on Infinix/Xiaomi/Vivo
                </Text>
              </View>
              <Text style={styles.switchText}>Open ›</Text>
            </TouchableOpacity>

            <Text style={[styles.sectionEyebrow, { marginBottom: 8 }]}>REPAIR &amp; UPDATES</Text>

            <TouchableOpacity
              style={[styles.card, styles.rowBetween, { marginBottom: 10 }]}
              disabled={loadingFree}
              onPress={() => refreshAllServersAndConnect(true)}
              activeOpacity={0.8}
            >
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>Repair &amp; Auto-Tune Connection</Text>
                <Text style={styles.serverMeta}>
                  Loads fresh US, Europe/Germany Hub &amp; Asia servers and verifies YouTube fast
                </Text>
              </View>
              <Text style={styles.switchText}>{loadingFree ? '...' : 'Repair ›'}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.card, styles.rowBetween, { marginBottom: 10 }]}
              onPress={() => checkForUpdates(true)}
              activeOpacity={0.8}
            >
              <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                <Text style={styles.serverName}>App Version (v{APP_VERSION})</Text>
                <Text style={styles.serverMeta}>Tap to check GitHub Releases for new APK updates</Text>
              </View>
              <Text style={styles.switchText}>Check ↻</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      )}

      {/* Commercial 3-Tab Bottom Bar */}
      <View style={styles.bottomNavOuter}>
        <View style={styles.bottomNav}>
          {[
            { id: 'connect', label: '🛡 Connect' },
            { id: 'servers', label: '🌐 Locations' },
            { id: 'settings', label: '⚙️ Settings' },
          ].map((nav) => {
            const active = tab === nav.id;
            return (
              <TouchableOpacity
                key={nav.id}
                style={styles.navItem}
                onPress={() => setTab(nav.id)}
                activeOpacity={0.8}
              >
                <Text
                  style={[styles.navText, active && styles.navTextActive]}
                  numberOfLines={1}
                >
                  {nav.label}
                </Text>
                {active && <View style={styles.navIndicator} />}
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Server Editor Modal (Keyboard-Aware for Small Phones) */}
      <Modal visible={editorVisible} transparent animationType="slide">
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalBackdrop}
        >
          <View style={[styles.modal, { width: '100%', maxWidth: 480, alignSelf: 'center', maxHeight: '88%' }]}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <Text style={styles.pageTitle}>{editId ? 'Edit Server' : 'Add Custom Server'}</Text>
              <TextInput
                style={styles.input}
                placeholder="Server Name (e.g. My Stealth VPS)"
                placeholderTextColor={COLORS.muted}
                value={editName}
                onChangeText={setEditName}
              />
              <TextInput
                style={styles.input}
                placeholder="Region / Tag (e.g. DE • TCP 443)"
                placeholderTextColor={COLORS.muted}
                value={editRegion}
                onChangeText={setEditRegion}
              />
              <TextInput
                style={[styles.input, { height: isCompact ? 115 : 140, textAlignVertical: 'top', fontFamily: 'monospace' }]}
                placeholder="Paste WireGuard (.conf), # wg-tls: Stealth, or OpenVPN (.ovpn)"
                placeholderTextColor={COLORS.muted}
                multiline
                value={editConfig}
                onChangeText={setEditConfig}
              />
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                <TouchableOpacity
                  style={[styles.btnSecondarySm, { flex: 1, paddingVertical: 11 }]}
                  onPress={() => setEditorVisible(false)}
                >
                  <Text style={{ color: COLORS.muted, fontWeight: '600', textAlign: 'center' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.btnPrimarySm, { flex: 2, paddingVertical: 11 }]}
                  onPress={saveServer}
                >
                  <Text style={[styles.btnPrimaryTextSm, { textAlign: 'center', fontSize: 13 }]}>Save Server</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Anti-VPN Detection & Per-App Stealth Bypass Modal */}
      <Modal visible={splitVisible} transparent animationType="slide" onRequestClose={closeSplitTunnelAndApply}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalBackdrop}
        >
          <View style={[styles.modal, { width: '100%', maxWidth: 480, alignSelf: 'center', maxHeight: '88%' }]}>
            <View style={[styles.rowBetween, { marginBottom: 8 }]}>
              <Text style={styles.pageTitle}>Hide VPN from Apps</Text>
              <TouchableOpacity
                onPress={closeSplitTunnelAndApply}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={{ color: COLORS.accent, fontWeight: '800', fontSize: 14 }}>Apply &amp; Done</Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.serverMeta, { marginBottom: 10, lineHeight: 17 }]}>
              JazzCash, EasyPaisa, SadaPay aur Banking apps ko ON rakhein taake un me VPN detect na ho. MovieBox ko OFF rakhein taake MyVPN MovieBox ke ads 100% block kar sake!
            </Text>

            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
              <TouchableOpacity
                style={[styles.btnPrimarySm, { flex: 1, paddingVertical: 9 }]}
                onPress={autoSelectStealthApps}
                activeOpacity={0.85}
              >
                <Text style={[styles.btnPrimaryTextSm, { textAlign: 'center' }]} numberOfLines={1}>
                  ✨ Auto-Select Banking Apps
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.btnSecondarySm,
                  {
                    paddingVertical: 9,
                    borderColor: connected && adShieldActive ? COLORS.green : COLORS.accent,
                  },
                ]}
                onPress={() => {
                  setSplitVisible(false);
                  setTab('connect');
                  activateMovieBoxZeroAdMode();
                }}
                activeOpacity={0.85}
              >
                <Text
                  style={{
                    color: connected && adShieldActive ? COLORS.green : COLORS.accent,
                    fontWeight: '700',
                    fontSize: 11.5,
                  }}
                  numberOfLines={1}
                >
                  {connected && adShieldActive ? '✓ 🎬 AdFree Live' : '🎬 MovieBox AdFree'}
                </Text>
              </TouchableOpacity>
            </View>

            {excludedApps.length > 0 && (
              <TouchableOpacity
                style={[styles.btnSecondarySm, { marginBottom: 10, paddingVertical: 8 }]}
                onPress={resetExcludedApps}
              >
                <Text style={{ color: COLORS.muted, fontWeight: '700', fontSize: 11.5, textAlign: 'center' }}>
                  Reset All ({excludedApps.length} hidden from VPN)
                </Text>
              </TouchableOpacity>
            )}
            <TextInput
              style={[styles.input, { marginTop: 0, marginBottom: 10 }]}
              placeholder="Search Banking, JazzCash, EasyPaisa, or any app..."
              placeholderTextColor={COLORS.muted}
              value={appSearch}
              onChangeText={setAppSearch}
            />
            {loadingApps ? (
              <ActivityIndicator size="large" color={COLORS.accent} style={{ marginVertical: 24 }} />
            ) : (
              <FlatList
                data={installedApps.filter(
                  (a) =>
                    a.label.toLowerCase().includes(appSearch.toLowerCase()) ||
                    a.packageName.toLowerCase().includes(appSearch.toLowerCase())
                )}
                keyExtractor={(item) => item.packageName}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item }) => {
                  const bypassed = excludedApps.includes(item.packageName);
                  const isMbox = item.category === 'moviebox' || isMovieBoxPkg(item.packageName) || isMovieBoxPkg(item.label);
                  const badge = isMbox
                    ? 'Keep OFF for AdBlock'
                    : item.category === 'banking'
                      ? 'Strict / Bank'
                      : null;
                  return (
                    <View
                      style={[
                        styles.rowBetween,
                        { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: COLORS.border },
                      ]}
                    >
                      <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={{ color: COLORS.text, fontSize: 13.5, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>
                            {item.label}
                          </Text>
                          {badge && (
                            <Text
                              style={[
                                styles.protoTag,
                                {
                                  fontSize: 9.5,
                                  paddingVertical: 2,
                                  color: isMbox ? COLORS.amber : COLORS.accent,
                                },
                              ]}
                            >
                              {badge}
                            </Text>
                          )}
                        </View>
                        <Text style={{ color: isMbox && bypassed ? COLORS.red : COLORS.muted, fontSize: 11 }} numberOfLines={1}>
                          {isMbox && bypassed
                            ? '⚠️ AdBlock Disabled while bypassed! Turn OFF • '
                            : bypassed
                              ? 'VPN Hidden (Stealth Direct) • '
                              : isMbox
                                ? 'Protected by MovieBox Zero-Ad Shield • '
                                : ''}
                          {item.packageName}
                        </Text>
                      </View>
                      <Switch
                        value={bypassed}
                        onValueChange={() => toggleExcludedApp(item.packageName, item.label)}
                        trackColor={{ false: '#273248', true: isMbox ? COLORS.red : COLORS.accent }}
                        thumbColor="#fff"
                      />
                    </View>
                  );
                }}
              />
            )}
          </View>
        </KeyboardAvoidingView>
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
          <View style={[styles.modal, { width: '100%', maxWidth: 440, alignSelf: 'center', alignItems: 'center' }]}>
            <Text style={[styles.pageTitle, { marginBottom: 6 }]}>
              Update Available ({updateInfo?.tag})
            </Text>
            <Text style={[styles.serverMeta, { textAlign: 'center', marginBottom: 14 }]}>
              You are on v{APP_VERSION}. Tap Update Now to download and install the latest optimization.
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
                style={[styles.btnSecondarySm, { flex: 1, paddingVertical: 11 }]}
                onPress={() => setUpdateInfo(null)}
              >
                <Text style={{ color: COLORS.muted, fontWeight: '600', textAlign: 'center' }}>Later</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={updating}
                style={[styles.btnPrimarySm, { flex: 2, paddingVertical: 11 }]}
                onPress={handleInstallUpdate}
              >
                <Text style={[styles.btnPrimaryTextSm, { textAlign: 'center', fontSize: 13 }]}>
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
  headerOuter: {
    width: '100%',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(34,47,72,0.55)',
  },
  header: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 10,
    gap: 10,
  },
  responsiveShell: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
  },
  brand: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  logo: { width: 30, height: 30, borderRadius: 7, flexShrink: 0 },
  brandText: { color: COLORS.text, fontSize: 17, fontWeight: '800', letterSpacing: 0.2 },
  versionSub: { color: COLORS.muted, fontSize: 10.5, fontFamily: 'monospace' },
  statusBadge: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4.5,
    borderRadius: 8,
    borderWidth: 1,
    backgroundColor: COLORS.surface,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  statusBadgeText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  content: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 22 },
  contentFixed: { flex: 1, paddingHorizontal: 16, paddingTop: 11 },
  alertBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 10,
    marginBottom: 10,
  },
  alertTitle: { fontSize: 12.5, fontWeight: '700' },
  alertSub: { color: COLORS.muted, fontSize: 11, marginTop: 1 },
  modeWrap: { marginBottom: 4 },
  modeTrack: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 3,
    gap: 4,
  },
  modeBtn: {
    flex: 1,
    minHeight: 38,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeBtnActive: {
    backgroundColor: COLORS.accent,
  },
  modeBtnText: {
    color: COLORS.muted,
    fontSize: 11.5,
    fontWeight: '700',
  },
  modeBtnTextActive: {
    color: '#05221D',
    fontWeight: '800',
  },
  modeHint: {
    color: COLORS.muted,
    fontSize: 11,
    textAlign: 'center',
    marginTop: 5,
  },
  powerWrap: { alignItems: 'center', paddingVertical: 14 },
  powerRing: {
    width: 172,
    height: 172,
    borderRadius: 86,
    backgroundColor: 'rgba(148,163,184,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  powerRingConnected: {
    backgroundColor: 'rgba(0,210,180,0.15)',
    borderColor: 'rgba(0,210,180,0.42)',
  },
  powerRingBusy: {
    backgroundColor: 'rgba(251,191,36,0.12)',
    borderColor: 'rgba(251,191,36,0.38)',
  },
  powerBtn: {
    width: 134,
    height: 134,
    borderRadius: 67,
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
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  powerCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 3.5,
  },
  powerStem: {
    position: 'absolute',
    top: 1,
    width: 10,
    height: 18,
    borderRadius: 4,
    borderLeftWidth: 3,
    borderRightWidth: 3,
  },
  powerLabel: { fontSize: 10.5, fontWeight: '800', color: COLORS.text, marginTop: 3, letterSpacing: 0.9 },
  timer: { fontSize: 25, fontWeight: '700', color: COLORS.muted, marginTop: 12, fontFamily: 'monospace' },
  substatus: { fontSize: 12, color: COLORS.muted, marginTop: 3, textAlign: 'center', paddingHorizontal: 14 },
  card: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    padding: 14,
  },
  sectionEyebrow: {
    color: COLORS.muted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.9,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  serverName: { color: COLORS.text, fontSize: 14.5, fontWeight: '700' },
  serverMeta: { color: COLORS.muted, fontSize: 11.5, marginTop: 2 },
  hopBtn: {
    minHeight: 38,
    justifyContent: 'center',
    backgroundColor: COLORS.surfaceAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
  },
  hopBtnText: { color: COLORS.text, fontSize: 11.5, fontWeight: '700' },
  changeBtn: {
    minHeight: 38,
    justifyContent: 'center',
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1,
    borderColor: 'rgba(0,210,180,0.35)',
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
  },
  changeBtnText: { color: COLORS.accent, fontSize: 11.5, fontWeight: '800' },
  protoTag: {
    backgroundColor: COLORS.surfaceAlt,
    color: COLORS.accent,
    fontSize: 10,
    fontWeight: '800',
    fontFamily: 'monospace',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    overflow: 'hidden',
  },
  switchText: { color: COLORS.accent, fontSize: 12, fontWeight: '700', flexShrink: 0 },
  divider: { height: 1, backgroundColor: COLORS.border, marginVertical: 10 },
  chipText: { color: COLORS.muted, fontSize: 11.5, fontFamily: 'monospace' },
  healthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.bg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 9,
    paddingHorizontal: 6,
  },
  healthItem: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: 3 },
  healthSep: { width: 1, height: 24, backgroundColor: COLORS.border },
  healthTitle: { color: COLORS.muted, fontSize: 10.5, fontWeight: '600' },
  healthVal: { fontSize: 11.5, fontWeight: '800', marginTop: 3, fontFamily: 'monospace' },
  statsRow: { flexDirection: 'row', gap: 10 },
  statCard: { flex: 1, minWidth: 0, padding: 13 },
  statTitle: { fontSize: 10.5, fontWeight: '800', color: COLORS.muted, letterSpacing: 0.6 },
  statValue: { fontSize: 16.5, fontWeight: '700', color: COLORS.text, marginTop: 6, fontFamily: 'monospace' },
  statTotal: { fontSize: 11.5, color: COLORS.muted, marginTop: 3 },
  pageTitle: { color: COLORS.text, fontSize: 18, fontWeight: '800' },
  btnPrimarySm: {
    minHeight: 38,
    justifyContent: 'center',
    backgroundColor: COLORS.accent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  btnPrimaryTextSm: { color: '#05221D', fontWeight: '800', fontSize: 11.5 },
  btnSecondarySm: {
    minHeight: 38,
    justifyContent: 'center',
    backgroundColor: COLORS.surfaceAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 9,
  },
  filterRow: { flexDirection: 'row', gap: 8 },
  filterChip: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
  },
  filterChipScroll: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
  },
  filterChipActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  filterChipText: { color: COLORS.muted, fontSize: 11.5, fontWeight: '700' },
  filterChipTextActive: { color: COLORS.accent },
  bottomNavOuter: {
    width: '100%',
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  bottomNav: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    flexDirection: 'row',
    height: 58,
  },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center', position: 'relative' },
  navText: { color: COLORS.muted, fontSize: 12.5, fontWeight: '700' },
  navTextActive: { color: COLORS.accent },
  navIndicator: {
    position: 'absolute',
    top: 0,
    width: 36,
    height: 2.5,
    borderRadius: 2,
    backgroundColor: COLORS.accent,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5,8,15,0.82)',
    justifyContent: 'center',
    padding: 16,
  },
  modal: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 16,
    padding: 16,
  },
  input: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    color: COLORS.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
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
