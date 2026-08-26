/**
 * Claude Terminal Relay Server
 *
 * Spawns Claude Code in a pseudo-terminal and streams raw terminal I/O over
 * WebSocket to the iOS app, which renders the ANSI output with SwiftTerm to
 * produce a byte-perfect mirror of the PC terminal.
 *
 * Protocol (4 message types):
 *   Client -> Server:  { type: "input",  data: "<base64 keystrokes>" }
 *   Client -> Server:  { type: "resize", cols: N, rows: N }
 *   Server -> Client:  { type: "output", data: "<base64 ANSI bytes>" }
 *   Server -> Client:  { type: "ping" }
 *
 * Wiring only. The pieces live in config, certs, pairing, pty, and net.
 */

import { WebSocketServer, WebSocket } from "ws";
import * as https from "https";
import * as http from "http";
// @ts-ignore - no types available
import qrcode from "qrcode-terminal";

import {
  PORT,
  BIND_ADDR,
  USE_TLS,
  INSECURE_ACK,
  SHELL,
  SKIP_PERMISSIONS,
  RESET_PAIRING,
  MAX_CLIENTS,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  PING_INTERVAL_MS,
} from "./config.js";
import { certFingerprint, loadOrCreateCerts } from "./certs.js";
import {
  generatePairToken,
  loadPairToken,
  markPaired,
  pairWindowExpired,
  tokenMatches,
} from "./pairing.js";
import { createPtySession, OutputThrottler, type PtySession } from "./pty.js";
import { getLocalIP } from "./net.js";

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

// ── Entry Point ─────────────────────────────────────────────────────────────

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
