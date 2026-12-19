import assert from "node:assert/strict";
import test from "node:test";

import { compareUtf8, decodeUtf8Name } from "../src/encoding.js";
import { ERROR_MESSAGES, PathDialectError } from "../src/errors.js";
import {
  PROFILE,
  RULE_NAMES,
  asciiLowercase,
  inspectDirectoryEntries,
  inspectName,
  sortViolations,
} from "../src/policy.js";

test("portable-v1 exposes the eight fixed rule names", () => {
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
  assert.equal(Object.isFrozen(RULE_NAMES), true);
});

test("ASCII folding changes only U+0041 through U+005A", () => {
  assert.equal(asciiLowercase("AZaz09_-"), "azaz09_-");
  assert.equal(asciiLowercase("\u00c9\u00e9\u0130\u212a"), "\u00c9\u00e9\u0130\u212a");
});

test("name inspection applies NFC and the Windows component rules", () => {
  assert.deepEqual(inspectName("e\u0301.txt"), ["non-nfc"]);
  assert.deepEqual(inspectName("safe<name"), ["windows-forbidden-character"]);
  assert.deepEqual(inspectName(`safe${String.fromCharCode(0x1f)}name`), [
    "windows-forbidden-character",
  ]);
  assert.deepEqual(inspectName("CON"), ["windows-reserved-name"]);
  assert.deepEqual(inspectName("con.txt"), ["windows-reserved-name"]);
  assert.deepEqual(inspectName("COM\u00b9.log"), ["windows-reserved-name"]);
  assert.deepEqual(inspectName("lpt\u00b3.data"), ["windows-reserved-name"]);
  assert.deepEqual(inspectName("name."), ["windows-trailing-dot-or-space"]);
  assert.deepEqual(inspectName("name "), ["windows-trailing-dot-or-space"]);
  assert.deepEqual(inspectName("CON."), [
    "windows-reserved-name",
    "windows-trailing-dot-or-space",
  ]);

  for (const name of ["COM0", "COM10", "CONSOLE", "auxiliary", "report.txt"]) {
    assert.deepEqual(inspectName(name), []);
  }
});

test("every fixed Windows reserved name is rejected before the first extension", () => {
  const reservedNames = [
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "COM\u00b9",
    "COM\u00b2",
    "COM\u00b3",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
    "LPT\u00b9",
    "LPT\u00b2",
    "LPT\u00b3",
  ];

  for (const name of reservedNames) {
    assert.deepEqual(inspectName(name), ["windows-reserved-name"]);
    assert.deepEqual(inspectName(`${asciiLowercase(name)}.txt`), [
      "windows-reserved-name",
    ]);
  }
});

test("all nine forbidden punctuation characters and ASCII controls are rejected", () => {
  for (const character of ['<', '>', ':', '"', '/', "\\", '|', '?', '*']) {
    assert.deepEqual(inspectName(`left${character}right`), [
      "windows-forbidden-character",
    ]);
  }
  for (let codePoint = 0x00; codePoint <= 0x1f; codePoint += 1) {
    assert.deepEqual(inspectName(`left${String.fromCharCode(codePoint)}right`), [
      "windows-forbidden-character",
    ]);
  }
  assert.deepEqual(inspectName(`left${String.fromCharCode(0x7f)}right`), []);
});

test("collision groups contain every distinct raw name and sort paths by UTF-8 bytes", () => {
  const decomposed = "e\u0301.txt";
  const composed = "\u00e9.txt";
  const violations = inspectDirectoryEntries([
    { name: decomposed, relativePath: `z/${decomposed}`, kind: "file" },
    { name: composed, relativePath: `a/${composed}`, kind: "file" },
    { name: "README", relativePath: "z/README", kind: "file" },
    { name: "Readme", relativePath: "a/Readme", kind: "file" },
  ]);

  assert.deepEqual(
    violations.filter(({ rule }) => rule === "nfc-collision"),
    [{ rule: "nfc-collision", paths: [`a/${composed}`, `z/${decomposed}`] }],
  );
  assert.deepEqual(
    violations.filter(({ rule }) => rule === "ascii-case-collision"),
    [{ rule: "ascii-case-collision", paths: ["a/Readme", "z/README"] }],
  );
});

test("ASCII folding and NFC grouping are calculated independently from raw names", () => {
  const upperDecomposed = "A\u030a";
  const lowerDecomposed = "a\u030a";
  const violations = inspectDirectoryEntries([
    { name: upperDecomposed, relativePath: upperDecomposed, kind: "file" },
    { name: lowerDecomposed, relativePath: lowerDecomposed, kind: "file" },
    { name: "\u00c9", relativePath: "\u00c9", kind: "file" },
    { name: "\u00e9", relativePath: "\u00e9", kind: "file" },
  ]);

  assert.deepEqual(
    violations.filter(({ rule }) => rule === "ascii-case-collision"),
    [{
      rule: "ascii-case-collision",
      paths: [upperDecomposed, lowerDecomposed].sort(compareUtf8),
    }],
  );
  assert.deepEqual(
    violations.filter(({ rule }) => rule === "nfc-collision"),
    [],
  );
});

test("entry kinds produce link and special-entry violations without name rewriting", () => {
  assert.deepEqual(inspectDirectoryEntries([
    { name: "link", relativePath: "folder/link", kind: "symbolic-link" },
    { name: "device", relativePath: "folder/device", kind: "non-regular-entry" },
  ]), [
    { rule: "symbolic-link", paths: ["folder/link"] },
    { rule: "non-regular-entry", paths: ["folder/device"] },
  ]);
});

test("violation ordering uses first path, rule, and remaining paths", () => {
  const violations = [
    { rule: "symbolic-link", paths: ["\u00e9"] },
    { rule: "windows-reserved-name", paths: ["a"] },
    { rule: "symbolic-link", paths: ["a", "\u00e9"] },
    { rule: "ascii-case-collision", paths: ["a"] },
    { rule: "symbolic-link", paths: ["a", "z"] },
  ];

  assert.deepEqual(sortViolations(violations), [
    { rule: "ascii-case-collision", paths: ["a"] },
    { rule: "symbolic-link", paths: ["a", "z"] },
    { rule: "symbolic-link", paths: ["a", "\u00e9"] },
    { rule: "windows-reserved-name", paths: ["a"] },
    { rule: "symbolic-link", paths: ["\u00e9"] },
  ]);
});

test("violation ordering does not mutate the caller's array", () => {
  const violations = [
    { rule: "non-nfc", paths: ["z"] },
    { rule: "ascii-case-collision", paths: ["a", "A"] },
  ];
  const original = structuredClone(violations);

  assert.deepEqual(sortViolations(violations), [
    { rule: "ascii-case-collision", paths: ["a", "A"] },
    { rule: "non-nfc", paths: ["z"] },
  ]);
  assert.deepEqual(violations, original);
});

test("collision reporting does not spread large result arrays into function arguments", () => {
  const entries = [];
  for (let index = 0; index < 45_000; index += 1) {
    const suffix = index.toString(16).padStart(5, "0");
    entries.push(
      { name: `A\u030a-${suffix}`, relativePath: `A\u030a-${suffix}`, kind: "file" },
      { name: `\u00c5-${suffix}`, relativePath: `\u00c5-${suffix}`, kind: "file" },
      { name: `a\u030a-${suffix}`, relativePath: `a\u030a-${suffix}`, kind: "file" },
      { name: `\u00e5-${suffix}`, relativePath: `\u00e5-${suffix}`, kind: "file" },
    );
  }

  const violations = inspectDirectoryEntries(entries);
  assert.equal(violations.filter(({ rule }) => rule === "nfc-collision").length, 90_000);
  assert.equal(violations.filter(({ rule }) => rule === "ascii-case-collision").length, 45_000);
});

test("UTF-8 helpers decode strictly and compare encoded bytes", () => {
  assert.equal(decodeUtf8Name(Buffer.from("\u76ee\u5f55", "utf8")), "\u76ee\u5f55");
  assert.equal(compareUtf8("z", "\u00e9") < 0, true);
  assert.throws(
    () => decodeUtf8Name(Buffer.from([0xff])),
    (error) => error instanceof PathDialectError
      && error.message === ERROR_MESSAGES.inputEncoding,
  );
});

test("only groups with distinct spellings report collisions, including a third spelling", () => {
  const rows = ["Readme", "README", "readme", "notes", "notes"].map((name) =>
    ({ name, relativePath: name, kind: "file" }));
  assert.deepEqual(inspectDirectoryEntries(rows), [
    { rule: "ascii-case-collision", paths: ["README", "Readme", "readme"] },
  ]);
});
