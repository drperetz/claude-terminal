# Claude Terminal

**Your Claude Code session, mirrored to your phone.**

The relay spawns Claude Code inside a pseudo-terminal on your PC and streams
raw terminal bytes over an authenticated WebSocket. The iOS app renders those
bytes with SwiftTerm, so what you see on the phone is the actual terminal, ANSI
colors and cursor movement included, not a reformatted transcript. You can type
back.

Pair once by scanning a QR code. The session survives the app going to the
background: reconnect and the relay replays its scrollback.

[![build](https://github.com/MaxWynnDev/claude-terminal/actions/workflows/build.yml/badge.svg)](https://github.com/MaxWynnDev/claude-terminal/actions/workflows/build.yml)
![license](https://img.shields.io/badge/license-MIT-green)
![platform](https://img.shields.io/badge/relay-Windows-blue)
![platform](https://img.shields.io/badge/app-iOS%2017%2B-blue)

<img src="docs/connect-screen.png" alt="The Claude Terminal connect screen on iOS" width="300">

<sub>Captured by CI, which boots a simulator, installs the app, launches it,
screenshots what it draws, and fails if the process died on launch. Every build
publishes a fresh capture as an artifact; this committed copy is refreshed by
hand, so treat it as accurate as of the last commit that touched the UI.</sub>

> **Wanted:** a shot of the terminal view mirroring a live session on a real
> device. That one needs a running relay and a completed pairing, so CI cannot
> produce it.

---

## How it works

```
┌─────────────────────┐                      ┌──────────────────┐
│  PC                 │                      │  iPhone          │
│                     │                      │                  │
│  claude ──▶ ConPTY  │   wss:// + token     │  SwiftTerm view  │
│              │      │ ◀──────────────────▶ │        │         │
│              └─ relay (node-pty + ws)      │        └─ keys   │
└─────────────────────┘                      └──────────────────┘
```

Four message types, all JSON, terminal payloads base64 encoded:

| Direction | Message |
|---|---|
| app to relay | `{ type: "input", data: "<base64 keystrokes>" }` |
| app to relay | `{ type: "resize", cols: N, rows: N }` |
| relay to app | `{ type: "output", data: "<base64 ANSI bytes>" }` |
| relay to app | `{ type: "ping" }` |

Output is coalesced on a 16ms timer, so a burst of PTY writes becomes one
frame instead of hundreds of tiny WebSocket messages. The relay keeps the last
5000 output chunks so a reconnecting client can be caught up in one message.

## Setup

**Relay (Windows, Node 20+):**

```bash
cd relay
npm install
npm run build
```

Then run `start-relay.bat`. It prints a QR code.

`dist/` is generated and gitignored, so `npm run build` is not optional. The
launchers run `dist/server.js` directly, and a stale build silently runs old
code.

`node-pty` is a native module, so `npm install` needs a build toolchain
(Visual Studio Build Tools on Windows).

**App (macOS with Xcode 15+, iOS 17+ target):**

```bash
brew install xcodegen          # if you do not have it
cd ios/ClaudeTerminal
xcodegen generate              # project.yml -> ClaudeTerminal.xcodeproj
open ClaudeTerminal.xcodeproj
```

The `.xcodeproj` is generated, not committed. `project.yml` is the source of
truth, so xcodegen is required to build.

Set your own signing team in Xcode. The repo deliberately does not hardcode
one. Build to a device (the camera is needed for the QR scan), then scan the
code the relay printed.

**Launchers:**

| Script | Shell | Notes |
|---|---|---|
| `start-relay.bat` | `claude` | The normal one |
| `start-relay-cmd.bat` | `cmd` | Plain shell, useful for testing the pipe |
| `start-relay-skip-permissions.bat` | `claude --dangerously-skip-permissions` | Asks you to confirm. Read the security section first. |

**Environment:**

| Variable | Default | Meaning |
|---|---|---|
| `RELAY_PORT` | `7681` | Listen port |
| `RELAY_BIND` | `0.0.0.0` | Bind address. Narrow it if you know your interface. |
| `RELAY_TLS` | on | Set `false` to disable, which then requires `RELAY_INSECURE` |
| `RELAY_INSECURE` | unset | Acknowledge running in plaintext |
| `RELAY_SHELL` | `claude` | `claude`, or `cmd` for a plain shell |
| `RELAY_SKIP_PERMISSIONS` | unset | Pass `--dangerously-skip-permissions` |
| `RELAY_MAX_CLIENTS` | `1` | Devices allowed at once |
| `RELAY_PAIR_WINDOW_MIN` | `10` | Minutes an unpaired token stays valid |
| `RELAY_RESET` | unset | Forget the existing pairing and issue a new token |
| `RELAY_STATE_DIR` | `~/.claude-terminal` | Where the certificate and pairing token live |

## Tests

```bash
cd relay && npm test
```

Five behavioural tests covering the claims in `SECURITY.md`: both startup
refusals, token rejection, and the one device cap. They run the built server as
a real process, because the guards call `process.exit` and importing a function
would not prove the process refuses to come up.

## Security

The short version: this software puts a live shell on your local network. It
is built for a home or office network you control. Do not run it on public
Wi-Fi, and do not port forward it to the internet.

`SECURITY.md` has the full threat model. The essentials:

**TLS is on by default and the certificate is pinned.** The relay self-signs,
so there is no certificate authority to validate against. Instead it prints the
SHA-256 of its certificate into the QR code, and the app refuses any TLS
session presenting a different one. Without that pin, TLS would protect you
from someone passively sniffing the network but not from someone actively
sitting in the middle, and since the pairing token travels in the connection
URL, an interceptor would capture the token too.

**The relay refuses two combinations outright.** Running in plaintext requires
setting `RELAY_INSECURE=true` deliberately. Running skip-permissions in
plaintext is refused with no override at all, because it composes into
unattended remote code execution: anyone who lifts the token off the wire can
run commands on your machine with no approval prompt.

**One device at a time.** The pairing token is a bearer credential. A second
holder of it would otherwise attach to the same live PTY, have the entire
scrollback replayed to them, and be able to type.

**Tokens are 32 random bytes, compared in constant time,** stored `0600`, and
an unpaired token expires after ten minutes so a stale QR screenshot is not a
permanent key. `RELAY_RESET=true` revokes a pairing.

## Known limitations

- **The relay is Windows first.** It uses ConPTY through `node-pty`. The code
  now picks a sane shell on other platforms, but it is untested there.
- **The pairing token is stored in iOS `UserDefaults`, not the Keychain.**
  That is the right next fix. It matters if someone has your unlocked device
  or an unencrypted backup of it.
- **The token travels in the WebSocket URL query string.** Pinned TLS protects
  it in transit. Moving it into a header would be better hygiene.
- **One PTY per relay.** No multiple sessions, no session picker.
- **No App Store build.** Build it yourself with your own signing identity.

## License

MIT. See `LICENSE`.
