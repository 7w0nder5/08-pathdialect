import path from "node:path";
import { promises as nodeFileSystem } from "node:fs";

import { decodeUtf8Name } from "./encoding.js";
import { ERROR_MESSAGES, PathDialectError } from "./errors.js";
import { inspectDirectoryEntries, sortViolations } from "./policy.js";

export const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 100000,
  maxSegments: 256,
});

export const LSTAT_CONCURRENCY = 32;

export async function mapConcurrently(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  let failed = false;
  let failure;

  async function worker() {
    while (!failed && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await mapper(items[index], index);
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }
  }

  await Promise.all(Array.from(
    { length: Math.min(limit, items.length) },
    () => worker(),
  ));
  if (failed) throw failure;
  return results;
}

export function appendViolations(target, additions) {
  for (const violation of additions) target.push(violation);
}

function isMissingRootError(error) {
  return error?.code === "ENOENT" || error?.code === "ENOTDIR";
}

async function inspectRoot(root, fileSystem) {
  if (typeof root !== "string" || root.length === 0) {
    throw new PathDialectError(ERROR_MESSAGES.root);
  }

  const resolvedRoot = path.resolve(root);
  let firstStat;
  try {
    firstStat = await fileSystem.lstat(resolvedRoot);
  } catch (error) {
    throw new PathDialectError(
      isMissingRootError(error) ? ERROR_MESSAGES.root : ERROR_MESSAGES.io,
    );
  }

  if (firstStat.isSymbolicLink() || !firstStat.isDirectory()) {
    throw new PathDialectError(ERROR_MESSAGES.root);
  }

  let canonicalRoot;
  let canonicalStat;
  try {
    canonicalRoot = await fileSystem.realpath(resolvedRoot);
    canonicalStat = await fileSystem.lstat(canonicalRoot);
  } catch {
    throw new PathDialectError(ERROR_MESSAGES.io);
  }

  if (!canonicalStat.isDirectory() || canonicalStat.isSymbolicLink()) {
    throw new PathDialectError(ERROR_MESSAGES.race);
  }

  if (firstStat.dev !== canonicalStat.dev || firstStat.ino !== canonicalStat.ino) {
    throw new PathDialectError(ERROR_MESSAGES.race);
  }

  return { canonicalRoot, canonicalStat };
}

function entryName(dirent, platform) {
  if (platform === "win32") {
    if (typeof dirent.name !== "string") {
      throw new PathDialectError(ERROR_MESSAGES.io);
    }
    if (!dirent.name.isWellFormed()) {
      throw new PathDialectError(ERROR_MESSAGES.inputUnicode);
    }
    return dirent.name;
  }

  if (!Buffer.isBuffer(dirent.name)) {
    throw new PathDialectError(ERROR_MESSAGES.io);
  }
  return decodeUtf8Name(dirent.name);
}

function classify(stat) {
  if (stat.isSymbolicLink()) {
    return "symbolic-link";
  }
  if (stat.isDirectory()) {
    return "directory";
  }
  if (stat.isFile()) {
    return "file";
  }
  return "non-regular-entry";
}

function sameDirectory(first, second) {
  return (
    second.isDirectory() &&
    !second.isSymbolicLink() &&
    first.dev === second.dev &&
    first.ino === second.ino
  );
}

function sameEntries(inspected, finalDirents, platform) {
  if (inspected.length !== finalDirents.length) return false;
  const remaining = new Map(inspected.map(({ name, kind }) => [name, kind]));
  for (const dirent of finalDirents) {
    const name = entryName(dirent, platform);
    if (remaining.get(name) !== classify(dirent)) return false;
    remaining.delete(name);
  }
  return remaining.size === 0;
}

export async function scanTree(
  root,
  {
    fileSystem = nodeFileSystem,
    platform = process.platform,
    maxEntries = DEFAULT_LIMITS.maxEntries,
    maxSegments = DEFAULT_LIMITS.maxSegments,
  } = {},
) {
  const { canonicalRoot, canonicalStat } = await inspectRoot(root, fileSystem);
  const violations = [];
  let entryCount = 0;

  async function visit(absoluteDirectory, relativeSegments, initialStat) {
    let currentStat;
    try {
      currentStat = await fileSystem.lstat(absoluteDirectory);
    } catch {
      throw new PathDialectError(ERROR_MESSAGES.io);
    }
    if (!sameDirectory(initialStat, currentStat)) {
      throw new PathDialectError(ERROR_MESSAGES.race);
    }

    let dirents;
    try {
      dirents = await fileSystem.readdir(absoluteDirectory, {
        withFileTypes: true,
        encoding: platform === "win32" ? "utf8" : "buffer",
      });
    } catch {
      throw new PathDialectError(ERROR_MESSAGES.io);
    }

    entryCount += dirents.length;
    if (entryCount > maxEntries) {
      throw new PathDialectError(ERROR_MESSAGES.entryLimit);
    }

    const namedEntries = dirents.map((dirent) => {
      const name = entryName(dirent, platform);
      const bytes = platform === "win32" ? Buffer.from(name, "utf8") : dirent.name;
      return { name, bytes, kind: classify(dirent) };
    });
    namedEntries.sort((left, right) => Buffer.compare(left.bytes, right.bytes));

    const inspectedEntries = await mapConcurrently(
      namedEntries,
      LSTAT_CONCURRENCY,
      async (namedEntry) => {
        const childSegments = [...relativeSegments, namedEntry.name];
        if (childSegments.length > maxSegments) {
          throw new PathDialectError(ERROR_MESSAGES.depthLimit);
        }

        const absolutePath = path.join(absoluteDirectory, namedEntry.name);
        let stat;
        try {
          stat = await fileSystem.lstat(absolutePath);
        } catch {
          throw new PathDialectError(ERROR_MESSAGES.io);
        }

        if (classify(stat) !== namedEntry.kind) {
          throw new PathDialectError(ERROR_MESSAGES.race);
        }
        return {
          name: namedEntry.name,
          relativePath: childSegments.join("/"),
          absolutePath,
          relativeSegments: childSegments,
          stat,
          kind: namedEntry.kind,
        };
      },
    );

    appendViolations(violations, inspectDirectoryEntries(inspectedEntries));

    for (const entry of inspectedEntries) {
      if (entry.kind === "directory") {
        await visit(entry.absolutePath, entry.relativeSegments, entry.stat);
      }
    }

    let finalDirents;
    try {
      finalDirents = await fileSystem.readdir(absoluteDirectory, {
        withFileTypes: true,
        encoding: platform === "win32" ? "utf8" : "buffer",
      });
    } catch {
      throw new PathDialectError(ERROR_MESSAGES.io);
    }
    if (!sameEntries(inspectedEntries, finalDirents, platform)) {
      throw new PathDialectError(ERROR_MESSAGES.race);
    }

    let finalStat;
    try {
      finalStat = await fileSystem.lstat(absoluteDirectory);
    } catch {
      throw new PathDialectError(ERROR_MESSAGES.io);
    }
    if (!sameDirectory(initialStat, finalStat)) {
      throw new PathDialectError(ERROR_MESSAGES.race);
    }
  }

  await visit(canonicalRoot, [], canonicalStat);
  return sortViolations(violations);
}
