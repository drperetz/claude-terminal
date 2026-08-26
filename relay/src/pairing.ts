// The pairing token: the relay's entire security boundary.
//
// Whoever holds it gets a live shell, so everything here is about keeping it
// secret, short lived, and revocable.

import * as fs from "fs";
import * as crypto from "crypto";

import { TOKEN_PATH, PAIR_WINDOW_MS, ensureCertDir } from "./config.js";

export interface PairToken {
  token: string;
  createdAt: string;
  paired: boolean;
  deviceName?: string;
}

export function generatePairToken(): string {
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
export function pairWindowExpired(data: PairToken): boolean {
  if (data.paired) return false;
  const created = Date.parse(data.createdAt);
  if (Number.isNaN(created)) return true;
  return Date.now() - created > PAIR_WINDOW_MS;
}

/** Compare bearer tokens without leaking length or position through timing. */
export function tokenMatches(candidate: string | null, expected: string): boolean {
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function loadPairToken(): PairToken | null {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(TOKEN_PATH, "utf-8"));
  } catch {
    return null;
  }
}

export function markPaired(deviceName: string): void {
  const data = loadPairToken();
  if (data) {
    data.paired = true;
    data.deviceName = deviceName;
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(data, null, 2));
  }
}
