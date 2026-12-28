'use strict';
// Same contact cards, invitations and consent dialogs as the desktop client.
const contactPhone = {
  friendsInfo: () => alo.friendsInfo(),
  directInviteSend: packet => alo.directInviteSend(packet),
  onDirectInvite: handler => alo.on('directInvite', handler),
  contactSend: signal => alo.contactSend(signal),
  contactListen: enabled => alo.contactListen({ enabled }),
  onContactSignal: handler => alo.on('contactSignal', handler),
  async saveInvite(text, nick) {
    await alo.share({ inviteFile: true, text, nick, caption: 'Откройте файл в AlloConnect.' });
    return true;
  },
};
