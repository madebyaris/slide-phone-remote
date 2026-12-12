/* Optional settings. Load this before remote-core.js on both the deck and remote.html. */
window.SLIDE_REMOTE_CONFIG = {
  relays: ['https://ntfy.sh'],   // ntfy-compatible relays, used in parallel. Add '/api/relay' for the same-origin proxy.
  // mqtt: false,                // set false to turn off the MQTT WebSocket relay
  prefix: 'slide-remote',        // change it so your decks never share a namespace with others
  remotePath: 'remote.html'      // phone page, used by the QR code
  // total: 30, targetMinutes: 30, title: 'Slide remote', theme: {accent: '#3b5bdb'}
};
