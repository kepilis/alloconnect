'use strict';

// One ordered channel carries the invitation, accepted replay and playback commands.
// The inviter orders playback changes from both participants.
window.watchTogether = (() => {
  const $ = id => document.getElementById(id);
  const limit = 224 * 1024 * 1024;
  const chunk = 16384;
  const channelOptions = { negotiated: true, id: 12, ordered: true };
  let channel, capable = false, session;
  const groupLinks = new Map();
  const dialog = $('watchDialog'), video = $('watchVideo'), ink = $('watchInk');
  const clock = t => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  const status = value => { $('watchStatus').textContent = value; };

  const shell = $('watchShell');
  const resize = $('watchResize');
  const fullButton = $('watchFull');
  const mobileFull = () => dialog.classList.contains('watch-mobile-full');
  const isFull = () => mobileFull() || document.fullscreenElement === shell;
  function updateFullButton() {
    fullButton.textContent = isFull() ? 'В окно' : 'На весь экран';
    fullButton.setAttribute('aria-pressed', String(isFull()));
  }
  function leaveFull() {
    if (mobileFull()) {
      dialog.classList.remove('watch-mobile-full');
      const streamFull = $('remoteScreenWrap').classList.contains('fs');
      alo.fullscreen({ on: streamFull, orientation: streamFull ? fsOrient : 'sensor' });
    } else if (document.fullscreenElement === shell) {
      document.exitFullscreen().catch(() => {});
    }
    updateFullButton();
  }
  function toggleFull() {
    if (session?.phase !== 'watch') return;
    if (isFull()) { leaveFull(); return; }
    if (typeof alo !== 'undefined' && alo.native) {
      dialog.classList.add('watch-mobile-full');
      alo.fullscreen({ on: true, orientation: 'sensor' });
      updateFullButton();
    } else {
      shell.requestFullscreen().catch(() => toast('Не удалось открыть полный экран'));
    }
  }
  fullButton.onclick = toggleFull;
  document.addEventListener('fullscreenchange', updateFullButton);
  window.addEventListener('keydown', e => {
    if (session?.phase !== 'watch' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing) return;
    if (e.target.closest?.('textarea,[contenteditable="true"],input:not([type="range"])')) return;
    const f = e.code === 'KeyF' || e.key.toLowerCase() === 'f';
    if (!f && !(e.key === 'Escape' && isFull())) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (!e.repeat) { if (f) toggleFull(); else leaveFull(); }
  }, true);

  function setSize(width, height) {
    dialog.style.setProperty('--watch-width', Math.min(innerWidth * .96, Math.max(310, width)) + 'px');
    dialog.style.setProperty('--watch-height', Math.min(innerHeight * .95, Math.max(290, height)) + 'px');
  }
  let drag;
  resize.onpointerdown = e => {
    if (e.button !== 0 || drag) return;
    const rect = dialog.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, width: rect.width, height: rect.height };
    resize.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  resize.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    // The modal stays centred, so each edge moves by half the size difference.
    setSize(drag.width + 2 * (e.clientX - drag.x), drag.height + 2 * (e.clientY - drag.y));
  };
  resize.onlostpointercapture = () => { drag = null; };
  resize.onkeydown = e => {
    const offsets = { ArrowRight: [32, 0], ArrowLeft: [-32, 0], ArrowDown: [0, 32], ArrowUp: [0, -32] };
    const delta = offsets[e.key];
    if (!delta) return;
    e.preventDefault();
    setSize(dialog.offsetWidth + delta[0], dialog.offsetHeight + delta[1]);
  };
  function back() {
    if (!session) return false;
    if (isFull()) leaveFull(); else end();
    return true;
  }

  function end(message, notify = true) {
    const s = session;
    if (!s) return;
    if (notify) for (const dc of s.group ? (s.host ? s.viewers.keys() : [s.route]) : [channel]) sendOn(dc, s, 'end');
    session = null;
    clearTimeout(s.timer);
    leaveFull();
    drag = null;
    dialog.classList.remove('watching');
    resize.hidden = fullButton.hidden = true;
    clearInterval(s.pulse);
    for (const state of s.viewers?.values() || []) clearTimeout(state.timer);
    video.onloadedmetadata = video.onerror = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (s.url) URL.revokeObjectURL(s.url);
    dialog.close();
    if (message) toast(message);
  }
  function reset() {
    end('', false);
    if (channel) {
      channel.onmessage = channel.onclose = channel.onerror = channel.onopen = null;
      channel.close();
    }
    channel = null;
    capable = false;
    $('clipWatch').disabled = true;
  }
  function attach(pc) {
    reset();
    const dc = pc.createDataChannel('watch-together-v1', channelOptions);
    channel = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => dc.send(JSON.stringify({ op: 'hello' }));
    dc.onclose = dc.onerror = () => { if (channel === dc) { end('Связь для просмотра закрыта', false); reset(); } };
    dc.onmessage = e => {
      if (channel !== dc) return;
      try {
        if (typeof e.data === 'string') { if (e.data.length <= 32768) receive(JSON.parse(e.data)); }
        else receiveBytes(e.data);
      } catch { end('Не удалось прочитать данные повтора'); }
    };
  }
  function groupAvailable() {
    return [...groupLinks.entries()].filter(([peer, dc]) => peer.connected && !peer.closed && peer.watchCap && dc.readyState === 'open');
  }
  function updateGroupButton() {
    if (G.active && !$('clipModal').classList.contains('hidden')) $('clipWatch').disabled = !groupAvailable().length;
  }
  function attachGroup(peer) {
    const dc = peer.pc.createDataChannel('watch-together-v1', channelOptions);
    groupLinks.set(peer, dc);
    dc.binaryType = 'arraybuffer';
    dc.onopen = updateGroupButton;
    dc.onclose = dc.onerror = () => dropGroup(peer);
    dc.onmessage = ({ data }) => {
      if (!G.active || !peer.connected || peer.closed || !peer.watchCap || groupLinks.get(peer) !== dc) return;
      try {
        if (typeof data === 'string') { if (data.length <= 32768) receiveGroup(peer, dc, JSON.parse(data)); }
        else if (session?.group && session.route === dc) receiveBytes(data);
      } catch {
        if (session?.group && session.route === dc) end('Не удалось прочитать данные повтора');
        else if (session?.group && session.host) removeViewer(session, dc, true);
      }
    };
  }
  function dropGroup(peer) {
    const dc = groupLinks.get(peer);
    if (!dc) return;
    groupLinks.delete(peer);
    dc.onmessage = dc.onopen = dc.onclose = dc.onerror = null;
    dc.close();
    if (session?.group && session.host) removeViewer(session, dc);
    else if (session?.group && session.route === dc) end('Ведущий вышел из просмотра', false);
    updateGroupButton();
  }
  function resetGroup() {
    if (session?.group) end();
    for (const peer of groupLinks.keys()) dropGroup(peer);
  }
  function sendOn(dc, s, op, fields = {}) {
    try { if (dc?.readyState === 'open') { dc.send(JSON.stringify({ id: s.id, op, ...fields })); return true; } } catch { /* связь уже закрывается */ }
    return false;
  }
  function send(op, fields = {}) {
    const s = session;
    if (!s.group) channel.send(JSON.stringify({ id: s.id, op, ...fields }));
    else if (!s.host) sendOn(s.route, s, op, fields);
    else for (const [dc, state] of s.viewers) if (state.phase === 'watch') sendOn(dc, s, op, fields);
  }
  function deadline(s, ms = 60000) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => { if (session === s) end('Время ожидания совместного просмотра истекло'); }, ms);
  }
  function open(id, host, size, time) {
    session = { id, host, size, time, phase: 'invite', frames: [], parts: [], bytes: 0, marks: [], playing: false };
    $('watchPlayer').hidden = true;
    $('watchAccept').hidden = host;
    $('watchExit').textContent = host ? 'Отменить' : 'Отклонить';
    dialog.showModal();
    deadline(session);
    return session;
  }
  function frameAt(frames, t) {
    let lo = 0, hi = frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (frames[mid] <= t + 0.00001) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  }
  function frameTime(frames, i) {
    const k = Math.max(0, Math.min(frames.length - 1, i));
    return frames[k] + Math.min(.001, ((frames[k + 1] ?? frames[k] + .002) - frames[k]) / 2);
  }
  function preview(file, frames = [], group = false) {
    const v = $('clipVideo');
    for (const [id, step] of [['clipPrev', -1], ['clipNext', 1]]) {
      $(id).onclick = () => { v.pause(); v.currentTime = frames.length ? frameTime(frames, frameAt(frames, v.currentTime) + step) : Math.max(0, Math.min(v.duration || 0, v.currentTime + step / 30)); };
    }
    $('clipWatch').disabled = group ? !groupAvailable().length : !capable;
    $('clipWatch').onclick = () => {
      if (session || (group ? !G.active || !groupAvailable().length : !capable)) return;
      if (file.size > limit) { toast('Повтор слишком велик для совместного просмотра'); return; }
      const time = v.currentTime;
      v.pause();
      const s = open(crypto.randomUUID(), true, file.size, time);
      Object.assign(s, { file, frames });
      if (group) {
        s.group = true;
        s.viewers = new Map();
        for (const [, dc] of groupAvailable()) {
          if (!sendOn(dc, s, 'invite', { size: s.size, time })) continue;
          const state = { phase: 'invite' };
          s.viewers.set(dc, state);
          viewerDeadline(s, dc, state);
        }
        if (!s.viewers.size) end('Нет доступных участников для просмотра', false);
        else status('Ждём участников группы');
        return;
      }
      status('Ждём подтверждения друга · ' + clock(time));
      send('invite', { size: file.size, time });
    };
  }
  function viewerDeadline(s, dc, state) {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => removeViewer(s, dc, true), 60000);
  }
  function removeViewer(s, dc, notify = false) {
    const state = s.viewers.get(dc);
    if (!state) return;
    clearTimeout(state.timer);
    s.viewers.delete(dc);
    if (notify) sendOn(dc, s, 'end');
    if (session === s && !s.viewers.size) end('Совместный просмотр завершён', false);
  }
  async function uploadGroup(s, dc, state) {
    state.phase = 'transfer';
    viewerDeadline(s, dc, state);
    const live = () => session === s && s.viewers.get(dc) === state && dc.readyState === 'open';
    try {
      const done = await uploadFile(s, dc, live, () => viewerDeadline(s, dc, state));
      if (!done) return;
      state.phase = 'loading';
      sendOn(dc, s, 'complete');
    } catch { if (session === s) removeViewer(s, dc, true); }
  }

  function startViewer(s, dc, state) {
    if (!s.loaded || !state.ready || state.phase !== 'loading') return;
    if (s.phase !== 'watch') activate(s, s.time);
    const time = video.currentTime;
    sendOn(dc, s, 'start', { time, playing: s.playing });
    for (const mark of s.marks) sendOn(dc, s, 'mark', { frame: mark.frame, points: mark.points });
    state.phase = 'watch';
    clearTimeout(state.timer);
  }

  function receiveGroup(peer, dc, m) {
    if (!m || typeof m !== 'object') return;
    if (m.op === 'invite') {
      if (!validInvite(m)) return;
      if (session) { sendOn(dc, m, 'busy'); return; }
      const s = open(m.id, false, m.size, m.time);
      s.group = true;
      s.route = dc;
      status(`${grpNick(peer.id)} приглашает посмотреть повтор`);
      return;
    }
    const s = session;
    if (!s?.group || m.id !== s.id) return;
    if (!s.host) { if (s.route === dc) receive(m); return; }
    const state = s.viewers.get(dc);
    if (!state) return;
    if (m.op === 'end' || m.op === 'busy') { removeViewer(s, dc); return; }
    if (m.op === 'accept' && state.phase === 'invite') {
      if (s.phase === 'invite') { deadline(s); loadVideo(s, s.file); }
      uploadGroup(s, dc, state);
    } else if (m.op === 'ready' && state.phase === 'loading') {
      state.ready = true;
      startViewer(s, dc, state);
    } else if (m.op === 'mark' && state.phase === 'watch' && validMark(s, m)) {
      s.marks.push({ frame: m.frame, points: m.points });
      for (const [other, viewer] of s.viewers) if (other !== dc && viewer.phase === 'watch') sendOn(other, s, 'mark', { frame: m.frame, points: m.points });
      render();
    }
  }
  function transferring(s) {
    s.phase = 'transfer';
    $('watchAccept').hidden = true;
    $('watchExit').textContent = 'Отменить';
    status('Передача повтора · 0%');
    deadline(s);
  }
  function progress(s, bytes) {
    const percent = Math.floor(100 * bytes / s.size);
    if (s.percent !== percent) {
      s.percent = percent;
      status('Передача повтора · ' + percent + '%');
    }
    deadline(s);
  }
  async function uploadFile(s, dc, live, onProgress) {
    for (let i = 0; i < s.frames.length; i += 512) {
      if (!live() || !sendOn(dc, s, 'frames', { values: s.frames.slice(i, i + 512) })) return false;
    }
    for (let offset = 0; offset < s.size; offset += 256 * 1024) {
      if (!live()) return false;
      const block = await s.file.slice(offset, offset + 256 * 1024).arrayBuffer();
      for (let i = 0; i < block.byteLength; i += chunk) {
        while (live() && dc.bufferedAmount > 256 * 1024) await new Promise((resolve) => setTimeout(resolve, 15));
        if (!live()) return false;
        dc.send(block.slice(i, i + chunk));
      }
      onProgress(offset + block.byteLength);
    }
    return live();
  }
  async function upload(s) {
    transferring(s);
    const dc = channel;
    try {
      const done = await uploadFile(s, dc, () => session === s && dc.readyState === 'open', (n) => progress(s, n));
      if (!done) return;
      send('complete');
      loadVideo(s, s.file);
    } catch { if (session === s) end('Не удалось передать повтор'); }
  }
  function receiveBytes(bytes) {
    const s = session;
    if (!s || s.host || s.phase !== 'transfer') return;
    if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > chunk || s.bytes + bytes.byteLength > s.size) {
      end('Некорректный размер повтора'); return;
    }
    s.parts.push(bytes);
    s.bytes += bytes.byteLength;
    progress(s, s.bytes);
  }
  function loadVideo(s, blob) {
    // The host already holds the File. Release the preview decoder before opening
    // the same clip in a second player alongside the live remote video.
    if (s.host) closeClipPreview();
    s.phase = 'loading';
    s.parts = [];
    status('Открываем видео…');
    s.url = URL.createObjectURL(blob);
    video.onloadedmetadata = () => {
      if (session !== s) return;
      if (!Number.isFinite(video.duration) || video.duration <= 0) { end('Не удалось определить длину повтора'); return; }
      s.loaded = true;
      if (s.host && s.group) for (const [dc, state] of s.viewers) startViewer(s, dc, state);
      else if (s.host) startWhenReady(s);
      else send('ready');
    };
    video.onerror = () => { if (session === s) end('Не удалось открыть видео'); };
    video.src = s.url;
  }
  function startWhenReady(s) {
    if (!s.loaded || !s.remoteReady || s.phase !== 'loading') return;
    send('start', { time: s.time });
    activate(s, s.time);
  }
  function activate(s, time) {
    clearTimeout(s.timer);
    s.phase = 'watch';
    dialog.classList.add('watching');
    dialog.style.setProperty('--watch-aspect', String(video.videoWidth / video.videoHeight || 16 / 9));
    resize.hidden = fullButton.hidden = false;
    $('watchPlayer').hidden = false;
    $('watchExit').textContent = 'Выйти из просмотра';
    $('watchSeek').max = video.duration;
    for (const id of ['watchSeek', 'watchPrev', 'watchNext', 'watchPlay']) $(id).disabled = !!s.group && !s.host;
    status('');
    apply(time, false);
    if (s.host) s.pulse = setInterval(() => {
      if (s.playing && !video.seeking) send('pulse', { time: video.currentTime });
    }, 1500);
  }
  function apply(time, playing) {
    const s = session;
    if (!Number.isFinite(time) || typeof playing !== 'boolean') return;
    s.playing = playing;
    if (!playing) video.pause();
    video.currentTime = Math.min(video.duration, Math.max(0, time));
    if (playing) video.play().catch(err => {
      if (session !== s || !s.playing || err.name === 'AbortError') return;
      if (s.group && !s.host) { $('watchPlay').disabled = false; status('Нажмите ▶ для воспроизведения'); }
      else { command(video.currentTime, false); status('Нажмите ▶ для воспроизведения'); }
    });
    render();
  }
  function command(time, playing) {
    if (session?.phase !== 'watch' || (session.group && !session.host) || !Number.isFinite(time) || typeof playing !== 'boolean') return;
    send(session.host ? 'state' : 'request', { time, playing });
    if (session.host) apply(time, playing);
  }
  function validInvite(m) {
    return typeof m.id === 'string' && m.id.length <= 64 && Number.isSafeInteger(m.size) && m.size > 0 && m.size <= limit && Number.isFinite(m.time) && m.time >= 0;
  }
  function receive(m) {
    if (m.op === 'hello') { if (!session?.group) { capable = true; $('clipWatch').disabled = false; } return; }
    if (m.op === 'invite') {
      if (!validInvite(m)) return;
      if (session) { channel.send(JSON.stringify({ id: m.id, op: 'busy' })); return; }
      open(m.id, false, m.size, m.time);
      status('Друг приглашает посмотреть повтор с ' + clock(m.time));
      return;
    }
    const s = session;
    if (!s || s.id !== m.id) return;
    if (m.op === 'end' || m.op === 'busy') {
      end(m.op === 'busy' ? 'У друга уже открыт просмотр' : s.phase === 'invite' ? 'Приглашение закрыто' : 'Друг вышел из просмотра', false); return;
    }
    if (s.host && s.phase === 'invite' && m.op === 'accept') { upload(s); return; }
    if (!s.host && s.phase === 'transfer') {
      if (m.op === 'frames') {
        if (!Array.isArray(m.values) || m.values.length > 512 || s.frames.length + m.values.length > 32000) throw Error();
        for (const t of m.values) {
          if (!Number.isFinite(t) || t < 0 || t <= (s.frames.at(-1) ?? -1)) throw Error();
          s.frames.push(t);
        }
      }
      if (m.op === 'complete') {
        if (s.bytes !== s.size || !s.frames.length) throw Error();
        loadVideo(s, new Blob(s.parts, { type: 'video/mp4' }));
      }
      return;
    }
    if (s.phase === 'loading') {
      if (s.host && m.op === 'ready') { s.remoteReady = true; startWhenReady(s); }
      if (!s.host && s.loaded && m.op === 'start' && Number.isFinite(m.time)) {
        activate(s, m.time);
        if (s.group && m.playing === true) apply(m.time, true);
      }
      return;
    }
    if (s.phase !== 'watch') return;
    if (s.host && m.op === 'request') command(m.time, m.playing);
    if (!s.host && m.op === 'state') apply(m.time, m.playing);
    if (!s.host && m.op === 'pulse' && s.playing && Number.isFinite(m.time) && Math.abs(video.currentTime - m.time) > .45) video.currentTime = m.time;
    if (m.op === 'mark' && validMark(s, m)) { s.marks.push({ frame: m.frame, points: m.points }); render(); }
  }
  function validMark(s, m) {
    return s.marks.length < 512 && Number.isInteger(m.frame) && m.frame >= 0 && m.frame < s.frames.length &&
      Array.isArray(m.points) && m.points.length >= 2 && m.points.length <= 1024 && !(m.points.length % 2) &&
      m.points.every(n => Number.isFinite(n) && n >= 0 && n <= 1);
  }
  function render() {
    const s = session;
    if (s?.phase !== 'watch') return;
    $('watchPlay').textContent = s.playing && !video.paused ? 'Пауза' : '▶ Играть';
    $('watchSeek').value = video.currentTime;
    $('watchClock').textContent = clock(video.currentTime) + ' / ' + clock(video.duration);
    const rect = video.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    ink.width = Math.round(rect.width * devicePixelRatio);
    ink.height = Math.round(rect.height * devicePixelRatio);
    const ctx = ink.getContext('2d');
    ctx.strokeStyle = '#ffb52b'; ctx.lineWidth = 3 * devicePixelRatio; ctx.lineCap = ctx.lineJoin = 'round';
    if (s.playing) return;
    const frame = frameAt(s.frames, video.currentTime);
    for (const mark of [...s.marks, s.stroke]) {
      if (!mark || mark.frame !== frame) continue;
      const p = mark.points;
      ctx.beginPath();
      ctx.moveTo(p[0] * ink.width, p[1] * ink.height);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i] * ink.width, p[i+1] * ink.height);
      if (p.length === 2) ctx.lineTo(p[0] * ink.width + 1, p[1] * ink.height);
      ctx.stroke();
    }
  }
  function point(e) {
    const r = ink.getBoundingClientRect();
    return [[e.clientX - r.left, r.width], [e.clientY - r.top, r.height]].map(([n, d]) => Math.round(Math.min(1, Math.max(0, n/d)) * 10000) / 10000);
  }
  ink.onpointerdown = e => {
    const s = session;
    if (s?.phase !== 'watch' || s.playing || s.stroke || s.marks.length >= 512) return;
    ink.setPointerCapture(e.pointerId);
    s.stroke = { frame: frameAt(s.frames, video.currentTime), points: point(e), pointer: e.pointerId };
    render();
  };
  ink.onpointermove = e => {
    const p = session?.stroke;
    if (p?.pointer === e.pointerId && p.points.length < 1024) { p.points.push(...point(e)); render(); }
  };
  ink.onpointerup = e => {
    const s = session, p = s?.stroke;
    if (p?.pointer !== e.pointerId) return;
    s.stroke = null;
    s.marks.push(p);
    send('mark', { frame: p.frame, points: p.points });
    render();
  };
  ink.onpointercancel = () => { if (session) session.stroke = null; render(); };
  $('watchAccept').onclick = () => {
    const s = session;
    if (s?.phase !== 'invite' || s.host) return;
    if (!$('clipModal').classList.contains('hidden')) closeClipPreview();
    transferring(s); send('accept');
  };
  $('watchExit').onclick = () => end();
  dialog.oncancel = e => { e.preventDefault(); back(); };
  $('watchPlay').onclick = () => {
    if (session?.group && !session.host) {
      video.play().then(() => { $('watchPlay').disabled = true; status(''); }).catch(() => {});
    } else if (session) command(video.ended ? 0 : video.currentTime, !session.playing);
  };
  $('watchSeek').onchange = e => command(Number(e.target.value), false);
  for (const [id, delta] of [['watchPrev', -1], ['watchNext', 1]]) {
    $(id).onclick = () => command(frameTime(session.frames, frameAt(session.frames, video.currentTime) + delta), false);
  }
  video.ontimeupdate = video.onseeked = render;
  video.onended = () => { if (session?.host) command(video.duration, false); };
  new ResizeObserver(render).observe(video);
  return { attach, reset, preview, back, attachGroup, dropGroup, resetGroup, updateGroupButton };
})();
