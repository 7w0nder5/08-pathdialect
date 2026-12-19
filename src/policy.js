import { compareUtf8 } from "./encoding.js";

export const PROFILE = "portable-v1";

export const RULE_NAMES = Object.freeze([
  "non-nfc",
  "nfc-collision",
  "ascii-case-collision",
  "windows-forbidden-character",
  "windows-reserved-name",
  "windows-trailing-dot-or-space",
  "symbolic-link",
  "non-regular-entry",
]);

const WINDOWS_FORBIDDEN = new Set(['<', '>', ':', '"', '/', "\\", '|', '?', '*']);
const WINDOWS_RESERVED = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "com¹",
  "com²",
  "com³",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
  "lpt¹",
  "lpt²",
  "lpt³",
]);

export function asciiLowercase(value) {
  return value.replace(/[A-Z]/g, (character) =>
    String.fromCharCode(character.charCodeAt(0) + 32),
  );
}

function hasWindowsForbiddenCharacter(name) {
  for (const character of name) {
    if (WINDOWS_FORBIDDEN.has(character) || character.codePointAt(0) <= 0x1f) {
      return true;
    }
  }

  return false;
}

export function inspectName(name) {
  const rules = [];

  if (name.normalize("NFC") !== name) {
    rules.push("non-nfc");
  }

  if (hasWindowsForbiddenCharacter(name)) {
    rules.push("windows-forbidden-character");
  }

  const baseName = name.split(".", 1)[0];
  if (WINDOWS_RESERVED.has(asciiLowercase(baseName))) {
    rules.push("windows-reserved-name");
  }

  if (name.endsWith(".") || name.endsWith(" ")) {
    rules.push("windows-trailing-dot-or-space");
  }

  return rules;
}

function appendCollisions(violations, entries, rule, keyForName) {
  const groups = new Map();
  for (const entry of entries) {
    const key = keyForName(entry.name);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, entry);
    } else if (Array.isArray(group)) {
      group.push(entry);
    } else {
      groups.set(key, [group, entry]);
    }
  }

  for (const group of groups.values()) {
    if (!Array.isArray(group) || !group.some((item) => item.name !== group[0].name)) {
      continue;
    }
    const paths = group.map((entry) => entry.relativePath).sort(compareUtf8);
    violations.push({ rule, paths });
  }
}

export function inspectDirectoryEntries(entries) {
  const violations = [];

  for (const entry of entries) {
    for (const rule of inspectName(entry.name)) {
      violations.push({ rule, paths: [entry.relativePath] });
    }

    if (entry.kind === "symbolic-link") {
      violations.push({ rule: "symbolic-link", paths: [entry.relativePath] });
    } else if (entry.kind === "non-regular-entry") {
      violations.push({ rule: "non-regular-entry", paths: [entry.relativePath] });
    }
  }

  appendCollisions(violations, entries, "nfc-collision", (name) => name.normalize("NFC"));
  appendCollisions(violations, entries, "ascii-case-collision", asciiLowercase);
  return violations;
}

function comparePathLists(left, right) {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const comparison = compareUtf8(left[index], right[index]);
    if (comparison !== 0) {
      return comparison;
    }
  }

  return left.length - right.length;
}

export function sortViolations(violations) {
  return [...violations].sort((left, right) => {
    const firstPath = compareUtf8(left.paths[0], right.paths[0]);
    if (firstPath !== 0) {
      return firstPath;
    }

    if (left.rule !== right.rule) {
      return left.rule < right.rule ? -1 : 1;
    }

    return comparePathLists(left.paths.slice(1), right.paths.slice(1));
  });
}
