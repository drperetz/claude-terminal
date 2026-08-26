/**
 * Claude Terminal Relay Server
 *
 * Spawns Claude Code in a Windows ConPTY and streams raw terminal I/O
 * over WebSocket to the iOS app. The iOS app renders the ANSI output
 * using SwiftTerm, producing a byte-perfect mirror of the PC terminal.
 *
 * Protocol (4 message types):
 *   Client → Server:  { type: "input",  data: "<base64 keystrokes>" }
 *   Client → Server:  { type: "resize", cols: N, rows: N }
 *   Server → Client:  { type: "output", data: "<base64 ANSI bytes>" }
 *   Server → Client:  { type: "ping" }
 */

import { spawn as ptySpawn, type IPty } from "node-pty";
import { WebSocketServer, WebSocket } from "ws";
import * as crypto from "crypto";
import * as https from "https";
import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
// @ts-ignore - no types available
import qrcode from "qrcode-terminal";

// ── Config ──────────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.RELAY_PORT || "7681", 10);
const BIND_ADDR = process.env.RELAY_BIND || "0.0.0.0";
const USE_TLS = process.env.RELAY_TLS !== "false";
// Plaintext puts the pairing token on the wire in the clear on every connect.
// Make the operator say so out loud rather than defaulting into it.
const INSECURE_ACK = process.env.RELAY_INSECURE === "true";
// Overridable so a test run cannot clobber a real pairing on the machine.
const CERT_DIR = process.env.RELAY_STATE_DIR || path.join(os.homedir(), ".claude-terminal");
const CERT_PATH = path.join(CERT_DIR, "cert.pem");
const KEY_PATH = path.join(CERT_DIR, "key.pem");
const TOKEN_PATH = path.join(CERT_DIR, "pair-token.json");
const SHELL = process.env.RELAY_SHELL || "claude";
const SKIP_PERMISSIONS = process.env.RELAY_SKIP_PERMISSIONS === "true";
const RESET_PAIRING = process.env.RELAY_RESET === "true";
// One phone per relay. A second holder of the token would otherwise attach to
// the same live PTY, receive the whole scrollback, and be able to type.
const MAX_CLIENTS = Math.max(1, parseInt(process.env.RELAY_MAX_CLIENTS || "1", 10));
// An unpaired token is a bearer credential sitting on screen as a QR code.
// Give it a short life so a stale screenshot is not a permanent key.
const PAIR_WINDOW_MS =
  Math.max(1, parseInt(process.env.RELAY_PAIR_WINDOW_MIN || "10", 10)) * 60_000;
const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 30;
const PING_INTERVAL_MS = 10_000;
const OUTPUT_THROTTLE_MS = 16; // ~60fps max

// ── TLS Certificate Generation ──────────────────────────────────────────────

function ensureCertDir(): void {
  if (!fs.existsSync(CERT_DIR)) {
    fs.mkdirSync(CERT_DIR, { recursive: true });
  }
}

import { execSync } from "child_process";

function generateSelfSignedCert(): { cert: string; key: string } {

  ensureCertDir();

  execSync(
    `openssl req -x509 -newkey rsa:2048 -keyout "${KEY_PATH}" -out "${CERT_PATH}" ` +
      `-days 365 -nodes -subj "/CN=claude-terminal-relay"`,
    { stdio: "pipe" }
  );

  return {
    cert: fs.readFileSync(CERT_PATH, "utf-8"),
    key: fs.readFileSync(KEY_PATH, "utf-8"),
  };
}

/**
 * SHA-256 of the certificate in DER form.
 *
 * The relay self-signs, so a client cannot validate it against a CA. The app
 * pins this fingerprint instead: it arrives out of band inside the QR code,
 * and the app refuses any TLS session presenting a different certificate.
 * Without this, TLS here would encrypt against a passive sniffer but do
 * nothing against an active machine-in-the-middle on the same network.
 */
function certFingerprint(certPem: string): string {
  const body = certPem
    .replace(/-----BEGIN CERTIFICATE-----/g, "")
    .replace(/-----END CERTIFICATE-----/g, "")
    .replace(/\s+/g, "");
  const der = Buffer.from(body, "base64");
  return crypto.createHash("sha256").update(der).digest("hex");
}

function loadOrCreateCerts(): { cert: string; key: string } | null {
  if (!USE_TLS) return null;

  if (fs.existsSync(CERT_PATH) && fs.existsSync(KEY_PATH)) {
    return {
      cert: fs.readFileSync(CERT_PATH, "utf-8"),
      key: fs.readFileSync(KEY_PATH, "utf-8"),
    };
  }

  console.log("Generating self-signed TLS certificate...");
  return generateSelfSignedCert();
}

// ── Pairing Token ───────────────────────────────────────────────────────────

interface PairToken {
  token: string;
  createdAt: string;
  paired: boolean;
  deviceName?: string;
}

function generatePairToken(): string {
  ensureCertDir();
  const token = crypto.randomBytes(32).toString("hex");
  const data: PairToken = {
    token,
    createdAt: new Date().toISOString(),
    paired: false,
  };
  // 0600: this token grants a shell. A no-op on Windows, correct elsewhere.
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(data, null, 2), { mode: 0o600 });
  return token;
}

/** An unpaired token is only valid inside the pairing window. */
function pairWindowExpired(data: PairToken): boolean {
  if (data.paired) return false;
  const created = Date.parse(data.createdAt);
  if (Number.isNaN(created)) return true;
  return Date.now() - created > PAIR_WINDOW_MS;
}

/** Compare bearer tokens without leaking length or position through timing. */
function tokenMatches(candidate: string | null, expected: string): boolean {
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function loadPairToken(): PairToken | null {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(TOKEN_PATH, "utf-8"));
  } catch {
    return null;
  }
}

function markPaired(deviceName: string): void {
  const data = loadPairToken();
  if (data) {
    data.paired = true;
    data.deviceName = deviceName;
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(data, null, 2));
  }
}

// ── PTY Management ──────────────────────────────────────────────────────────

interface PtySession {
  pty: IPty;
  clients: Set<WebSocket>;
  scrollbackBuffer: Buffer[];
  maxScrollback: number;
}

function createPtySession(cols: number, rows: number): PtySession {
  // Determine shell and args
  let shellCmd: string;
  let shellArgs: string[];

  if (SHELL === "claude") {
    shellCmd = "claude";
    shellArgs = SKIP_PERMISSIONS ? ["--dangerously-skip-permissions"] : [];
  } else {
    // The relay is developed on Windows but the PTY layer is cross-platform.
    // Do not hand a POSIX host "cmd.exe".
    shellCmd =
      process.platform === "win32"
        ? process.env.COMSPEC || "cmd.exe"
        : process.env.SHELL || "/bin/bash";
    shellArgs = [];
  }

  console.log(`Spawning PTY: ${shellCmd} ${shellArgs.join(" ")}`);
  console.log(`Terminal size: ${cols}x${rows}`);

  const pty = ptySpawn(shellCmd, shellArgs, {
    name: "xterm-256color",
    cols,
    rows,
    cwd: os.homedir(),
    env: {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    } as Record<string, string>,
  });

  const session: PtySession = {
    pty,
    clients: new Set(),
    scrollbackBuffer: [],
    maxScrollback: 5000, // keep last 5000 chunks for reconnection
  };

  return session;
}

// ── Output Throttling ───────────────────────────────────────────────────────

class OutputThrottler {
  private pending: Buffer[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private callback: (data: Buffer) => void;

  constructor(callback: (data: Buffer) => void) {
    this.callback = callback;
  }

  push(data: Buffer): void {
    this.pending.push(data);
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), OUTPUT_THROTTLE_MS);
    }
  }

  private flush(): void {
    this.timer = null;
    if (this.pending.length === 0) return;
    const combined = Buffer.concat(this.pending);
    this.pending = [];
    this.callback(combined);
  }

  destroy(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = [];
  }
}

// ── WebSocket Server ────────────────────────────────────────────────────────

async function main(): Promise<void> {
  let certs: { cert: string; key: string } | null = null;

  if (USE_TLS) {
    try {
      certs = loadOrCreateCerts();
    } catch (err) {
      console.warn("TLS cert generation failed, falling back to plain WS:", err);
    }
  }

  // Create HTTP(S) server
  const httpServer = certs
    ? https.createServer({ cert: certs.cert, key: certs.key })
    : http.createServer();

  const wss = new WebSocketServer({ server: httpServer });
  const tlsActive = certs !== null;

  // -- Refuse the indefensible combinations --------------------------------

  if (!tlsActive && !INSECURE_ACK) {
    console.error("");
    console.error("  Refusing to start without TLS.");
    console.error("");
    console.error("  The pairing token is a bearer credential and it travels in");
    console.error("  the connection URL. In plaintext, anyone who can observe this");
    console.error("  network reads it, and that token grants a live shell.");
    console.error("");
    console.error("  Pick one:");
    console.error("    - Install openssl so the relay can self-sign a certificate");
    console.error("    - Stop setting RELAY_TLS=false");
    console.error("    - Set RELAY_INSECURE=true to accept the risk above");
    console.error("");
    process.exit(1);
  }

  if (SKIP_PERMISSIONS && !tlsActive) {
    console.error("");
    console.error("  Refusing to start: skip-permissions over plaintext.");
    console.error("");
    console.error("  --dangerously-skip-permissions lets whoever holds the token run");
    console.error("  commands with no approval prompt. Combined with a token an");
    console.error("  observer can lift off the wire, that is unattended remote code");
    console.error("  execution on this machine. This pair has no override.");
    console.error("");
    process.exit(1);
  }

  // Generate or load pairing token
  let pairData = loadPairToken();
  let pairToken: string;

  if (RESET_PAIRING && pairData) {
    console.log("RELAY_RESET set: discarding the existing pairing.");
    pairData = null;
  }

  if (!pairData || !pairData.paired) {
    pairToken = generatePairToken();
    pairData = loadPairToken();
  } else {
    pairToken = pairData.token;
    console.log(`Previously paired with: ${pairData.deviceName || "unknown device"}`);
  }

  // Active PTY session (single session for now)
  let session: PtySession | null = null;

  // ── Connection handler ──────────────────────────────────────────────────

  wss.on("connection", (ws: WebSocket, req) => {
    const url = new URL(req.url || "/", `http://localhost:${PORT}`);
    const clientToken = url.searchParams.get("token");
    const deviceName = url.searchParams.get("device") || "iPhone";
    const peer = req.socket.remoteAddress || "unknown";

    // Authenticate. Constant-time: the token is a bearer credential.
    if (!tokenMatches(clientToken, pairToken)) {
      console.warn(`Rejected connection from ${peer}: invalid token`);
      ws.close(4001, "Invalid pairing token");
      return;
    }

    if (pairData && pairWindowExpired(pairData)) {
      console.warn(`Rejected connection from ${peer}: pairing window expired`);
      ws.close(4003, "Pairing window expired. Restart the relay to pair again.");
      return;
    }

    // One device at a time. Otherwise a second token holder silently joins the
    // live PTY and has its scrollback replayed to them.
    if (session && session.clients.size >= MAX_CLIENTS) {
      console.warn(
        `Rejected connection from ${peer}: ${session.clients.size} device(s) already attached`
      );
      ws.close(4002, "Another device is already connected");
      return;
    }

    // Mark as paired
    if (!pairData?.paired) {
      markPaired(deviceName);
      pairData = loadPairToken();
      console.log(`Paired with: ${deviceName}`);
    }

    console.log(`Client connected: ${deviceName}`);

    // Get requested terminal size
    const cols = parseInt(url.searchParams.get("cols") || String(DEFAULT_COLS), 10);
    const rows = parseInt(url.searchParams.get("rows") || String(DEFAULT_ROWS), 10);

    // Create PTY session if none exists
    if (!session) {
      session = createPtySession(cols, rows);

      // Output throttler for this session
      const throttler = new OutputThrottler((data: Buffer) => {
        // Store in scrollback
        session!.scrollbackBuffer.push(data);
        if (session!.scrollbackBuffer.length > session!.maxScrollback) {
          session!.scrollbackBuffer.shift();
        }

        // Broadcast to all connected clients
        const msg = JSON.stringify({
          type: "output",
          data: data.toString("base64"),
        });

        for (const client of session!.clients) {
          if (client.readyState === WebSocket.OPEN) {
            client.send(msg);
          }
        }
      });

      // Listen to PTY output
      session.pty.onData((data: string) => {
        throttler.push(Buffer.from(data, "utf-8"));
      });

      // Handle PTY exit
      session.pty.onExit(({ exitCode, signal }) => {
        console.log(`Claude Code exited (code: ${exitCode}, signal: ${signal})`);
        const exitMsg = JSON.stringify({
          type: "exit",
          code: exitCode,
          signal,
        });
        for (const client of session!.clients) {
          if (client.readyState === WebSocket.OPEN) {
            client.send(exitMsg);
          }
        }
        throttler.destroy();
        session = null;
      });
    }

    // Add client to session
    session.clients.add(ws);

    // Send scrollback buffer to new client (for reconnection)
    if (session.scrollbackBuffer.length > 0) {
      const fullScrollback = Buffer.concat(session.scrollbackBuffer);
      ws.send(
        JSON.stringify({
          type: "output",
          data: fullScrollback.toString("base64"),
        })
      );
    }

    // ── Handle client messages ────────────────────────────────────────────

    ws.on("message", (raw: Buffer | string) => {
      if (!session) return;

      try {
        const msg = JSON.parse(raw.toString());

        switch (msg.type) {
          case "input": {
            // Decode base64 keystrokes and write to PTY
            const input = Buffer.from(msg.data, "base64").toString("utf-8");
            session.pty.write(input);
            break;
          }

          case "resize": {
            const newCols = Math.max(1, Math.min(500, msg.cols || DEFAULT_COLS));
            const newRows = Math.max(1, Math.min(200, msg.rows || DEFAULT_ROWS));
            session.pty.resize(newCols, newRows);
            console.log(`Terminal resized: ${newCols}x${newRows}`);
            break;
          }

          default:
            console.warn("Unknown message type:", msg.type);
        }
      } catch (err) {
        console.error("Failed to parse client message:", err);
      }
    });

    // ── Handle disconnect ─────────────────────────────────────────────────

    ws.on("close", () => {
      console.log(`Client disconnected: ${deviceName}`);
      if (session) {
        session.clients.delete(ws);
        // Keep PTY alive even if all clients disconnect
        // (they can reconnect and get scrollback)
      }
    });

    ws.on("error", (err) => {
      console.error("WebSocket error:", err.message);
      if (session) {
        session.clients.delete(ws);
      }
    });
  });

  // ── Ping keep-alive ────────────────────────────────────────────────────

  const pingTimer = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping" }));
      }
    });
  }, PING_INTERVAL_MS);

  // ── Start server ──────────────────────────────────────────────────────

  httpServer.listen(PORT, BIND_ADDR, () => {
    const protocol = certs ? "wss" : "ws";
    const localIP = getLocalIP();

    console.log("");
    console.log("╭──────────────────────────────────────────────────╮");
    console.log("│          Claude Terminal Relay Server             │");
    console.log("╰──────────────────────────────────────────────────╯");
    console.log("");
    console.log(`  Status:    Running`);
    console.log(`  Address:   ${protocol}://${localIP}:${PORT}`);
    console.log(`  Shell:     ${SHELL}${SKIP_PERMISSIONS ? " (permissions skipped)" : ""}`);
    console.log(`  TLS:       ${tlsActive ? "enabled (self-signed)" : "DISABLED"}`);
    console.log(`  Bind:      ${BIND_ADDR}:${PORT}`);
    console.log(`  Devices:   ${MAX_CLIENTS} at a time`);
    console.log("");

    if (!tlsActive) {
      console.log("  WARNING: running in plaintext. The pairing token is readable");
      console.log("  by anyone who can observe this network.");
      console.log("");
    }
    if (SKIP_PERMISSIONS) {
      console.log("  WARNING: skip-permissions is on. Whoever holds the token can");
      console.log("  run commands on this machine with no approval prompt.");
      console.log("");
    }

    if (!pairData?.paired) {
      // Build connection URL for QR code
      const fp = certs ? certFingerprint(certs.cert) : "";
      const connectURL =
        `claudeterminal://${localIP}:${PORT}` +
        `?token=${pairToken}&tls=${certs ? "1" : "0"}` +
        (fp ? `&fp=${fp}` : "");

      console.log("  Scan this QR code with the ClaudeTerminal app:");
      console.log("");
      qrcode.generate(connectURL, { small: true }, (code: string) => {
        // Indent each line
        const indented = code
          .split("\n")
          .map((line: string) => "  " + line)
          .join("\n");
        console.log(indented);
      });
      console.log("");
      console.log(`  Or connect manually:`);
      console.log(`  URL:   ${protocol}://${localIP}:${PORT}`);
      console.log(`  Token: ${pairToken.substring(0, 8)}...${pairToken.substring(56)}`);
      if (fp) {
        // Printed in full: manual pairing needs the whole value.
        console.log(`  Cert:  ${fp}`);
      }
    } else {
      console.log(`  Paired with: ${pairData.deviceName}`);
      console.log(`  Waiting for connection...`);
    }

    console.log("");
  });

  // ── Graceful shutdown ─────────────────────────────────────────────────

  const shutdown = () => {
    console.log("\nShutting down...");
    clearInterval(pingTimer);
    if (session) {
      session.pty.kill();
    }
    wss.close(() => {
      httpServer.close(() => {
        process.exit(0);
      });
    });
    // Force exit after 3 seconds
    setTimeout(() => process.exit(0), 3000);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// ── Utilities ───────────────────────────────────────────────────────────────

function getLocalIP(): string {
  const interfaces = os.networkInterfaces();

  // Skip VPN/virtual adapters — prefer real Ethernet/Wi-Fi
  const skipPatterns = [
    "tailscale", "zt", "zerotier", "tun", "tap", "vpn",
    "vethernet", "docker", "vmware", "virtualbox", "hyper-v",
    "wsl", "loopback",
  ];

  // First pass: find a real adapter (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
  for (const name of Object.keys(interfaces)) {
    const lower = name.toLowerCase();
    if (skipPatterns.some((p) => lower.includes(p))) continue;

    for (const iface of interfaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        return iface.address;
      }
    }
  }

  // Fallback: any non-internal IPv4
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        return iface.address;
      }
    }
  }

  return "127.0.0.1";
}

// ── Entry Point ─────────────────────────────────────────────────────────────

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
