#!/usr/bin/env node
// Lists Commander Spellbook commits to the files our bracket port follows (bridge/bracket-engine.js ports
// estimate_bracket) since the commit we last reviewed. Read-only GitHub API, 3 requests; not a gate (needs the
// network). After reviewing new commits, move REVIEWED to the newest one and note it in docs/bracket-engine-spec.md.
//   node tools/spellbook-upstream-check.js        exit 0: nothing new, 1: new commits to review, 2: could not check
const REPO = "SpaceCowMedia/commander-spellbook-backend";
const REVIEWED = "2026-12-10T17:23:50Z"; // a4e2ec40a2: id -> pk renames only; no bracket logic changed
const FILES = ["backend/spellbook/views/estimate_bracket.py", "backend/spellbook/models/variant.py", "backend/spellbook/models/card.py"];

async function commitsSince(file, since, fetchFn = globalThis.fetch) {
  const url = `https://api.github.com/repos/${REPO}/commits?path=${encodeURIComponent(file)}&since=${encodeURIComponent(since)}&per_page=30`;
  const r = await fetchFn(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "mtg-tts-bracket-check" } });
  if (!r.ok) throw new Error(`${file}: GitHub answered ${r.status}`);
  const list = await r.json();
  // "since" includes the reviewed commit itself
  return list.filter((c) => c.commit.committer.date > since)
    .map((c) => `${c.sha.slice(0, 10)} ${c.commit.committer.date} ${c.commit.message.split("\n")[0].slice(0, 120)}`);
}

async function main() {
  let fresh = 0;
  for (const f of FILES) {
    let list;
    try { list = await commitsSince(f, REVIEWED); } catch (e) { console.error(`could not check: ${e.message}`); process.exit(2); }
    console.log(`${f}: ${list.length ? `${list.length} new` : "nothing new"}`);
    for (const l of list) console.log(`  ${l}`);
    fresh += list.length;
  }
  if (fresh) console.log(`\nReview these against bridge/bracket-engine.js, then move REVIEWED in ${__filename.replace(/.*[\\/]tools[\\/]/, "tools/")}.`);
  process.exit(fresh ? 1 : 0);
}

if (require.main === module) main();
module.exports = { commitsSince, REVIEWED, FILES };
