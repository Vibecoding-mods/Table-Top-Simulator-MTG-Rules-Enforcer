// Colour alphas over 1 in the table's object scripts, put in range (2026-12-13). TTS takes a colour's parts as 0..1; the
// original table's authors wrote some alphas as percent ({1,1,1,100}, {0.1,0.1,0.1,95}, bcolor[4] = 100) and some as
// "a bit over full" ({1,1,1,2}). Their counters (life, commander damage, tax) are the ones that showed as giant glowing
// numbers (2026-10-31, 2026-12-12), and over-range alphas are the oddity they share; πMenu, the Table Instructions tile and
// rikrassen's importer have them too and were never reported glowing. Used by tools/make-engine-copy.js (the built table)
// and tools/patch-save.js (the installed save's object scripts, which the Global patch never reaches); checked by
// tests/test_table_colour_range.js, which does not use this file.
//   an alpha of 10 or more reads as percent (100 -> 1, 95 -> 0.95, 50 -> 0.5, 20 -> 0.2); one over 1 and under 10 as full
//   (2 -> 1). Only a literal {r, g, b, a} whose r, g and b are already 0..1, an assignment <name with colour>[4] = n, and
//   {r = , g = , b = [, a = ]} (r, g, b over 1 and up to 255: read as 0..255, divided by 255).
const NUM = "\\d+(?:\\.\\d+)?|\\.\\d+";
const TUPLE = new RegExp(`(\\{\\s*(?:${NUM})\\s*,\\s*(?:${NUM})\\s*,\\s*(?:${NUM})\\s*,\\s*)(${NUM})(\\s*\\})`, "g");
const INDEXED = new RegExp(`(\\b\\w*colou?r\\w*\\s*\\[\\s*4\\s*\\]\\s*=\\s*)(${NUM})(?![\\d.])`, "gi");
const KEYED = new RegExp(`\\{\\s*r\\s*=\\s*(${NUM})\\s*,\\s*g\\s*=\\s*(${NUM})\\s*,\\s*b\\s*=\\s*(${NUM})\\s*(?:,\\s*a\\s*=\\s*(${NUM})\\s*)?\\}`, "g");
const TAG = "-- [engine copy] over-range alpha";

// the alpha n (over 1) in range
const inRange = (n) => (n >= 10 ? Math.min(n / 100, 1) : 1);
const rgbOk = (tuple) => tuple.replace(/[{}\s]/g, "").split(",").slice(0, 3).every((x) => Number(x) >= 0 && Number(x) <= 1);

// script -> { script, changed: [what it was -> what it is] }
function fixColours(script) {
  const changed = [];
  if (typeof script !== "string" || script === "") return { script, changed };
  let out = script.replace(TUPLE, (m, head, n, tail) => {
    if (!(Number(n) > 1) || !rgbOk(head)) return m;
    const to = `${head}${inRange(Number(n))}${tail}`;
    changed.push(`${m.replace(/\s+/g, " ")} -> ${to.replace(/\s+/g, " ")}`);
    return to;
  });
  // ({r=0, g=123, b=255}, the original Global's chat lines: r, g, b in 0..255 divided by 255; its alpha as above)
  out = out.replace(KEYED, (m, r, g, b, a) => {
    const rgb = [r, g, b].map(Number);
    const big = rgb.some((x) => x > 1);
    if ((!big && !(Number(a) > 1)) || rgb.some((x) => x > 255)) return m;
    const [R, G, B] = big ? rgb.map((x) => Math.round((x / 255) * 1000) / 1000) : rgb;
    const to = `{r=${R}, g=${G}, b=${B}${a !== undefined ? `, a=${Number(a) > 1 ? inRange(Number(a)) : a}` : ""}}`;
    changed.push(`${m} -> ${to}`);
    return to;
  });
  // (an indexed alpha keeps the rest of its line: the tag goes at the line's end, before its \r\n or \n)
  out = out.replace(/[^\r\n]+/g, (line) => {
    let hit = false;
    const fixed = line.replace(INDEXED, (m, head, n) => {
      if (!(Number(n) > 1)) return m;
      hit = true;
      changed.push(`${m.trim()} -> ${head.trim()} ${inRange(Number(n))}`);
      return `${head}${inRange(Number(n))}`;
    });
    return hit && !fixed.includes(TAG) ? `${fixed} ${TAG}` : fixed;
  });
  return { script: out, changed };
}

module.exports = { fixColours, inRange };
