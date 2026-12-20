# Security Policy

## Supported versions

The current `0.1.x` release line receives security fixes. Older development snapshots are not supported.

## Reporting a vulnerability

Use the repository's private **Report a vulnerability** channel if it is available. If it is not available, open a minimal issue asking the maintainer for a private reporting channel. Do not include exploit details, sensitive path names, or private directory layouts in a public issue.

Include the PathDialect version, Node.js version, operating system, exact command form, expected result, and a minimal synthetic directory layout. Replace real user names, host names, and private path segments before sharing evidence.

## Security model

PathDialect is a read-only filename and entry-type auditor. During `pathdialect check <root>` it:

- reads directory entries and entry metadata;
- reads non-Windows entry names as bytes and accepts only strict UTF-8;
- accepts a Windows entry name only when the string returned by Node.js passes `String.prototype.isWellFormed()`;
- does not open ordinary files or read their contents;
- reports symbolic links without following them;
- does not write, rename, delete, repair, or access the network;
- limits a scan to 100,000 entries and 256 relative path segments;
- emits no partial JSON report after an operational failure.

Directory access can update access-time metadata. Relative paths in a report or diagnostic can reveal sensitive project structure even when contents remain unread. Treat output as potentially sensitive.

## Trust boundary and limits

The tool rechecks directory identity and its sorted entry names after traversal, rejecting an observed replacement, type change, addition, removal, or rename. These checks reduce accidental race ambiguity. They do not provide an atomic file-system snapshot, defend against a hostile party that can change the tree concurrently, or turn the process into a sandbox.

The `portable-v1` profile is a deterministic policy, not a model of every Windows, macOS, Linux, network, archive, or synchronization file system. A clean report does not prove that a tree can be copied, archived, synchronized, packaged, or checked out on another platform.

PathDialect does not establish authorship, provenance, integrity, safety, or confidentiality. It does not inspect file bytes, hashes, permissions, ownership, executable bits, total path length, Git state, or ignored content. It also does not detect deceptive content inside files.

## Safe diagnostics

Operational failures return exit code `2`, keep standard output empty, and write one line beginning with `pathdialect: `. Raw upstream I/O and parser errors are not forwarded. On non-Windows systems, a directory name that is not valid UTF-8 produces the fixed diagnostic:

```text
pathdialect: directory contains a name that is not valid UTF-8
```

This diagnostic avoids echoing the invalid bytes. Successful reports still contain audited relative paths and must be handled as sensitive data when appropriate.

On Windows, a directory name that is not a well-formed Unicode string produces the fixed diagnostic:

```text
pathdialect: directory contains a name that is not valid Unicode
```
