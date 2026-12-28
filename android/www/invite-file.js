// A .alo attachment contains the same text that can be pasted manually.
(() => {
  const limit = 120000;
  const mobile = typeof alo !== 'undefined';
  const get = id => document.getElementById(id);
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = '.alo,application/vnd.alloconnect.invite';
  picker.hidden = true;
  document.body.append(picker);

  async function open(code) {
    try {
      code = String(code || '').trim();
      if (code.length <= limit && /^ALOFMC\./.test(code)) { await window.openPermanentContact(code); return; }
      if (code.length <= limit && /^ALOFM[IR]\./.test(code)) { await window.openFindMeFile(code); return; }
      if (code.length > limit || !/^ALO(G?)([IA])\.[A-Za-z0-9_-]+$/.test(code)) throw Error('Файл приглашения повреждён');
      const group = code.startsWith('ALOG');
      const answer = code.startsWith(group ? 'ALOGA.' : 'ALOA.');
      const data = group ? await grpManualRead(code, answer ? 'A' : 'I') : await unpackCode(code);
      if (answer) {
        if (group) await grpManualApply(code);
        else if (S.role === 'host' && S.pc?.signalingState === 'have-local-offer') await applyAnswer(code);
        else toast('Открой ответ на устройстве, с которого отправлено приглашение');
        return;
      }
      if (grpBusy()) { toast('Сначала заверши текущий звонок'); return; }
      const dialog = get('inviteFilePrompt');
      get('inviteFileWho').textContent = (String(data.nick || 'Друг').slice(0, 24)) + (group ? ' приглашает в группу' : ' приглашает на звонок');
      get('inviteFileAccept').onclick = () => {
        dialog.close();
        if (grpBusy()) return;
        if (group) grpManualJoin(code);
        else {
          showStep('stepGuest');
          get('offerIn').value = code;
          makeAnswer(code);
        }
      };
      if (!dialog.open) dialog.showModal();
    } catch { toast('Не удалось открыть приглашение. Попроси прислать его ещё раз.'); }
  }

  async function read(file) {
    if (!file || file.size > limit) { toast('Некорректный файл приглашения'); return; }
    try { await open(await file.text()); } catch { toast('Не удалось прочитать файл'); }
  }
  window.readAloInvite = read;
  get('inviteFileOpen').onclick = () => picker.click();
  for (const button of document.querySelectorAll('[data-open-invite]')) button.onclick = () => picker.click();
  picker.onchange = () => { const file = picker.files[0]; picker.value = ''; if (file) read(file); };
  get('inviteFileDecline').onclick = () => get('inviteFilePrompt').close();
  for (const button of document.querySelectorAll('[data-invite-source]')) {
    const invitation = ['offerOut','frGroupManualOffer'].includes(button.dataset.inviteSource);
    const message = () => (String(S.nick || 'Друг').slice(0, 24)) + ' приглашает тебя на звонок в AlloConnect. Открой вложение и нажми «Ответить на звонок». Если приложения ещё нет, установи его, проверь обновления и открой файл снова. https://github.com/kepilis/alloconnect/releases/latest';
    if (invitation && !mobile) {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn';
      copy.textContent = 'Скопировать сообщение для друга';
      copy.onclick = async () => {
        try { await window.duo.copy(message()); toast('Сообщение со ссылкой на установку скопировано'); }
        catch { toast('Не удалось скопировать сообщение'); }
      };
      button.after(copy);
    }
    button.onclick = async () => {
      const code = get(button.dataset.inviteSource).value;
      if (!code) { toast('Приглашение ещё готовится'); return; }
      try {
        if (mobile) await alo.share({ inviteFile: true, text: code, caption: invitation ? message() : 'Открой файл ответа в AlloConnect.' });
        else if (await window.duo.saveInvite(code)) toast('Прикрепи сохранённый файл к сообщению другу');
      } catch { toast('Не удалось подготовить файл для отправки'); }
    };
  }
  if (!mobile) {
    const receive = async () => { const code = await window.duo.takeInvite(); if (code !== null) open(code); };
    window.duo.onInviteFile(receive);
    receive();
  }
})();
