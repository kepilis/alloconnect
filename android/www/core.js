'use strict';
/* =========================================================
   Общая логика соединения alloconnect — перенесена из десктопного renderer.js 1.10.2
   без изменений протокола: коды ALOI./ALOA. (ник\nSDP → deflate-raw → base64url),
   чистка SDP, стерео-Opus, подсказки битрейта, STUN основной → альтернативный, сбор адресов.
   Зависит от: STUN_LISTS (stun-lists.js), settings(), L() — задаются в app.js.
   ========================================================= */

const GATHER_TIMEOUT = 5000;     // сколько ждать сбора адресов перед выдачей кода (максимум)
const STUN_FALLBACK_MS = 2500;   // основной STUN молчит столько — переходим на альтернативный

/* ---------- Упаковка SDP в короткий текстовый код ---------- */
function b64uEnc(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64uDec(str) {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function deflate(text) {
  const st = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(st).arrayBuffer());
}
async function inflate(bytes) {
  const st = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(st).text();
}

// Выкидываем из SDP строки, без которых соединение спокойно обходится
function minifySdp(sdp) {
  const drop = [
    /^a=extmap:\d+ urn:3gpp:video-orientation/,
    /^a=extmap:\d+ http:\/\/www\.webrtc\.org\/experiments\/rtp-hdrext\/(playout-delay|video-content-type|video-timing|color-space)/,
    /^a=extmap:\d+ urn:ietf:params:rtp-hdrext:toffset/,
    /^a=extmap:\d+ urn:ietf:params:rtp-hdrext:sdes:(rtp-stream-id|repaired-rtp-stream-id)/,
    /^a=candidate:.* typ host .*(fe80|::1)/i,
  ];
  return sdp.split(/\r?\n/).filter((l) => l && !drop.some((re) => re.test(l))).join('\r\n') + '\r\n';
}

// Просим у собеседника стерео-звук (для звука игр/видео в демонстрации)
function opusStereo(sdp) {
  const pts = [...sdp.matchAll(/^a=rtpmap:(\d+) opus\/48000\/2/gm)].map((m) => m[1]);
  let out = sdp;
  for (const pt of pts) {
    out = out.replace(new RegExp(`^(a=fmtp:${pt} [^\\r\\n]*)`, 'gm'), (line) =>
      (/stereo=1/.test(line) ? line : line + ';stereo=1;sprop-stereo=1;maxaveragebitrate=128000'));
  }
  return out;
}

/* ---------- Подсказки битрейта: стрим сразу стартует не мыльным ---------- */
function bitrateHints(sdp) {
  const lines = sdp.split('\r\n');
  const pts = new Set();
  for (const l of lines) {
    const m = /^a=rtpmap:(\d+) (H264|H265|VP8|VP9|AV1)\//.exec(l);
    if (m) pts.add(m[1]);
  }
  const minK = Math.max(300, Math.min(8000, Number(settings().minKbps) || 2500));
  const hint = `x-google-start-bitrate=${Math.max(4000, minK)};x-google-min-bitrate=${minK}`;
  const out = [];
  const hasFmtp = new Set(lines.map((l) => (/^a=fmtp:(\d+) /.exec(l) || [])[1]).filter(Boolean));
  for (const l of lines) {
    const f = /^a=fmtp:(\d+) (.*)$/.exec(l);
    if (f && pts.has(f[1]) && !/x-google-start-bitrate/.test(l)) { out.push(`${l};${hint}`); continue; }
    out.push(l);
    const r = /^a=rtpmap:(\d+) /.exec(l);
    if (r && pts.has(r[1]) && !hasFmtp.has(r[1])) out.push(`a=fmtp:${r[1]} ${hint}`);
  }
  return out.join('\r\n');
}

async function packCode(kind, sdp, nick) {
  const payload = (nick || '').replace(/\n/g, ' ').slice(0, 24) + '\n' + bitrateHints(opusStereo(minifySdp(sdp)));
  return `ALO${kind}.` + b64uEnc(await deflate(payload));
}

async function unpackCode(text) {
  const t = String(text || '').replace(/\s+/g, '');
  const m = /ALO([IA])\.([A-Za-z0-9_-]+)/.exec(t);
  if (!m) throw new Error('Это не код alloconnect — скопируй его целиком');
  let raw;
  try { raw = await inflate(b64uDec(m[2])); } catch { throw new Error('Код повреждён или скопирован не полностью'); }
  const nl = raw.indexOf('\n');
  const nick = raw.slice(0, nl);
  const sdp = raw.slice(nl + 1);
  if (!sdp.startsWith('v=0')) throw new Error('Код повреждён или скопирован не полностью');
  return { kind: m[1], nick, sdp };
}

/* ---------- STUN: основной список → (если молчит) альтернативный; свои — вместо всех ---------- */
function stunPlan() {
  const o = settings();
  if (o.noStun) return [{ name: 'off', urls: [] }];
  const custom = STUN_LISTS.parse(o.stunCustom);
  if (custom.length) return [{ name: 'custom', urls: custom }];
  if (o.stunAlt) return [{ name: 'alt', urls: STUN_LISTS.alt }];
  return [{ name: 'primary', urls: STUN_LISTS.primary }, { name: 'alt', urls: STUN_LISTS.alt }];
}
const STUN_NAME = { primary: 'основные', alt: 'альтернативные', custom: 'свои', off: 'выключен' };
const stunHost = (url) => String(url || '').replace(/^stuns?:/, '').replace(/\?.*$/, '');
let lastStun = null; // { list, first, ok, at } — для диагностики в настройках

let reserveIceServers = [], reserveRelayUrl = null;
function hasTurn(servers) {
  return servers.some(server => [].concat(server?.urls || []).some(url => /^turns?:.+/i.test(url)));
}
function rtcConfig(urls = stunPlan()[0].urls) {
  const o = settings();
  const iceServers = [...reserveIceServers];
  if (urls.length) iceServers.push({ urls });
  if (o.turnUrl) iceServers.push({ urls: o.turnUrl, username: o.turnUser, credential: o.turnPass });
  if (o.relay && !hasTurn(iceServers)) throw new Error('Для режима «Только через TURN» укажите TURN-сервер');
  return {
    iceServers,
    iceTransportPolicy: o.relay ? 'relay' : 'all',
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
  };
}

/* Сбор адресов для кода. Для SDP оставляем короткое окно другим маршрутам после первого пригодного адреса.
   С TURN ждём ещё и адрес TURN. Подписываться нужно ДО setLocalDescription. */
function gatherCandidates(pc, { canFallback = false, stunCount = 0, firstUsable = false } = {}) {
  const t0 = Date.now();
  const o = settings();
  const reserveTurn = hasTurn(reserveIceServers);
  const wantRelay = !!o.turnUrl || reserveTurn;
  const relayOnly = !!o.relay;
  let srflx = null, srflxIp = null, relay = false, done = false, publicHost = false;
  const errs = new Set();
  let tReady = null;
  return new Promise((resolve) => {
    const finish = (why, fallback = false) => {
      if (done) return;
      done = true;
      pc.removeEventListener('icecandidate', onCand);
      pc.removeEventListener('icecandidateerror', onErr);
      pc.removeEventListener('icegatheringstatechange', onState);
      clearTimeout(tFall); clearTimeout(tMax); clearTimeout(tReady);
      resolve({ srflx: !!srflx, first: srflx, srflxIp, relay, why, fallback, ms: Date.now() - t0 });
    };
    const allStunFailed = () => stunCount > 0 && errs.size >= stunCount;
    const onCand = (e) => {
      const c = e.candidate;
      if (!c) return;
      if (c.type === 'host' && isPublicIp(c.address)) publicHost = true;
      if (c.type === 'srflx' && !srflx) {
        srflx = c.url || e.url || 'stun';
        srflxIp = c.address || null;
        if (firstUsable && (!wantRelay || relay)) finish('srflx');
      } else if (c.type === 'relay') {
        relay = true;
        if (relayOnly || (firstUsable && (srflx || !stunCount))) finish('relay');
      }
      // Сохраняем быстрый рабочий путь: после первого пригодного адреса даём
      // короткое окно остальным интерфейсам, без ожидания молчащих STUN.
      if (!firstUsable && !relayOnly && (wantRelay ? relay : (srflx || publicHost))) {
        clearTimeout(tReady);
        tReady = setTimeout(() => finish('ready'), 150);
      }
    };
    const onErr = (e) => {
      if (/^stuns?:/.test(e.url || '')) errs.add(e.url);
      if (!srflx && !relay && !relayOnly && !publicHost && canFallback && allStunFailed()) finish('all-failed', true);
    };
    const onState = () => {
      if (pc.iceGatheringState !== 'complete') return;
      finish('complete', !srflx && !relay && !relayOnly && canFallback && stunCount > 0 && !publicHost);
    };
    pc.addEventListener('icecandidate', onCand);
    pc.addEventListener('icecandidateerror', onErr);
    pc.addEventListener('icegatheringstatechange', onState);
    const tFall = canFallback && stunCount && !relayOnly ? setTimeout(() => { if (!srflx && !relay && !publicHost) finish('timeout', true); }, STUN_FALLBACK_MS) : null;
    const tMax = setTimeout(() => finish('max-timeout'), wantRelay ? Math.max(GATHER_TIMEOUT, 15000) : GATHER_TIMEOUT);
  });
}

// белый (публичный) IPv4/IPv6 прямо на сетевой карте
function isPublicIp(ip) {
  if (!ip || /\.local$/i.test(ip)) return false;
  if (ip.includes(':')) return !/^(fe80|fc|fd|::1|::$)/i.test(ip);
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => Number.isNaN(x))) return false;
  if (p[0] === 10 || p[0] === 127 || p[0] === 0 || p[0] >= 224) return false;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
  if (p[0] === 192 && p[1] === 168) return false;
  if (p[0] === 169 && p[1] === 254) return false;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
  if (p[0] === 25 || p[0] === 26) return false;
  if ((p[0] === 192 && p[1] === 0 && p[2] === 2) || (p[0] === 198 && p[1] === 51 && p[2] === 100) || (p[0] === 203 && p[1] === 0 && p[2] === 113)) return false;
  return true;
}

// какой список STUN сейчас отвечает: пробное соединение, ни с кем не связанное (для отвечающей стороны)
async function probeStunPlan(label, plan) {
  if (plan.length < 2) return plan[0];
  const pc = new RTCPeerConnection(rtcConfig(plan[0].urls));
  pc.createDataChannel('probe');
  const g = gatherCandidates(pc, { canFallback: true, stunCount: plan[0].urls.length, firstUsable: true });
  try { await pc.setLocalDescription(await pc.createOffer()); } catch { /* */ }
  const r = await g;
  try { pc.close(); } catch { /* */ }
  L('stun', { for: label, probe: plan[0].name, srflx: r.srflx, firstReply: r.first ? stunHost(r.first) : null, why: r.why, ms: r.ms });
  if (!r.fallback) return plan[0];
  L('stun', { for: label, switching: plan[1].name, reason: r.why });
  return plan[1];
}

// создать соединение и собрать адреса (см. десктоп): приглашающий может пересоздать соединение
// с альтернативным STUN, отвечающий — нет (сначала проба, потом одно соединение)
async function gatherWithFallback(label, make, prep, alive, { answer = false } = {}) {
  if (!settings().relayUrl || settings().relayUrl !== reserveRelayUrl) reserveIceServers = [];
  reserveRelayUrl = settings().relayUrl;
  if (reserveRelayUrl) {
    try { const supplied = (await alo.relayIce?.())?.iceServers; if (Array.isArray(supplied) && supplied.length) reserveIceServers = supplied; } catch { /* Direct paths remain available. */ }
  }
  let plan = stunPlan();
  if (answer && plan.length > 1) plan = [await probeStunPlan(label, plan)];
  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    const canFallback = i < plan.length - 1;
    const pc = make(rtcConfig(step.urls));
    const g = gatherCandidates(pc, { canFallback, stunCount: step.urls.length });
    await prep(pc);
    const r = await g;
    L('stun', { for: label, list: step.name, servers: step.urls.length, srflx: r.srflx, firstReply: r.first ? stunHost(r.first) : null, why: r.why, ms: r.ms });
    if (!r.fallback || !alive(pc)) {
      if (step.urls.length) lastStun = { list: step.name, first: r.first ? stunHost(r.first) : null, ok: r.srflx, at: Date.now() };
      return { pc, list: step.name, r };
    }
    L('stun', { for: label, switching: plan[i + 1].name, reason: r.why });
    try { pc.close(); } catch { /* */ }
  }
  return null;
}

function stunCountOf(pc) {
  try { return (pc.getConfiguration().iceServers || []).reduce((n, s) => n + [].concat(s.urls).filter((u) => /^stuns?:/.test(u)).length, 0); } catch { return 0; }
}

function countCandidates(sdp) {
  const c = { host: 0, srflx: 0, relay: 0 };
  for (const m of sdp.matchAll(/typ (host|srflx|relay)/g)) c[m[1]]++;
  return c;
}

/* ---------- Кодеки: тот же порядок, что у десктопа ---------- */
const CODECS = {
  AV1: 'video/AV1',
  H265: 'video/H265',
  H264: 'video/H264;profile-level-id=42e01f;packetization-mode=1',
  VP9: 'video/VP9',
  VP8: 'video/VP8',
};

function preferCodecs(tx) {
  try {
    const ac = RTCRtpReceiver.getCapabilities('audio').codecs;
    const opus = ac.filter((c) => /opus/i.test(c.mimeType));
    const red = ac.filter((c) => /audio\/red/i.test(c.mimeType));
    if (opus.length) {
      tx.mic.setCodecPreferences([...red, ...opus]);
      tx.saudio.setCodecPreferences(opus);
    }
    const vc = RTCRtpReceiver.getCapabilities('video').codecs;
    const rank = (c) => {
      const f = c.sdpFmtpLine || '';
      if (c.mimeType === 'video/H264' && /packetization-mode=1/.test(f) && /42e01f/.test(f)) return 1;
      if (c.mimeType === 'video/H265') return 2;
      if (c.mimeType === 'video/AV1') return 3;
      if (c.mimeType === 'video/VP9' && (!f || /profile-id=0/.test(f))) return 4;
      if (c.mimeType === 'video/VP8') return 5;
      return 0;
    };
    const main = vc.filter((c) => rank(c) > 0).sort((a, b) => rank(a) - rank(b));
    const rtx = vc.filter((c) => c.mimeType === 'video/rtx');
    const fec = vc.filter((c) => /video\/(red|ulpfec|flexfec-03)/i.test(c.mimeType));
      if(SCREEN_COMPAT.codec==='VP8'&&!SCREEN_COMPAT.perSender){const vp8=vc.filter(c=>c.mimeType==='video/VP8');if(vp8.length){tx.video.setCodecPreferences([...vp8,...rtx,...fec]);return;}}
    if (main.length) tx.video.setCodecPreferences([...main, ...rtx, ...fec]);
  } catch (e) {
    console.warn('codec prefs', e);
  }
}

// что умеет телефон: декодирование (для выбора кодека стрима на ПК) и кодирование
async function detectCaps() {
  const caps = { enc: {}, dec: {} };
  const video = { width: 2560, height: 1440, bitrate: 12_000_000, framerate: 60 };
  for (const [name, ct] of Object.entries(CODECS)) {
    for (const kind of ['enc', 'dec']) {
      try {
        const fn = kind === 'enc' ? 'encodingInfo' : 'decodingInfo';
        const i = await navigator.mediaCapabilities[fn]({ type: 'webrtc', video: { contentType: ct, ...video } });
        caps[kind][name] = i.supported ? (i.powerEfficient ? 'hw' : 'sw') : 'no';
      } catch { caps[kind][name] = 'no'; }
    }
  }
  return caps;
}
