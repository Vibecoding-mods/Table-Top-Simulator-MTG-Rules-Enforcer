// Break-it grade (§2b) for the engine golden master: careless mutations of forge-harness, each in its own COPY of the
// harness sources (the engine tree is never edited), compiled over the harness image's jar by tests/test_engine_golden.js
// (ENGINE_HARNESS_SRC) and run against the recorded golden on the java layer. Caught = the golden fails.
//   node C:/Users/bruhm/mtg-tts/tmp/slot.js node tools/mutate-engine-golden.js [--tree <engine tree>] [--only <label regex>] [--cases <case regex>] [--all-cases]
// --tree: the deployed engine's source (default <main checkout>/tmp/eb-1136, whose jar is in mtg-harness-test:<build>).
// --cases: the case subset each mutant runs (default MUTANT_CASES below; --all-cases: every java case, ~25 min each).
// A baseline (the unmutated copy, compiled from source) must pass first: that proves the copy compiles to the jar's behaviour.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { mainCheckout } = require("../tests/golden/engine-run");

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const MAIN = mainCheckout();
const TREE = path.resolve(arg("tree", path.join(MAIN, "tmp", "eb-1136")));
const ONLY = arg("only", null) ? new RegExp(arg("only"), "i") : null;
const MUTANT_CASES = "^(edge|rule)/|^game/(2p-kykar|2p-cmddmg|archenemy|planechase|2hg)|^scenario/(bug-[a-z]|kw-0[1-5]|live-(r1|marks|counter|effects|dfc|rewind)|mech-hp0[1-5]|planes-|team-block-live|live-archenemy|repeat-yesno$|hand-overflow)";
const CASES = process.argv.includes("--all-cases") ? null : arg("cases", MUTANT_CASES);
const WORK = path.join(MAIN, "tmp", "engine-golden-mut");
const H = "forge-harness/src/main/java/forge/harness/";
const ISE = `${H}host/InteractiveSnapshotExtractor.java`, SES = `${H}host/ManaBrewInteractiveSession.java`, CTL = `${H}host/ManaBrewInteractiveController.java`;
// [label, file, from, to]: plausible careless edits, biased to the commonest (a flipped comparison, a default, a dropped call)
const MUTATIONS = [
  ["isHuman flipped (== to !=)", ISE, `out.put("isHuman", index == viewer);`, `out.put("isHuman", index != viewer);`],
  ["status: lost tested before conceded", ISE, `out.put("status", player.conceded() ? "conceded" : player.hasLost() ? "lost" : "playing");`, `out.put("status", player.hasLost() ? "lost" : player.conceded() ? "conceded" : "playing");`],
  ["commander tax not doubled", ISE, `dto.commanderTax = 2 * owner.getCommanderCast(card);`, `dto.commanderTax = owner.getCommanderCast(card);`],
  ["summoning sickness always false", ISE, `dto.summoningSick = card.hasSickness();`, `dto.summoningSick = false;`],
  ["colourless mana read as MagicColor.COLORLESS", ISE, `pool.put("C", player.getManaPool().getAmountOfColor((byte) ManaAtom.COLORLESS));`, `pool.put("C", player.getManaPool().getAmountOfColor(MagicColor.COLORLESS));`],
  ["commander damage of 1 hidden (> 0 to > 1)", ISE, `if (entry.getValue() != null && entry.getValue() > 0) {`, `if (entry.getValue() != null && entry.getValue() > 1) {`],
  ["extra turns: the current turn counted (i = 1 to 0)", `${H}host/ExtraTurnState.java`, `for (int i = 1; i < turns.size(); i++) {`, `for (int i = 0; i < turns.size(); i++) {`],
  ["extraTurnCount and isExtraTurn swapped", ISE, `out.put("isExtraTurn", player.isExtraTurn());\n        out.put("extraTurnCount", ExtraTurnState.queuedFor(game, player));`, `out.put("isExtraTurn", ExtraTurnState.queuedFor(game, player) > 0);\n        out.put("extraTurnCount", player.isExtraTurn() ? 1 : 0);`],
  ["mulligan: keep read as 'has keep'", `${H}host/ManabrewProtocolAdapter.java`, `flat.addProperty("keep", output.has("keep") && output.get("keep").getAsBoolean());`, `flat.addProperty("keep", output.has("keep"));`],
  ["applyState taken when no priority prompt is open", SES, `            if ("apply_state".equals(kind)) {\n                if (priorityPromptOpen) {`, `            if ("apply_state".equals(kind)) {\n                if (true) {`],
  ["applyState: the stack-not-empty refusal dropped", SES, `if (!game.getStack().isEmpty() || game.getStack().hasSimultaneousStackEntries()) {\n            publishStateFix(fixId, false, "the stack is not empty");`, `if (game.getStack().hasSimultaneousStackEntries()) {\n            publishStateFix(fixId, false, "the stack is not empty");`],
  ["concede: no game-over check", SES, `        player.concede();\n        game.getAction().checkGameOverCondition();`, `        player.concede();`],
  ["concede of another player re-prompts the conceder", SES, `            if (target != promptedPlayerIndex && !gameDecided()) {\n                continue;\n            }\n            return syntheticPass();`, `            return syntheticPass();`],
  ["land action labelled Cast", SES, `case "LAND": return "Play " + displayName + altSuffix;`, `case "LAND": return "Cast " + displayName + altSuffix;`],
  ["trample: lethal compared with > (allBlockersLethal)", CTL, `allBlockersLethal &= assigned >= lethal;`, `allBlockersLethal &= assigned > lethal;`],
  ["trample: assignment total not checked", CTL, `        if (total != damageDealt) {\n            throw new IllegalArgumentException(\n                    "combat damage assignment must total "`, `        if (total > damageDealt) {\n            throw new IllegalArgumentException(\n                    "combat damage assignment must total "`],
  ["trample: damage already marked not subtracted", CTL, `final int lethal = Math.max(0, blocker.getLethalDamage());`, `final int lethal = Math.max(0, blocker.getNetToughness());`],
  ["autopay: candidates by score only (sacrifice-itself ordering lost)", `${H}common/AutoPay.java`, `            out.sort(Comparator.comparing((ManaAbilityCandidate c) -> sacrificesItself(c.spellAbility))\n                    .thenComparingInt(ManaAbilityCandidate::score));`, `            out.sort(Comparator.comparingInt(ManaAbilityCandidate::score));`],
  ["action space: mana abilities offered as actions", `${H}common/ActionSpace.java`, `            if (!includeManaAbilities && sa.isManaAbility()) {\n                continue;\n            }`, `            if (false && sa.isManaAbility()) {\n                continue;\n            }`],
  ["archenemy starting life 80 to 40", `${H}host/Archenemy.java`, `return gameType == GameType.Commander ? 80 : 40;`, `return gameType == GameType.Commander ? 40 : 40;`],
  ["planar decks seeded off by one", `${H}host/Planechase.java`, `final Random rng = new Random(seed);`, `final Random rng = new Random(seed + 1);`],
  ["state fix refusal message reworded", SES, `publishStateFix(fixId, false, "the fix has no ops array");`, `publishStateFix(fixId, false, "no ops");`],
];

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
function copyTree(dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(path.join(TREE, "forge-harness", "src", "main", "java"), path.join(dst, "src", "main", "java"), { recursive: true });
}
function runGolden(src) {
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "tests", "test_engine_golden.js"), "--layer", "java"], {
    encoding: "utf8", timeout: 4 * 3600 * 1000, maxBuffer: 1 << 26,
    env: { ...process.env, ENGINE_HARNESS_SRC: src, ENGINE_FAIL_FAST: "1", ...(CASES ? { ENGINE_CASES: CASES } : {}) },
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  return { status: r.status, first: (out.split("\n").find((l) => l.startsWith("FAIL ")) || out.trim().split("\n").pop() || "").slice(0, 200), out };
}

(async () => {
  if (!fs.existsSync(path.join(TREE, "forge-harness"))) { console.log(`no engine tree at ${TREE}`); process.exit(2); }
  const pristine = new Map(MUTATIONS.map(([, f]) => [f, sha(fs.readFileSync(path.join(TREE, f)))]));
  fs.mkdirSync(WORK, { recursive: true });
  const base = path.join(WORK, "base");
  copyTree(base);
  const t0 = Date.now();
  const b = runGolden(base);
  console.log(`baseline (unmutated copy, compiled from source): exit ${b.status} ${b.status ? b.first : ""} (${Math.round((Date.now() - t0) / 1000)} s)`);
  if (b.status !== 0) { console.log(b.out.slice(-3000)); process.exit(1); }
  const rows = [];
  for (const [i, [label, file, from, to]] of MUTATIONS.entries()) {
    if (ONLY && !ONLY.test(label)) continue;
    const dir = path.join(WORK, `m${i}`);
    copyTree(dir);
    const f = path.join(dir, file.replace(/^forge-harness\//, ""));
    const raw = fs.readFileSync(f, "utf8"), crlf = raw.includes("\r\n"), src = raw.replace(/\r\n/g, "\n");
    if (src.split(from).length - 1 !== 1) { rows.push([label, "NOT APPLIED", `${src.split(from).length - 1} matches`]); console.log(`NOT APPLIED ${label}`); continue; }
    const mutated = src.replace(from, to);
    fs.writeFileSync(f, crlf ? mutated.replace(/\n/g, "\r\n") : mutated);
    const t1 = Date.now();
    const r = runGolden(dir);
    const verdict = r.status === 1 ? "caught" : r.status === 0 ? "ESCAPED" : `error ${r.status}`;
    rows.push([label, verdict, r.status === 0 ? "" : r.first]);
    console.log(`${verdict.padEnd(8)} ${label} (${Math.round((Date.now() - t1) / 1000)} s) ${r.status === 0 ? "" : r.first}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const [f, h] of pristine) if (sha(fs.readFileSync(path.join(TREE, f))) !== h) { console.log(`FAIL the engine tree's ${f} changed (it must never be edited)`); process.exit(1); }
  const counted = rows.filter((r) => r[1] === "caught" || r[1] === "ESCAPED");
  const esc = counted.filter((r) => r[1] === "ESCAPED").length;
  const rate = counted.length ? esc / counted.length : 0;
  console.log(`\n${counted.length - esc} of ${counted.length} caught, ${esc} escaped (${(rate * 100).toFixed(0)}%): ${rate === 0 ? "suspicious (0%)" : rate < 0.25 ? "SOUND" : "WEAK"}`);
  process.exit(0);
})();
