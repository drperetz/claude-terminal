// Configuration, read once from the environment at process start.
//
// Every value here is operator input, never remote input. The relay is a
// single process serving one local device, so there is no per-request config.

import * as path from "path";
import * as os from "os";
import * as fs from "fs";

export const PORT = parseInt(process.env.RELAY_PORT || "7681", 10);
export const BIND_ADDR = process.env.RELAY_BIND || "0.0.0.0";
export const USE_TLS = process.env.RELAY_TLS !== "false";
// Plaintext puts the pairing token on the wire in the clear on every connect.
// Make the operator say so out loud rather than defaulting into it.
export const INSECURE_ACK = process.env.RELAY_INSECURE === "true";
// Overridable so a test run cannot clobber a real pairing on the machine.
export const CERT_DIR = process.env.RELAY_STATE_DIR || path.join(os.homedir(), ".claude-terminal");
export const CERT_PATH = path.join(CERT_DIR, "cert.pem");
export const KEY_PATH = path.join(CERT_DIR, "key.pem");
export const TOKEN_PATH = path.join(CERT_DIR, "pair-token.json");
export const SHELL = process.env.RELAY_SHELL || "claude";
export const SKIP_PERMISSIONS = process.env.RELAY_SKIP_PERMISSIONS === "true";
export const RESET_PAIRING = process.env.RELAY_RESET === "true";
// One phone per relay. A second holder of the token would otherwise attach to
// the same live PTY, receive the whole scrollback, and be able to type.
export const MAX_CLIENTS = Math.max(1, parseInt(process.env.RELAY_MAX_CLIENTS || "1", 10));
// An unpaired token is a bearer credential sitting on screen as a QR code.
// Give it a short life so a stale screenshot is not a permanent key.
export const PAIR_WINDOW_MS =
  Math.max(1, parseInt(process.env.RELAY_PAIR_WINDOW_MIN || "10", 10)) * 60_000;
export const DEFAULT_COLS = 120;
export const DEFAULT_ROWS = 30;
export const PING_INTERVAL_MS = 10_000;
export const OUTPUT_THROTTLE_MS = 16; // ~60fps max

/** The state directory holds the certificate and the pairing token. */
export function ensureCertDir(): void {
  if (!fs.existsSync(CERT_DIR)) {
    fs.mkdirSync(CERT_DIR, { recursive: true });
  }
}
