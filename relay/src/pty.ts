// The pseudo-terminal the relay mirrors, and the throttler that batches its
// output into frames instead of hundreds of tiny WebSocket messages.

import { spawn as ptySpawn, type IPty } from "node-pty";
import { WebSocket } from "ws";
import * as os from "os";

import { SHELL, SKIP_PERMISSIONS, OUTPUT_THROTTLE_MS } from "./config.js";

export interface PtySession {
  pty: IPty;
  clients: Set<WebSocket>;
  scrollbackBuffer: Buffer[];
  maxScrollback: number;
}

export function createPtySession(cols: number, rows: number): PtySession {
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

export class OutputThrottler {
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
