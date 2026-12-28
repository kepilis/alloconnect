'use strict';

(() => {
  const lifetime = 15 * 60_000;
  const chunkSize = 560;
  const maxChunks = 180;
  const invitePattern = /\bALOC\.([A-Za-z0-9_-]{80,450})(?![A-Za-z0-9_-])/;
  const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const decode = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const utf8 = new TextEncoder();
  const utf8Read = new TextDecoder();
  const random = size => crypto.getRandomValues(new Uint8Array(size));
  const address = a => Array.isArray(a) && a.length === 2 &&
    typeof a[0] === 'string' && /^(\d{1,3}\.){3}\d{1,3}$/.test(a[0]) &&
    a[0].split('.').every(n => Number(n) <= 255) && Number.isInteger(a[1]) && a[1] > 0 && a[1] <= 65535;
  const codePattern = {
    I: /^ALO(?:G)?I\.[A-Za-z0-9_-]+$/,
    A: /^ALO(?:G)?A\.[A-Za-z0-9_-]+$/,
  };
  const split = (code, kind) => {
    if (!codePattern[kind].test(code) || code.length > chunkSize * maxChunks) throw Error('Некорректный код звонка');
    return code.match(new RegExp('.{1,' + chunkSize + '}', 'g'));
  };
  function parse(text, now = Date.now()) {
    try {
      const match = invitePattern.exec(text);
      if (!match) return null;
      const [id, secret, expires, group, targets] = JSON.parse(utf8Read.decode(decode(match[1])));
      if (!/^[\w-]{16}$/.test(id) || !/^[\w-]{43}$/.test(secret) ||
          !Number.isSafeInteger(expires) || expires <= now || expires > now + lifetime + 60_000 ||
          typeof group !== 'boolean' || !Array.isArray(targets) || !targets.length ||
          targets.length > 6 || !targets.every(address)) return null;
      return { id, secret, expires, group, targets };
    } catch { return null; }
  }

  class DirectInvite {
    constructor(send, { now = Date.now, timeout = 8_000 } = {}) {
      this.send = send;
      this.now = now;
      this.timeout = timeout;
      this.sessions = new Map();
    }

    async open(invite, fields) {
      const key = await crypto.subtle.importKey('raw', decode(invite.secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
      const session = { ...invite, ...fields, key, pending: null };
      this.sessions.set(invite.id, session);
      session.expiry = setTimeout(() => this.close(session), Math.max(0, invite.expires - this.now()));
      return session;
    }

    async host(code, targets, active, onAnswer) {
      const group = code.startsWith('ALOGI.');
      const offer = split(code, 'I');
      targets = targets.filter(address).slice(0, 6);
      if (!targets.length) throw Error('Нет сетевого адреса для приглашения');
      const invite = { id: encode(random(12)), secret: encode(random(32)), expires: this.now() + lifetime, group, targets };
      const session = await this.open(invite, { host: true, offer, active, onAnswer, answer: [] });
      return { session, text: 'Звонок в AlloConnect\nALOC.' + encode(utf8.encode(JSON.stringify(Object.values(invite)))) };
    }

    async guest(invite) {
      if (this.sessions.has(invite.id) || invite.expires <= this.now()) throw Error('Приглашение уже открыто или истекло');
      return this.open(invite, { guest: encode(random(12)) });
    }

    close(session) {
      if (this.sessions.get(session.id) === session) this.sessions.delete(session.id);
      clearTimeout(session.expiry);
      session.pending?.finish(null);
    }

    async packet(session, payload) {
      const header = 'ALI1' + session.id;
      const nonce = random(12);
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: utf8.encode(header) },
        session.key, utf8.encode(JSON.stringify(payload)));
      return header + encode(nonce) + encode(new Uint8Array(data));
    }

    async receive({ ip, port, packet }) {
      if (!address([ip, port]) || typeof packet !== 'string' || packet.length > 1024 ||
          !/^ALI1[A-Za-z0-9_-]+$/.test(packet) || packet.length < 60) return;
      const session = this.sessions.get(packet.slice(4, 20));
      if (!session || session.expires <= this.now()) return;
      const header = packet.slice(0, 20);
      let payload;
      try {
        const plain = await crypto.subtle.decrypt({
          name: 'AES-GCM', iv: decode(packet.slice(20, 36)), additionalData: utf8.encode(header),
        }, session.key, decode(packet.slice(36)));
        payload = JSON.parse(utf8Read.decode(plain));
      } catch { return; }
      if (this.sessions.get(session.id) !== session || !Array.isArray(payload)) return;
      const [type, guest, index, total, data] = payload;
      if (session.onSignal) {
        await session.onSignal(payload, [ip, port]);
        return;
      }
      if (typeof guest !== 'string' || !/^[\w-]{16}$/.test(guest) ||
          !Number.isInteger(index) || index < 0 || index >= maxChunks) return;
      if (!session.host) {
        if (guest !== session.guest || session.pending?.index !== index || session.pending?.type !== type) return;
        if (type === 'offer' && !this.validChunk(index, total, data)) return;
        session.route = [ip, port];
        session.pending.finish({ total, data });
        return;
      }
      if (!session.completed && !session.active()) { this.close(session); return; }
      if (session.guest && session.guest !== guest) return;
      let reply;
      if (type === 'get' && !session.completed && index < session.offer.length) {
        session.guest = guest;
        reply = ['offer', guest, index, session.offer.length, session.offer[index]];
      } else if (type === 'answer' && session.guest === guest && this.validChunk(index, total, data)) {
        if (session.total && total !== session.total) return;
        if (index > session.answer.length) return;
        if (index === session.answer.length) {
          session.total = total;
          session.answer.push(data);
          if (session.answer.length === total) {
            const code = session.answer.join('');
            if (!codePattern.A.test(code) || code.startsWith('ALOGA.') !== session.group) { this.close(session); return; }
            session.completed = true;
            clearTimeout(session.expiry);
            session.expiry = setTimeout(() => this.close(session), 10_000);
            Promise.resolve().then(() => session.onAnswer(code)).catch(() => this.close(session));
          }
        } else if (data !== session.answer[index]) return;
        reply = ['ack', guest, index];
      }
      if (reply) {
        const outgoing = await this.packet(session, reply);
        if (this.sessions.get(session.id) === session) this.send(ip, port, outgoing);
      }
    }

    validChunk(index, total, data) {
      return Number.isInteger(total) && total > index && total <= maxChunks &&
        typeof data === 'string' && data.length > 0 && data.length <= chunkSize && /^[\w.-]+$/.test(data);
    }

    async request(session, payload, type, active = () => true) {
      const packet = await this.packet(session, payload);
      if (this.sessions.get(session.id) !== session || session.pending || !active()) return null;
      return new Promise(resolve => {
        const finish = result => {
          clearInterval(retry);
          clearTimeout(timer);
          session.pending = null;
          resolve(result);
        };
        const send = () => {
          if (!active()) { finish(null); return; }
          for (const [ip, port] of session.route ? [session.route] : session.targets) this.send(ip, port, packet);
        };
        const retry = setInterval(send, 350);
        const timer = setTimeout(() => finish(null), this.timeout);
        session.pending = { type, index: payload[2], finish };
        send();
      });
    }

    async getOffer(session) {
      const chunks = [];
      let total;
      do {
        const part = await this.request(session, ['get', session.guest, chunks.length], 'offer');
        if (!part || (total && total !== part.total)) return null;
        total = part.total;
        chunks.push(part.data);
      } while (chunks.length < total);
      const code = chunks.join('');
      return codePattern.I.test(code) && code.startsWith('ALOGI.') === session.group ? code : null;
    }

    async sendAnswer(session, code, active) {
      const parts = split(code, 'A');
      for (let index = 0; index < parts.length; index++) {
        if (!await this.request(session, ['answer', session.guest, index, parts.length, parts[index]], 'ack', active)) return false;
      }
      return true;
    }
  }

  if (typeof module !== 'undefined') module.exports = { DirectInvite, parse };
  else window.DirectCallInvite = { DirectInvite, parse };
})();
