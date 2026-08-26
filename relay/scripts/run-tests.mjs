// Find the test files and run them.
//
// Two problems this avoids:
//
//   1. `node --test "test/**/*.test.mjs"` only understands glob patterns on
//      newer Node. On Node 20 it reports "Could not find" and exits 1, so the
//      suite's portability depended on the developer's Node version.
//   2. A glob that matches nothing exits 0 with "tests 0". A renamed or
//      relocated test file would turn the whole suite into a green no-op, so
//      finding zero files has to be a hard failure, not a quiet pass.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEST_DIR = path.join(ROOT, "test");

/** Every *.test.mjs under test/, recursively. */
function findTests(dir) {
  let out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out = out.concat(findTests(full));
    else if (entry.name.endsWith(".test.mjs")) out.push(full);
  }
  return out;
}

let files = [];
try {
  files = findTests(TEST_DIR);
} catch (err) {
  console.error(`Cannot read ${TEST_DIR}: ${err.message}`);
  process.exit(1);
}

if (files.length === 0) {
  console.error(`No *.test.mjs under ${TEST_DIR}. Refusing to report a green suite.`);
  process.exit(1);
}

console.error(`running ${files.length} test file(s):`);
for (const f of files) console.error(`  ${path.relative(ROOT, f)}`);

const child = spawn(process.execPath, ["--test", ...files], {
  stdio: "inherit",
  cwd: ROOT,
});
child.on("exit", (code) => process.exit(code ?? 1));
