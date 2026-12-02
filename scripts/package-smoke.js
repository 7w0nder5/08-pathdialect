import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const npmExecPath = process.env.npm_execpath;
assert.equal(typeof npmExecPath, "string", "run this check through npm");

function runNpm(args, cacheDirectory, expectedStatus = 0) {
  const result = spawnSync(process.execPath, [npmExecPath, ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    env: {
      ...process.env,
      npm_config_audit: "false",
      npm_config_cache: cacheDirectory,
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  assert.equal(
    result.status,
    expectedStatus,
    `npm ${args[0]} exited ${result.status}, expected ${expectedStatus}: ${result.stderr}`,
  );
  return result;
}

const temporaryRoot = await mkdtemp(join(tmpdir(), "pathdialect-package-smoke-"));
const cacheDirectory = join(temporaryRoot, "cache");
const installDirectory = join(temporaryRoot, "install with spaces");
const packDirectory = join(temporaryRoot, "pack");
const workDirectory = join(temporaryRoot, "\u5de5\u4f5c area");

try {
  await Promise.all([
    mkdir(cacheDirectory),
    mkdir(installDirectory),
    mkdir(packDirectory),
    mkdir(workDirectory),
  ]);

  const packed = runNpm([
    "pack",
    "--ignore-scripts",
    "--json",
    "--pack-destination",
    packDirectory,
  ], cacheDirectory);
  const artifacts = JSON.parse(packed.stdout);
  assert.equal(artifacts.length, 1);
  const artifact = artifacts[0];
  assert.equal(artifact.name, "pathdialect");
  assert.equal(artifact.version, "0.1.0");
  assert.equal(artifact.filename, "pathdialect-0.1.0.tgz");

  const packedPaths = artifact.files.map(({ path }) => path).sort();
  for (const requiredPath of [
    "LICENSE",
    "README.md",
    "README.zh-CN.md",
    "bin/pathdialect.js",
    "package.json",
    "src/cli.js",
    "src/core.js",
    "src/encoding.js",
    "src/errors.js",
    "src/policy.js",
    "src/scan.js",
  ]) {
    assert.equal(packedPaths.includes(requiredPath), true, `${requiredPath} was not packed`);
  }
  assert.equal(packedPaths.some((entry) => entry.startsWith("test/")), false);
  assert.equal(packedPaths.some((entry) => entry.startsWith("scripts/")), false);

  const tarball = resolve(packDirectory, artifact.filename);
  assert.equal(dirname(tarball), resolve(packDirectory));
  runNpm([
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--offline",
    "--prefix",
    installDirectory,
    tarball,
  ], cacheDirectory);

  const installedPackageDirectory = join(installDirectory, "node_modules", artifact.name);
  const installedPackage = JSON.parse(await readFile(
    join(installedPackageDirectory, "package.json"),
    "utf8",
  ));
  assert.equal(installedPackage.bin.pathdialect, "./bin/pathdialect.js");
  const installedCli = resolve(
    installedPackageDirectory,
    installedPackage.bin.pathdialect,
  );
  assert.equal((await lstat(installedCli)).isFile(), true);
  const launcher = join(
    installDirectory,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "pathdialect.cmd" : "pathdialect",
  );
  const launcherStats = await lstat(launcher);
  assert.equal(launcherStats.isFile() || launcherStats.isSymbolicLink(), true);

  const runPathDialect = (args, expectedStatus = 0) => {
    const command = `"${[launcher, ...args]
      .map((value) => `"${value.replaceAll('"', '""')}"`)
      .join(" ")}"`;
    const executable = process.platform === "win32" ? process.env.ComSpec : launcher;
    assert.equal(typeof executable, "string");
    const executableArgs = process.platform === "win32"
      ? ["/d", "/s", "/c", command]
      : args;
    const result = spawnSync(executable, executableArgs, {
      cwd: workDirectory,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      windowsVerbatimArguments: process.platform === "win32",
    });
    if (result.error) throw result.error;
    assert.equal(result.signal, null);
    assert.equal(
      result.status,
      expectedStatus,
      `installed pathdialect exited ${result.status}, expected ${expectedStatus}: ${result.stderr}`,
    );
    return result;
  };

  const help = runPathDialect(["--help"]);
  assert.equal(
    help.stdout,
    `Usage:
  pathdialect check <root>
  pathdialect --help
  pathdialect --version

Audit an existing directory tree against portable-v1.

Exit codes:
  0  No violations, or help/version was shown.
  1  One or more portability violations.
  2  Invocation, root, encoding, I/O, race, or limit error.
`,
  );
  assert.equal(help.stderr, "");

  const version = runPathDialect(["--version"]);
  assert.equal(version.stdout, "pathdialect 0.1.0\n");
  assert.equal(version.stderr, "");

  const portableRoot = join(workDirectory, "portable tree");
  await mkdir(join(portableRoot, "docs"), { recursive: true });
  await writeFile(join(portableRoot, "alpha.txt"), "private contents", "utf8");
  await writeFile(join(portableRoot, "docs", "\u03b2.txt"), "private contents", "utf8");
  const clean = runPathDialect(["check", portableRoot]);
  assert.equal(clean.stdout, '{"profile":"portable-v1","violations":[]}\n');
  assert.equal(clean.stderr, "");
  assert.equal(`${clean.stdout}${clean.stderr}`.includes("private contents"), false);

  const violatingRoot = join(workDirectory, "violating tree");
  await mkdir(violatingRoot);
  await writeFile(join(violatingRoot, "e\u0301.txt"), "private contents", "utf8");
  const violating = runPathDialect(["check", violatingRoot], 1);
  assert.equal(
    violating.stdout,
    '{"profile":"portable-v1","violations":[{"rule":"non-nfc","paths":["e\u0301.txt"]}]}\n',
  );
  assert.equal(violating.stderr, "");

  const invalid = runPathDialect(["check"], 2);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "pathdialect: usage: pathdialect check <root>\n");

  const missing = runPathDialect(["check", join(workDirectory, "absent")], 2);
  assert.equal(missing.stdout, "");
  assert.equal(
    missing.stderr,
    "pathdialect: root must be an existing ordinary directory\n",
  );

  console.log("Installed package smoke checks passed for pathdialect 0.1.0.");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
