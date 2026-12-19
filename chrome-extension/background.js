/* global importScripts, chrome */
importScripts('bootstrap-relays.js');

const STORAGE_KEY = 'myvpn_ext_state_v1';
const BLOCKED_EXIT_COUNTRIES = new Set(['PK', 'CN', 'IR', 'RU', 'BY', 'KP']);
const PREFERRED_COUNTRIES = new Set([
  'US',
  'DE',
  'NL',
  'GB',
  'SG',
  'JP',
  'HK',
  'FI',
  'FR',
  'CA',
  'CH',
  'SE',
  'RO'
]);

const DEFAULT_STATE = {
  connected: false,
  connecting: false,
  connectedSince: null,
  mode: 'smart', // 'smart' | 'stealth' | 'custom'
  selectedId: 'ext-hk-123-58-219-171-10808',
  activeRelay: null,
  verifiedIp: null,
  verifiedCountry: null,
  lastError: null,
  webrtcShield: true,
  adblockEnabled: true,
  slowNetStabilizer: true,
  bypassList: ['localhost', '127.0.0.1', '*.local'],
  customProxy: {
    enabled: false,
    scheme: 'socks5',
    host: '',
    port: 1080,
    username: '',
    password: ''
  },
  relays: globalThis.MYVPN_BOOTSTRAP_RELAYS || [],
  lastRefreshedAt: 0
};

let cachedAuth = { username: '', password: '' };

async function getState() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const s = stored[STORAGE_KEY] || {};
  const relays =
    Array.isArray(s.relays) && s.relays.length > 0
      ? s.relays
      : globalThis.MYVPN_BOOTSTRAP_RELAYS || [];
  const merged = {
    ...DEFAULT_STATE,
    ...s,
    customProxy: { ...DEFAULT_STATE.customProxy, ...(s.customProxy || {}) },
    relays
  };
  cachedAuth = {
    username: merged.customProxy.username || '',
    password: merged.customProxy.password || ''
  };
  return merged;
}

async function saveState(patch) {
  const curr = await getState();
  const next = {
    ...curr,
    ...patch,
    customProxy: patch.customProxy
      ? { ...curr.customProxy, ...patch.customProxy }
      : curr.customProxy
  };
  cachedAuth = {
    username: next.customProxy.username || '',
    password: next.customProxy.password || ''
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  await updateBadge(next);
  return next;
}

async function updateBadge(state) {
  try {
    if (state.connecting) {
      await chrome.action.setBadgeText({ text: '...' });
      await chrome.action.setBadgeBackgroundColor({ color: '#F59E0B' });
      return;
    }
    if (state.connected) {
      const cc =
        (state.verifiedCountry ||
          state.activeRelay?.countryCode ||
          'ON').slice(0, 3).toUpperCase();
      await chrome.action.setBadgeText({ text: cc });
      await chrome.action.setBadgeBackgroundColor({ color: '#00D2B4' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // ignore badge errors
  }
}

function relayToPacDirective(relay) {
  const scheme = String(relay.scheme || 'http').toLowerCase();
  const host = String(relay.host || '').trim();
  const port = Number(relay.port) || 8080;
  if (!host) return 'DIRECT';
  if (scheme === 'socks5') return `SOCKS5 ${host}:${port}`;
  if (scheme === 'socks4') return `SOCKS ${host}:${port}`;
  if (scheme === 'https') return `HTTPS ${host}:${port}`;
  return `PROXY ${host}:${port}`;
}

function buildPacScript(chainRelays, bypassList) {
  const directives = chainRelays
    .map(relayToPacDirective)
    .filter((d) => d !== 'DIRECT');
  const proxyChain = directives.length > 0 ? directives.join('; ') : 'DIRECT';
  const cleanBypass = (Array.isArray(bypassList) ? bypassList : [])
    .map((d) => String(d || '').trim().toLowerCase())
    .filter(Boolean);

  return `
function FindProxyForURL(url, host) {
  var h = (host || "").toLowerCase();
  if (
    isPlainHostName(h) ||
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "::1" ||
    shExpMatch(h, "*.local") ||
    shExpMatch(h, "10.*") ||
    shExpMatch(h, "192.168.*") ||
    shExpMatch(h, "172.16.*") ||
    shExpMatch(h, "172.17.*") ||
    shExpMatch(h, "172.18.*") ||
    shExpMatch(h, "172.19.*") ||
    shExpMatch(h, "172.2*.*") ||
    shExpMatch(h, "172.30.*") ||
    shExpMatch(h, "172.31.*") ||
    shExpMatch(h, "*proxyscrape.com") ||
    shExpMatch(h, "*geonode.com")
  ) {
    return "DIRECT";
  }
  var bypass = ${JSON.stringify(cleanBypass)};
  for (var i = 0; i < bypass.length; i++) {
    var pat = bypass[i];
    if (h === pat || shExpMatch(h, pat) || shExpMatch(h, "*." + pat)) {
      return "DIRECT";
    }
  }
  return ${JSON.stringify(proxyChain)};
}
`.trim();
}

async function setAdblockShield(enabled) {
  try {
    if (!chrome.declarativeNetRequest?.updateEnabledRulesets) return;
    await chrome.declarativeNetRequest.updateEnabledRulesets(
      enabled
        ? { enableRulesetIds: ['adblock_rules'] }
        : { disableRulesetIds: ['adblock_rules'] }
    );
  } catch {
    // ignore if ruleset unsupported
  }
}

async function setWebRtcShield(enabled) {
  try {
    if (!chrome.privacy?.network?.webRTCIPHandlingPolicy) return;
    if (enabled) {
      await chrome.privacy.network.webRTCIPHandlingPolicy.set({
        value: 'disable_non_proxied_udp',
        scope: 'regular'
      });
    } else {
      await chrome.privacy.network.webRTCIPHandlingPolicy.clear({
        scope: 'regular'
      });
    }
  } catch {
    // ignore if browser manages WebRTC externally
  }
}

async function applyChromeProxy(chainRelays, state) {
  const pacData = buildPacScript(chainRelays, state.bypassList);
  await chrome.proxy.settings.set({
    value: {
      mode: 'pac_script',
      pacScript: {
        data: pacData,
        mandatory: false
      }
    },
    scope: 'regular'
  });
  await setWebRtcShield(Boolean(state.webrtcShield));
}

async function clearChromeProxy() {
  try {
    await chrome.proxy.settings.clear({ scope: 'regular' });
  } catch {
    // ignore
  }
  await setWebRtcShield(false);
}

async function probeTunnelInsideChrome(timeoutMs) {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Race Cloudflare trace (returns IP & country) and YouTube HTTP 204 check in parallel
    const [traceRes, ytRes] = await Promise.allSettled([
      fetch(`https://1.1.1.1/cdn-cgi/trace?_t=${Date.now()}`, {
        cache: 'no-store',
        signal: controller.signal
      }),
      fetch(`https://www.youtube.com/generate_204?_t=${Date.now()}`, {
        mode: 'no-cors',
        cache: 'no-store',
        signal: controller.signal
      })
    ]);

    let ip = null;
    let loc = null;
    let traceOk = false;
    if (traceRes.status === 'fulfilled' && traceRes.value.ok) {
      const text = await traceRes.value.text();
      const ipMatch = text.match(/^ip=(.+)$/m);
      const locMatch = text.match(/^loc=([A-Z]{2})$/m);
      if (ipMatch?.[1]) ip = ipMatch[1].trim();
      if (locMatch?.[1]) loc = locMatch[1].trim();
      traceOk = Boolean(ip);
    }

    const ytOk = ytRes.status === 'fulfilled';
    const rttMs = Date.now() - start;

    return {
      ok: ytOk || traceOk,
      ytOk,
      ip,
      loc,
      rttMs
    };
  } catch {
    return { ok: false, ytOk: false, ip: null, loc: null, rttMs: Date.now() - start };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLiveRelaysFromSources() {
  const collected = [];
  const seen = new Set();

  const pushRelay = (r) => {
    if (!r || !r.host || !r.port) return;
    const cc = String(r.countryCode || 'UN').toUpperCase();
    if (BLOCKED_EXIT_COUNTRIES.has(cc)) return;
    const key = `${r.scheme}:${r.host}:${r.port}`;
    if (seen.has(key)) return;
    seen.add(key);
    collected.push(r);
  };

  // 1. Try MyVPN backend pre-verified relay endpoint first (if reachable)
  const mirrors = globalThis.MYVPN_API_MIRRORS || [];
  for (const base of mirrors) {
    try {
      const res = await fetch(`${base}/api/extension/relays`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(3800)
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && ct.includes('application/json')) {
        const data = await res.json();
        if (Array.isArray(data?.relays) && data.relays.length > 0) {
          for (const item of data.relays) pushRelay(item);
        }
      }
    } catch {
      // fall through to direct browser discovery
    }
  }

  // 2. Direct ProxyScrape v4 live multi-country feed (works standalone forever, zero API key)
  try {
    const psRes = await fetch(
      'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&proxy_format=protocolipport&format=json&timeout=3200',
      { cache: 'no-store', signal: AbortSignal.timeout(4800) }
    );
    if (psRes.ok) {
      const psJson = await psRes.json();
      const raw = Array.isArray(psJson?.proxies) ? psJson.proxies : [];
      const perCountry = {};
      for (const p of raw) {
        if (!p?.alive || !p?.ip || !p?.port) continue;
        const proto = String(p.protocol || '').toLowerCase();
        if (proto !== 'socks5' && proto !== 'http' && proto !== 'https') continue;
        const cc = String(p.ip_data?.countryCode || '').toUpperCase();
        if (!cc || BLOCKED_EXIT_COUNTRIES.has(cc)) continue;
        perCountry[cc] = (perCountry[cc] || 0) + 1;
        const cap = PREFERRED_COUNTRIES.has(cc) ? 5 : 2;
        if (perCountry[cc] > cap) continue;
        const country = p.ip_data?.country || cc;
        const city = p.ip_data?.city || p.ip_data?.regionName || country;
        const pingMs = Math.max(120, Math.min(2900, Math.round(Number(p.timeout) || 950)));
        pushRelay({
          id: `ps-${cc.toLowerCase()}-${p.ip.replace(/\./g, '-')}-${p.port}`,
          name: `${country} — ${city}`,
          country,
          countryCode: cc,
          city,
          host: p.ip,
          port: Number(p.port),
          scheme: proto,
          pingMs,
          region: `${cc} · ${proto === 'socks5' ? 'SOCKS5 Remote-DNS' : 'HTTPS CONNECT'}`
        });
      }
    }
  } catch {
    // continue to Geonode
  }

  // 3. Direct Geonode Elite/Anonymous SOCKS5 & HTTP feed
  try {
    const gnRes = await fetch(
      'https://proxylist.geonode.com/api/proxy-list?limit=40&page=1&sort_by=lastChecked&sort_type=desc&protocols=socks5%2Chttp',
      { cache: 'no-store', signal: AbortSignal.timeout(4800) }
    );
    if (gnRes.ok) {
      const gnJson = await gnRes.json();
      const rows = Array.isArray(gnJson?.data) ? gnJson.data : [];
      for (const row of rows) {
        const proto = String(row?.protocols?.[0] || '').toLowerCase();
        if (proto !== 'socks5' && proto !== 'http' && proto !== 'https') continue;
        const cc = String(row?.country || '').toUpperCase();
        if (!cc || BLOCKED_EXIT_COUNTRIES.has(cc) || !row?.ip || !row?.port) continue;
        const city = row.city || cc;
        pushRelay({
          id: `gn-${cc.toLowerCase()}-${row.ip.replace(/\./g, '-')}-${row.port}`,
          name: `${cc} — ${city}`,
          country: cc,
          countryCode: cc,
          city,
          host: row.ip,
          port: Number(row.port),
          scheme: proto,
          pingMs: Math.max(150, Math.min(2800, Math.round(Number(row.latency) || 850))),
          region: `${cc} · ${proto === 'socks5' ? 'SOCKS5 Remote-DNS' : 'HTTPS CONNECT'}`
        });
      }
    }
  } catch {
    // ignore
  }

  // Always preserve bootstrap verified servers in the catalog so 10+ countries stay available
  for (const boot of globalThis.MYVPN_BOOTSTRAP_RELAYS || []) {
    pushRelay(boot);
  }

  // Sort preferred low-ping SOCKS5 & HTTPS relays first
  collected.sort((a, b) => {
    const scoreA =
      (PREFERRED_COUNTRIES.has(a.countryCode) ? 500 : 0) +
      (a.scheme === 'socks5' ? 220 : 0) -
      (a.pingMs || 1200) * 0.25;
    const scoreB =
      (PREFERRED_COUNTRIES.has(b.countryCode) ? 500 : 0) +
      (b.scheme === 'socks5' ? 220 : 0) -
      (b.pingMs || 1200) * 0.25;
    return scoreB - scoreA;
  });

  return collected.slice(0, 42);
}

async function handleConnect(requestedRelayId) {
  let state = await getState();
  const targetId = requestedRelayId || state.selectedId;

  state = await saveState({
    connecting: true,
    selectedId: targetId,
    lastError: null
  });

  // Custom Personal Proxy Mode
  if (state.mode === 'custom' || state.customProxy?.enabled) {
    const cp = state.customProxy;
    if (!cp?.host || !cp?.port) {
      await clearChromeProxy();
      return saveState({
        connected: false,
        connecting: false,
        lastError: 'Enter Custom Proxy Host and Port in Settings first.'
      });
    }
    const customRelay = {
      id: 'custom-personal',
      name: `Personal Proxy (${cp.host}:${cp.port})`,
      country: 'Personal Server',
      countryCode: 'MY',
      city: cp.host,
      host: cp.host,
      port: Number(cp.port),
      scheme: cp.scheme || 'socks5',
      pingMs: 120,
      region: `${String(cp.scheme || 'socks5').toUpperCase()} · Personal Relay`
    };
    await applyChromeProxy([customRelay], state);
    const probe = await probeTunnelInsideChrome(state.slowNetStabilizer ? 6500 : 4000);
    if (!probe.ok) {
      await clearChromeProxy();
      return saveState({
        connected: false,
        connecting: false,
        lastError: `Custom proxy ${cp.host}:${cp.port} did not respond.`
      });
    }
    return saveState({
      connected: true,
      connecting: false,
      connectedSince: Date.now(),
      activeRelay: customRelay,
      verifiedIp: probe.ip,
      verifiedCountry: probe.loc || 'MY',
      lastError: null
    });
  }

  // Refresh relays first if catalog is older than 10 minutes
  let relays = state.relays || [];
  if (Date.now() - (state.lastRefreshedAt || 0) > 10 * 60 * 1000) {
    try {
      const fresh = await fetchLiveRelaysFromSources();
      if (fresh.length > 0) {
        relays = fresh;
        state = await saveState({ relays, lastRefreshedAt: Date.now() });
      }
    } catch {
      // keep existing catalog
    }
  }

  const chosen = relays.find((r) => r.id === targetId) || relays[0];
  if (!chosen) {
    await clearChromeProxy();
    return saveState({
      connected: false,
      connecting: false,
      lastError: 'No VPN relays available. Click Refresh Relays.'
    });
  }

  // Build ordered candidate queue: chosen relay -> same-country backups -> fastest SOCKS5/HTTPS backups
  const sameCountry = relays.filter(
    (r) => r.id !== chosen.id && r.countryCode === chosen.countryCode
  );
  const modePreferred =
    state.mode === 'stealth'
      ? relays.filter((r) => r.id !== chosen.id && r.scheme === 'socks5')
      : relays.filter((r) => r.id !== chosen.id);

  const queue = [];
  const qSeen = new Set();
  for (const item of [chosen, ...sameCountry, ...modePreferred]) {
    if (!item || qSeen.has(item.id)) continue;
    qSeen.add(item.id);
    queue.push(item);
  }

  const probeBudgetMs = state.slowNetStabilizer ? 4600 : 2900;
  const maxAttempts = Math.min(queue.length, 6);

  for (let i = 0; i < maxAttempts; i++) {
    const primary = queue[i];
    const backups = queue
      .filter((r) => r.id !== primary.id)
      .sort((a, b) =>
        (a.countryCode === primary.countryCode ? 0 : 1) -
        (b.countryCode === primary.countryCode ? 0 : 1)
      )
      .slice(0, 2);

    await applyChromeProxy([primary, ...backups], state);
    const probe = await probeTunnelInsideChrome(probeBudgetMs);

    if (probe.ok && probe.loc !== 'PK') {
      const updatedPrimary = {
        ...primary,
        pingMs: probe.rttMs || primary.pingMs
      };
      return saveState({
        connected: true,
        connecting: false,
        connectedSince: state.connected && state.connectedSince ? state.connectedSince : Date.now(),
        selectedId: updatedPrimary.id,
        activeRelay: updatedPrimary,
        verifiedIp: probe.ip,
        verifiedCountry: probe.loc || updatedPrimary.countryCode,
        lastError: null
      });
    }
  }

  // If initial pool had stale entries, pull fresh live relays once and try top 3
  const freshPool = await fetchLiveRelaysFromSources();
  await saveState({ relays: freshPool, lastRefreshedAt: Date.now() });

  for (let j = 0; j < Math.min(freshPool.length, 4); j++) {
    const primary = freshPool[j];
    const backups = freshPool.filter((r) => r.id !== primary.id).slice(0, 2);
    await applyChromeProxy([primary, ...backups], state);
    const probe = await probeTunnelInsideChrome(probeBudgetMs);
    if (probe.ok && probe.loc !== 'PK') {
      return saveState({
        connected: true,
        connecting: false,
        connectedSince: Date.now(),
        selectedId: primary.id,
        activeRelay: { ...primary, pingMs: probe.rttMs || primary.pingMs },
        verifiedIp: probe.ip,
        verifiedCountry: probe.loc || primary.countryCode,
        lastError: null
      });
    }
  }

  await clearChromeProxy();
  return saveState({
    connected: false,
    connecting: false,
    activeRelay: null,
    verifiedIp: null,
    verifiedCountry: null,
    lastError: 'Slow or blocked relay response — tap Quick Connect again or switch location.'
  });
}

async function handleDisconnect() {
  await clearChromeProxy();
  return saveState({
    connected: false,
    connecting: false,
    connectedSince: null,
    activeRelay: null,
    verifiedIp: null,
    verifiedCountry: null,
    lastError: null
  });
}

// Optional Proxy Authentication handler for Personal Custom Proxies
try {
  if (chrome.webRequest?.onAuthRequired) {
    chrome.webRequest.onAuthRequired.addListener(
      (details, callback) => {
        if (details.isProxy && cachedAuth.username) {
          callback({
            authCredentials: {
              username: cachedAuth.username,
              password: cachedAuth.password || ''
            }
          });
        } else if (callback) {
          callback({});
        }
      },
      { urls: ['<all_urls>'] },
      ['asyncBlocking']
    );
  }
} catch {
  // ignore if unsupported in browser variant
}

// Periodic background health watchdog (keeps tunnel alive across Wi-Fi / sleep changes)
chrome.alarms.create('myvpn-watchdog', { periodInMinutes: 3 });

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== 'myvpn-watchdog') return;
  const state = await getState();
  if (!state.connected || state.connecting) return;
  const probe = await probeTunnelInsideChrome(state.slowNetStabilizer ? 5500 : 3500);
  if (!probe.ok) {
    await handleConnect(state.selectedId);
  } else if (probe.ip) {
    await saveState({
      verifiedIp: probe.ip,
      verifiedCountry: probe.loc || state.verifiedCountry
    });
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const s = await getState();
  await setAdblockShield(s.adblockEnabled !== false);
  await updateBadge(s);
});

chrome.runtime.onStartup.addListener(async () => {
  const s = await getState();
  await setAdblockShield(s.adblockEnabled !== false);
  if (s.connected && s.activeRelay) {
    const backups = (s.relays || []).filter((r) => r.id !== s.activeRelay.id).slice(0, 2);
    await applyChromeProxy([s.activeRelay, ...backups], s);
  }
  await updateBadge(s);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg?.type === 'GET_STATE') {
        const state = await getState();
        sendResponse({ ok: true, state });
        return;
      }
      if (msg?.type === 'CONNECT') {
        const state = await handleConnect(msg.relayId);
        sendResponse({ ok: true, state });
        return;
      }
      if (msg?.type === 'DISCONNECT') {
        const state = await handleDisconnect();
        sendResponse({ ok: true, state });
        return;
      }
      if (msg?.type === 'REFRESH_RELAYS') {
        const relays = await fetchLiveRelaysFromSources();
        const state = await saveState({ relays, lastRefreshedAt: Date.now() });
        sendResponse({ ok: true, state });
        return;
      }
      if (msg?.type === 'VERIFY_NOW') {
        const curr = await getState();
        const probe = await probeTunnelInsideChrome(curr.slowNetStabilizer ? 5200 : 3200);
        if (curr.connected && probe.ip) {
          const state = await saveState({
            verifiedIp: probe.ip,
            verifiedCountry: probe.loc || curr.verifiedCountry
          });
          sendResponse({ ok: true, probe, state });
        } else {
          sendResponse({ ok: true, probe, state: curr });
        }
        return;
      }
      if (msg?.type === 'UPDATE_SETTINGS') {
        const patch = msg.patch || {};
        const state = await saveState(patch);
        if ('adblockEnabled' in patch) {
          await setAdblockShield(Boolean(state.adblockEnabled));
        }
        if (state.connected) {
          if ('webrtcShield' in patch) {
            await setWebRtcShield(Boolean(state.webrtcShield));
          }
          if ('bypassList' in patch || 'customProxy' in patch || 'mode' in patch) {
            const refreshed = await handleConnect(state.selectedId);
            sendResponse({ ok: true, state: refreshed });
            return;
          }
        }
        sendResponse({ ok: true, state });
        return;
      }
      sendResponse({ ok: false, error: 'Unknown message type' });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : 'Extension service error'
      });
    }
  })();
  return true;
});
