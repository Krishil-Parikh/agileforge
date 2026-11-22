#!/usr/bin/env bash
# Usage: scripts/gate.sh [test paths...] — typecheck + lint + boundaries + tests; prints a one-line summary; exit != 0 on failure.
set -uo pipefail
log="$(mktemp)"
if ! bun run typecheck >"$log" 2>&1; then echo "GATE FAIL: typecheck"; grep -E "error TS" "$log" | head -20; exit 1; fi
if ! ./node_modules/.bin/biome check . >"$log" 2>&1; then ./node_modules/.bin/biome check --write . >/dev/null 2>&1; if ! ./node_modules/.bin/biome check . >"$log" 2>&1; then echo "GATE FAIL: lint"; ./node_modules/.bin/biome check . --diagnostic-level=error 2>&1 | grep -B2 -A10 "━━" | head -40; exit 1; fi; fi
if ! bun run boundaries >"$log" 2>&1; then echo "GATE FAIL: boundaries"; grep -E "error|✘" "$log" | head -20; exit 1; fi
if ! bun test "$@" >"$log" 2>&1; then echo "GATE FAIL: tests"; grep -E "\(fail\)|error:|Expected|Received" "$log" | head -30; exit 1; fi
echo "GATE OK: $(grep -E '^ [0-9]+ pass' "$log" | tr -d ' ') $(grep -E '^ [0-9]+ skip' "$log" | tr -d ' ')"
rm -f "$log"
