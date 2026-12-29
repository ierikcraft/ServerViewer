'use strict';
sv.onLink(onLink);
sv.onTransfers(files.transfers);
sv.onMessage((msg) => (msg.type.startsWith('term:') ? terminal : remote).message(msg));
sv.state().then((s) => {
  known = s.pcs;
  onLink(s.link);
  files.transfers(s.transfers);
  renderHome();
  lookAround();
  if (!known.length) $('code').focus();
});
