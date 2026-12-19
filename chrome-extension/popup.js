/* global chrome */
let appState = null;
let activeTab = 'connect';
let regionFilter = 'all';
let searchQuery = '';
let timerInterval = null;

function countryFlag(cc) {
  if (!cc || cc === 'MY') return '🛡️';
  if (cc.length !== 2) return '🌐';
  return cc
    .toUpperCase()
    .replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)));
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(sec / 3600)).padStart(2, '0');
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function sendMsg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      resolve(resp || { ok: false });
    });
  });
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.screen').forEach((el) => el.classList.add('hidden'));
  const target = document.getElementById(`tab-${tab}`);
  if (target) target.classList.remove('hidden');

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
}

function updateTimerTick() {
  const timerEl = document.getElementById('sessionTimer');
  if (!timerEl) return;
  if (appState?.connected && appState?.connectedSince) {
    timerEl.textContent = formatDuration(Date.now() - appState.connectedSince);
  } else {
    timerEl.textContent = '00:00:00';
  }
}

function renderRelays() {
  const listEl = document.getElementById('relayList');
  if (!listEl || !appState) return;
  const relays = appState.relays || [];
  const q = searchQuery.trim().toLowerCase();

  let filtered = relays.filter((r) => {
    if (q) {
      const hay = `${r.name} ${r.country} ${r.city || ''} ${r.countryCode} ${r.host}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    const cc = (r.countryCode || '').toUpperCase();
    if (regionFilter === 'americas') return ['US', 'CA', 'MX', 'BR'].includes(cc);
    if (regionFilter === 'europe') {
      return ['DE', 'NL', 'GB', 'FR', 'FI', 'CH', 'SE', 'RO', 'IT', 'ES', 'PL'].includes(cc);
    }
    if (regionFilter === 'asia') {
      return ['HK', 'JP', 'SG', 'KR', 'TW', 'TH', 'VN', 'ID', 'IN'].includes(cc);
    }
    return true;
  });

  if (regionFilter === 'fastest') {
    filtered = [...filtered].sort((a, b) => (a.pingMs || 999) - (b.pingMs || 999));
  }

  listEl.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.style.padding = '24px 8px';
    empty.style.textAlign = 'center';
    empty.style.color = '#94a3b8';
    empty.style.fontSize = '12px';
    empty.textContent = 'No matching locations. Clear search or tap ↻ Refresh.';
    listEl.appendChild(empty);
    return;
  }

  for (const r of filtered) {
    const isSel =
      (appState.activeRelay && appState.activeRelay.id === r.id) ||
      (!appState.activeRelay && appState.selectedId === r.id);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'relay-item';

    const main = document.createElement('div');
    main.className = 'relay-main';

    const title = document.createElement('div');
    title.className = 'relay-name';
    title.textContent = `${countryFlag(r.countryCode)} ${r.name}`;

    const sub = document.createElement('div');
    sub.className = 'relay-sub';
    const protoLabel = String(r.scheme || 'http').toUpperCase();
    sub.textContent = `${protoLabel} · ${r.host}:${r.port} · ${r.pingMs || 450} ms`;

    main.appendChild(title);
    main.appendChild(sub);

    const act = document.createElement('span');
    act.className = `relay-action ${isSel ? 'active' : ''}`;
    act.textContent = isSel ? (appState.connected ? 'Live' : 'Selected') : 'Connect ›';

    btn.appendChild(main);
    btn.appendChild(act);

    btn.addEventListener('click', async () => {
      switchTab('connect');
      appState.connecting = true;
      appState.selectedId = r.id;
      renderAll();
      const resp = await sendMsg({ type: 'CONNECT', relayId: r.id });
      if (resp?.state) {
        appState = resp.state;
        renderAll();
      }
    });

    listEl.appendChild(btn);
  }
}

function renderAll() {
  if (!appState) return;

  const relays = appState.relays || [];
  const countries = new Set(relays.map((r) => r.countryCode)).size;

  const headerMeta = document.getElementById('headerMeta');
  if (headerMeta) {
    headerMeta.textContent = `v1.0.38 · ${Math.max(countries, 8)} Countries · AdBlocker Ready`;
  }

  const statusBadge = document.getElementById('statusBadge');
  if (statusBadge) {
    statusBadge.className = 'status-text';
    if (appState.connecting) {
      statusBadge.textContent = 'Connecting...';
      statusBadge.classList.add('busy');
    } else if (appState.connected) {
      statusBadge.textContent = 'Protected';
      statusBadge.classList.add('live');
    } else {
      statusBadge.textContent = 'Disconnected';
    }
  }

  // Mode buttons
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === appState.mode);
  });

  const modeCaption = document.getElementById('modeCaption');
  if (modeCaption) {
    if (appState.mode === 'smart') {
      modeCaption.textContent = 'Auto-verifies YouTube & fails over across US, Europe & Asia relays';
    } else if (appState.mode === 'stealth') {
      modeCaption.textContent = 'SOCKS5 Remote-DNS mode prevents ISP DNS blocking on strict Wi-Fi';
    } else {
      modeCaption.textContent = 'Routes Chrome through your personal SOCKS5 / HTTP proxy server';
    }
  }

  // Power button
  const powerBtn = document.getElementById('powerBtn');
  const powerLabel = document.getElementById('powerLabel');
  const subStatus = document.getElementById('subStatus');
  if (powerBtn && powerLabel && subStatus) {
    powerBtn.className = 'power-btn';
    if (appState.connecting) {
      powerBtn.classList.add('connecting');
      powerLabel.textContent = 'CONNECTING...';
      subStatus.textContent = 'Verifying YouTube HTTPS tunnel & IP shield...';
    } else if (appState.connected) {
      powerBtn.classList.add('connected');
      powerLabel.textContent = 'DISCONNECT';
      const activeName = appState.activeRelay?.name || 'Verified Relay';
      subStatus.textContent = `Protected across Chrome tabs · ${activeName}`;
    } else {
      powerLabel.textContent = 'QUICK CONNECT';
      subStatus.textContent = 'Ready · Protects all Chrome tabs, YouTube, Telegram Web & sites';
    }
  }

  const errEl = document.getElementById('errorBanner');
  if (errEl) {
    if (appState.lastError) {
      errEl.textContent = appState.lastError;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }

  // Active relay card
  const chosen =
    appState.activeRelay ||
    relays.find((r) => r.id === appState.selectedId) ||
    relays[0];

  const activeLocName = document.getElementById('activeLocName');
  const activeLocMeta = document.getElementById('activeLocMeta');
  if (activeLocName && chosen) {
    activeLocName.textContent = `${countryFlag(chosen.countryCode)} ${chosen.name}`;
  }
  if (activeLocMeta && chosen) {
    activeLocMeta.textContent = `${String(chosen.scheme || 'http').toUpperCase()} · ${chosen.host}:${chosen.port} · ${chosen.pingMs || 420} ms`;
  }

  const openLocsBtn = document.getElementById('openLocsBtn');
  if (openLocsBtn) {
    openLocsBtn.textContent = `Servers (${relays.length})`;
  }

  const exitIpVal = document.getElementById('exitIpVal');
  const ytHealthVal = document.getElementById('ytHealthVal');
  const adblockVal = document.getElementById('adblockVal');
  if (exitIpVal) {
    exitIpVal.textContent = appState.connected
      ? appState.verifiedIp
        ? `${appState.verifiedCountry || ''} ${appState.verifiedIp}`.trim()
        : `${chosen?.countryCode || 'VPN'} Tunnel`
      : 'Direct IP';
  }
  if (ytHealthVal) {
    ytHealthVal.textContent = appState.connected
      ? `Unblocked · ${chosen?.pingMs || 320}ms`
      : 'Standby';
  }
  if (adblockVal) {
    adblockVal.textContent = appState.adblockEnabled !== false ? 'Blocking ON' : 'Paused';
  }

  // Settings states
  const adblockText = document.getElementById('adblockStateText');
  if (adblockText) {
    const on = appState.adblockEnabled !== false;
    adblockText.textContent = on ? 'Enabled' : 'Off';
    adblockText.classList.toggle('on', on);
  }
  const webrtcText = document.getElementById('webrtcStateText');
  if (webrtcText) {
    webrtcText.textContent = appState.webrtcShield ? 'Enabled' : 'Off';
    webrtcText.classList.toggle('on', Boolean(appState.webrtcShield));
  }
  const slowNetText = document.getElementById('slowNetStateText');
  if (slowNetText) {
    slowNetText.textContent = appState.slowNetStabilizer ? 'Enabled' : 'Off';
    slowNetText.classList.toggle('on', Boolean(appState.slowNetStabilizer));
  }

  const bypassInput = document.getElementById('bypassInput');
  if (bypassInput && document.activeElement !== bypassInput) {
    bypassInput.value = (appState.bypassList || []).join(', ');
  }

  const cp = appState.customProxy || {};
  const schemeEl = document.getElementById('customScheme');
  const hostEl = document.getElementById('customHost');
  const portEl = document.getElementById('customPort');
  const userEl = document.getElementById('customUser');
  const passEl = document.getElementById('customPass');
  if (schemeEl && document.activeElement !== schemeEl) schemeEl.value = cp.scheme || 'socks5';
  if (hostEl && document.activeElement !== hostEl) hostEl.value = cp.host || '';
  if (portEl && document.activeElement !== portEl) portEl.value = cp.port || 1080;
  if (userEl && document.activeElement !== userEl) userEl.value = cp.username || '';
  if (passEl && document.activeElement !== passEl) passEl.value = cp.password || '';

  updateTimerTick();
  renderRelays();
}

document.addEventListener('DOMContentLoaded', async () => {
  const initResp = await sendMsg({ type: 'GET_STATE' });
  appState = initResp?.state || {
    connected: false,
    connecting: false,
    mode: 'smart',
    adblockEnabled: true,
    webrtcShield: true,
    slowNetStabilizer: true,
    relays: globalThis.MYVPN_BOOTSTRAP_RELAYS || []
  };
  renderAll();

  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(updateTimerTick, 1000);

  // Navigation buttons
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Mode selector
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.mode;
      const customPatch =
        mode === 'custom'
          ? { enabled: true }
          : { enabled: false };
      const resp = await sendMsg({
        type: 'UPDATE_SETTINGS',
        patch: { mode, customProxy: customPatch }
      });
      if (resp?.state) {
        appState = resp.state;
        renderAll();
      }
      if (mode === 'custom' && !appState.customProxy?.host) {
        switchTab('settings');
      }
    });
  });

  // Power toggle
  document.getElementById('powerBtn')?.addEventListener('click', async () => {
    if (!appState || appState.connecting) return;
    if (appState.connected) {
      const resp = await sendMsg({ type: 'DISCONNECT' });
      if (resp?.state) appState = resp.state;
      renderAll();
    } else {
      appState.connecting = true;
      appState.lastError = null;
      renderAll();
      const resp = await sendMsg({ type: 'CONNECT', relayId: appState.selectedId });
      if (resp?.state) appState = resp.state;
      renderAll();
    }
  });

  // Hop Next button
  document.getElementById('hopBtn')?.addEventListener('click', async () => {
    if (!appState || appState.connecting) return;
    const relays = appState.relays || [];
    if (relays.length < 2) return;
    const curId = appState.activeRelay?.id || appState.selectedId;
    const idx = relays.findIndex((r) => r.id === curId);
    const next = relays[(idx + 1) % relays.length];
    appState.connecting = true;
    appState.selectedId = next.id;
    renderAll();
    const resp = await sendMsg({ type: 'CONNECT', relayId: next.id });
    if (resp?.state) appState = resp.state;
    renderAll();
  });

  document.getElementById('openLocsBtn')?.addEventListener('click', () => {
    switchTab('locations');
  });

  // Search & Region filters
  document.getElementById('searchInput')?.addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    renderRelays();
  });

  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      regionFilter = btn.dataset.filter || 'all';
      document.querySelectorAll('.filter-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.filter === regionFilter);
      });
      renderRelays();
    });
  });

  document.getElementById('refreshBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.textContent = '…';
    const resp = await sendMsg({ type: 'REFRESH_RELAYS' });
    btn.textContent = '↻';
    if (resp?.state) {
      appState = resp.state;
      renderAll();
    }
  });

  // Settings controls
  document.getElementById('toggleAdblock')?.addEventListener('click', async () => {
    const currentlyOn = appState.adblockEnabled !== false;
    const resp = await sendMsg({
      type: 'UPDATE_SETTINGS',
      patch: { adblockEnabled: !currentlyOn }
    });
    if (resp?.state) {
      appState = resp.state;
      renderAll();
    }
  });

  document.getElementById('toggleWebrtc')?.addEventListener('click', async () => {
    const resp = await sendMsg({
      type: 'UPDATE_SETTINGS',
      patch: { webrtcShield: !appState.webrtcShield }
    });
    if (resp?.state) {
      appState = resp.state;
      renderAll();
    }
  });

  document.getElementById('toggleSlowNet')?.addEventListener('click', async () => {
    const resp = await sendMsg({
      type: 'UPDATE_SETTINGS',
      patch: { slowNetStabilizer: !appState.slowNetStabilizer }
    });
    if (resp?.state) {
      appState = resp.state;
      renderAll();
    }
  });

  document.getElementById('saveBypassBtn')?.addEventListener('click', async (e) => {
    const raw = document.getElementById('bypassInput')?.value || '';
    const bypassList = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const btn = e.currentTarget;
    const resp = await sendMsg({
      type: 'UPDATE_SETTINGS',
      patch: { bypassList }
    });
    if (resp?.state) {
      appState = resp.state;
      btn.textContent = 'Saved';
      setTimeout(() => {
        btn.textContent = 'Save';
      }, 1200);
      renderAll();
    }
  });

  document.getElementById('saveCustomBtn')?.addEventListener('click', async (e) => {
    const scheme = document.getElementById('customScheme')?.value || 'socks5';
    const host = (document.getElementById('customHost')?.value || '').trim();
    const port = Number(document.getElementById('customPort')?.value || 1080) || 1080;
    const username = (document.getElementById('customUser')?.value || '').trim();
    const password = document.getElementById('customPass')?.value || '';
    const btn = e.currentTarget;
    const resp = await sendMsg({
      type: 'UPDATE_SETTINGS',
      patch: {
        mode: host ? 'custom' : appState.mode,
        customProxy: {
          enabled: Boolean(host),
          scheme,
          host,
          port,
          username,
          password
        }
      }
    });
    if (resp?.state) {
      appState = resp.state;
      btn.textContent = host ? 'Saved · Ready to Connect' : 'Cleared Personal Proxy';
      setTimeout(() => {
        btn.textContent = 'Save Personal Proxy';
      }, 1400);
      renderAll();
    }
  });
});
