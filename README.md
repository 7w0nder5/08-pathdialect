# PathDialect · Check filenames before sharing a directory

A folder containing both `Readme` and `README` can lose a file when copied to a case-insensitive volume. PathDialect groups those paths under `ascii-case-collision` and also checks for reserved Windows names, Unicode normalization conflicts and links. It reads directory entries without opening file contents or renaming anything.

[简体中文](README.zh-CN.md)

## Check this source tree

Use Node.js 22.21.0 or newer. Replace `./src` with the directory you plan to ship.

```sh
node ./bin/pathdialect.js check ./src
```

When installed from the repository, use the `pathdialect` executable. Its complete command surface is:

```text
pathdialect check <root>
pathdialect --help
pathdialect --version
```

No other option, abbreviation, extra argument, or `--` separator is accepted. `--version` writes exactly `pathdialect 0.1.0` followed by LF.

## Reproduce a collision on one machine

Run a real two-step scan in an isolated temporary directory:

```sh
npm run demo
```

The demo creates the decomposed filename `Cafe\u0301.txt`, confirms exit `1` and a `non-nfc` report, replaces it with NFC `Caf\u00e9.txt`, and confirms exit `0`. It asserts the exact JSON and removes its temporary directory. CI runs the same command on Linux, Windows and macOS. No project file is renamed.

Case-only collisions such as `Readme` versus `README` cannot be created on every supported volume. Inspect those fixed rules independently with `node --test test/policy.test.js`; the scan tests cover filesystem traversal.

[Rules](src/policy.js) · [Policy tests](test/policy.test.js) · [Scan tests](test/scan.test.js)

## The `portable-v1` profile

The profile has eight rules with these exact names. Every name-based rule examines one raw directory-entry name segment. NFC and ASCII folding are independent operations on that original name; one rule never feeds a transformed value into another rule.

| Rule | Exact condition |
| --- | --- |
| `non-nfc` | `name.normalize("NFC")` differs from the original JavaScript string. |
| `nfc-collision` | Two or more distinct original names in the same directory produce the same NFC string. |
| `ascii-case-collision` | Two or more distinct original names in the same directory become equal when only ASCII `A` through `Z` are mapped to `a` through `z`. No other character is case-folded. |
| `windows-forbidden-character` | The name contains one of the nine characters listed below or a code point from U+0000 through U+001F. |
| `windows-reserved-name` | The part before the first `.` matches, under ASCII-only case folding, one of the reserved names listed below. |
| `windows-trailing-dot-or-space` | The name ends in U+002E FULL STOP or U+0020 SPACE. |
| `symbolic-link` | The observed entry is a symbolic link. It is reported and never followed. |
| `non-regular-entry` | The observed entry is neither an ordinary file, an ordinary directory, nor a symbolic link. |

The nine characters for `windows-forbidden-character` are exactly: `<`, `>`, `:`, `"`, `/`, `\`, `|`, `?`, and `*`.

The reserved-name list is fixed:

```text
CON, PRN, AUX, NUL,
COM1, COM2, COM3, COM4, COM5, COM6, COM7, COM8, COM9,
COM¹, COM², COM³,
LPT1, LPT2, LPT3, LPT4, LPT5, LPT6, LPT7, LPT8, LPT9,
LPT¹, LPT², LPT³
```

Taking the portion before the first `.` means names such as `NUL.txt` and `NUL.tar.gz` are checked against `NUL`. ASCII folding makes `nul.txt` equivalent for this rule. PathDialect does not apply full Unicode case folding.

The Unicode operation follows [Unicode Standard Annex #15: Unicode Normalization Forms](https://www.unicode.org/reports/tr15/). The Windows character, device-name, and trailing-character rules come from Microsoft's [Naming Files, Paths, and Namespaces](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file). Microsoft's [case-sensitivity guidance](https://learn.microsoft.com/en-us/azure/devops/repos/git/case-sensitivity) documents why names differing only by case can behave differently across common development systems. These sources motivate the fixed profile; PathDialect does not emulate an operating system or file system.

## Root and traversal contract

`<root>` must resolve from a non-empty path to an existing ordinary directory, and the final root entry itself must not be a symbolic link. Parent path components may resolve through symbolic links. PathDialect resolves the root once, verifies its identity, and recursively inspects that materialized tree.

- Hidden entries and a directory named exactly `.git` are included.
- The scan uses no ignore files, patterns, or configuration options.
- Directory and file names are checked. File contents are never opened.
- Entry metadata checks within one directory use a fixed concurrency limit of 32. Report ordering remains byte-deterministic.
- Symbolic links are reported but not followed.
- Other entry types are reported as `non-regular-entry` and not traversed.
- A scan accepts at most 100,000 observed entries and at most 256 relative path segments. Exceeding either limit is an operational error, not a partial report.
- Directories are checked by identity immediately before traversal and again after their children have been inspected. Entry types are checked against lstat. Before leaving each directory, the scanner compares names and types again, in any enumeration order. An observed replacement, type change, addition, removal, or rename fails the scan instead of producing a partial report.

On non-Windows systems, directory-entry names are read as raw bytes and must decode as strict UTF-8. An invalid name fails with exit code `2` and exactly:

```text
pathdialect: directory contains a name that is not valid UTF-8
```

On Windows, names use the strings returned by Node.js. Every name must be a well-formed Unicode string according to `String.prototype.isWellFormed()`. A failure exits with status `2`, keeps standard output empty, and writes exactly:

```text
pathdialect: directory contains a name that is not valid Unicode
```

## JSON report and ordering

Every completed check writes one compact JSON object followed by LF. A tree with no violations produces exactly:

```json
{"profile":"portable-v1","violations":[]}
```

Top-level member order is fixed as `profile`, then `violations`. Every violation has fixed member order and shape:

```json
{"rule":"non-nfc","paths":["relative/path"]}
```

Paths are relative to the audited root, use `/` separators, and are encoded through JSON string escaping. Paths inside one violation are sorted by raw UTF-8 bytes. Violation objects are sorted by:

1. the first path in raw UTF-8 byte order;
2. the ASCII rule name;
3. the remaining path sequence in raw UTF-8 byte order.

A collision violation contains all paths in that same-directory collision group. A single entry can appear in more than one violation because the eight rules are evaluated independently.

## Exit codes and diagnostics

| Status | Meaning |
| ---: | --- |
| `0` | The scan completed with no violations, or help/version completed. |
| `1` | The scan completed and found one or more violations. |
| `2` | Invocation, root, encoding, I/O, observed tree change, entry limit, or depth limit failed. |

Status `2` produces no standard output. Standard error is one bounded line beginning with `pathdialect: ` and ending with LF. Raw upstream error text is not forwarded. No JSON report is emitted after a failed or incomplete scan.

## Security boundary

PathDialect reads directory names and entry metadata only. It does not read file contents, write files, follow symbolic links, or access the network. Directory reads can still update access-time metadata on some systems.

Reports expose relative paths, and path names can themselves be sensitive. Protect logs and CI artifacts accordingly. The directory identity checks reduce ambiguity from accidental changes during a scan, but they do not make the tool a sandbox for a hostile concurrently changing file system or provide an atomic snapshot.

See [SECURITY.md](SECURITY.md) for vulnerability reporting and the complete boundary.

## Non-goals

PathDialect does not inspect or verify:

- file contents, hashes, permissions, ownership, or executable bits;
- total path length;
- Git history, index, staged state, ignore rules, or checkout behavior;
- whether a name can be represented by every operating system, API, file system, archive, synchronization service, or application.

It does not repair or rename entries, accept configuration or ignore rules, simulate a real file system, or guarantee that a tree can be copied or checked out across platforms.

## Deliberately separate from related tools

[PathRoster](https://github.com/7w0nder5/06-pathroster) reads ordinary file contents, calculates SHA-256, and creates or verifies an external integrity manifest. PathDialect does none of those things: it reads names and entry types to apply one portability policy.

[git-path-audit](https://github.com/bunta-expert/git-path-audit) audits paths stored in Git, as well as explicitly supplied path records, and covers broader Git and SARIF workflows. PathDialect does not inspect Git metadata or accept a path-record stream. It walks one existing directory tree, includes untracked and hidden entries, observes entry types, and emits one fixed JSON report. Several name checks intentionally overlap; PathDialect is not a replacement for Git-aware auditing.

## Development

```sh
npm test
npm run test:coverage
npm run test:coverage:gate
npm run check
npm run test:package
npm pack --dry-run
```

Continuous integration runs six jobs: Ubuntu, Windows, and macOS with Node.js 22.21.0 and 24. The repository is licensed under the [MIT License](LICENSE). Release history is recorded in [CHANGELOG.md](CHANGELOG.md).


---

[Project index](https://github.com/7w0nder5)　·　[CI runs](https://github.com/7w0nder5/08-pathdialect/actions)
