const MOVIEBOX_CONTENT_ALLOWLIST = new Set([
  'hola-api.aoneroom.com',
  'api.aoneroom.com',
  'api2.aoneroom.com',
  'api6.aoneroom.com',
  'h5-api.aoneroom.com',
  'h5.aoneroom.com',
  'h5-static.aoneroom.com',
  'pbcdn.aoneroom.com',
  'pbcdnw.aoneroom.com',
  'pacdn.aoneroom.com',
  'macdn.aoneroom.com',
  'acdn.aoneroom.com',
  'cdn.aoneroom.com',
  'static.aoneroom.com',
  'img.aoneroom.com',
  'pic.aoneroom.com',
  'sub.aoneroom.com',
  'api.inmoviebox.com',
  'www.inmoviebox.com',
  'inmoviebox.com',
  'h5.inmoviebox.com',
  'fecdn.trasre.com',
  'moviebox.ng',
  'www.moviebox.ng',
  'moviebox.ph',
  'www.moviebox.ph',
  'moviebox.ac',
  'www.moviebox.ac',
  'moviebox.id',
  'moviebox.co',
  'hakunaymatata.com',
  'www.hakunaymatata.com',
]);

const EXACT_AD_HOSTS = new Set([
  'ads.aoneroom.com',
  'ad.aoneroom.com',
  'adx.aoneroom.com',
  'adapi.aoneroom.com',
  'ad-api.aoneroom.com',
  'ads-api.aoneroom.com',
  'adservice.aoneroom.com',
  'adv.aoneroom.com',
  'ssp.aoneroom.com',
  'dsp.aoneroom.com',
  'rtb.aoneroom.com',
  'vast.aoneroom.com',
  'vad.aoneroom.com',
  'v-ad.aoneroom.com',
  'video-ad.aoneroom.com',
  'media-ad.aoneroom.com',
  'ad-cdn.aoneroom.com',
  'ads-cdn.aoneroom.com',
  'res-ad.aoneroom.com',
  'oss-ad.aoneroom.com',
  'hola-ad.aoneroom.com',
  'h5-ad.aoneroom.com',
  'minigame.aoneroom.com',
  'game.aoneroom.com',
  'games.aoneroom.com',
  'log-ad.aoneroom.com',
  'track-ad.aoneroom.com',
  'ads.inmoviebox.com',
  'ad.inmoviebox.com',
  'adx.inmoviebox.com',
  'ads.moviebox.ng',
  'ad.moviebox.ng',
  'ads.moviebox.ph',
  'ad.moviebox.ph',
  'ads.moviebox.ac',
  'ad.moviebox.ac',
  'ads.coihub.com',
  'httpdns-api.aliyuncs.com',
  'httpdns-sc.aliyuncs.com',
  'httpdns.aliyuncs.com',
  'resolvers-cn.httpdns.aliyuncs.com',
  'dns.alidns.com',
  'adservice.google.com',
  'imasdk.googleapis.com',
  'fundingchoicesmessages.google.com',
  'www.googletagmanager.com',
  'googletagmanager.com',
  'www.googleagmanger.com',
  'googleagmanger.com',
  'firebaselogging.googleapis.com',
  'an.facebook.com',
  'ad.bigo.sg',
  'ad.zijieapi.com',
  'open.e.kuaishou.com',
  'e.kuaishou.com',
  'gdfp.gifshow.com',
  'ads.yandex.ru',
  'an.yandex.ru',
  'ad.mail.ru',
  'mytrk.mail.ru',
  'target.my.com',
  'ad.transsion.com',
  'ads.transsion.com',
  'gamecenter.transsion.com',
]);

const BLOCKED_AD_SUFFIXES = [
  'hisavana.com',
  'eagllwin.com',
  'shalltry.com',
  'xeno.mobi',
  'sparkle0.com',
  'shallspark.com',
  'minigame.com',
  'minigame.vip',
  'minigame.org',
  'ahagamecenter.com',
  'aha.game',
  'palmplaystore.com',
  'palmplay.com',
  'hippoplay.com',
  'topfreegames.org',
  'medium-while.com',
  'flat-ads.com',
  'moloco.com',
  'adsmoloco.com',
  'adcolony.com',
  'bidmachine.io',
  'pubnative.net',
  'smaato.net',
  'tapjoy.com',
  'tapjoyads.com',
  'digitalturbine.com',
  'dtscout.com',
  'inner-active.mobi',
  'fyber.com',
  'bigoads.com',
  'bigoads.net',
  'bigoads.live',
  'bigossp.com',
  'bigoad.com',
  'toponadss.com',
  'toponad.com',
  'anythinktech.com',
  'tradplusad.com',
  'tpbid.com',
  'rayjump.com',
  'mintegral.com',
  'mindworks-creative.com',
  'mobvista.com',
  'mtgglobals.com',
  'yeahmobi.com',
  'cloudmobi.net',
  'algorix.co',
  'pangle.io',
  'pangleglobal.com',
  'pangolin-sdk-toutiao.com',
  'pangolin-sdk-toutiao-b.com',
  'pangolin-sdk-toutiao1.com',
  'pglstatp-toutiao.com',
  'byteoversea.com',
  'ibytedtos.com',
  'isnssdk.com',
  'sgsnssdk.com',
  'kwai.net',
  'applovin.com',
  'applvn.com',
  'unityads.unity3d.com',
  'unityads.co.uk',
  'supersonicads.com',
  'ironsrc.com',
  'ironsrc.mobi',
  'isprog.com',
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'admob.com',
  'app-measurement.com',
  'vungle.com',
  'liftoff.io',
  'chartboost.com',
  'inmobi.com',
  'inmobicdn.net',
  'startappservice.com',
  'startappexchange.com',
  'yandexadexchange.net',
  'adjust.com',
  'appsflyer.com',
  'umeng.com',
  'umengcloud.com',
  'sensorsdata.cn',
  'shuzilm.cn',
  'reyun.com',
  'popads.net',
  'popcash.net',
  'exoclick.com',
  'propellerads.com',
  'monetag.com',
  'adsterra.com',
  'highperformanceformat.com',
  'topcreativeformat.com',
  'profitabledisplaynetwork.com',
  'acscdn.com',
  'clickadu.com',
  'hilltopads.net',
  'juicyads.com',
  'trafficjunky.com',
  'taboola.com',
  'outbrain.com',
  'mgid.com',
  'adnxs.com',
  'criteo.com',
  'criteo.net',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'amazon-adsystem.com',
  'moatads.com',
  'adsrvr.org',
  'smartadserver.com',
];

export function isMovieBoxAdDomain(rawDomain: string): boolean {
  const d = (rawDomain || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!d) return false;

  if (
    MOVIEBOX_CONTENT_ALLOWLIST.has(d) ||
    d.endsWith('.tranplanet.com') ||
    d.endsWith('.enacdn.net') ||
    d.endsWith('.trasre.com') ||
    d.startsWith('pbcdn') ||
    d.startsWith('pacdn.') ||
    d.startsWith('macdn.') ||
    d.startsWith('hola-api.')
  ) {
    return false;
  }

  if (EXACT_AD_HOSTS.has(d)) return true;

  if (
    (d.endsWith('.aoneroom.com') ||
      d.endsWith('.inmoviebox.com') ||
      d.endsWith('.moviebox.ng') ||
      d.endsWith('.moviebox.ph') ||
      d.endsWith('.moviebox.ac') ||
      d.endsWith('.coihub.com')) &&
    (d.startsWith('ads.') ||
      d.startsWith('ad.') ||
      d.startsWith('adx.') ||
      d.startsWith('adapi.') ||
      d.startsWith('adv.') ||
      d.startsWith('ad-') ||
      d.startsWith('ads-') ||
      d.startsWith('ssp.') ||
      d.startsWith('dsp.') ||
      d.startsWith('rtb.') ||
      d.startsWith('vast.') ||
      d.startsWith('vad.') ||
      d.startsWith('v-ad.') ||
      d.startsWith('video-ad.') ||
      d.startsWith('minigame.') ||
      d.startsWith('game.') ||
      d.startsWith('games.') ||
      d.includes('.ads.') ||
      d.includes('-ad.') ||
      d.includes('adservice'))
  ) {
    return true;
  }

  for (const suffix of BLOCKED_AD_SUFFIXES) {
    if (d === suffix || d.endsWith(`.${suffix}`)) {
      return true;
    }
  }
  return false;
}

export function tryBuildSinkholeDnsWireResponse(query: Buffer): Buffer | null {
  if (!Buffer.isBuffer(query) || query.length < 17 || query.length > 1024) {
    return null;
  }
  let pos = 12;
  const labels: string[] = [];
  while (pos < query.length) {
    const labelLen = query[pos];
    if (labelLen === 0) {
      pos += 1;
      break;
    }
    if ((labelLen & 0xc0) !== 0 || labelLen > 63 || pos + 1 + labelLen > query.length) {
      return null;
    }
    labels.push(query.subarray(pos + 1, pos + 1 + labelLen).toString('ascii').toLowerCase());
    pos += 1 + labelLen;
  }
  if (pos + 4 > query.length) return null;

  const qname = labels.join('.');
  if (!isMovieBoxAdDomain(qname)) return null;

  const qtype = query.readUInt16BE(pos);
  const questionEnd = pos + 4;
  const qSectionLen = questionEnd - 12;
  const extraLen = qtype === 1 ? 16 : qtype === 28 ? 28 : 0;
  const out = Buffer.alloc(12 + qSectionLen + extraLen);

  // Transaction ID + QR=1, RA=1, NOERROR
  out[0] = query[0];
  out[1] = query[1];
  out[2] = 0x80 | (query[2] & 0x01);
  out[3] = 0x80;
  out.writeUInt16BE(1, 4); // QDCOUNT
  out.writeUInt16BE(extraLen > 0 ? 1 : 0, 6); // ANCOUNT
  out.writeUInt16BE(0, 8);
  out.writeUInt16BE(0, 10);

  query.copy(out, 12, 12, questionEnd);

  const ansOff = 12 + qSectionLen;
  if (qtype === 1) {
    out.writeUInt16BE(0xc00c, ansOff);
    out.writeUInt16BE(1, ansOff + 2);
    out.writeUInt16BE(1, ansOff + 4);
    out.writeUInt32BE(60, ansOff + 6);
    out.writeUInt16BE(4, ansOff + 10);
  } else if (qtype === 28) {
    out.writeUInt16BE(0xc00c, ansOff);
    out.writeUInt16BE(28, ansOff + 2);
    out.writeUInt16BE(1, ansOff + 4);
    out.writeUInt32BE(60, ansOff + 6);
    out.writeUInt16BE(16, ansOff + 10);
  }
  return out;
}
