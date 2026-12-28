'use strict';
/* Мост к телефону. На Android — плагин Alo (Capacitor), в автотестах на ПК — window.AloTest
   (тот же набор методов поверх настоящего net-friends.js). */
// A fragmented packet is copied once. Repeated concatenation made large JPEG frames quadratic.
function makeScreenPacketReader(onMsg) {
  const header = new Uint8Array(16);
  let head = 0, payload = null, used = 0, length = 0, type, flags, timestamp;
  return (chunk) => {
    const u = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    let offset = 0;
    while (offset < u.length) {
      if (head < 16) {
        const n = Math.min(16 - head, u.length - offset);
        header.set(u.subarray(offset, offset + n), head); head += n; offset += n;
        if (head < 16) return;
        const dv = new DataView(header.buffer);
        length = dv.getUint32(4, true);
        if (length > 16 * 1024 * 1024) throw Error('screen packet too large');
        type = header[0]; flags = header[1]; timestamp = Number(dv.getBigInt64(8, true));
        if (!length) { head = 0; onMsg(type, flags, timestamp, new Uint8Array(0)); continue; }
      }
      if (!payload && u.length - offset >= length) {
        const data = u.subarray(offset, offset + length); offset += length; head = 0;
        onMsg(type, flags, timestamp, data); continue;
      }
      if (!payload) payload = new Uint8Array(length);
      const n = Math.min(length - used, u.length - offset);
      payload.set(u.subarray(offset, offset + n), used); used += n; offset += n;
      if (used === length) {
        const data = payload; payload = null; used = 0; head = 0;
        onMsg(type, flags, timestamp, data);
      }
    }
  };
}
const alo = (() => {
  const native = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.registerPlugin('Alo') : null;
  const impl = native || window.AloTest || null;
  const noop = async () => ({});
  const call = (name) => async (arg) => {
    if (!impl || !impl[name]) return {};
    try { return (await impl[name](arg || {})) || {}; } catch (e) { if (arg?.inviteFile) throw e; console.warn('alo.' + name, e?.message || e); return {}; }
  };
  const api = {
    native: !!native,
    on(ev, fn) { if (impl?.addListener) impl.addListener(ev, fn); },
    log: (tag, data) => { try { impl?.log?.({ tag, data }); } catch { /* */ } },
    // поток показа экрана (видео + звук телефона, формат — в ScreenCap.java): на телефоне — с адреса,
    // который отдаёт MainActivity, на стенде — кусками через preload. onMsg(тип, флаги, время мкс, данные)
    screenStream(onMsg) {
      let closed = false, reader = null;
      const createFeed = () => makeScreenPacketReader((...args) => { if (!closed) onMsg(...args); });
      let feed = createFeed();
      if (native) {
        (async () => {
          // поток оборвался, а показ ещё идёт — открываем заново (телефон начнёт с формата и ключевого кадра)
          while (!closed) {
            try {
              const r = await fetch('/_alo/screen/stream', { cache: 'no-store' });
              if (r.status !== 200) break;
              reader = r.body.getReader();
              feed = createFeed();
              for (;;) { const { done, value } = await reader.read(); if (done || closed) break; feed(value); }
            } catch (e) { if (!closed) console.warn('screen stream', e?.message || e); }
            if (!closed) await new Promise((res) => setTimeout(res, 300));
          }
        })();
      } else if (impl?.addListener) {
        impl.addListener('screenData', (d) => feed(d));
      }
      return { close() { closed = true; try { reader?.cancel(); } catch { /* */ } } };
    },
  };
  for (const m of ['accountLabSyncPoll','accountLabSyncCommit','accountLabAssetInfo','accountLabAssetWrite','accountRecoveryReset','accountLabHistoryRead','accountLabHistoryWrite','accountLabRead','accountLabWrite','accountLabUpsert','accountLabInfo','youtubeState','youtubeLogin','youtubeLogout','youtubeImport','youtubeDownload','youtubeCancel','youtubeRelease','inboxState','inboxAck','presenceGet', 'presenceSet', 'presenceTouch', 'outboxState', 'outboxAck', 'friendsInfo', 'directInviteSend', 'contactListen', 'contactSend', 'friendsContact', 'friendsAdd', 'friendsRemove', 'friendsRename', 'friendsSend', 'friendsProbe', 'friendsCallPath', 'friendsProof',
    'netConfig', 'relayIce', 'takePendingCall', 'clearPendingCall', 'callState', 'setOnlineBg', 'status', 'requestNotifications', 'requestMic',
    'hideKeyboard', 'requestCam', 'camState', 'openSettings', 'audioRoute', 'fullscreen', 'keepScreenOn', 'moveToBack', 'copy', 'paste', 'share', 'shareLog',
    'screenStart', 'screenStop', 'screenKey', 'saveStart', 'saveChunk', 'saveEnd', 'notifyMsg',
    'updGet', 'updDownload', 'updInstall', 'sharedTake', 'overlayShow', 'overlayHide', 'overlayMsg', 'overlayChunk', 'overlayProbe',
    'fcMake', 'fcParse', 'fcUse', 'fcAccept', 'fcDecline', 'fcCancel', 'fcPending', 'friendsNick', 'aiModelGet', 'webMedia']) api[m] = impl ? call(m) : noop;
  // «Поделиться» из других приложений: на телефоне файлы забираются по адресу (без base64 через мост), на стенде — base64
  api.takeShared = async () => {
    const r = await api.sharedTake();
    const files = [];
    for (const f of r.files || []) {
      try {
        const blob = native ? await (await fetch('/_alo/shared/' + encodeURIComponent(f.key), { cache: 'no-store' })).blob()
          : new Blob([Uint8Array.from(atob(f.b64 || ''), (c) => c.charCodeAt(0))]);
        files.push(new File([blob], f.name || 'файл', { type: f.mime || blob.type || 'application/octet-stream' }));
      } catch (e) { console.warn('shared', e?.message || e); }
    }
    return { files, text: r.text || '', tooBig: !!r.tooBig };
  };
  return api;
})();
