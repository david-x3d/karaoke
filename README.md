<div align="center">

# Karaoke

**A cinematic karaoke stage for your browser.**
Search any song, queue it up and sing along to the original recording, with lyrics that light up syllable by syllable.

<img src="docs/screenshots/stage.png" alt="Lyrics lighting up syllable by syllable over an album-art light field" width="100%" />

</div>

---

## Highlights

- **The real songs.** Plays the original recordings through your own **Spotify Premium** account, or your own audio files (drag & drop).
- **Lyrics that move with the music.** For every recording it picks the best timing that exists: syllable → word → line → plain text. It never invents timings.
- **Apple-Music-style animation.** Each syllable fills with light as it's sung. You get background vocals, duet sides, held notes that swell, a countdown through instrumental breaks, and translations and romanization.
- **A queue built for parties.** Add singer names, drag to reorder, use *play next* and skip, undo mistakes, and get a full-screen *"Anna, you're up!"* card between songs.
- **Stage mode for the TV.** Full-screen with huge type. The controls disappear until someone moves the mouse.
- **Always in sync.** A high-precision playback clock follows seeks, pauses and buffering. A ±50 ms nudge per song fixes the rare offset and is remembered.
- **Zero setup friction.** No build step and no `npm install`. One tiny Node server, plain ES modules.

<table>
<tr>
<td><img src="docs/screenshots/search.png" alt="Search" /></td>
<td><img src="docs/screenshots/queue.png" alt="Queue" /></td>
</tr>
<tr>
<td align="center"><sub>Search with live lyric-quality badges</sub></td>
<td align="center"><sub>Party queue with singer names</sub></td>
</tr>
</table>

## Quick start

You need [Node.js](https://nodejs.org) 18 or newer.

```sh
git clone https://github.com/david-x3d/karaoke.git
cd karaoke
./start.sh          # Windows: double-click start.bat
```

On Windows, `start.bat` sets up phone requests and opens **http://127.0.0.1:8888** in Google Chrome. Install Chrome and Node.js before running it. On Linux, `start.sh` starts the server and opens Floorp or your default browser. If `cloudflared` is installed, it also sets up phone requests. To start the local server directly, run `node server.mjs`.

> Use `127.0.0.1`, not `localhost`. Spotify only accepts loopback IP addresses as login redirect targets.

## Connect Spotify

Spotify asks every app to bring its own free developer Client ID. It takes about two minutes, and the app walks you through it:

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and click **Create app**.
2. Add the redirect URI `http://127.0.0.1:8888/callback` and tick **Web API** and **Web Playback SDK**.
3. Paste the app's **Client ID** into Karaoke's *Connect Spotify* dialog.

Good to know:

- The developer app's owner needs **Spotify Premium**. Up to five accounts can use one app; add friends under *User Management* in the dashboard.
- Playback needs a browser with Widevine DRM. **Chrome and Edge** work best. In Firefox-based browsers, enable *Play DRM-controlled content*; some forks are rejected by Spotify's license server.
- Login uses PKCE: no client secret exists and tokens never leave your computer.
- Want your karaoke night kept out of Wrapped and your recommendations? Turn on **Private Session** in the Spotify app first.

No Spotify? Drop your own MP3/M4A/FLAC files onto the page. Karaoke reads their tags and finds the lyrics.

## Where the lyrics come from

Every source is asked in parallel and the best-synced result wins:

| Source | What you get | Terms |
|---|---|---|
| **Apple Music** *(optional)* | Apple's own syllable-synced lyrics | Unofficial; uses your own subscription token, see below |
| [AMLL TTML DB](https://github.com/amll-dev/amll-ttml-db) | Community syllable-timed TTML with duets, background vocals and translations | CC0-1.0 |
| [Unison](https://unison.betterlyrics.org) | Community word- and syllable-synced lyrics | Personal / non-profit use, attribution shown in the app |
| [LRCLIB](https://lrclib.net) | Huge open database of line-synced (and some word-synced) lyrics | Free, open API |
| Your files | Drop a `.lrc` or `.ttml` onto the app while the song plays | |

Recordings are matched by Spotify ID → ISRC → normalized title and artist, plus a duration check. Live versions, remixes and radio edits are never confused with the studio original.

### Optional: Apple Music lyrics

If you have an Apple Music subscription, Karaoke can use Apple's lyrics as its top source. Playback still comes from Spotify.

1. Sign in at [music.apple.com](https://music.apple.com) in the same browser.
2. Open DevTools → *Application* (or *Storage*) → *Cookies* → `https://music.apple.com`.
3. Copy the value of `media-user-token` into *Settings → Apple Music lyrics*.

Requests go through the local server. This is not an official Apple API: it may stop working at any time and may conflict with Apple's terms for your account.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `/` or `Ctrl/⌘ K` | Search |
| `Space` | Play / pause |
| `←` `→` | Seek 5 s |
| `N` / `P` | Next / previous song |
| `Q` | Queue |
| `F` | Stage mode |
| `[` `]` | Lyrics 50 ms earlier / later |
| `+` `-` | Lyrics size |

## Privacy and storage

Your Spotify login, the queue, settings, per-song lyric offsets and the optional Apple token are stored in
`data/storage.json` next to the app (and mirrored in the browser). The file is git-ignored, never served over HTTP,
and the storage API only answers requests from the app itself. Delete the file to reset everything.

## How it works

```
index.html ─ src/main.js            wiring + actions
            ├─ playback/            Spotify Web Playback SDK, local <audio>, high-precision clock, queue engine
            ├─ lyrics/              TTML / LRC / Enhanced-LRC parsers, providers, matching, resolver + cache
            ├─ ui/                  lyrics renderer, ambient background, search, queue, transport, stage mode
            └─ core/                store, event bus, persistence, strings
server.mjs                          host server for static files, storage and Apple Music lyrics
```

The lyrics renderer reads the playback position from a clock that interpolates between player reports.
Small drift is corrected smoothly, without ever running backwards. Seeks jump instantly, and pauses freeze it exactly.
Only the active line's syllables are touched each frame, so it holds 60 fps on a big screen.

More detail: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Development

```sh
npm test                     # unit tests: parsers, matching, resolver, clock, queue
node server.mjs              # then open /dev/lyrics-demo.html or /dev/ui-demo.html
```

`dev/lyrics-demo.html` plays an original demo song at every sync level with a fake clock;
`dev/ui-demo.html?state=search|queue|settings|stage|…` shows every UI state without Spotify.

## Notes

Spotify's Developer Policy restricts commercial use and syncing recordings with visual content.
This project is meant for personal use at home. Lyrics remain the property of their rights holders.

## Phone song requests

Guests can scan the stage QR from mobile data or another Wi-Fi network. The QR opens the [Karaoke request page](https://david-x3d.github.io/karaoke-join/) on GitHub Pages with a link to your current session. Guests enter their name, browse Spotify results with album covers, and add a song to the end of the karaoke queue. The guest page also shows the current song, upcoming requests and who requested each song. Keep the host tab open and connected to Spotify. If the stage is idle, start the next song from the queue.

**Windows automatic setup.** Double-click `start.bat`. The launcher installs missing project dependencies and downloads Cloudflare's `cloudflared` into `%LOCALAPPDATA%\Karaoke\bin` if needed. It starts a Quick Tunnel, configures the QR code with the assigned HTTPS address and opens Chrome. To end the session, stop the Karaoke `node.exe` and `cloudflared.exe` processes.

**Manual setup for macOS or a custom tunnel.**

1. Run `npm ci`.
2. Point a public HTTPS tunnel at the guest listener on `http://127.0.0.1:8889`. For a temporary session, run `cloudflared tunnel --url http://127.0.0.1:8889` and copy the HTTPS origin it prints. See the [Cloudflare Quick Tunnel instructions](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).
3. Start Karaoke with that origin. Restart any existing Karaoke server first. On macOS or Linux, run:

   ```sh
   KARAOKE_GUEST_URL=https://your-tunnel.example npm start
   ```

   On Windows PowerShell, run:

   ```powershell
   $env:KARAOKE_GUEST_URL = 'https://your-tunnel.example'
   npm start
   ```

4. Open `http://127.0.0.1:8888` on the host. The request QR appears beside the lyrics, including in fullscreen. Set `KARAOKE_GUEST_PORT` if you need a different guest port and point the tunnel at that port.

Only the guest page and its song request endpoint are available on the guest listener. The QR link changes when the Karaoke server restarts. Stop the tunnel when the session is over.
