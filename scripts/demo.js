// Exercise the published CLI contract against a real temporary directory.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathdialect.js", import.meta.url));
const root = await mkdtemp(path.join(tmpdir(), "pathdialect-demo-"));
const decomposed = path.join(root, "Cafe\u0301.txt");
const normalized = path.join(root, "Caf\u00e9.txt");

function check(expectedStatus, expectedReport) {
  const result = spawnSync(process.execPath, [cli, "check", root], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, expectedStatus, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), expectedReport);
  return result.stdout.trim();
}

try {
  await writeFile(decomposed, "synthetic fixture\n", { flag: "wx" });
  const before = check(1, {
    profile: "portable-v1",
    violations: [{ rule: "non-nfc", paths: ["Cafe\u0301.txt"] }],
  });
  process.stdout.write(`before rename [1] ${before}\n`);

  await unlink(decomposed);
  await writeFile(normalized, "synthetic fixture\n", { flag: "wx" });
  const after = check(0, { profile: "portable-v1", violations: [] });
  process.stdout.write(`after rename  [0] ${after}\n`);
} finally {
  await rm(root, { recursive: true, force: true });
}
