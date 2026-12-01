// lesswrite · Copyright © 2026 wafflemoon softworks · AGPL-3.0-only (see LICENSE)
// Round-trip tests for www/js/format.js. Run: node tests/format.test.js (or `npm test`)
import assert from "node:assert/strict";
import { schema, fromText, toText, textStats, docStats, SCENE_RE } from "../www/js/format.js";

let failures = 0;
const check = (name, fn) => { try { fn(); } catch (e) { failures++; console.log("FAIL", name, "\n ", e.message.split("\n")[0]); } };

// Readable dump of a parsed line: text with its marks, e.g. "a|b[em*]|c"
const dump = (line) => {
  const { doc } = fromText(line);
  const n = doc.firstChild;
  if (n.type.name === "scene") return "<scene>";
  const parts = [];
  n.forEach((c) => parts.push(c.text + (c.marks.length ? "[" + c.marks.map((m) => m.type.name + (m.attrs.marker || "")).join(",") + "]" : "")));
  return parts.join("|");
};

// ---- what parses as what ----
const cases = [
  ["plain text", "plain text"],
  ["*a*", "a[em*]"],
  ["_a_", "a[em_]"],
  ["**b**", "b[strong**]"],
  ["__b__", "b[strong__]"],
  ["x *it* and **bold** y", "x |it[em*]| and |bold[strong**]| y"],
  ["**bold *both* bold**", "bold [strong**]|both[em*,strong**]| bold[strong**]"],
  ["*it **both** it*", "it [em*]|both[em*,strong**]| it[em*]"],
  ["snake_case_name", "snake_case_name"],
  ["2 * 3 * 4", "2 * 3 * 4"],
  ["* not italic*", "* not italic*"],
  ["*unfinished", "*unfinished"],
  ["***three***", "three[em*,strong**]"],
  ["***bold italic* bold**", "bold italic[em*,strong**]| bold[strong**]"],
  ["**bold *then both***", "bold [strong**]|then both[em*,strong**]"],
  ["****", "<scene>"],
  ["[[check this]] then", "check this[note]| then"],
  ["[[note *not italic*]]", "note *not italic*[note]"],
  ["*a [[n]] b*", "a [[n]] b[em*]"],
  ["[[]]", "[[]]"],
  ["* * *", "<scene>"],
  ["  ***  ", "<scene>"],
  ["#", "<scene>"],
  ["⁂", "<scene>"],
  ["# Heading", "# Heading"],
  ["**", "**"],
  ["", ""],
];
for (const [line, want] of cases) check(JSON.stringify(line), () => assert.equal(dump(line), want));

// ---- 1. opening and saving never changes a file ----
const ALPHA = ["a", "b", "é", " ", " ", "*", "*", "_", "[", "]", "#", "⁂", "\t", "\n", "\n", "\r\n", "x"];
const rand = (n) => Array.from({ length: n }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join("");
let n1 = 0;
for (let k = 0; k < 30000; k++) {
  const s = rand(1 + Math.floor(Math.random() * 40));
  const { doc, eol } = fromText(s);
  const out = toText(doc, eol);
  if (out !== s) { if (n1++ < 5) console.log("identity FAIL", JSON.stringify(s), "->", JSON.stringify(out)); }
}
check("identity: 30000 random files unchanged", () => assert.equal(n1, 0));

// ---- 2. edited paragraphs (no src) parse back to the same content ----
// What a document means: each visible character with its formatting (which marker was used doesn't matter)
const sig = (d) => { const r = []; d.descendants((c) => { if (c.isText) for (const ch of c.text) r.push(ch + (/\s/.test(ch) ? "" : c.marks.map((m) => m.type.name[0]).sort().join(""))); }); return r.join("|"); };
const forget = (doc) => schema.node("doc", null, doc.content.content.map((n) => n.type.name === "paragraph" ? n.type.create(null, n.content) : n));
const strip = (doc) => forget(doc).toJSON();
let n2 = 0;
const n2ex = [];
for (let k = 0; k < 30000; k++) {
  const s = rand(1 + Math.floor(Math.random() * 30)).replace(/\r?\n/g, " ");
  const { doc } = fromText(s);
  const written = toText(forget(doc));
  const again = fromText(written).doc;
  if (sig(again) !== sig(doc)) { n2++; if (n2ex.length < 5) n2ex.push([s, written]); }
}
console.log(`parsed-then-rewritten lines that change meaning: ${n2} / 30000`, n2ex);
console.log("  (only lines with stray * or _ can change meaning when rewritten; no escaping exists in plain text)");

// ---- 3. documents built in the editor (random marks) survive save + reload ----
// Ordinary prose must always survive; text with literal * or _ next to formatting is inherently ambiguous in plain
// text (there is no escaping), so that set is only reported.
const PROSE = ["word", "two words", "a", " lead", "trail ", "é", ", then", "  ", "don't", "“quoted”", "end."];
for (const [label, WORDS, strict, sep] of [
  ["prose", PROSE, true, true],
  ["prose, formatting changing mid-word", PROSE, false, false],
  ["with literal * and _", ["word", "two words", "a", " lead", "trail ", "x*y", "é", "snake_case", ", then", "  "], false, false],
]) {
const MARKS = [[], ["em"], ["strong"], ["em", "strong"], ["note"]];
let n3 = 0;
const n3ex = [];
for (let k = 0; k < 30000; k++) {
  const pieces = [];
  for (let i = 0, m = 1 + Math.floor(Math.random() * 5); i < m; i++) {
    let t = WORDS[Math.floor(Math.random() * WORDS.length)];
    if (sep && i > 0 && /^[\p{L}\p{N}“]/u.test(t)) t = " " + t;
    const ms = MARKS[Math.floor(Math.random() * MARKS.length)].map((x) => schema.marks[x].create(x === "em" && Math.random() < .3 ? { marker: "_" } : null));
    pieces.push(schema.text(t, ms.reduce((set, mk) => mk.addToSet(set), [])));
  }
  const para = schema.nodes.paragraph.create(null, pieces);
  const doc = schema.node("doc", null, [para]);
  const written = toText(doc);
  const again = fromText(written).doc;
  if (sig(again) !== sig(doc)) { n3++; if (n3ex.length < 8) n3ex.push(written); }
}
console.log(`editor-built lines (${label}) that change on reload: ${n3} / 30000`, n3ex.slice(0, 4));
if (strict) check(`editor-built ${label} survives reload`, () => assert.equal(n3, 0));
}

// ---- counts ----
check("textStats", () => assert.deepEqual(textStats("One *two* three.\n* * *\n[[todo fix]] four"), { words: 4, notes: 1 }));
check("docStats", () => assert.deepEqual(docStats(fromText("One *two* three.\n* * *\n[[todo fix]] four").doc), { words: 4, notes: 1 }));
check("CRLF kept", () => { const s = "a\r\n*b*\r\n"; const { doc, eol } = fromText(s); assert.equal(toText(doc, eol), s); });
check("SCENE_RE", () => assert.ok(SCENE_RE.test("* * * *") && !SCENE_RE.test("* *")));

console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
