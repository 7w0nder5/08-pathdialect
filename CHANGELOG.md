# Changelog

All notable changes to this project are documented in this file.

## [0.1.0] - 2026-12-02

### Added

- Added the zero-runtime-dependency `pathdialect` command-line tool for Node.js 22.21.0 or newer.
- Added `pathdialect check <root>`, `pathdialect --help`, and `pathdialect --version` as the complete command surface.
- Added the fixed `portable-v1` profile with eight rules for NFC, same-directory collisions, Windows name constraints, symbolic links, and other non-regular entries.
- Added deterministic compact JSON reports, UTF-8 byte ordering, and exit statuses `0`, `1`, and `2`.
- Added strict non-Windows UTF-8 name decoding, Windows well-formed Unicode string validation, non-following link handling, directory identity rechecks, and fixed entry and depth limits.
- Added automated tests and a six-job Ubuntu, Windows, and macOS CI matrix across Node.js 22.21.0 and 24.
