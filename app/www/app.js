// Platform bridge: uses Electron IPC (window.vpnApi) on Windows,
// or Capacitor VpnPlugin + localStorage on Android.
if (!window.vpnApi) {
  document.body.classList.add('mobile');
}

const bridge = (() => {
  if (window.vpnApi) return window.vpnApi;

  const STORAGE_KEY = 'myvpn_profiles_v1';
  const getCapPlugin = () => window.Capacitor?.Plugins?.VpnPlugin;

  return {
    async loadProfiles() {
      try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{"profiles":[],"selectedId":null}');
      } catch {
        return { profiles: [], selectedId: null };
      }
    },
    async saveProfiles(data) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      return true;
    },
    async registerWarp() {
      const p = getCapPlugin();
      if (!p) throw new Error('VPN native bridge unavailable');
      return p.registerWarp();
    },
    async installUpdate(url, onProgress) {
      const p = getCapPlugin();
      if (!p || !p.installUpdate) {
        window.open(url, '_blank');
        return;
      }
      let handle = null;
      if (p.addListener && onProgress) {
        handle = await p.addListener('updateProgress', (data) => {
          if (typeof data?.percent === 'number') onProgress(data.percent);
        });
      }
      try {
        await p.installUpdate({ url });
      } finally {
        if (handle && handle.remove) handle.remove();
      }
    },
    async connect(payload) {
      const p = getCapPlugin();
      if (!p) throw new Error('VPN native bridge unavailable');
      const config = typeof payload === 'string' ? payload : payload?.config;
      return p.connect({ config });
    },
    async disconnect() {
      const p = getCapPlugin();
      if (!p) return;
      return p.disconnect();
    },
    async status() {
      const p = getCapPlugin();
      if (!p) return 'DOWN';
      const res = await p.status();
      return res?.status || 'DOWN';
    },
    async stats() {
      const p = getCapPlugin();
      if (!p) return { rx: 0, tx: 0 };
      return p.stats();
    },
  };
})();

const state = {
  profiles: [],
  selectedId: null,
  connected: false,
  busy: false,
  shouldBeConnected: false,
  autoReconnect: localStorage.getItem('myvpn_auto_reconnect') !== 'false',
  reconnecting: false,
  connectedAt: null,
  lastRx: 0,
  lastTx: 0,
  rxSpeed: 0,
  txSpeed: 0,
  totalRx: 0,
  totalTx: 0,
  pollTimer: null,
};

// DOM elements
const statusPill = document.getElementById('status-pill');
const statusText = document.getElementById('status-text');
const powerRing = document.getElementById('power-ring');
const powerBtn = document.getElementById('power-btn');
const powerIcon = document.getElementById('power-icon');
const powerSpinner = document.getElementById('power-spinner');
const powerLabel = document.getElementById('power-label');
const timerEl = document.getElementById('timer');
const substatusEl = document.getElementById('substatus');
const rxSpeedEl = document.getElementById('rx-speed');
const rxTotalEl = document.getElementById('rx-total');
const txSpeedEl = document.getElementById('tx-speed');
const txTotalEl = document.getElementById('tx-total');
const activeServerCard = document.getElementById('active-server-card');
const serversListEl = document.getElementById('servers-list');
const toastEl = document.getElementById('toast');

const modalBackdrop = document.getElementById('modal-backdrop');
const modalTitle = document.getElementById('modal-title');
const serverForm = document.getElementById('server-form');
const fieldId = document.getElementById('field-id');
const fieldName = document.getElementById('field-name');
const fieldRegion = document.getElementById('field-region');
const fieldConfig = document.getElementById('field-config');
const fieldUsername = document.getElementById('field-username');
const fieldPassword = document.getElementById('field-password');
const ovpnAuthRow = document.getElementById('ovpn-auth-row');
const fileImport = document.getElementById('file-import');

function isOpenVpn(config) {
  return !/\[Interface\]/i.test(config || '') && (/\bremote\s+/i.test(config || '') || /\bclient\b/i.test(config || ''));
}

function parseEndpoint(config) {
  if (isOpenVpn(config)) {
    const m = (config || '').match(/^\s*remote\s+([^\s]+)(?:\s+(\d+))?/im);
    return m ? `${m[1]}:${m[2] || '443'}` : 'OpenVPN';
  }
  return parseWgField(config, 'Endpoint') || 'Unknown endpoint';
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

function activeProfile() {
  return state.profiles.find((p) => p.id === state.selectedId) || state.profiles[0] || null;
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

let toastTimeout;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toastEl.classList.add('hidden'), 3500);
}

function switchTab(tab) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${tab}`).classList.add('active');
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
}

function renderDashboard() {
  statusPill.className = 'status-pill ' + (
    state.busy ? 'connecting' : state.connected ? 'connected' : 'disconnected'
  );
  statusText.textContent = state.busy
    ? (state.connected ? 'DISCONNECTING' : 'CONNECTING')
    : (state.connected ? 'PROTECTED' : 'DISCONNECTED');

  powerRing.className = 'power-ring ' + (
    state.busy ? 'connecting' : state.connected ? 'connected' : ''
  );

  powerIcon.classList.toggle('hidden', state.busy);
  powerLabel.classList.toggle('hidden', state.busy);
  powerSpinner.classList.toggle('hidden', !state.busy);
  powerLabel.textContent = state.connected ? 'TAP TO STOP' : 'CONNECT';
  powerBtn.disabled = state.busy;

  timerEl.classList.toggle('active', state.connected);
  timerEl.textContent = state.connected && state.connectedAt
    ? formatDuration(Date.now() - state.connectedAt)
    : '00:00:00';
  const currentProto = activeProfile() && isOpenVpn(activeProfile().config) ? 'OpenVPN' : 'WireGuard';
  substatusEl.textContent = state.connected
    ? `Your traffic is encrypted via ${currentProto}`
    : 'Tap the button to secure your connection';

  rxSpeedEl.textContent = formatSpeed(state.rxSpeed);
  rxTotalEl.textContent = `Total: ${formatBytes(state.totalRx)}`;
  txSpeedEl.textContent = formatSpeed(state.txSpeed);
  txTotalEl.textContent = `Total: ${formatBytes(state.totalTx)}`;

  const p = activeProfile();
  if (!p) {
    activeServerCard.innerHTML = `
      <div class="summary-top">
        <div class="server-icon-box">⚡</div>
        <div class="summary-info">
          <div class="summary-name">Auto-Setup Ready (Free WARP)</div>
          <div class="summary-meta">Just tap Connect, or tap here to add a custom server</div>
        </div>
        <span class="switch-link">Servers ›</span>
      </div>`;
  } else {
    const ovpn = isOpenVpn(p.config);
    const endpoint = parseEndpoint(p.config);
    const address = ovpn ? 'OpenVPN (TCP/UDP)' : (parseWgField(p.config, 'Address') || 'Auto');
    const dns = ovpn ? 'Tunnel DNS' : (parseWgField(p.config, 'DNS') || 'Default');
    activeServerCard.innerHTML = `
      <div class="summary-top">
        <div class="server-icon-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>
          </svg>
        </div>
        <div class="summary-info">
          <div class="summary-name">${escapeHtml(p.name)}</div>
          <div class="summary-meta">${escapeHtml(p.region)} • ${escapeHtml(endpoint)}</div>
        </div>
        <span class="switch-link">Switch ›</span>
      </div>
      <div class="summary-divider"></div>
      <div class="summary-chips">
        <span>Tunnel IP: <strong>${escapeHtml(address)}</strong></span>
        <span>DNS: <strong>${escapeHtml(dns)}</strong></span>
      </div>`;
  }
}

function renderServers() {
  if (state.profiles.length === 0) {
    serversListEl.innerHTML = `
      <div class="empty-state">
        <h3>No Servers Added</h3>
        <p>Add your WireGuard config from <code>wg-add-client</code> to start using your personal VPN.</p>
      </div>`;
    return;
  }

  const current = activeProfile();
  serversListEl.innerHTML = '';
  for (const p of state.profiles) {
    const isSelected = current && p.id === current.id;
    const isLocked = isSelected && state.connected;
    const ovpn = isOpenVpn(p.config);
    const endpoint = parseEndpoint(p.config);
    const address = ovpn ? 'OpenVPN' : (parseWgField(p.config, 'Address') || 'Auto');

    const card = document.createElement('div');
    card.className = `card server-item ${isSelected ? 'selected' : ''}`;
    card.innerHTML = `
      <div class="server-icon-box">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 2L4 5.5v6.5c0 5.25 3.4 9.95 8 11 4.6-1.05 8-5.75 8-11V5.5L12 2z" />
        </svg>
      </div>
      <div class="summary-info">
        <div class="summary-name">${countryFlag(p.countryCode)} ${escapeHtml(p.name)}<span class="tag">${escapeHtml(p.region)}</span></div>
        <div class="summary-meta">${escapeHtml(endpoint)} • ${escapeHtml(address)}</div>
      </div>
      ${isLocked
        ? '<span class="active-badge">ACTIVE</span>'
        : `<div class="server-actions">
             <button class="icon-btn edit-btn" title="Edit">✎</button>
             <button class="icon-btn danger del-btn" title="Delete">✕</button>
           </div>`
      }`;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.server-actions')) return;
      selectProfile(p);
    });

    if (!isLocked) {
      card.querySelector('.edit-btn').addEventListener('click', () => openModal(p));
      card.querySelector('.del-btn').addEventListener('click', () => deleteProfile(p));
    }
    serversListEl.appendChild(card);
  }
}

function countryFlag(cc) {
  if (!cc || cc.length !== 2) return '🌐';
  return cc.toUpperCase().replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)));
}

async function refreshPublicIp() {
  const el = document.getElementById('ip-text');
  if (!el) return;
  try {
    const res = await fetch('https://ipwho.is/');
    if (!res.ok) return;
    const d = await res.json();
    if (d && d.ip) {
      el.textContent = `${countryFlag(d.country_code)} ${d.country || 'Unknown'} • ${d.ip}`;
    }
  } catch {
    // ignore offline
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function persist() {
  await bridge.saveProfiles({ profiles: state.profiles, selectedId: state.selectedId });
}

async function selectProfile(p) {
  const current = activeProfile();
  if (state.connected && current && p.id !== current.id) {
    showToast('Disconnect first before switching servers.');
    return;
  }
  state.selectedId = p.id;
  await persist();
  renderDashboard();
  renderServers();
  switchTab('connect');
}

async function deleteProfile(p) {
  const current = activeProfile();
  if (state.connected && current && p.id === current.id) {
    showToast('Disconnect before deleting the active server.');
    return;
  }
  state.profiles = state.profiles.filter((item) => item.id !== p.id);
  if (state.selectedId === p.id) {
    state.selectedId = state.profiles[0]?.id || null;
  }
  await persist();
  renderDashboard();
  renderServers();
}

function syncOvpnAuthVisibility() {
  ovpnAuthRow.classList.toggle('hidden', !isOpenVpn(fieldConfig.value));
}

function openModal(existing = null) {
  modalTitle.textContent = existing ? 'Edit Server' : 'Add Server';
  fieldId.value = existing ? existing.id : '';
  fieldName.value = existing ? existing.name : '';
  fieldRegion.value = existing ? existing.region : 'Personal VPS';
  fieldConfig.value = existing ? existing.config : '';
  fieldUsername.value = existing?.username || '';
  fieldPassword.value = existing?.password || '';
  syncOvpnAuthVisibility();
  modalBackdrop.classList.remove('hidden');
}

function closeModal() {
  modalBackdrop.classList.add('hidden');
}

function startPolling() {
  stopPolling(false);
  if (!state.connectedAt) state.connectedAt = Date.now();
  state.pollTimer = setInterval(async () => {
    if (!state.connected) {
      await maybeAutoReconnect();
      return;
    }
    try {
      const currentStatus = await bridge.status();
      if (currentStatus !== 'UP') {
        state.connected = false;
        stopPolling(false);
        renderDashboard();
        await maybeAutoReconnect();
        return;
      }
      const s = await bridge.stats();
      const rxDelta = Math.max(0, (s.rx || 0) - state.lastRx);
      const txDelta = Math.max(0, (s.tx || 0) - state.lastTx);
      state.rxSpeed = state.lastRx === 0 && s.rx > 0 ? 0 : rxDelta;
      state.txSpeed = state.lastTx === 0 && s.tx > 0 ? 0 : txDelta;
      state.lastRx = s.rx || 0;
      state.lastTx = s.tx || 0;
      state.totalRx = s.rx || 0;
      state.totalTx = s.tx || 0;
    } catch {
      // ignore transient stats error
    }
    renderDashboard();
  }, 1000);
}

async function maybeAutoReconnect() {
  if (!state.autoReconnect || !state.shouldBeConnected || state.busy || state.reconnecting) {
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    substatusEl.textContent = 'Network offline — waiting to reconnect...';
    return;
  }
  const p = activeProfile();
  if (!p) return;

  state.reconnecting = true;
  state.busy = true;
  substatusEl.textContent = 'Connection lost — reconnecting...';
  renderDashboard();
  try {
    await bridge.connect({
      config: p.config,
      username: p.username || '',
      password: p.password || '',
    });
    const s = await bridge.status();
    state.connected = s === 'UP';
    if (state.connected) {
      state.connectedAt = Date.now();
      startPolling();
      showToast('VPN reconnected automatically!');
    }
  } catch {
    // Keep polling/waiting for next online event or retry
  } finally {
    state.busy = false;
    state.reconnecting = false;
    renderDashboard();
    renderServers();
    if (state.autoReconnect && state.shouldBeConnected && !state.connected) {
      setTimeout(maybeAutoReconnect, 5000);
    }
  }
}

function stopPolling(reset = true) {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  if (reset) {
    state.connectedAt = null;
    state.lastRx = 0;
    state.lastTx = 0;
    state.rxSpeed = 0;
    state.txSpeed = 0;
    state.totalRx = 0;
    state.totalTx = 0;
  }
}

async function loadFreeVpnGate() {
  if (!bridge.fetchVpnGate) {
    throw new Error('Free server fetch is only supported on desktop.');
  }
  const freeList = await bridge.fetchVpnGate();
  const customOnly = state.profiles.filter((p) => !String(p.id).startsWith('vpngate-'));
  state.profiles = [...freeList, ...customOnly];
  state.selectedId = freeList[0].id;
  await persist();
  renderServers();
  renderDashboard();
  return freeList[0];
}

async function toggleVpn() {
  state.busy = true;
  renderDashboard();
  try {
    if (state.connected) {
      state.shouldBeConnected = false;
      await bridge.disconnect();
    } else {
      state.shouldBeConnected = true;
      let p = activeProfile();
      if (!p) {
        if (bridge.fetchVpnGate) {
          substatusEl.textContent = 'Fetching free OpenVPN servers...';
          p = await loadFreeVpnGate();
        } else if (bridge.registerWarp) {
          substatusEl.textContent = 'Setting up free Cloudflare WARP...';
          p = await bridge.registerWarp();
          state.profiles.push(p);
          state.selectedId = p.id;
          await persist();
          renderServers();
          renderDashboard();
        } else {
          throw new Error('Add a WireGuard server first.');
        }
      }
      const isVg = String(p.id).startsWith('vpngate-');
      const candidates = isVg
        ? [p, ...state.profiles.filter((item) => item.id !== p.id && String(item.id).startsWith('vpngate-')).slice(0, 2)]
        : [p];

      let lastErr = null;
      let connectedProf = null;
      for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[i];
        if (i > 0) {
          substatusEl.textContent = `Trying backup server (${cand.name})...`;
        }
        try {
          await bridge.connect({
            config: cand.config,
            username: cand.username || '',
            password: cand.password || '',
          });
          connectedProf = cand;
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!connectedProf) throw lastErr || new Error('Failed to connect.');
      if (connectedProf.id !== p.id) {
        state.selectedId = connectedProf.id;
        await persist();
      }
    }
    const s = await bridge.status();
    state.connected = s === 'UP';
    if (state.connected) {
      state.connectedAt = Date.now();
      startPolling();
      refreshPublicIp();
    } else {
      state.shouldBeConnected = false;
      stopPolling(true);
      refreshPublicIp();
    }
  } catch (err) {
    state.shouldBeConnected = false;
    showToast(err?.message || String(err));
  } finally {
    state.busy = false;
    renderDashboard();
    renderServers();
  }
}

// Event listeners
powerBtn.addEventListener('click', toggleVpn);
activeServerCard.addEventListener('click', () => switchTab('servers'));
document.getElementById('ip-bar')?.addEventListener('click', refreshPublicIp);

const autoReconnectToggle = document.getElementById('auto-reconnect-toggle');
if (autoReconnectToggle) {
  autoReconnectToggle.checked = state.autoReconnect;
  autoReconnectToggle.addEventListener('change', () => {
    state.autoReconnect = autoReconnectToggle.checked;
    localStorage.setItem('myvpn_auto_reconnect', String(state.autoReconnect));
  });
}

window.addEventListener('online', () => {
  if (state.autoReconnect && state.shouldBeConnected && !state.connected) {
    maybeAutoReconnect();
  }
});
document.getElementById('btn-add-server').addEventListener('click', () => openModal());
document.getElementById('btn-free-servers').addEventListener('click', async () => {
  const btn = document.getElementById('btn-free-servers');
  btn.disabled = true;
  btn.textContent = 'Loading...';
  try {
    await loadFreeVpnGate();
    showToast('Loaded top free VPNGate (OpenVPN TCP) servers!');
  } catch (err) {
    showToast(err?.message || String(err));
  } finally {
    btn.disabled = false;
    btn.textContent = '⚡ Free Servers';
  }
});
document.getElementById('modal-close').addEventListener('click', closeModal);
modalBackdrop.addEventListener('click', (e) => {
  if (e.target === modalBackdrop) closeModal();
});

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

fieldConfig.addEventListener('input', syncOvpnAuthVisibility);

fileImport.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  fieldConfig.value = await file.text();
  if (!fieldName.value.trim()) {
    fieldName.value = file.name.replace(/\.(conf|ovpn|txt)$/i, '');
  }
  syncOvpnAuthVisibility();
  fileImport.value = '';
});

serverForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const cfg = fieldConfig.value.trim();
  const wgValid = cfg.includes('[Interface]') && cfg.includes('[Peer]');
  const ovpnValid = isOpenVpn(cfg);
  if (!wgValid && !ovpnValid) {
    showToast('Invalid config. Paste a WireGuard (.conf) or OpenVPN (.ovpn) config.');
    return;
  }
  const id = fieldId.value || String(Date.now());
  const profile = {
    id,
    name: fieldName.value.trim(),
    region: fieldRegion.value.trim() || (ovpnValid ? 'OpenVPN' : 'Personal VPS'),
    config: cfg,
    username: ovpnValid ? fieldUsername.value.trim() : '',
    password: ovpnValid ? fieldPassword.value : '',
  };
  const idx = state.profiles.findIndex((p) => p.id === id);
  if (idx >= 0) {
    state.profiles[idx] = profile;
  } else {
    state.profiles.push(profile);
  }
  if (!state.selectedId) state.selectedId = id;
  await persist();
  closeModal();
  renderDashboard();
  renderServers();
});

const APP_VERSION = '1.0.0';
const GITHUB_REPO = 'syedmeesum1/VPN';

function isNewerVersion(remote, local) {
  const r = remote.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const l = local.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    if ((r[i] || 0) > (l[i] || 0)) return true;
    if ((r[i] || 0) < (l[i] || 0)) return false;
  }
  return false;
}

async function checkForUpdates() {
  try {
    const currentVersion = bridge.getVersion ? await bridge.getVersion() : APP_VERSION;
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return;
    const rel = await res.json();
    const tag = rel?.tag_name;
    if (!tag || !isNewerVersion(tag, currentVersion)) return;

    const isAndroid = !window.vpnApi;
    const apkAsset = (rel.assets || []).find((a) => /\.apk$/i.test(a.name || ''));
    const downloadUrl = (isAndroid && apkAsset?.browser_download_url) || rel.html_url;
    if (!downloadUrl) return;

    const banner = document.getElementById('update-banner');
    const textEl = document.getElementById('update-text');
    const btnEl = document.getElementById('update-btn');
    const modal = document.getElementById('update-modal');
    const modalTitleEl = document.getElementById('update-modal-title');
    const modalDescEl = document.getElementById('update-modal-desc');
    const updateNowBtn = document.getElementById('update-now-btn');
    const updateLaterBtn = document.getElementById('update-later-btn');

    const triggerDownload = async () => {
      if (bridge.openExternal) {
        bridge.openExternal(downloadUrl);
        return;
      }
      if (bridge.installUpdate) {
        updateNowBtn.disabled = true;
        updateLaterBtn.disabled = true;
        updateNowBtn.textContent = 'Downloading... 0%';
        try {
          await bridge.installUpdate(downloadUrl, (pct) => {
            updateNowBtn.textContent = `Downloading... ${pct}%`;
          });
          updateNowBtn.textContent = 'Installing...';
        } catch (err) {
          showToast(err?.message || String(err));
          updateNowBtn.disabled = false;
          updateLaterBtn.disabled = false;
          updateNowBtn.textContent = 'Update Now';
        }
        return;
      }
      window.open(downloadUrl, '_blank');
    };

    textEl.textContent = `New update ${tag} available!`;
    btnEl.onclick = triggerDownload;
    banner.classList.remove('hidden');

    if (modal) {
      modalTitleEl.textContent = `Update Available (${tag})`;
      modalDescEl.textContent = `You are on v${currentVersion}. Tap Update Now to download ${tag}.`;
      updateNowBtn.onclick = triggerDownload;
      updateLaterBtn.onclick = () => modal.classList.add('hidden');
      modal.classList.remove('hidden');
    }
  } catch {
    // ignore offline / no-release errors
  }
}

// Init
(async function init() {
  checkForUpdates();
  refreshPublicIp();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdates();
  });
  const data = await bridge.loadProfiles();
  state.profiles = data.profiles || [];
  state.selectedId = data.selectedId || state.profiles[0]?.id || null;
  try {
    state.connected = (await bridge.status()) === 'UP';
  } catch {
    state.connected = false;
  }
  if (state.connected) startPolling();
  renderDashboard();
  renderServers();
})();
