#!/usr/bin/env node

/**
 * Quick-start entry point.
 * Checks dependencies and launches the relay server.
 */

import * as fs from "fs";
import * as path from "path";

// Verify claude is available
import { execSync } from "child_process";

try {
  execSync("claude --version", { stdio: "pipe" });
} catch {
  console.error("Error: 'claude' command not found.");
  console.error("Install Claude Code first: npm install -g @anthropic-ai/claude-code");
  process.exit(1);
}

// Import and run server
import("./server.js");
