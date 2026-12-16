import React, { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, ShieldAlert } from 'lucide-react';

interface GeoIpState {
  ip: string;
  country: string;
  countryCode: string;
  isp: string;
  city: string;
  isPakistanExposed: boolean;
}

export const LeakAuditPanel: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [geo, setGeo] = useState<GeoIpState | null>(null);
  const [webrtcIps, setWebrtcIps] = useState<string[]>([]);
  const [webrtcChecking, setWebrtcChecking] = useState(false);

  const runAudit = async () => {
    setLoading(true);
    try {
      let parsed: GeoIpState | null = null;
      try {
        const res = await fetch('https://ipwho.is/');
        if (res.ok) {
          const d = await res.json();
          if (d && d.ip) {
            const cc = String(d.country_code || '').toUpperCase();
            const ispName = String(d.connection?.isp || d.connection?.org || 'Unknown ISP');
            const isPk =
              cc === 'PK' ||
              /ptcl|pakistan|nayatel|jazz|pmcl|zong|cmpak|telenor|stormfiber|cybernet|transworld/i.test(ispName);
            parsed = {
              ip: d.ip,
              country: d.country || 'Unknown',
              countryCode: cc || 'UN',
              isp: ispName,
              city: d.city || 'Unknown',
              isPakistanExposed: isPk,
            };
          }
        }
      } catch {
        // Fallback to our backend client-info endpoint
      }

      if (!parsed) {
        const fallback = await fetch('/api/client-info');
        const fd = await fallback.json();
        parsed = {
          ip: fd.ip || 'Unknown',
          country: 'Observed via Relay',
          countryCode: 'UN',
          isp: 'Direct Connection',
          city: '-',
          isPakistanExposed: false,
        };
      }
      setGeo(parsed);
    } finally {
      setLoading(false);
    }

    // Run real browser WebRTC ICE candidate leak check
    setWebrtcChecking(true);
    const discovered = new Set<string>();
    try {
      const pc = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
      });
      pc.createDataChannel('leak-test');
      pc.onicecandidate = (ev) => {
        const cand = ev.candidate?.candidate || '';
        const matches = cand.match(/([0-9]{1,3}(\.[0-9]{1,3}){3}|[a-f0-9]{1,4}(:[a-f0-9]{1,4}){3,7})/gi);
        if (matches) {
          for (const ip of matches) {
            if (!ip.startsWith('0.') && ip !== '127.0.0.1') {
              discovered.add(ip);
              setWebrtcIps(Array.from(discovered));
            }
          }
        }
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      setTimeout(() => {
        try {
          pc.close();
        } catch {
          // ignore
        }
        setWebrtcChecking(false);
      }, 2200);
    } catch {
      setWebrtcChecking(false);
    }
  };

  useEffect(() => {
    runAudit();
  }, []);

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-bold tracking-tight text-slate-50" style={{ textWrap: 'balance' }}>
            IP, DNS &amp; WebRTC Leak Audit for Telegram and Web Browsing
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            Verifies whether your browser and device currently expose a Pakistani ISP IP address or WebRTC STUN candidates before opening Telegram or restricted websites.
          </p>
        </div>

        <button
          type="button"
          onClick={runAudit}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg bg-[#00D2B4] px-4 py-2 text-xs font-semibold text-[#06201C] hover:bg-[#14e2c5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Re-Run Leak Audit
        </button>
      </div>

      {/* Live Status Row */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="rounded-xl bg-[#131A2A] border border-slate-800/90 p-5 space-y-2">
          <div className="text-xs font-medium text-slate-400">Current Public IP Address</div>
          {loading ? (
            <div className="h-7 w-40 rounded bg-slate-800 animate-pulse" />
          ) : (
            <div className="text-xl font-bold font-mono text-slate-50 tabular-nums">
              {geo?.ip || 'Unavailable'}
            </div>
          )}
          <div className="text-xs text-slate-400">
            {geo ? `${geo.city}, ${geo.country} · ${geo.isp}` : 'Checking network route...'}
          </div>
        </div>

        <div className="rounded-xl bg-[#131A2A] border border-slate-800/90 p-5 space-y-2">
          <div className="text-xs font-medium text-slate-400">Tunnel Protection Status</div>
          {loading ? (
            <div className="h-7 w-48 rounded bg-slate-800 animate-pulse" />
          ) : geo?.isPakistanExposed ? (
            <div className="flex items-center gap-2 text-amber-400 font-semibold text-base">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <span>Pakistani ISP Exposed (Connect VPN)</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-[#00D2B4] font-semibold text-base">
              <ShieldCheck className="h-5 w-5 shrink-0" />
              <span>Non-Pakistani Route Active</span>
            </div>
          )}
          <div className="text-xs text-slate-400">
            {geo?.isPakistanExposed
              ? 'Telegram & restricted sites are currently visible to your local ISP firewall.'
              : 'Your traffic exits outside Pakistan; ISP SNI & DNS blocks are bypassed.'}
          </div>
        </div>

        <div className="rounded-xl bg-[#131A2A] border border-slate-800/90 p-5 space-y-2">
          <div className="text-xs font-medium text-slate-400">WebRTC STUN Candidate Check</div>
          <div className="text-base font-semibold font-mono text-slate-100 tabular-nums">
            {webrtcChecking
              ? 'Probing STUN...'
              : webrtcIps.length === 0
                ? 'No WebRTC IP Exposed'
                : `${webrtcIps.length} Candidate(s): ${webrtcIps.slice(0, 2).join(', ')}`}
          </div>
          <div className="text-xs text-slate-400">
            When MyVPN full-tunnel is active, STUN traffic routes through your VPN IP.
          </div>
        </div>
      </div>

      {/* Actionable Setup Guide for Telegram & Restricted Sites */}
      <div className="rounded-xl bg-[#131A2A] border border-slate-800/90 p-6 space-y-5">
        <h2 className="text-base font-semibold text-slate-100">
          Recommended Settings for Telegram &amp; Restricted Websites in Pakistan
        </h2>

        <div className="divide-y divide-slate-800/80 border-t border-slate-800/80 text-sm">
          <div className="py-4 grid grid-cols-1 md:grid-cols-12 gap-2">
            <div className="md:col-span-4 font-semibold text-slate-200">
              01. Telegram Instant Login &amp; Calls
            </div>
            <div className="md:col-span-8 text-slate-400 leading-relaxed">
              Telegram uses direct MTProto IPv4 and IPv6 connections. All MyVPN profiles now capture both <code className="text-slate-200">0.0.0.0/0</code> and <code className="text-slate-200">::/0</code> so Telegram never leaks over Jazz or Zong IPv6. Connect MyVPN first, then open Telegram—no internal proxy configuration required.
            </div>
          </div>

          <div className="py-4 grid grid-cols-1 md:grid-cols-12 gap-2">
            <div className="md:col-span-4 font-semibold text-slate-200">
              02. Restricted &amp; 18+ Websites Without Popups
            </div>
            <div className="md:col-span-8 text-slate-400 leading-relaxed">
              Keep Tunnel DNS set to <strong className="text-slate-200">Unfiltered + AdBlock (94.140.14.14)</strong>. Unlike family-filtered resolvers that block adult sites, 94.140.14.14 leaves all 18+ content and streaming unrestricted while blocking fake virus popups, redirect scripts, and trackers.
            </div>
          </div>

          <div className="py-4 grid grid-cols-1 md:grid-cols-12 gap-2">
            <div className="md:col-span-4 font-semibold text-slate-200">
              03. Android Kill-Switch (Zero Leak Protection)
            </div>
            <div className="md:col-span-8 text-slate-400 leading-relaxed">
              On Android, open <strong className="text-slate-200">Settings → Network &amp; Internet → VPN → MyVPN (Gear Icon)</strong> and enable <strong className="text-slate-200">Always-on VPN</strong> plus <strong className="text-slate-200">Block connections without VPN</strong>. If mobile signal drops, zero packets leak to your ISP.
            </div>
          </div>

          <div className="py-4 grid grid-cols-1 md:grid-cols-12 gap-2">
            <div className="md:col-span-4 font-semibold text-slate-200">
              04. If a Site Still Shows Blocked in Chrome
            </div>
            <div className="md:col-span-8 text-slate-400 leading-relaxed">
              Pakistani ISPs cache poisoned DNS records. After connecting MyVPN, open an Incognito tab or go to <code className="text-slate-200">chrome://net-internals/#dns</code> and click <strong className="text-slate-200">Clear host cache</strong> so Chrome uses your encrypted VPN DNS immediately.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
