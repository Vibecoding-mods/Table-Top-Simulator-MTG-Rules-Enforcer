#!/usr/bin/env bash
# Runs the forge-harness test classes without Docker: does by hand what build-images.sh and the self-hosted-node
# Dockerfile's "protocol-builder" and "java-builder" stages do, then compiles the tests and runs each class.
#   bash engine/test-harness-local.sh [TestClass ...]          (default: SharedTurnsTest TeamGameTest)
#   bash engine/test-harness-local.sh --all                     (every class under forge-harness/src/test/java)
# A plain name is forge.harness.host.<name>; give common.<name> (or any package under forge.harness) for the others.
# Settings (environment):
#   ENGINE_WORK_DIR  the patched Manabrew tree, Forge at <tree>/forge (default: ~/engine). Made when missing or unfinished: both
#                    pinned commits fetched with core.autocrlf false, the patches applied, then committed locally
#                    ("patched") so later edits can be diffed.
#   REBUILD=1        rebuild the protocol classes and the harness jar even when the jar exists (needed after an
#                    edit to Forge or to the protocol; harness main sources are compiled fresh on every run).
# Needs git, Rust stable (cargo), Node, a JDK (17 or newer) and Maven 3.9. Lines start with ok, FAIL or PASS.
# Exit status: 0 when every class passed.
# Notes from the first cloud run (2026-11):
# - JDK 21 builds and runs it fine (the image uses 17); the jar build takes about a minute on 4 CPUs, the protocol
#   generation about 30 s.
# - The Dockerfile's sed strips the desktop and mobile <module> lines from forge/pom.xml; done here on the file and
#   put back after the build, so the stripped pom never shows up in a patch.
# - The generated protocol classes go into forge-harness/src/main/java/forge/harness/protocol, which
#   forge-harness/.gitignore ignores, so they stay out of the patches.
# - The harness main sources are compiled fresh on every run and put ahead of the jar, as harness-tests.sh does, so an
#   edit under forge-harness/src/main/java is tested without REBUILD (the jar's own copies were the stale ones before,
#   2026-11-27); edited Forge files are compiled over it by tools/l2-mutate.js --local.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="${ENGINE_WORK_DIR:-$HOME/engine}"
# (the pins come from build-images.sh, the one place they are written, so a bump there can't leave this tree behind)
pin() { tr -d '\r' < "$here/build-images.sh" | sed -n "s/^$1=//p"; }
MANABREW_REPO="$(pin MANABREW_REPO)"
MANABREW_COMMIT="$(pin MANABREW_COMMIT)"
FORGE_REPO="$(pin FORGE_REPO)"
FORGE_COMMIT="$(pin FORGE_COMMIT)"
jar="$work/forge-harness/target/forge-harness-jar-with-dependencies.jar"

fetch_commit() { # <repo url> <commit> <folder>
  mkdir -p "$3"
  git -C "$3" init -q
  git -C "$3" config core.autocrlf false
  git -C "$3" remote remove origin 2>/dev/null || true
  git -C "$3" remote add origin "$1"
  git -C "$3" fetch -q --depth 1 origin "$2"
  git -C "$3" checkout -q --force FETCH_HEAD
}

# (set up runs until a marker, written after the "patched" commits, names the current pins: forge-game alone appears
# after the fetch, before the patches, so an interrupted or failed run used to look complete and ran unpatched)
stamp="$work/.git/engine-patched-pins"
pins="$MANABREW_COMMIT $FORGE_COMMIT"
if [ ! -f "$stamp" ] && [ "$(git -C "$work" log -1 --format=%s 2>/dev/null)" = patched ] && [ "$(git -C "$work/forge" log -1 --format=%s 2>/dev/null)" = patched ]; then
  # (a tree made before the marker existed: both heads are "patched" commits; the marker records the pins they sit on)
  echo "$(git -C "$work" rev-parse HEAD~1 2>/dev/null) $(git -C "$work/forge" rev-parse HEAD~1 2>/dev/null)" > "$stamp"
fi
if [ -f "$stamp" ] && [ "$(cat "$stamp")" != "$pins" ] && [ -z "${ENGINE_REBUILD_WORK:-}" ]; then
  echo "$work was made for other pinned commits than build-images.sh's; move it away, or set ENGINE_REBUILD_WORK=1 to rebuild it (its local edits are lost)" >&2
  exit 1
fi
if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$pins" ]; then
  rm -f "$stamp"
  echo "== Manabrew $MANABREW_COMMIT into $work"
  fetch_commit "$MANABREW_REPO" "$MANABREW_COMMIT" "$work"
  rm -rf "$work/forge"
  echo "== Forge $FORGE_COMMIT"
  fetch_commit "$FORGE_REPO" "$FORGE_COMMIT" "$work/forge"
  git -C "$work" apply --whitespace=nowarn "$here/manabrew.patch"
  git -C "$work/forge" apply --whitespace=nowarn "$here/forge.patch"
  for d in "$work/forge" "$work"; do
    git -C "$d" add -A
    git -C "$d" -c user.name=local -c user.email=local@localhost commit -qm patched
  done
  echo "$pins" > "$stamp"
fi

if [ ! -f "$jar" ] || [ "${REBUILD:-0}" = 1 ]; then
  echo "== protocol classes"
  gen="$(mktemp -d)"
  (cd "$work" && cargo run -q -p manabrew-relay-protocol --bin gen-protocol -- src/protocol && node scripts/gen-harness-prompts.mjs "$gen")
  mkdir -p "$work/forge-harness/src/main/java/forge/harness/protocol"
  cp -r "$gen/forge/harness/protocol/." "$work/forge-harness/src/main/java/forge/harness/protocol/"
  rm -rf "$gen"
  echo "== harness jar"
  pom="$work/forge/pom.xml"
  cp "$pom" "$pom.orig"
  trap 'mv -f "$pom.orig" "$pom"' EXIT
  sed -i '/<module>forge-gui-mobile<\/module>/d; /<module>forge-gui-mobile-dev<\/module>/d; /<module>forge-gui-desktop<\/module>/d;
    /<module>forge-gui-ios<\/module>/d; /<module>forge-lda<\/module>/d; /<module>adventure-editor<\/module>/d;
    /<module>forge-gui-android<\/module>/d; /<module>forge-installer<\/module>/d' "$pom"
  (cd "$work" && MAVEN_OPTS="${MAVEN_OPTS:--Xmx2g}" mvn -pl forge-harness -am -DskipTests -Dcheckstyle.skip package -q)
  mv -f "$pom.orig" "$pom"
  trap - EXIT
fi

tests="$(mktemp -d)"
trap 'rm -rf "$tests"' EXIT
cd "$work"
mkdir -p "$tests/main" "$tests/test"
find forge-harness/src/main/java -name '*.java' > "$tests/main.txt"
javac -nowarn -encoding UTF-8 -proc:none -d "$tests/main" -cp "$jar" @"$tests/main.txt"
find forge-harness/src/test/java -name '*.java' > "$tests/test.txt"
javac -nowarn -encoding UTF-8 -proc:none -d "$tests/test" -cp "$tests/main:$jar" @"$tests/test.txt"
if [ "${1:-}" = --all ]; then
  set -- $(cd forge-harness/src/test/java/forge/harness && find . -name '*.java' | sed 's#^\./##; s#\.java$##; s#^host/##; s#/#.#g' | sort)
fi
[ $# -gt 0 ] || set -- SharedTurnsTest TeamGameTest
failed=""
for c in "$@"; do
  echo "=== $c"
  case "$c" in *.*) cls="forge.harness.$c" ;; *) cls="forge.harness.host.$c" ;; esac
  if timeout 900 java -cp "$tests/test:$tests/main:$jar" "$cls" > "$tests/$c.out" 2>&1; then
    echo "exit=0"
    grep -E '^(ok|FAIL|PASS) ' "$tests/$c.out" || tail -15 "$tests/$c.out"
  else
    echo "exit=$?"; failed="$failed $c"
    grep -E '^(ok|FAIL|PASS) ' "$tests/$c.out" || true
    tail -15 "$tests/$c.out"
  fi
done
if [ -n "$failed" ]; then echo "FAILED:$failed"; exit 1; fi
echo "PASSED: $*"
