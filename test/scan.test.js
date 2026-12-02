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
import { scanTree } from "../src/scan.js";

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
