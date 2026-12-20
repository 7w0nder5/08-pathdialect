import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { checkRoot } from "../src/core.js";
import { ERROR_MESSAGES, PathDialectError } from "../src/errors.js";
import {
  LSTAT_CONCURRENCY,
  appendViolations,
  mapConcurrently,
  scanTree,
} from "../src/scan.js";

function virtualStat(kind, ino, dev = 71) {
  return {
    dev,
    ino,
    isDirectory: () => kind === "directory",
    isFile: () => kind === "file",
    isSymbolicLink: () => kind === "symbolic-link",
  };
}

function missingError() {
  const error = new Error("not found");
  error.code = "ENOENT";
  return error;
}

function virtualTree(structure) {
  const root = path.resolve(`pathdialect-virtual-${randomUUID()}`);
  const nodes = new Map();
  let nextIno = 1;

  function addNode(absolutePath, value) {
    if (typeof value === "object") {
      const children = Object.entries(value);
      nodes.set(absolutePath, {
        kind: "directory",
        ino: nextIno,
        children: children.map(([name]) => name),
      });
      nextIno += 1;
      for (const [name, child] of children) {
        addNode(path.join(absolutePath, name), child);
      }
      return;
    }

    nodes.set(absolutePath, { kind: value, ino: nextIno });
    nextIno += 1;
  }

  addNode(root, structure);

  const fileSystem = {
    async lstat(absolutePath) {
      const node = nodes.get(absolutePath);
      if (node === undefined) throw missingError();
      return virtualStat(node.kind, node.ino);
    },
    async realpath(absolutePath) {
      if (!nodes.has(absolutePath)) throw missingError();
      return absolutePath;
    },
    async readdir(absolutePath, options) {
      const node = nodes.get(absolutePath);
      if (node === undefined) throw missingError();
      if (node.kind !== "directory") {
        const error = new Error("not a directory");
        error.code = "ENOTDIR";
        throw error;
      }
      return node.children.map((name) => ({
        ...virtualStat(nodes.get(path.join(absolutePath, name)).kind, 0),
        name: options.encoding === "buffer" ? Buffer.from(name, "utf8") : name,
      }));
    },
  };

  return { root, fileSystem };
}

function exactPathDialectError(message) {
  return (error) => error instanceof PathDialectError && error.message === message;
}

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "pathdialect-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function canSkipLink(error) {
  return new Set(["EACCES", "EINVAL", "ENOSYS", "EPERM", "UNKNOWN"])
    .has(error?.code);
}

async function directoryLink(target, link) {
  await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
}

test("bounded concurrent mapping preserves input order", async () => {
  let active = 0;
  let highestActive = 0;
  const values = Array.from({ length: LSTAT_CONCURRENCY + 5 }, (_, index) => index);

  const mapped = await mapConcurrently(values, LSTAT_CONCURRENCY, async (value) => {
    active += 1;
    highestActive = Math.max(highestActive, active);
    await new Promise((resolve) => setImmediate(resolve));
    active -= 1;
    return value * 2;
  });

  assert.deepEqual(mapped, values.map((value) => value * 2));
  assert.equal(highestActive, LSTAT_CONCURRENCY);
});

test("bounded concurrent mapping stops dispatch and drains in-flight work on failure", async () => {
  const failure = new PathDialectError(ERROR_MESSAGES.io);
  let releaseFailure;
  let releaseInFlight;
  const failureGate = new Promise((resolve) => {
    releaseFailure = resolve;
  });
  const inFlightGate = new Promise((resolve) => {
    releaseInFlight = resolve;
  });
  const started = [];
  let inFlightFinished = false;
  let settled = false;

  const mapping = mapConcurrently(
    ["fails", "in-flight", "queued-a", "queued-b"],
    2,
    async (value) => {
      started.push(value);
      if (value === "fails") {
        await failureGate;
        throw failure;
      }
      if (value === "in-flight") {
        await inFlightGate;
        inFlightFinished = true;
      }
      return value;
    },
  );
  mapping.then(
    () => { settled = true; },
    () => { settled = true; },
  );

  assert.deepEqual(started, ["fails", "in-flight"]);
  releaseFailure();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["fails", "in-flight"]);
  assert.equal(inFlightFinished, false);
  assert.equal(settled, false);

  releaseInFlight();
  await assert.rejects(
    () => mapping,
    (error) => error === failure,
  );
  assert.equal(inFlightFinished, true);
  assert.deepEqual(started, ["fails", "in-flight"]);
});

test("violation accumulation handles arrays larger than the argument limit", () => {
  const target = [];
  const violation = { rule: "non-nfc", paths: ["name"] };
  const additions = Array(250_000).fill(violation);

  appendViolations(target, additions);

  assert.equal(target.length, additions.length);
  assert.equal(target[0], violation);
  assert.equal(target.at(-1), violation);
});

test("tree scanning bounds concurrent metadata reads", async () => {
  const structure = Object.fromEntries(
    Array.from({ length: LSTAT_CONCURRENCY + 5 }, (_, index) => [
      `file-${index.toString().padStart(2, "0")}`,
      "file",
    ]),
  );
  const { root, fileSystem } = virtualTree(structure);
  const lstat = fileSystem.lstat.bind(fileSystem);
  let active = 0;
  let highestActive = 0;
  fileSystem.lstat = async (absolutePath) => {
    if (absolutePath === root) return lstat(absolutePath);
    active += 1;
    highestActive = Math.max(highestActive, active);
    await new Promise((resolve) => setImmediate(resolve));
    try {
      return await lstat(absolutePath);
    } finally {
      active -= 1;
    }
  };

  assert.deepEqual(await scanTree(root, { fileSystem, platform: "win32" }), []);
  assert.equal(highestActive, LSTAT_CONCURRENCY);
});

test("a real ordinary tree is audited without reading file contents", async (t) => {
  const temporaryRoot = await temporaryDirectory(t);
  const root = path.join(temporaryRoot, "tree with spaces");
  await mkdir(path.join(root, "docs"), { recursive: true });
  const sensitive = "FILE_CONTENT_MUST_NOT_APPEAR_938d";
  await writeFile(path.join(root, "alpha.txt"), sensitive, "utf8");
  await writeFile(path.join(root, "docs", "\u03b2.txt"), sensitive, "utf8");

  const report = await checkRoot(root);
  assert.deepEqual(report, { profile: "portable-v1", violations: [] });
  assert.equal(JSON.stringify(report).includes(sensitive), false);
});

test("hidden directories and the direct .git directory are both traversed", async () => {
  const { root, fileSystem } = virtualTree({
    ".git": { marker: "symbolic-link" },
    ".hidden": { marker: "symbolic-link" },
  });

  assert.deepEqual(await checkRoot(root, { fileSystem, platform: "win32" }), {
    profile: "portable-v1",
    violations: [
      { rule: "symbolic-link", paths: [".git/marker"] },
      { rule: "symbolic-link", paths: [".hidden/marker"] },
    ],
  });
});

test("symbolic links are reported and never traversed", async () => {
  const { root, fileSystem } = virtualTree({ linked: "symbolic-link" });
  assert.deepEqual(await checkRoot(root, { fileSystem, platform: "win32" }), {
    profile: "portable-v1",
    violations: [{ rule: "symbolic-link", paths: ["linked"] }],
  });
});

test("a directory replaced after inspection is rejected before traversal", async () => {
  const { root, fileSystem } = virtualTree({ child: { secret: "file" } });
  const child = path.join(root, "child");
  const lstat = fileSystem.lstat.bind(fileSystem);
  const readdir = fileSystem.readdir.bind(fileSystem);
  let childStats = 0;
  let childReads = 0;

  fileSystem.lstat = async (absolutePath) => {
    const result = await lstat(absolutePath);
    if (absolutePath !== child) return result;
    childStats += 1;
    return childStats === 1 ? result : virtualStat("symbolic-link", result.ino + 100);
  };
  fileSystem.readdir = async (absolutePath, options) => {
    if (absolutePath === child) childReads += 1;
    return readdir(absolutePath, options);
  };

  await assert.rejects(
    scanTree(root, { fileSystem, platform: "win32" }),
    exactPathDialectError(ERROR_MESSAGES.race),
  );
  assert.equal(childStats, 2);
  assert.equal(childReads, 0);
});

test("same-name type swaps are rejected both before and after lstat", async () => {
  for (const swappedRead of [1, 2]) {
    const { root, fileSystem } = virtualTree({ "safe.txt": "file" });
    const original = fileSystem.readdir;
    let reads = 0;
    fileSystem.readdir = async (...args) => {
      const entries = await original(...args);
      if (++reads === swappedRead) Object.assign(entries[0], virtualStat("symbolic-link", 42));
      return entries;
    };
    await assert.rejects(scanTree(root, { fileSystem }), exactPathDialectError(ERROR_MESSAGES.race));
  }
});

test("the final listing may change order but not repeat another name", async () => {
  for (const duplicate of [false, true]) {
    const { root, fileSystem } = virtualTree({ "知识": "file", "表": "file", "x": "file" });
    const original = fileSystem.readdir;
    let reads = 0;
    fileSystem.readdir = async (...args) => {
      const entries = await original(...args);
      if (++reads === 2) {
        entries.reverse();
        if (duplicate) entries[0] = entries[1];
      }
      return entries;
    };
    if (duplicate) {
      await assert.rejects(scanTree(root, { fileSystem }), exactPathDialectError(ERROR_MESSAGES.race));
    } else {
      assert.deepEqual(await scanTree(root, { fileSystem }), []);
    }
  }
});

test("an entry added during traversal is rejected as a directory race", async () => {
  const { root, fileSystem } = virtualTree({ stable: "file" });
  const readdir = fileSystem.readdir.bind(fileSystem);
  let rootReads = 0;

  fileSystem.readdir = async (absolutePath, options) => {
    const entries = await readdir(absolutePath, options);
    if (absolutePath !== root) return entries;
    rootReads += 1;
    if (rootReads === 1) return entries;
    return [
      ...entries,
      { name: options.encoding === "buffer" ? Buffer.from("late") : "late" },
    ];
  };

  await assert.rejects(
    scanTree(root, { fileSystem, platform: "win32" }),
    exactPathDialectError(ERROR_MESSAGES.race),
  );
  assert.equal(rootReads, 2);
});

test("non-regular entries are reported", async () => {
  const { root, fileSystem } = virtualTree({ device: "non-regular-entry" });
  assert.deepEqual(await checkRoot(root, { fileSystem, platform: "win32" }), {
    profile: "portable-v1",
    violations: [{ rule: "non-regular-entry", paths: ["device"] }],
  });
});

test("entry and relative-segment limits accept the boundary and reject overflow", async () => {
  const twoEntries = virtualTree({ a: "file", b: "file" });
  assert.deepEqual(
    await scanTree(twoEntries.root, {
      fileSystem: twoEntries.fileSystem,
      platform: "win32",
      maxEntries: 2,
    }),
    [],
  );
  await assert.rejects(
    scanTree(twoEntries.root, {
      fileSystem: twoEntries.fileSystem,
      platform: "win32",
      maxEntries: 1,
    }),
    exactPathDialectError(ERROR_MESSAGES.entryLimit),
  );

  const nested = virtualTree({ a: { b: "file" } });
  await assert.rejects(
    scanTree(nested.root, {
      fileSystem: nested.fileSystem,
      platform: "win32",
      maxSegments: 1,
    }),
    exactPathDialectError(ERROR_MESSAGES.depthLimit),
  );
});

test("non-Windows byte names must be strict UTF-8", async () => {
  const root = path.resolve(`pathdialect-invalid-utf8-${randomUUID()}`);
  const rootStat = virtualStat("directory", 1);
  const fileSystem = {
    async lstat() {
      return rootStat;
    },
    async realpath() {
      return root;
    },
    async readdir() {
      return [{ name: Buffer.from([0xff]) }];
    },
  };

  await assert.rejects(
    scanTree(root, { fileSystem, platform: "linux" }),
    exactPathDialectError(ERROR_MESSAGES.inputEncoding),
  );
});

test("Windows directory names reject isolated surrogate code units", async () => {
  const root = path.resolve(`pathdialect-invalid-unicode-${randomUUID()}`);
  const rootStat = virtualStat("directory", 1);
  const fileSystem = {
    async lstat() {
      return rootStat;
    },
    async realpath() {
      return root;
    },
    async readdir() {
      return [{ name: "\ud800" }];
    },
  };

  await assert.rejects(
    scanTree(root, { fileSystem, platform: "win32" }),
    exactPathDialectError("directory contains a name that is not valid Unicode"),
  );
});

test("missing roots, I/O failures, and directory races use fixed errors", async () => {
  const missingRoot = path.resolve(`pathdialect-missing-${randomUUID()}`);
  const missingFileSystem = {
    async lstat() {
      throw missingError();
    },
  };
  await assert.rejects(
    scanTree(missingRoot, { fileSystem: missingFileSystem }),
    exactPathDialectError(ERROR_MESSAGES.root),
  );

  const denied = new Error("SENSITIVE_UPSTREAM_IO_TEXT");
  denied.code = "EACCES";
  const deniedFileSystem = {
    async lstat() {
      throw denied;
    },
  };
  await assert.rejects(
    scanTree(missingRoot, { fileSystem: deniedFileSystem }),
    exactPathDialectError(ERROR_MESSAGES.io),
  );

  const root = path.resolve(`pathdialect-race-${randomUUID()}`);
  let rootStatCalls = 0;
  const racingFileSystem = {
    async lstat() {
      rootStatCalls += 1;
      return virtualStat("directory", rootStatCalls >= 3 ? 2 : 1);
    },
    async realpath() {
      return root;
    },
    async readdir() {
      return [];
    },
  };
  await assert.rejects(
    scanTree(root, { fileSystem: racingFileSystem, platform: "win32" }),
    exactPathDialectError(ERROR_MESSAGES.race),
  );
});

test("a link in a parent component may resolve while a linked root is rejected", async (t) => {
  const temporaryRoot = await temporaryDirectory(t);
  const realParent = path.join(temporaryRoot, "real-parent");
  const realRoot = path.join(realParent, "root");
  const parentLink = path.join(temporaryRoot, "parent-link");
  const rootLink = path.join(temporaryRoot, "root-link");
  await mkdir(realRoot, { recursive: true });
  await writeFile(path.join(realRoot, "safe.txt"), "content", "utf8");

  try {
    await directoryLink(realParent, parentLink);
    await directoryLink(realRoot, rootLink);
  } catch (error) {
    if (canSkipLink(error)) {
      t.skip(`directory links are unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  assert.deepEqual(await checkRoot(path.join(parentLink, "root")), {
    profile: "portable-v1",
    violations: [],
  });
  await assert.rejects(
    checkRoot(rootLink),
    exactPathDialectError(ERROR_MESSAGES.root),
  );
});

test("a real entry link is reported without visiting its target", async (t) => {
  const temporaryRoot = await temporaryDirectory(t);
  const root = path.join(temporaryRoot, "root");
  const target = path.join(temporaryRoot, "target");
  await Promise.all([mkdir(root), mkdir(target)]);
  await writeFile(path.join(target, "e\u0301.txt"), "content", "utf8");

  try {
    await directoryLink(target, path.join(root, "linked"));
  } catch (error) {
    if (canSkipLink(error)) {
      t.skip(`directory links are unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  assert.deepEqual(await checkRoot(root), {
    profile: "portable-v1",
    violations: [{ rule: "symbolic-link", paths: ["linked"] }],
  });
});
