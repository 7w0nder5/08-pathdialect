import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HELP_TEXT, VERSION } from "../src/cli.js";
import { PROFILE, RULE_NAMES } from "../src/policy.js";

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const lockJson = JSON.parse(
  await readFile(new URL("../package-lock.json", import.meta.url), "utf8"),
);
const executable = await readFile(new URL("../bin/pathdialect.js", import.meta.url), "utf8");
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

assert.equal(packageJson.name, "pathdialect");
assert.equal(packageJson.version, VERSION);
assert.equal(packageJson.private, true);
assert.equal(packageJson.type, "module");
assert.equal(packageJson.license, "MIT");
assert.equal(packageJson.engines.node, ">=22.21.0");
assert.equal(packageJson.bin.pathdialect, "./bin/pathdialect.js");
assert.deepEqual(packageJson.files, [
  "bin",
  "src",
  "LICENSE",
  "README.md",
  "README.zh-CN.md",
]);
assert.deepEqual(packageJson.dependencies, undefined);
assert.equal(lockJson.name, packageJson.name);
assert.equal(lockJson.version, packageJson.version);
assert.equal(lockJson.packages[""].name, packageJson.name);
assert.equal(lockJson.packages[""].version, packageJson.version);
assert.equal(PROFILE, "portable-v1");
assert.deepEqual(RULE_NAMES, [
  "non-nfc",
  "nfc-collision",
  "ascii-case-collision",
  "windows-forbidden-character",
  "windows-reserved-name",
  "windows-trailing-dot-or-space",
  "symbolic-link",
  "non-regular-entry",
]);
assert.ok(HELP_TEXT.endsWith("\n"));
assert.ok(executable.startsWith("#!/usr/bin/env node\n"));

async function javascriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await javascriptFiles(entryPath));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      files.push(entryPath);
    }
  }
  return files;
}

for (const directory of ["bin", "scripts", "src", "test"]) {
  const directoryPath = path.join(root, directory);
  let files;
  try {
    files = await javascriptFiles(directoryPath);
  } catch (error) {
    if (directory === "test" && error?.code === "ENOENT") {
      continue;
    }
    throw error;
  }

  for (const file of files) {
    const checked = spawnSync(process.execPath, ["--check", file], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(checked.error, undefined);
    assert.equal(checked.status, 0, checked.stderr);
  }
}

process.stdout.write("PathDialect checks passed.\n");
