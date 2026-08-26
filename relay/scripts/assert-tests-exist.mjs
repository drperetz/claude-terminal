// A test glob that matches nothing exits 0. Node reports "tests 0" and npm
// reports success, so a renamed or relocated test file turns the whole suite
// into a green no-op. Fail loudly instead.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "test");

let files = [];
try {
  files = fs.readdirSync(TEST_DIR).filter((f) => f.endsWith(".test.mjs"));
} catch {
  console.error(`No test directory at ${TEST_DIR}`);
  process.exit(1);
}

if (files.length === 0) {
  console.error(`No *.test.mjs files in ${TEST_DIR}. Refusing to report a green suite.`);
  process.exit(1);
}

console.error(`test files: ${files.length} (${files.join(", ")})`);
