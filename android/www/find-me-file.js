'use strict';

// Desktop file envelope. Only the original profile can open the encrypted reply.
(() => {
  const day = 86400000;
  const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const decode = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const pack = data => new TextEncoder().encode(JSON.stringify(data));
  const unpack = bytes => JSON.parse(new TextDecoder().decode(bytes));
  const random = size => crypto.getRandomValues(new Uint8Array(size));
  const token = (s, n) => typeof s === 'string' && s.length === n && /^[\w-]+$/.test(s);
  function routes(values) {
    return Array.isArray(values) && values.length > 0 && values.length <= 6 && values.every(a =>
      Array.isArray(a) && a.length === 2 && typeof a[0] === 'string' &&
      /^(\d{1,3}\.){3}\d{1,3}$/.test(a[0]) && a[0].split('.').every(n => Number(n) <= 255) &&
      Number.isInteger(a[1]) && a[1] > 0 && a[1] < 65536);
  }
  function validate(card) {
    if (!card || !token(card.id, 16) || !token(card.secret, 43) || !routes(card.targets) ||
        typeof card.group !== 'boolean' || typeof card.nick !== 'string' || !card.nick.length ||
        card.nick.length > 24 || !Number.isSafeInteger(card.expires) || card.expires <= Date.now() ||
        card.expires > Date.now() + day + 60000) throw Error('Файл контакта повреждён или срок действия истёк');
    return card;
  }
  function create(nick, group, targets) {
    return validate({ id: encode(random(12)), secret: encode(random(32)), expires: Date.now() + day, nick, group, targets });
  }
  const offer = card => 'ALOFMI.' + encode(pack(validate(card)));
  function read(text, prefix) {
    if (typeof text !== 'string' || text.length > 4096 || !text.startsWith(prefix) ||
        !/^[\w-]+$/.test(text.slice(prefix.length))) throw Error('Некорректный файл контакта');
    return unpack(decode(text.slice(prefix.length)));
  }
  const readOffer = text => validate(read(text, 'ALOFMI.'));
  const readReply = text => read(text, 'ALOFMR.');
  const key = card => crypto.subtle.importKey('raw', decode(card.secret), 'AES-GCM', false, ['encrypt','decrypt']);
  async function reply(first, second) {
    validate(first);
    validate(second);
    const iv = random(12);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(first), pack(second));
    return 'ALOFMR.' + encode(pack([first.id, encode(iv), encode(new Uint8Array(data))]));
  }
  async function unlock(first, envelope) {
    validate(first);
    const [id, iv, bytes] = envelope;
    if (id !== first.id || !token(iv, 16)) throw Error('Ответ относится к другому приглашению');
    const card = validate(unpack(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(iv) }, await key(first), decode(bytes))));
    if (card.expires !== first.expires || card.group !== first.group) throw Error('Ответ не соответствует приглашению');
    return card;
  }
  function permanent(card) {
    if (!card || card.v !== 1 || !token(card.id, 43) || !token(card.token, 32) ||
        typeof card.nick !== 'string' || !card.nick.trim() || card.nick.length > 24 ||
        /[\u0000-\u001f\u007f]/.test(card.nick) || !routes(card.targets)) throw Error('Некорректный файл контакта');
    return { v: 1, id: card.id, token: card.token, nick: card.nick, targets: card.targets };
  }
  const api = { create, offer, readOffer, readReply, reply, unlock, validate, permanent,
    newToken: () => encode(random(24)),
    writeContact: card => 'ALOFMC.' + encode(pack(permanent(card))),
    readContact: text => permanent(read(text, 'ALOFMC.')) };
  if (typeof module !== 'undefined') module.exports = api;
  else window.FindMeFile = api;
})();
