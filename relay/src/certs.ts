// Self-signed TLS for the relay, and the fingerprint the app pins.

import * as fs from "fs";
import { execSync } from "child_process";
import * as crypto from "crypto";

import { CERT_PATH, KEY_PATH, USE_TLS, ensureCertDir } from "./config.js";

export function generateSelfSignedCert(): { cert: string; key: string } {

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
export function certFingerprint(certPem: string): string {
  const body = certPem
    .replace(/-----BEGIN CERTIFICATE-----/g, "")
    .replace(/-----END CERTIFICATE-----/g, "")
    .replace(/\s+/g, "");
  const der = Buffer.from(body, "base64");
  return crypto.createHash("sha256").update(der).digest("hex");
}

export function loadOrCreateCerts(): { cert: string; key: string } | null {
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
