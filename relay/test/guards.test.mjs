// Behavioural tests for the relay's security guards.
//
// SECURITY.md makes specific claims. These exercise them against the built
// server as a real process, because the guards are process level (they call
// process.exit) and a unit test importing a function would not prove the
// process actually refuses to come up.
//
// Run: npm test (after npm run build)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { WebSocket } from "ws";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "dist", "server.js");
// Isolated state dir: a test run must never touch a real pairing.
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "relay-test-"));
const TOKEN_PATH = path.join(STATE_DIR, "pair-token.json");
const BASE_ENV = { RELAY_STATE_DIR: STATE_DIR };

/** Run the relay to completion and capture how it exited. */
function runToExit(env, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, ...BASE_ENV, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));

    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: null, stdout, stderr, timedOut: true });
    }, timeoutMs);

    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut: false });
    });
  });
}

/** Start the relay and resolve once it prints its banner. */
function startAndWait(env, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, ...BASE_ENV, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`relay did not start in ${timeoutMs}ms. stdout:\n${stdout}`));
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += d;
      // "Devices:" is the last line of the banner block. Resolving on an
      // earlier line hands the caller a half-flushed banner, and any assertion
      // about a later line fails for the wrong reason.
      if (stdout.includes("Devices:")) {
        clearTimeout(timer);
        setTimeout(() => resolve({ child, stdout }), 500);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`relay exited early (${code}). stdout:\n${stdout}`));
    });
  });
}

function readToken() {
  return JSON.parse(fs.readFileSync(TOKEN_PATH, "utf-8")).token;
}

/** Connect and resolve with how the server responded. */
function connect(port, token, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}&device=test`);
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      resolve(v);
    };
    ws.on("close", (code, reason) => done({ closed: code, reason: String(reason) }));
    ws.on("message", () => done({ accepted: true }));
    ws.on("open", () => setTimeout(() => done({ accepted: true, silent: true }), 3000));
    ws.on("error", () => done({ error: true }));
    setTimeout(() => done({ timedOut: true }), timeoutMs);
  });
}

// Fresh pairing per run so a previous run's sticky pairing cannot mask a
// rejection. Deleting the file is what RELAY_RESET does at startup.
function clearPairing() {
  try { fs.rmSync(TOKEN_PATH); } catch {}
}

test("refuses to start in plaintext without an explicit acknowledgement", async () => {
  const r = await runToExit({ RELAY_TLS: "false", RELAY_SHELL: "cmd", RELAY_PORT: "7791" });
  assert.equal(r.code, 1, "expected exit 1");
  assert.match(r.stderr, /Refusing to start without TLS/);
});

test("refuses skip-permissions over plaintext even when insecure is acknowledged", async () => {
  const r = await runToExit({
    RELAY_TLS: "false",
    RELAY_INSECURE: "true",
    RELAY_SKIP_PERMISSIONS: "true",
    RELAY_SHELL: "claude",
    RELAY_PORT: "7792",
  });
  assert.equal(r.code, 1, "expected exit 1: this combination has no override");
  assert.match(r.stderr, /skip-permissions over plaintext/);
});

test("starts in plaintext once the risk is acknowledged", async () => {
  clearPairing();
  const { child, stdout } = await startAndWait({
    RELAY_TLS: "false",
    RELAY_INSECURE: "true",
    RELAY_SHELL: "cmd",
    RELAY_PORT: "7793",
  });
  try {
    assert.match(stdout, /TLS:       DISABLED/);
    assert.match(stdout, /WARNING: running in plaintext/);
  } finally {
    child.kill();
  }
});

test("rejects a connection carrying the wrong token", async () => {
  clearPairing();
  const { child } = await startAndWait({
    RELAY_TLS: "false",
    RELAY_INSECURE: "true",
    RELAY_SHELL: "cmd",
    RELAY_PORT: "7794",
  });
  try {
    const wrong = "0".repeat(64);
    const res = await connect(7794, wrong);
    assert.equal(res.closed, 4001, `expected close 4001, got ${JSON.stringify(res)}`);
  } finally {
    child.kill();
  }
});

test("accepts the right token, then refuses a second device", async () => {
  clearPairing();
  const { child } = await startAndWait({
    RELAY_TLS: "false",
    RELAY_INSECURE: "true",
    RELAY_SHELL: "cmd",
    RELAY_PORT: "7795",
  });
  try {
    const token = readToken();

    const first = await connect(7795, token);
    assert.ok(first.accepted, `first device should be accepted, got ${JSON.stringify(first)}`);

    // The first socket is closed by connect(), but the PTY session survives a
    // disconnect by design, so re-connecting proves the cap counts live
    // clients rather than sessions. Hold one open and race a second.
    const held = new WebSocket(`ws://127.0.0.1:7795/?token=${token}&device=held`);
    await new Promise((r) => held.on("open", r));

    const second = await connect(7795, token);
    assert.equal(
      second.closed,
      4002,
      `second device should be refused with 4002, got ${JSON.stringify(second)}`
    );
    held.close();
  } finally {
    child.kill();
  }
});
