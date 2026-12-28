'use strict';

(() => {
  const mobile = typeof alo !== 'undefined';
  const native = mobile ? alo : window.duo;
  const service = new DirectCallInvite.DirectInvite((ip, port, packet) => {
    native.directInviteSend({ ip, port, packet }).catch(() => {});
  });
  const hosts = new Map();
  const sharing = new Set();
  let accepting = false;
  const dialog = $('directInvitePrompt');
  const status = $('directInviteStatus');
  const button = $('directInviteAccept');
  const cancelButtons = new Map();
  for (const [group, id] of [[false, 'directInviteCopy'], [true, 'directGroupInviteCopy']]) {
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn hidden';
    cancel.textContent = 'Отозвать приглашение';
    cancel.onclick = () => {
      const entry = hosts.get(group);
      if (!entry || entry.session.completed) return;
      service.close(entry.session);
      cancel.classList.add('hidden');
      toast('Приглашение отозвано');
    };
    $(id).after(cancel);
    cancelButtons.set(group, cancel);
  }

  const receive = packet => service.receive(packet).catch(() => {});
  if (mobile) alo.on('directInvite', receive);
  else native.onDirectInvite(receive);

  async function share(group) {
    if (sharing.has(group)) return;
    const code = $(group ? 'frGroupManualOffer' : 'offerOut').value;
    const pending = group ? G.manualPending : S.pc;
    const active = () => group ? !!pending && G.active && G.manualPending === pending
      : !!pending && S.pc === pending && S.role === 'host' && pending.signalingState === 'have-local-offer';
    if (!active() || !code) { toast('Сначала создай приглашение'); return; }
    sharing.add(group);
    try {
      let entry = hosts.get(group);
      if (!entry || entry.code !== code || service.sessions.get(entry.session.id) !== entry.session) {
        if (entry) service.close(entry.session);
        const info = await native.friendsInfo();
        if (!active()) return;
        const targets = (info?.addrs || []).map(({ ip, port }) => [ip, port]);
        const invite = await service.host(code, targets, active, answer => {
          if (!active()) return;
          cancelButtons.get(group).classList.add('hidden');
          return group ? grpManualApply(answer) : applyAnswer(answer);
        });
        if (!active()) { service.close(invite.session); return; }
        entry = { ...invite, code };
        hosts.set(group, entry);
        const expire = () => {
          if (hosts.get(group) !== entry) return;
          if (!active() || service.sessions.get(entry.session.id) !== entry.session) {
            cancelButtons.get(group).classList.add('hidden');
            hosts.delete(group);
          } else setTimeout(expire, 1000);
        };
        setTimeout(expire, 1000);
      }
      cancelButtons.get(group).classList.remove('hidden');
      if (mobile) await alo.share({ text: entry.text, title: 'Отправить приглашение на звонок' });
      else {
        await native.copy(entry.text);
        toast('Вставь приглашение в чат. Оно действует до 15 минут');
      }
    } catch { toast('Не удалось подготовить приглашение'); }
    finally { sharing.delete(group); }
  }

  async function open(text, explicit = false) {
    const invite = DirectCallInvite.parse(text);
    if (!invite) {
      if (typeof text === 'string' && /\bALOC\.[A-Za-z0-9_-]+/.test(text)) {
        toast('Приглашение повреждено или истекло');
        return true;
      }
      if (explicit) toast('Скопируй приглашение из чата');
      return explicit;
    }
    if (grpBusy() || accepting || service.sessions.has(invite.id) || dialog.open) {
      toast('Сначала закрой текущее приглашение или звонок');
      return true;
    }
    status.textContent = invite.group ? 'Присоединиться к групповому звонку?' : 'Присоединиться к звонку?';
    button.textContent = 'Присоединиться';
    button.disabled = false;
    const abort = new AbortController();
    const cancel = () => abort.abort();
    dialog.addEventListener('close', cancel, { once: true });
    button.onclick = async () => {
      if (grpBusy() || accepting) return;
      accepting = true;
      let session;
      try {
        button.disabled = true;
        status.textContent = 'Связываемся с пригласившим…';
        session = await service.guest(invite);
        if (abort.signal.aborted) return;
        abort.signal.addEventListener('abort', () => service.close(session), { once: true });
        const code = await service.getOffer(session);
        if (abort.signal.aborted) return;
        if (!code) {
          status.textContent = 'Прямой обмен не удался. Попроси прислать ручной код звонка.';
          return;
        }
        if (grpBusy()) { dialog.close(); return; }
        // The call screen handles cancellation once WebRTC setup starts.
        dialog.removeEventListener('close', cancel);
        dialog.close();
        const deliver = (answer, active) => service.sendAnswer(session, answer, active).catch(() => false);
        if (invite.group) await grpManualJoin(code, deliver);
        else {
          showStep('stepGuest');
          $('offerIn').value = code;
          await makeAnswer(code, deliver);
        }
      } catch {
        if (!abort.signal.aborted) status.textContent = 'Не удалось принять приглашение';
      } finally {
        if (session) service.close(session);
        accepting = false;
      }
    };
    dialog.showModal();
    return true;
  }

  $('directInviteCopy').onclick = () => share(false);
  $('directGroupInviteCopy').onclick = async () => {
    if (grpCopying || grpPreparing || !grpRoom()) return;
    grpCopying = true;
    const control = $('directGroupInviteCopy');
    control.disabled = true;
    try {
      if (!G.manualPending) await grpManualCreate();
      if (G.manualPending && !$('gPick').classList.contains('hidden')) await share(true);
    } finally { grpCopying = false; grpPickUpdate(); }
  };
  $('directInvitePaste').onclick = async () => {
    try {
      const clip = await native.paste();
      await open(mobile ? clip.text || '' : clip, true);
    } catch { toast('Не удалось прочитать буфер обмена'); }
  };
  window.openDirectCallInvite = open;
})();
