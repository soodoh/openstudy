#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
commit=$(git rev-parse --verify --end-of-options "${1:-HEAD}^{commit}")
version=$(git show "$commit:package.json" | bun -e '
  const { packageManager } = await Bun.stdin.json();
  const match = typeof packageManager === "string" && /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager);
  if (!match) throw new Error("Expected a pinned Bun release in package.json");
  console.log(match[1]);
')

printf 'Testing commit %s with Linux Bun %s (working-tree changes are excluded).\n' "$commit" "$version"
git archive "$commit" | docker run --rm -i "oven/bun:${version}-slim" sh -eu -c '
  mkdir /tmp/openstudy
  tar -xf - -C /tmp/openstudy
  cd /tmp/openstudy
  bun install --frozen-lockfile
  bun test ./packages/anki-interop/src ./apps/web/src/server/anki-import-service.test.ts
'
