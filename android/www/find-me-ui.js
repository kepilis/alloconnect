'use strict';

(() => {
  const file = window.FindMeFile;
  const native = contactPhone;
  const service = new DirectCallInvite.DirectInvite((ip, port, packet) =>
    native.directInviteSend({ ip, port, packet }).catch(() => {}));
  native.onDirectInvite(packet => service.receive(packet).catch(() => {}));
  const storage = 'alloconnect.findMe.local.v1';
  const records = new Map();
  const listeners = new Map();
  const dialog = $('findMePrompt');
  let working = false;
  const nickname = () => ($('nick').value.trim() || 'Без имени').slice(0, 24);
  const until = record => new Date(record.expires).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  async function targets() {
    // On file activation the renderer can start before the saved UDP port is rebound.
    const deadline = Date.now() + 8000;
    do {
      const info = await native.friendsInfo();
      const routes = (info?.addrs || []).filter(a => a.port > 0).slice(0, 6).map(a => [a.ip, a.port]);
      if (routes.length) return routes;
      await new Promise(resolve => setTimeout(resolve, 250));
    } while (Date.now() < deadline);
    throw Error('Сетевой адрес пока недоступен. Повтори через несколько секунд.');
  }
  function save() {
    localStorage.setItem(storage, JSON.stringify([...records.values()]));
    render();
  }
  function render() {
    const list = $('findMePending');
    list.replaceChildren();
    for (const r of records.values()) {
      if (r.role === 'spent' || r.expires <= Date.now()) continue;
      const row = document.createElement('p');
      row.textContent = r.role === 'sender' ? 'Ожидаем ответ до ' + until(r) + ' ' :
        'Доступность для ' + r.first.nick + ' до ' + until(r) + ' ';
      if (r.role === 'receiver') {
        const button = document.createElement('button');
        button.className = 'btn small';
        button.textContent = r.sent ? 'Сохранить ответ ещё раз' : 'Сохранить ответ для ' + r.first.nick;
        button.onclick = () => run(() => exportReply(r));
        row.append(button);
      }
      const cancel = document.createElement('button');
      cancel.className = 'btn small';
      cancel.textContent = 'Отменить';
      cancel.onclick = () => run(() => spend(r));
      row.append(cancel);
      list.append(row);
    }
  }
  function spend(r) {
    records.set(r.id, { id: r.id, role: 'spent', expires: r.expires });
    const session = listeners.get(r.id);
    if (session) service.close(session);
    listeners.delete(r.id);
    save();
  }
  function live(r) { return records.get(r.id) === r && r.expires > Date.now(); }
  function busy() {
    return grpBusy() || !!G.invite || $('directInvitePrompt').open || $('inviteFilePrompt').open || $('contactPrompt').open;
  }
  async function run(action) {
    if (working) { toast('Дождись завершения текущего действия'); return; }
    working = true;
    $('findMeCreate').disabled = true;
    try { await action(); } catch (e) {
      toast(e instanceof DOMException ? 'Не удалось прочитать или сохранить контакт' : e.message);
    } finally { working = false; $('findMeCreate').disabled = false; }
  }
  async function signal(s, route, payload) {
    const packet = await service.packet(s, payload);
    if (service.sessions.get(s.id) === s) await service.send(...route, packet);
  }
  async function probe(r, s) {
    if (!live(r) || !r.sent) return;
    await Promise.all(r.first.targets.map(route => signal(s, route, ['find-probe'])));
  }
  async function listen(r) {
    if (listeners.has(r.id) || !live(r)) return;
    const s = await service.open(r.second, { onSignal: async ([type, text], route) => {
      if (type !== 'find-start' || !r.sent || !live(r) || working || busy() || dialog.open || typeof text !== 'string') return;
      const invite = DirectCallInvite.parse(text);
      if (!invite || invite.group !== r.first.group || invite.id === s.id) return;
      working = true;
      let guest;
      try {
        invite.targets = [route, ...invite.targets].slice(0, 6);
        guest = await service.guest(invite);
        const code = await service.getOffer(guest);
        if (!code || !live(r) || busy()) return;
        spend(r);
        const deliver = (answer, active) => service.sendAnswer(guest, answer, active).catch(() => false);
        if (invite.group) await grpManualJoin(code, deliver);
        else { showStep('stepGuest'); $('offerIn').value = code; await makeAnswer(code, deliver); }
      } catch { toast('Не удалось установить звонок по контакту'); }
      finally { if (guest) service.close(guest); working = false; }
    } });
    if (!live(r)) { service.close(s); return; }
    listeners.set(r.id, s);
    await probe(r, s);
  }
  async function exportReply(r) {
    if (!live(r) || busy()) throw Error('Контакт истёк или идёт другой звонок');
    const addresses = await targets();
    const base = r.second || file.create(nickname(), r.first.group, addresses);
    const card = { ...base, expires: r.expires, nick: nickname(), targets: addresses };
    const text = await file.reply(r.first, card);
    if (await native.saveInvite(text, card.nick)) {
      if (!live(r)) throw Error('Срок контакта истёк');
      r.sent = true;
      r.second = card;
      save();
      await listen(r);
      await probe(r, listeners.get(r.id));
      toast('Передай файл ответа. Его открытие начнёт звонок.');
    }
  }
  async function create(group) {
    if (busy()) throw Error('Сначала заверши текущий звонок');
    const first = file.create(nickname(), group, await targets());
    const r = { id: first.id, role: 'sender', expires: first.expires, first };
    records.set(r.id, r);
    save();
    let saved = false;
    try { saved = await native.saveInvite(file.offer(first), first.nick); }
    finally { if (!saved) { records.delete(r.id); save(); } }
    if (saved) toast('Отправь файл и открой ответ на этом устройстве');
  }
  async function call(r, second) {
    if (!live(r) || busy() || dialog.open) throw Error('Сначала закрой текущее приглашение или звонок');
    const group = r.first.group;
    if (group) await grpManualCreate(); else await startInvite();
    const pending = group ? G.manualPending : S.pc;
    const active = () => !!pending && (group ? G.active && G.manualPending === pending :
      S.pc === pending && S.role === 'host' && pending.signalingState === 'have-local-offer');
    if (!active()) return;
    let host, control;
    try {
      host = await service.host($(group ? 'frGroupManualOffer' : 'offerOut').value, await targets(), active, answer => {
        if (!live(r) || !active()) return;
        spend(r);
        return group ? grpManualApply(answer) : applyAnswer(answer);
      });
      const start = ['find-start', host.text];
      control = await service.open(second, { onSignal: async ([type], route) => {
        if (type === 'find-probe' && live(r) && active()) await signal(control, route, start);
      } });
      const end = Math.min(r.expires, Date.now() + 45000);
      while (live(r) && active() && !host.session.completed && Date.now() < end) {
        await Promise.all(second.targets.map(route => signal(control, route, start)));
        await new Promise(resolve => setTimeout(resolve, 750));
      }
      if (!host.session.completed && active()) throw Error('Контакт недоступен. Проверьте сеть и откройте ответ ещё раз или обменяйтесь новыми файлами.');
    } finally {
      if (control) service.close(control);
      if (!host?.session.completed) {
        if (host) service.close(host.session);
        if (active()) { if (group) grpLeave(); else leaveCall(); }
      }
    }
  }
  window.openFindMeFile = text => run(async () => {
    if (busy() || dialog.open) throw Error('Сначала закрой текущее приглашение или звонок');
    if (text.startsWith('ALOFMR.')) {
      const envelope = file.readReply(text);
      const r = records.get(envelope[0]);
      if (!r || r.role !== 'sender' || !live(r)) throw Error('Ожидающее приглашение не найдено. Ответ уже использован, отменён или открыт на другом устройстве.');
      await call(r, await file.unlock(r.first, envelope));
      return;
    }
    const first = file.readOffer(text);
    let r = records.get(first.id);
    if (r && (r.role !== 'receiver' || file.offer(r.first) !== text)) throw Error('Свой, отменённый или уже использованный контакт');
    if (!r) {
      r = { id: first.id, role: 'receiver', expires: first.expires, first, sent: false };
      records.set(r.id, r);
      save();
    }
    $('findMeText').textContent = first.nick + ' приглашает на ' + (first.group ? 'групповой' : 'личный') +
      ' звонок до ' + until(r) + '. Отправь ответ, чтобы разрешить соединение при его открытии.';
    $('findMeGroup').hidden = true;
    $('findMeDuo').textContent = 'Сохранить ответ для ' + first.nick;
    $('findMeDuo').onclick = () => { dialog.close(); run(() => exportReply(r)); };
    dialog.showModal();
  });
  $('findMeCreate').onclick = () => {
    if (working || busy()) return;
    $('findMeText').textContent = 'Какой звонок начнётся при открытии ответа? Контакт действует 24 часа.';
    $('findMeDuo').textContent = 'Личный звонок';
    $('findMeGroup').hidden = false;
    for (const [id, group] of [['findMeDuo', false], ['findMeGroup', true]]) {
      $(id).onclick = () => { dialog.close(); run(() => create(group)); };
    }
    dialog.showModal();
  };
  let saved;
  try { saved = JSON.parse(localStorage.getItem(storage)); } catch {}
  for (const r of Array.isArray(saved) ? saved : []) {
    if (!r || !Number.isSafeInteger(r.expires) || r.expires <= Date.now()) continue;
    try {
      if (r.role !== 'spent') {
        if (!['sender','receiver'].includes(r.role) || file.validate(r.first).id !== r.id || r.first.expires !== r.expires) continue;
        if (r.sent) file.validate(r.second);
      }
      records.set(r.id, r);
      if (r.role === 'receiver' && r.sent) listen(r).catch(() => toast('Не удалось восстановить ожидание'));
    } catch { /* Skip damaged entries and preserve other pending calls. */ }
  }
  save();
  setInterval(() => {
    let expired = false;
    for (const r of records.values()) {
      if (r.expires <= Date.now()) {
        const s = listeners.get(r.id);
        if (s) service.close(s);
        listeners.delete(r.id);
        records.delete(r.id);
        expired = true;
      } else if (listeners.has(r.id)) probe(r, listeners.get(r.id)).catch(() => {});
    }
    if (expired) save();
  }, 15000);
})();
