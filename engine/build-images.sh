#!/usr/bin/env bash
# Builds the two engine images this project runs, from public source:
#   upstream Manabrew and Forge at pinned commits + the patches in this folder.
# About 20 minutes the first time; needs Docker, git and several GB of free disk.
#   bash engine/build-images.sh [tag]        (default tag: exile, the one stack/compose.yml uses)
# The work folder is engine/.build, or ENGINE_BUILD_DIR if set: it is wiped on every run (see the guard below).
set -euo pipefail

MANABREW_REPO=https://github.com/witchesofthehill/manabrew.git
MANABREW_COMMIT=fd16e2fbaf31873cf7a8305a44911b77d277bef0
FORGE_REPO=https://github.com/witchesofthehill/forge.git
FORGE_COMMIT=e7d2b93ba9f800a1f5f3a5de91db1aad3ed46831

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tag="${1:-exile}"
src="${ENGINE_BUILD_DIR:-$here/.build}"
# ENGINE_BUILD_DIR (default engine/.build, gitignored) is WIPED: git clean -fdx and rm -rf run in it. A folder named
# there that is not empty must carry the marker this script wrote into it before, or the run stops.
marker="$src/.engine-build-dir"
if [ -n "${ENGINE_BUILD_DIR:-}" ] && [ -n "$(ls -A "$src" 2>/dev/null)" ] && [ ! -f "$marker" ]; then
  echo "ENGINE_BUILD_DIR=$src is not empty and was not made by this script (no .engine-build-dir in it); it is wiped by a build, so use an empty or new folder" >&2
  exit 1
fi

fetch_commit() { # <repo url> <commit> <folder>
  mkdir -p "$3"
  git -C "$3" init -q
  git -C "$3" config core.autocrlf false
  git -C "$3" remote remove origin 2>/dev/null || true
  git -C "$3" remote add origin "$1"
  git -C "$3" fetch -q --depth 1 origin "$2"
  git -C "$3" checkout -q --force FETCH_HEAD
  git -C "$3" clean -qfdx
}

echo "== Manabrew $MANABREW_COMMIT"
fetch_commit "$MANABREW_REPO" "$MANABREW_COMMIT" "$src"
echo "made by engine/build-images.sh; its contents are wiped by the next run" > "$marker"
echo "== Forge $FORGE_COMMIT"
rm -rf "$src/forge"
fetch_commit "$FORGE_REPO" "$FORGE_COMMIT" "$src/forge"

echo "== Applying our patches"
git -C "$src" apply --whitespace=nowarn "$here/manabrew.patch"
git -C "$src/forge" apply --whitespace=nowarn "$here/forge.patch"

# (the engine build id: a hash of the pins and the patches, never the tag, so a server built with the default tag and
# the owner's engine1122 compare as the same engine when they are; engine/engine-build-id.sh)
build_id="$(bash "$here/engine-build-id.sh" "$here")"
echo "== Building mtg-forge-node:$tag (the long one), engine build $build_id"
docker build -f "$src/manabrew-rs/crates/self-hosted-node/Dockerfile" --build-arg ENGINE_BUILD="$build_id" -t "mtg-forge-node:$tag" "$src"
echo "== Building mtg-relay:$tag"
docker build -f "$src/manabrew-rs/crates/manabrew-server/Dockerfile" -t "mtg-relay:$tag" "$src"
echo "== Done: mtg-forge-node:$tag and mtg-relay:$tag"
