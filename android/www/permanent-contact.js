'use strict';

(() => {
  const net = contactPhone;
  const files = window.FindMeFile;
  const service = new DirectCallInvite.DirectInvite((ip, port, packet) =>
    net.directInviteSend({ ip, port, packet }).catch(() => {}));
  net.onDirectInvite(packet => service.receive(packet).catch(() => {}));
  const storage = 'alloconnect.permanent-contacts.v1';
  const peers = new Map();
  const finished = new Map();
  const dialog = $('contactPrompt');
  let own, current, choosing, sharing = false;
  try {
    const saved = JSON.parse(localStorage.getItem(storage));
    if (saved?.own) own = files.permanent(saved.own);
    for (const card of saved?.peers || []) peers.set(card.id, files.permanent(card));
  } catch { /* An empty profile has no contact yet. */ }

  function button(text, fn) {
    const el = document.createElement('button');
    el.className = 'btn small';
    el.textContent = text;
    el.onclick = fn;
    return el;
  }
  function render() {
    const list = $('permanentContacts');
    list.replaceChildren();
    if (own) list.append(button('Отозвать мой контакт', revoke));
    for (const peer of peers.values()) {
      list.append(button('Позвонить ' + peer.nick, () => choose(peer)));
    }
  }
  function save() {
    localStorage.setItem(storage, JSON.stringify({ own, peers: [...peers.values()] }));
    render();
  }
  function revoke() {
    if (current) end(current, 'cancel');
    own = null;
    save();
    net.contactListen(false);
    toast('Все копии прежнего контакта отозваны');
  }
  async function localCard() {
    const info = await net.friendsInfo();
    const targets = (info?.addrs || []).filter(a => a.port > 0).slice(0, 6).map(a => [a.ip, a.port]);
    if (!info?.id || !targets.length) throw Error('Сеть ещё не готова. Повтори через несколько секунд.');
    const card = files.permanent({ v: 1, id: info.id, token: own?.id === info.id ? own.token : files.newToken(),
      nick: $('nick').value.trim() || 'Без имени', targets });
    own = card;
    save();
    await net.contactListen(true);
    return card;
  }
  function withRoutes(card, extra) {
    const unique = new Map();
    for (const r of [...extra, ...card.targets]) unique.set(r.join(':'), r);
    return { ...card, targets: [...unique.values()].slice(0, 6) };
  }
  function remember(a) {
    peers.set(a.peer.id, a.peer);
    save();
  }
  function send(peer, message) {
    return net.contactSend({ id: peer.id, routes: peer.targets.map(([ip,port]) => ({ ip, port })),
      message: { ...message, token: peer.token } }).catch(() => {});
  }
  function emit(a, kind, extra = {}) {
    return send(a.peer, { kind, cid: a.cid, ...extra });
  }
  function busy() {
    return grpBusy() || !!G.invite || ['findMePrompt','inviteFilePrompt','directInvitePrompt'].some(id => $(id).open);
  }
  function panel(text, primary, action, group, close) {
    $('contactText').textContent = text;
    $('contactPrimary').hidden = !primary;
    $('contactPrimary').textContent = primary || '';
    $('contactPrimary').onclick = action;
    $('contactGroup').hidden = !group;
    $('contactGroup').onclick = group;
    $('contactClose').textContent = close;
    if (!dialog.open) dialog.showModal();
  }
  function closePanel() { choosing = null; if (dialog.open) dialog.close(); }
  function choose(peer) {
    if (current || busy()) { toast('Сначала заверши текущий звонок'); return; }
    if (peer.id === own?.id) { toast('Это твой контакт'); return; }
    choosing = peer;
    const start = group => dial(peer, group).catch(e => toast(e.message));
    panel(peer.nick + ' · постоянный контакт', 'Позвонить ' + peer.nick, () => start(false), () => start(true), 'Закрыть');
  }
  window.openPermanentContact = async text => {
    const card = files.readContact(text);
    if ((await net.friendsInfo())?.id === card.id) { toast('Это твой контакт'); return; }
    choose(withRoutes(card, (peers.get(card.id)?.targets || []).slice(0, 1)));
  };
  $('contactShare').onclick = async () => {
    if (sharing) return;
    sharing = true;
    try {
      const me = await localCard();
      if (await net.saveInvite(files.writeContact(me), me.nick)) toast('Контакт действует до отзыва');
    } catch (e) { toast(e.message); } finally { sharing = false; }
  };

  function dismiss() {
    if (current) end(current, current.phase === 'incoming' ? 'decline' : 'cancel');
    else closePanel();
  }
  $('contactClose').onclick = dismiss;
  dialog.oncancel = e => { e.preventDefault(); dismiss(); };
  function end(a, reason, notice) {
    if (current !== a) return;
    if (reason && own) emit(a, reason);
    finished.set(a.cid, Date.now() + 60000);
    clearInterval(a.timer);
    current = null;
    closePanel();
    stopRing();
    if (a.guest) service.close(a.guest);
    if (a.host && !a.host.completed) service.close(a.host);
    if (a.active?.() && !a.completed) {
      if (a.group) grpLeave(); else leaveCall();
    }
    if (notice) toast(notice);
  }
  function tick(a) {
    if (current !== a) return;
    if (Date.now() > a.deadline) {
      end(a, 'cancel', 'Нет соединения. Можно передать свой контакт или попросить свежую копию.');
      return;
    }
    if (a.phase === 'outgoing') emit(a, 'ring', { card: own, group: a.group });
    if (a.phase === 'accepted') emit(a, 'accept');
    if (a.phase === 'offering') {
      if (!a.active()) { end(a, 'cancel'); return; }
      emit(a, 'offer', { text: a.text });
    }
  }
  function begin(peer, cid, group, phase) {
    const a = { peer, cid, group, phase, deadline: Date.now() + 45000 };
    current = a;
    choosing = null;
    a.timer = setInterval(() => tick(a), 900);
    return a;
  }
  async function dial(peer, group) {
    if (current || busy() || choosing !== peer) return;
    await localCard();
    if (current || busy() || choosing !== peer) return;
    const a = begin(peer, files.newToken(), group, 'outgoing');
    panel('Вызываем ' + peer.nick + '…', null, null, null, 'Отменить');
    tick(a);
  }
  function incoming(peer, msg) {
    if (current?.phase === 'outgoing' && current.peer.id === peer.id) {
      current.peer = withRoutes(current.peer, peer.targets);
      if (own.id < peer.id) return;
      end(current, 'cancel');
    }
    if (current || busy() || (choosing && choosing.id !== peer.id)) {
      send(peer, { kind: 'busy', cid: msg.cid });
      return;
    }
    const a = begin(peer, msg.cid, msg.group, 'incoming');
    panel(peer.nick + (a.group ? ' приглашает в групповой звонок' : ' звонит'), 'Принять', () => {
      if (current !== a || busy()) { end(a, 'busy'); return; }
      a.phase = 'accepted';
      a.deadline = Date.now() + 45000;
      stopRing();
      panel('Соединяемся…', null, null, null, 'Отменить');
      tick(a);
    }, null, 'Отклонить');
    if (myPresence !== 'dnd') startRing('in');
    if (document.hidden && myPresence !== 'dnd') alo.notifyMsg({ nick: peer.nick, text: 'Входящий звонок' });
  }

  async function offer(a) {
    a.phase = 'preparing';
    a.deadline = Date.now() + 45000;
    closePanel();
    if (busy()) { end(a, 'busy'); return; }
    if (a.group) await grpManualCreate(); else await startInvite();
    const pending = a.group ? G.manualPending : S.pc;
    a.active = () => !!pending && (a.group ? G.active && G.manualPending === pending :
      S.pc === pending && S.role === 'host' && pending.signalingState === 'have-local-offer');
    if (current !== a) {
      if (a.active()) { if (a.group) grpLeave(); else leaveCall(); }
      return;
    }
    if (!a.active()) { end(a, 'cancel'); return; }
    const me = await localCard();
    if (current !== a) return;
    const hosted = await service.host($(a.group ? 'frGroupManualOffer' : 'offerOut').value,
      me.targets, a.active, async answer => {
        if (current !== a || !a.active()) return;
        a.phase = 'joining';
        if (a.group) await grpManualApply(answer); else await applyAnswer(answer);
        if (current === a) watchConnection(a);
      });
    if (current !== a) { service.close(hosted.session); return; }
    a.text = hosted.text;
    a.host = hosted.session;
    a.phase = 'offering';
    tick(a);
  }
  async function join(a, text, route) {
    const invite = DirectCallInvite.parse(text);
    if (!invite || invite.group !== a.group || busy()) return;
    a.phase = 'joining';
    invite.targets = withRoutes(invite, [route]).targets;
    const guest = await service.guest(invite);
    if (current !== a) { service.close(guest); return; }
    a.guest = guest;
    const code = await service.getOffer(guest);
    if (current !== a) return;
    if (!code || busy()) { end(a, 'cancel', 'Не удалось получить приглашение'); return; }
    closePanel();
    const deliver = (answer, active) => service.sendAnswer(guest, answer, () => current === a && active());
    if (a.group) {
      const { gid } = await grpManualRead(code, 'I');
      if (current !== a || busy()) return;
      a.active = () => G.active && G.gid === gid;
      await grpManualJoin(code, deliver);
      if (current !== a && a.active()) grpLeave();
    } else {
      showStep('stepGuest');
      $('offerIn').value = code;
      const joining = makeAnswer(code, deliver);
      const setup = S.callSetup;
      a.active = () => !!setup && S.callSetup === setup;
      await joining;
    }
    if (current === a) watchConnection(a);
  }
  function watchConnection(a) {
    clearInterval(a.timer);
    const check = () => {
      if (current !== a) return;
      const connected = a.group ? G.peers.get(a.peer.id)?.connected : S.connected && S.peerIdent?.id === a.peer.id;
      if (connected) { a.completed = true; remember(a); end(a); }
      else if (!grpBusy() || Date.now() > a.deadline) end(a, 'cancel');
    };
    a.timer = setInterval(check, 200);
    check();
  }

  net.onContactSignal(async ({ id, msg, route }) => {
    if (!own || id === own.id || msg.token !== own.token) return;
    let a = current;
    try {
      if (msg.kind === 'probe' || msg.kind === 'route') {
        const known = peers.get(id);
        if (!known) return;
        if (!known.targets.some(r => r[0] === route[0] && r[1] === route[1])) {
          peers.set(id, withRoutes(known, [route])); save();
        }
        if (msg.kind === 'probe') send(peers.get(id), { kind: 'route' });
        return;
      }
      if (typeof msg.cid !== 'string' || !/^[\w-]{32}$/.test(msg.cid) || finished.has(msg.cid)) return;
      if (msg.kind === 'ring') {
        const card = files.permanent(msg.card);
        if (card.id !== id || typeof msg.group !== 'boolean') return;
        if (a?.cid === msg.cid && a.peer.id === id) return;
        incoming(withRoutes(card, [route]), msg);
        return;
      }
      if (!a || a.cid !== msg.cid || a.peer.id !== id) return;
      a.peer = withRoutes(a.peer, [route]);
      if (['busy','cancel','decline'].includes(msg.kind)) {
        end(a, null, { busy: 'Собеседник занят', cancel: 'Вызов отменён', decline: 'Вызов отклонён' }[msg.kind]);
      } else if (msg.kind === 'accept' && a.phase === 'outgoing') await offer(a);
      else if (msg.kind === 'offer' && a.phase === 'accepted' && typeof msg.text === 'string') await join(a, msg.text, route);
    } catch {
      if (a && current === a && msg.cid === a.cid && id === a.peer.id && msg.kind !== 'ring')
        end(a, 'cancel', 'Не удалось установить соединение');
    }
  });
  function refresh() {
    for (const [cid, until] of finished) if (until <= Date.now()) finished.delete(cid);
    if (own) for (const p of peers.values()) send(p, { kind: 'probe' });
  }
  render();
  net.contactListen(!!own).then(refresh);
  setInterval(refresh, 45000);
})();
