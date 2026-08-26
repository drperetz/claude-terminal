# Security

## What this software does, plainly

Claude Terminal puts an interactive shell on your local network and hands the
key to whoever scans a QR code. The relay spawns Claude Code (or `cmd`) in a
pseudo-terminal, listens on a TCP port, and forwards keystrokes into that PTY
from any client holding the pairing token.

That is the whole product. Everything below is about bounding it.

Run it on a network you control. Do not run it on public Wi-Fi. Do not port
forward it to the internet. If you need remote access, put it behind a VPN or
something like Tailscale and let that layer do the authentication.

## The threat model

**What an attacker gets from the pairing token:** everything. A live shell,
the scrollback of the session so far, and the ability to type. With
`RELAY_SKIP_PERMISSIONS=true` they also get command execution with no approval
prompt. The token is the entire security boundary, so the design is mostly
about keeping it secret and short lived.

**Who is in scope:**

- Someone else on your local network, passive (sniffing) or active
  (machine-in-the-middle)
- Someone who photographs or screenshots the QR code
- Someone who picks up your unlocked phone

**Who is not in scope:**

- An attacker who already has code execution on the PC running the relay.
  They do not need the relay, they already have the shell it would give them.
- A malicious Claude Code session. The relay is a pipe to a terminal, and it
  does not sandbox what runs in that terminal.

## Controls

| Control | Where | What it stops |
|---|---|---|
| 32-byte random token | `server.ts` `generatePairToken` | Guessing. 256 bits is not brute forced. |
| Constant-time compare | `server.ts` `tokenMatches` | Timing oracles on the compare |
| TLS on by default | `server.ts` `USE_TLS` | Passive sniffing of the token and session |
| Certificate pinning | `ConnectionManager.swift` delegate | Active machine-in-the-middle |
| Plaintext requires `RELAY_INSECURE` | `server.ts` startup | Accidentally running unencrypted |
| Skip-permissions over plaintext refused | `server.ts` startup | Unattended remote code execution |
| One client at a time | `server.ts` `MAX_CLIENTS` | A second token holder joining silently |
| 10 minute pairing window | `server.ts` `pairWindowExpired` | A stale QR screenshot becoming a permanent key |
| Token file mode `0600` | `server.ts` `generatePairToken` | Other local users reading the token (POSIX) |
| `RELAY_RESET=true` | `server.ts` startup | No way to revoke a pairing |

### On certificate pinning

The relay self-signs, so a client has no certificate authority to validate
against. The earlier version of this app handled that by accepting every
certificate it was offered, which meant TLS encrypted the connection but
authenticated nothing. Anyone able to intercept the connection could present
their own certificate, terminate the TLS session, and read the pairing token
out of the URL.

Now the relay computes the SHA-256 of its certificate in DER form and puts it
in the QR code alongside the token. The app pins that value and refuses any
session presenting a different certificate. A TLS relay whose QR carries no
fingerprint is refused rather than trusted, so an old relay cannot downgrade a
new app back into accepting anything.

## Known weaknesses

These are real and not yet fixed. They are listed here rather than left for
you to discover.

1. **The pairing token is stored in iOS `UserDefaults`, not the Keychain.**
   `UserDefaults` is a plist in the app container. It is not encrypted beyond
   the device's own file protection and it can appear in unencrypted backups.
   This is the highest-value remaining fix.
2. **The token is in the WebSocket URL query string.** Pinned TLS keeps it off
   the wire in the clear, but query strings are the wrong place for a
   credential in general. A `Sec-WebSocket-Protocol` header would be better.
3. **Scrollback is replayed to any accepted client.** That is the reconnection
   feature working as designed, but it means token compromise exposes session
   history, not just future input.
4. **No rate limiting on connection attempts.** With a 256-bit token this is
   not a practical guessing risk, but it does mean an attacker can generate
   unlimited log noise.
5. **The relay trusts `RELAY_*` environment variables completely.** They are
   operator input, not remote input, so this is by design, but anything that
   can set the relay's environment can turn off its protections.

## Reporting a vulnerability

Open a GitHub issue for anything already public or low severity. For anything
that would put existing users at risk, use GitHub's private vulnerability
reporting on this repository instead of a public issue.

There is no bounty and no SLA. This is a personal project.
