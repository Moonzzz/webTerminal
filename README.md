# webTerminal

Browser-based SSH terminal built with Next.js, WebSocket, `ssh2`, and `@xterm/xterm`.

## Structure

- `frontend/`: Next.js pages and terminal UI.
- `backend/`: HTTP auth/API, WebSocket gateway, SSH sessions, config loading.
- `config/server.json`: backend service config with `${ENV:default}` placeholders.

## Setup

```bash
npm install
```

Requires Node.js 22 or newer.

Edit `config/server.json`. Important environment variables:

```bash
WEBTERMINAL_AUTH_USERNAME=admin
WEBTERMINAL_AUTH_PASSWORD='change-this'
WEBTERMINAL_AUTH_SECRET='random-long-secret'
WEBTERMINAL_ALLOWED_TARGETS='10.0.0.11:22,10.0.0.12:2222'
```

Only server-side whitelisted `host:port` targets are connectable. The allowList
is not returned to the browser. The browser collects host, port, and username
on the home page. The SSH password is entered on the terminal page and is not
stored. There are no preconfigured SSH nodes or server-side private-key nodes.

## Development

```bash
npm run dev
```

The dev script creates `.certs/webterminal-dev-key.pem` and
`.certs/webterminal-dev-cert.pem` when they do not exist, then starts the
server with HTTPS enabled. Open `https://localhost:3000`. The default local login is `admin` /
`webTerminal`; override it with environment variables before exposing the
service.

To access the dev server from another LAN device, open
`https://<lan-ip>:3000`. Browsers require HTTPS before exposing the Web Crypto
APIs used by the secure channel. The generated certificate includes localhost,
the machine hostname, and current LAN IP addresses as SAN entries, but it is
self-signed and must be trusted by the client device to avoid browser warnings.

Use custom development certificate paths when needed:

```bash
WEBTERMINAL_HTTPS_KEY=./localhost-key.pem \
WEBTERMINAL_HTTPS_CERT=./localhost.pem \
npm run dev
```

## Production

```bash
npm run build
npm run start
```

`npm run build` creates the Next.js production build and compiles the backend
to `dist/backend`. `npm run start` runs the compiled backend with
`NODE_ENV=production`.

Use `PORT` and `WEBTERMINAL_HOSTNAME` in the environment to override the
listener.

```bash
PORT=8080 WEBTERMINAL_HOSTNAME=127.0.0.1 npm run start
```

## Docker

Build `webterminal:latest` for `linux/amd64`:

```bash
npm run docker:build -- webterminal:latest
```

Build, verify startup, and export:

```bash
npm run docker:build -- webterminal:latest --phase all
```

`--phase all` checks `/login` and exports
`dist/webterminal-latest-linux-amd64_yyyyMMdd_HHmmss.tar`.
Failed verification skips export. The temporary container is removed on exit.

Run the image:

```bash
docker run --rm -p 3000:3000 \
  -e WEBTERMINAL_AUTH_PASSWORD='change-this' \
  -e WEBTERMINAL_AUTH_SECRET='random-long-secret' \
  -e WEBTERMINAL_ALLOWED_TARGETS='10.0.0.11:22' \
  webterminal:latest
```

The container binds to `0.0.0.0` by default. Set
`WEBTERMINAL_HOSTNAME` only when the container must listen on another internal
address.

## Notes

- SSH targets are user-entered; the backend rejects targets that do not match `WEBTERMINAL_ALLOWED_TARGETS`.
- HTTP pages and `/ws/terminal` require the single-user login cookie.
- Failed login attempts lock the source IP after 5 failures for 30 minutes by default.
- The browser sends keepalive messages and the server also uses WebSocket/SSH keepalive.
- After the browser disconnects or refreshes, the terminal can reconnect to the in-memory SSH session within the resume window and restore the current screen and bounded scrollback using `@xterm/headless` and `@xterm/addon-serialize`, then continue with live output.
- Development uses `node --import tsx` for the TypeScript backend; production runs compiled JavaScript from `dist/backend`.

### Touch and keyboard controls

Tap the terminal to open the mobile keyboard. Swipe vertically to browse shell
history, or horizontally on the shortcut row to reach more keys. In mouse-aware
applications, swipes send wheel events at the touch position. On an alternate
screen without wheel tracking, a vertical swipe sends one Page Up or Page Down.
If your Codex CLI version supports it, `codex --no-alt-screen` keeps output in
the normal terminal history. A multiplexer can still override scrolling.

Drag the fixed four-way control and release to send one arrow. Return to
the center to cancel. With keyboard focus on the control, use the arrow keys.
The fixed Paste and Settings buttons stay beside it while the shortcut strip
scrolls. Settings lets you reorder keys, compose combinations, send literal
text with an optional Enter, or enter raw escapes. Check the sequence preview
before saving. Reset restores built-ins and keeps your custom shortcuts.

Long-press the terminal or use Select in the scrolling strip to select text.
The paste and shortcut panels also accept Escape to close. Closing a panel on a touch screen leaves the keyboard
closed until you tap the terminal. After a disconnect you can still scroll
local history and copy text.

If SSH rejects authentication, the page keeps the destination and returns
focus to an empty password field. It waits for a new submission before retrying.

The toolbar follows the visible height during keyboard animation. CSS controls
width. The terminal grid changes only after the container settles on touch
devices. See the [display and input architecture](ai-docs/product/terminal-display-architecture.md)
for ownership, resize rules and device checks.

### Terminal regression tests

For Google Chrome acceptance, set `WEBTERMINAL_E2E_CHROME_PATH` to the full
path of your Chrome or Chrome for Testing executable. Without the override,
the mobile suite uses Playwright's bundled browser.

```bash
npm test
npx playwright install chromium
npm run test:e2e:mobile
```

For optional cross-browser checks, run the following commands.

```bash
npx playwright install webkit firefox
npm run test:e2e:webkit
npm run test:e2e:firefox
```

Each browser suite builds the app and starts an isolated SSH fixture on
loopback. Run the suites sequentially because they share the same ports.
Chromium also tests raw touch sequences and viewport changes through CDP.
WebKit and Firefox skip CDP cases. Firefox runs with touch enabled in a narrow
desktop viewport. The [device checklist](ai-docs/product/terminal-display-architecture.md#回归方法)
covers Android's on-screen keyboard and other checks that require a system IME.

### Android Chrome system keyboard

Run this optional suite from the project root with an authorized, dedicated
test device already running. Set `ANDROID_SERIAL` to its exact `adb devices`
serial. For example, if the test device is listed as `emulator-5554`, run

```bash
ANDROID_SERIAL=emulator-5554 npm run test:e2e:android
```

The default Playwright projects and CI do not discover the Android suite.
The Android command reuses the project runtime and isolated SSH echo fixture.
It requires an available ADB server and CLI, an unlocked device with Chrome
first-run setup completed, and the matching Playwright Android driver and test
instrumentation already on the device. The suite uses `omitDriverInstall`.
It does not provision dependencies, start an emulator, or accept terms.

The current tap coordinates target portrait Android 14, 1080 × 2400 at 420 dpi,
gesture navigation, normal font size, and Gboard with US English QWERTY active
and Simplified Chinese Pinyin next on the globe key. Keep this device dedicated
to the test and free of overlays. Other layouts require calibration. The suite
uses a temporary login and SSH password. Only login and target configuration
use DOM input. Playwright taps the system keyboard for SSH authentication,
English and Pinyin, swipes the terminal, and closes the keyboard with Back.

One session runs 16 checks including display setup, first-key handling, SSH
input and echo, cursor movement, scrollback, two keyboard transitions in each
direction, grid stability, composition, shortcut taps, toolbar scrolling and
direction gestures. The SSH column count must stay at its session baseline.
Find full-screen PNGs and `android-report.json` under
`test-results/android/`. Frame samples contain elapsed page time in ms, viewport
width and height, visual viewport height and top offset, terminal height, toolbar
top and cursor top in CSS pixels. The fixture runs no interactive shell or model.

### Offline Codex CLI on Android Chrome

With the same prepared Android environment, a local Codex CLI on PATH
(verified with 0.179.0), and POSIX Python 3.11+ available as `python3`, run

```bash
ANDROID_SERIAL=emulator-5554 npm run test:e2e:android:codex
```

This optional test uses the real CLI in a PTY behind the loopback SSH
fixture. The CLI starts in an empty temporary directory with a fresh HOME,
CODEX_HOME and temporary provider key, without a shared daemon. A loopback
Responses stub returns a fixed 80-line answer and handles title requests
separately. No production credentials or model are needed. The fixture never
downloads a CLI, configures the device or accepts first-run prompts.

The test expects the English inline TUI and the `/model`, `/presets` menu
order of the tested CLI. A release that changes these labels or the Gboard
layout may need new assertions or tap coordinates. The test checks normal
Down and history recall. It explicitly enables application cursor mode via
the SSH fixture for one Up gesture and restores normal mode. This checks
SS3 handling even though the inline CLI starts in normal mode. See
`test-results/android-codex/` for device screenshots and the SSH input,
PTY geometry, prompt and scroll records in `android-report.json`.

### Terminal state restoration

Each SSH session maintains a headless xterm with the same terminal parsing options as the browser. Reconnecting loads a VT snapshot at its original dimensions, including scrollback, cursor, styles, modes and the active alternate screen. Output, snapshots and resizing are processed in order; live output carries a separate terminal sequence number. Input is enabled after the browser acknowledges parsing the snapshot and the server confirms the requested dimensions. Connection messages appear outside the terminal buffer.

- `ssh.scrollbackLines`: retained history rows, default `5000` (range `0`–`50000`). History is restored together with the screen.
- `ssh.outputBufferBytes`: maximum queued output and incomplete control sequence bytes, default `4194304` (range `65536`–`67108864`). Exceeding it closes the session with an error.
- Restoration has a 30-second acknowledgement timeout; a timed-out browser is detached and the SSH session remains subject to the normal resume window.

Incomplete VT instructions are held until complete, so snapshots never end inside a control sequence. Historical clipboard commands are not retained in the snapshot. Mouse encoding modes (`1006` SGR and `1016` SGR pixels), omitted by SerializeAddon 0.14, are queried from the headless emulator using DECRQM and appended to the snapshot so mouse-aware CLI applications retain working wheel input. The headless terminal is a passive state mirror and does not send duplicate terminal-query replies to SSH. The SSH process still depends on the running backend and the resume window; snapshots do not preserve a process across backend restarts.

The restoration components have separate ownership:

| Component | Responsibility |
| --- | --- |
| `shared/terminal-protocol.ts` | Browser/server message contract and transport limits |
| `terminal-session-manager.ts` | Session registry, target policy and runtime settings injection |
| `terminal-session.ts` | SSH lifetime, current attachment, restore phases and expiry |
| `terminal-state.ts` | Ordered terminal parsing, snapshots and sequence boundaries |
| `secure-terminal-transport.ts` | Bounded secure send/receive queues and socket lifetime |
| `terminal-restore-controller.ts` | Snapshot/live parsing order, size negotiation and input permissions |
| `useTerminalSession.ts` | Session and transport lifetime, suspension and reconnection |
| `useTerminalDisplay.ts` | Page lifetime and exclusive panel state in React |
| `terminal-display.ts` | Browser xterm, input ownership, focus, clipboard and gesture lifetime |
| `terminal-layout.ts` | Visual viewport, container measurement and grid changes |
| `touch-scroll.ts` | Touch recognition and dispatch to local history, mouse wheel or paging |

Attachments progress through `snapshotting → awaiting-ready → resizing → interactive`. Every input, reply and queued resize is checked against the current attachment. Historical snapshot parsing suppresses replies and clipboard effects; live query replies during restoration use `terminal-reply` with the current restore ID, while user input stays disabled until `restored`. Input that arrives at the server during restoration is intentionally discarded, including in-flight input sent before the browser sees a replacement snapshot; commands are never replayed after recovery.

Live output is sent immediately while the browser has capacity; ordinary keystroke echo has no batching timer. A consumption window allows eight output frames or 256 KiB in flight. While full, pending output is combined up to 256 KiB or 2048 source chunks, then replaced by an ordered snapshot if the browser falls further behind. Browsers acknowledge only after parsing, and combined output carries its first and last sequence numbers. Old-dimension pending output is replaced with a new-dimension snapshot only when dimensions actually change; unchanged dimensions let queued increments drain without restarting recovery. SSH exit preserves pending final output through a last snapshot.

Hidden pages suspend incremental output. Returning to the foreground retains the xterm instance, replaces its connection and restore controller, and restores the latest screen and bounded history through a fresh secure connection using the saved session ID. Recovery eligibility uses error types and socket close codes rather than displayed text. Actual disconnection still starts the configured resume window. Browser transport queues retain the final safety limit of 16 MiB or 2048 pending messages per direction. WebSocket sends also check encrypted frame size and buffered bytes. Input is limited to 64 Ki characters and fails explicitly on overflow or if buffered input cannot be flushed before suspension. These transport limits remain separate from the terminal parsing limit, which closes SSH on overflow.

The server mirror maintains screen state for snapshots but does not answer terminal queries on behalf of the browser. Query replies remain browser-owned and are forwarded to SSH. Queries in suspended or snapshot-replaced output are not replayed by snapshots; programs waiting for those replies may time out or continue waiting.

Backend compilation keeps the server at `dist/backend/server.js` and emits the shared contract under `dist/shared`. Production dependency tracing includes the shared runtime module.
