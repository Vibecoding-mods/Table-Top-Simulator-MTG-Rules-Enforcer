# mtg-tts: working rules for Claude Code

Rules-enforced Magic: the Gathering (Commander and other formats) in Tabletop Simulator. A Forge-based engine
(the Manabrew fork, in Docker) runs the rules; the Node **bridge** (`bridge/bridge.js`) connects it to the TTS
table, whose Global script is built from `tools/engine-renderer.lua` and other parts. The **companion app**
(`companion/`, C#) starts everything for players and updates itself from GitHub releases.
Start with `README.md`, `docs/ARCHITECTURE.md`, `PLAN.md` and **`docs/HANDOFF.md`** (where the work stands).

## Owner's standing rules
- **The repository is PUBLIC.** Before any push, scan the outgoing diff and commit messages for personal details
  (real names, account handles, e-mail addresses, home-folder paths such as `C:/Users/<name>`). Never commit secrets.
- **Commit locally whenever useful; push or publish a release only when the owner asks.** Push with plain `git`, not `gh`.
- **Never commit** `bridge/game-log.txt.old` or `tools/engine-upstream-check.sh` (local files), nor `manabrew/`,
  `tmp/` or any engine source tree.
- **Deploy only with TTS closed and no game running, and ask before deploying.** While the owner plays, do only
  light work: no Docker or engine builds, no heavy test runs (full load has frozen this PC).
- Never touch the `stack-*` Docker containers except through a deploy or start. Never edit the Steam Workshop JSON.
- DeckCheck data must not be stored. Never read or print `%APPDATA%\MTG-TTS\gif-keys.json`.
- Manabrew Java: no comments (see `manabrew/AGENTS.md`). Lua: `tools/engine-renderer.lua` is at the MoonSharp
  200-local limit for the main chunk: never add a main-chunk `local` (use a global function/table).
- Commit messages end with a `Co-Authored-By:` line for Claude.
- The owner wants plain-English answers, short, with the question to them in its own paragraph at the end.
- New features get the `jr-programmer-suite` review; every new check must be seen failing once ("break it before
  you trust it").

## Commands
- Tests: `node tests/<name>.js` (no framework). Deploy gates are the list `GATES` in `tools/deploy.js`; every
  `tests/*.js` must be in it or skipped with a reason (`test_alignment` checks).
- Table golden masters: re-record with `node tools/capture_table_golden.js` and
  `node tests/test_table_golden_six.js --record`, but only after reading the diff and confirming every change is meant.
- Deploy (Git Bash, TTS closed): `MTG_MANABREW=tmp/eb-replay-suite node tools/deploy.js > tmp/deployN.log 2>&1`
  (about 25 min, 197 gates; add `--image <tag>` to swap the engine). `MTG_MANABREW` names the engine source tree going
  out; its Java tests run first.
- Release (after a deploy; the owner asks first):
  1. `COMPANION_OUT=<empty folder> node tools/make-friend-package.js --release --tag vYYYY.MM.DD-HHMM --previous dist/release-<last tag>/update-manifest.json`
     (COMPANION_OUT lets it build while a companion is running).
  2. `node tools/make-friend-package-unix.js --node <folder holding node-v<ver>-linux-x64/>` (Linux package).
  3. Write `dist/release-<tag>/RELEASE-NOTES.md` (plain English, for players), then
     `node tools/publish-release.js --dir dist/release-<tag> --extra dist/MTG-Table-linux-x64-<date>.tar.gz`.
  Releases are called "companion app releases", never "friends releases".
- Secrets live outside the repo in `~/.mtg-release/`: `github-token.txt` (fine-grained, this repo only; never print
  it) and `release-key.pem`. **Installed companions only accept updates signed with that key**: without it no
  existing install can be updated. A new maintainer needs their own token and the key from the owner.
