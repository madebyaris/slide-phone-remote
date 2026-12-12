# slide-phone-remote

A password-protected phone remote for HTML presentations. Open your deck on a laptop, open the remote on your phone, and control the slides with live speaker notes and a talk timer.

No server of your own, no build step, no dependencies. Plain JavaScript and one static HTML page.

## Features

- Big **PREV** and **NEXT** buttons, plus a jumper for slides 1 to N (N is read from your deck).
- Live speaker notes from `speaker-notes.json`. Missing notes are fine.
- Talk timer. Default target is 30 minutes. Set `targetMinutes` in `speaker-notes.json` to change it.
- Screen Wake Lock, so the phone does not sleep during the talk.
- Opt-in on the laptop: the presenter code runs only when the URL has `?remote=1` (or `?control=1`). Normal visitors see a normal deck.
- Works with any HTML deck. It sends `ArrowRight` / `ArrowLeft` key events and reads the `#N` URL hash. A small adapter hook covers decks with their own API, such as Reveal.js.

## How pairing and security work

1. You choose a password (6+ characters) on the laptop and type the same one on the phone.
2. Each device runs the password through **PBKDF2-SHA256, 150,000 rounds**. The salt contains a namespace made from a prefix plus `location.origin`, so decks on different sites do not share a channel even with the same password.
3. The result is split into two parts. One part is hashed into a private topic name on the relay. The other is an **HMAC-SHA256** key.
4. Every command and state update is signed with the HMAC key. Messages with a bad signature are dropped. Messages older than **10 minutes** are dropped, and each message ID is accepted once per page session.
5. Transport is HTTPS (POST to send, Server-Sent Events to receive) to the relay. The default relay is [ntfy.sh](https://ntfy.sh).

What this does and does not protect:

- Someone who does not know the password cannot send commands that the deck accepts.
- Messages are signed, **not encrypted**. The relay can see slide numbers and timing. It cannot see your notes: notes load from your own site and never go through the relay.
- Use a password that is not easy to guess. Anyone who knows it can control the deck. The password is never stored. The browser keeps only the derived key, in `sessionStorage`, for that tab.
- The Web Crypto API needs HTTPS or `localhost`. A plain `http://192.168.x.x` address will not work on the phone.

## Setup

### 1. Quick demo

Test on one computer, with two browser tabs:

~~~bash
git clone https://github.com/madebyaris/slide-phone-remote.git
cd slide-phone-remote
python3 -m http.server 8000
~~~

1. Open `http://localhost:8000/?remote=1` and enter a password.
2. Open `http://localhost:8000/remote.html` in a second tab and enter the same password.
3. Press NEXT. The deck in the first tab moves.

To use a real phone, the demo must be served over HTTPS. Deploy it (step 3) and open `/remote` on the phone.

### 2. Drop it into your own HTML deck

Copy `remote-config.js`, `remote-core.js`, `presenter-ui.js` and `remote.html` next to your deck. Add this before `</body>` in the deck:

~~~html
<script src="remote-config.js"></script>
<script src="remote-core.js"></script>
<script src="presenter-ui.js"></script>
~~~

Then write `speaker-notes.json` next to `remote.html`:

~~~json
{
  "targetMinutes": 30,
  "slides": [
    { "title": "Opening", "notes": "Say hello. Ask a question." },
    { "title": "Problem", "notes": "One story, then the numbers." }
  ]
}
~~~

A plain array of `{ "title", "notes" }` also works. Notes are matched by position, or by a `"slide": N` field.

**Slide detection without an adapter.** The presenter page reads the slide number from the URL hash (`#3`, `#/3`), or from an element with class `active`, `current` or `present` inside `.slide`, `[data-slide]` or `.reveal .slides section`. Next and previous are sent as arrow key events. This is enough for Marp HTML export and most custom decks.

**Adapter for other decks.** Define it before `presenter-ui.js`. Every method is optional:

~~~js
window.SLIDE_REMOTE_ADAPTER = {
  next:     () => Reveal.next(),
  prev:     () => Reveal.prev(),
  goto:     (n) => Reveal.slide(n - 1),
  getIndex: () => Reveal.getSlidePastCount() + 1,
  getTotal: () => Reveal.getTotalSlides(),
  onChange: (cb) => Reveal.on('slidechanged', cb)
};
~~~

The Reveal.js lines above are an example. Test them with your deck and adjust for vertical slides and fragments.

### 3. Deploy to Vercel

~~~bash
npm i -g vercel
vercel --prod
~~~

The included `vercel.json` serves `/remote` without `.html` and marks it `noindex`. Any static host with HTTPS works, for example GitHub Pages or Netlify. On those, open `/remote.html`.

Then:

- Laptop: `https://your-site/?remote=1`
- Phone: `https://your-site/remote`

The laptop and phone must open the **same origin** (same domain). If you need them to differ, set `origin` in `remote-config.js` to one fixed value on both.

## Custom relay and self-hosted ntfy

The default relay is the public `https://ntfy.sh`. Anonymous use is limited to **250 messages per IP address per day**. A one-hour talk uses roughly 100 to 200. Do a short test, not a long rehearsal, from the same network on the day.

To use your own [ntfy](https://docs.ntfy.sh/install/) server, edit `remote-config.js`:

~~~js
window.SLIDE_REMOTE_CONFIG = {
  relay: 'https://ntfy.example.com',
  prefix: 'my-talks'
};
~~~

The server must be reachable over HTTPS and allow anonymous read and write. Topic names are hashes, so they are not guessable. Authenticated ntfy topics are not supported yet. Change `prefix` to anything unique to keep your namespace apart from other decks that use this project.

## Files

| File | Purpose |
| --- | --- |
| `remote-core.js` | Key derivation, signing, relay transport |
| `presenter-ui.js` | Laptop side: password prompt, status dot, slide control |
| `remote.html` | Phone controller |
| `remote-config.js` | Relay URL and namespace prefix |
| `speaker-notes.json` | Notes and timer target |
| `index.html` | 5-slide demo deck |
| `vercel.json` | Clean URLs and headers |

## Limits

- Each state update and command is one relay message. Slow networks can delay a slide change by a second or two.
- If the relay is down, the laptop keyboard still works.
- Tested with Chrome. Safari on iOS needs 16.4 or newer for Wake Lock.

## License

MIT. See [LICENSE](LICENSE).
