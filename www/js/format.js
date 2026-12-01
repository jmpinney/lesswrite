// lesswrite · Copyright © 2026 wafflemoon softworks · AGPL-3.0-only (see LICENSE)
// Plain text <-> ProseMirror document. The file is the truth; the editor only styles it.
//
//   one line           -> one paragraph (blank lines are empty paragraphs)
//   *x* or _x_         -> italic        (the marker used is remembered)
//   **x** or __x__     -> bold
//   [[x]]              -> a note to self (literal inside; no italics or bold)
//   * * *, ***, #, ⁂   -> a scene break, when alone on a line
//   anything else      -> literal text, never escaped
//
// Exactness: every paragraph keeps the line it was parsed from (attrs.src). When saving, a paragraph whose content
// still equals what that line parses to is written back as the original line, byte for byte, so opening and saving
// a file never changes it. Only paragraphs you edited are written by the serializer below.
import { Schema, Fragment } from "../vendor/prosemirror.js";

export const SCENE_RE = /^[ \t]*(?:(?:\*[ \t]*){3,}|#|⁂)[ \t]*$/;

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: { src: { default: null } },
      parseDOM: [{ tag: "p" }, { tag: "div" }, { tag: "li" }, { tag: "h1" }, { tag: "h2" }, { tag: "h3" }, { tag: "blockquote" }],
      toDOM: () => ["p", 0],
    },
    scene: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: { src: { default: "* * *" } },
      parseDOM: [{ tag: "hr", getAttrs: (d) => ({ src: d.getAttribute("data-src") || "* * *" }) }],
      toDOM: (n) => ["hr", { class: "scene", "data-src": n.attrs.src }],
    },
    text: { group: "inline" },
  },
  marks: {
    em: {
      attrs: { marker: { default: "*" } },
      parseDOM: [
        { tag: "em", getAttrs: (d) => ({ marker: d.getAttribute("data-marker") === "_" ? "_" : "*" }) },
        { tag: "i" },
        { style: "font-style=italic" },
      ],
      toDOM: (m) => ["em", { "data-marker": m.attrs.marker }, 0],
    },
    strong: {
      attrs: { marker: { default: "**" } },
      parseDOM: [
        { tag: "strong", getAttrs: (d) => ({ marker: d.getAttribute("data-marker") === "__" ? "__" : "**" }) },
        { tag: "b", getAttrs: (d) => d.style.fontWeight !== "normal" && null },
        { style: "font-weight", getAttrs: (v) => /^(bold(er)?|[6-9]\d\d)$/.test(v) && null },
      ],
      toDOM: (m) => ["strong", { "data-marker": m.attrs.marker }, 0],
    },
    note: {
      excludes: "_",      // a note holds plain text only
      inclusive: false,   // typing after ]] is ordinary text again
      parseDOM: [{ tag: "span.note" }],
      toDOM: () => ["span", { class: "note" }, 0],
    },
  },
});

const { paragraph, scene } = schema.nodes;
const { em, strong, note } = schema.marks;
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;
const NOTE_RE = /^\[\[([^\[\]\n]+)\]\]/;

// ---- text -> document ------------------------------------------------------------------------------------------

// Length of the run of `ch` starting at i
function run(s, i, ch) {
  let j = i;
  while (s[j] === ch) j++;
  return j - i;
}

// An opener must be followed by a non-space; `_` must also not sit inside a word (snake_case stays literal)
function canOpen(s, i, len, ch) {
  const after = s[i + len];
  if (after === undefined || SPACE.test(after)) return false;
  return !(ch === "_" && i > 0 && WORD.test(s[i - 1]));
}
function canClose(s, j, len, ch) {
  const before = s[j - 1];
  if (before === undefined || SPACE.test(before)) return false;
  return !(ch === "_" && j + len < s.length && WORD.test(s[j + len]));
}

// Where an opener of `len` x `ch` at i closes: the next run of exactly that length that can close, or a run of three
// (bold and italics closing together) whose last `len` characters close it. Returns the closer's index or -1.
function findClose(s, i, len, ch) {
  let j = i + run(s, i, ch);
  while (j < s.length) {
    const n = s[j] === "[" && NOTE_RE.exec(s.slice(j));
    if (n) { j += n[0].length; continue; } // a note is never split by bold or italics
    if (s[j] === ch) {
      const l = run(s, j, ch);
      if (l === len && canClose(s, j, len, ch)) return j;
      if (l === 3 && canClose(s, j, 3, ch)) return j + 3 - len;
      j += l;
    } else j++;
  }
  return -1;
}

// Appends [text, marks] pieces for s to out
function inline(s, marks, out) {
  let plain = "";
  const flush = () => { if (plain) { out.push([plain, marks]); plain = ""; } };
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "[" && !marks.length) {
      const m = NOTE_RE.exec(s.slice(i));
      if (m) {
        flush();
        out.push([m[1], [note.create()]]);
        i += m[0].length;
        continue;
      }
    }
    if ((ch === "*" || ch === "_") && s[i - 1] !== ch) {
      const len = run(s, i, ch);
      // a run of three opens both: italics outside (its content then starts with the bold opener), else bold outside
      const tries = len === 1 ? [[em, 1]] : len === 2 ? [[strong, 2]] : len === 3 ? [[em, 1], [strong, 2]] : [];
      let done = false;
      if (canOpen(s, i, len, ch)) {
        for (const [type, l] of tries) {
          if (marks.some((m) => m.type === type)) continue;
          const j = findClose(s, i, l, ch);
          if (j < 0) continue;
          if (len === 3 && findClose(s.slice(i + l, j), 0, 3 - l, ch) < 0) continue; // the inner one must close too
          flush();
          inline(s.slice(i + l, j), [...marks, type.create({ marker: ch.repeat(l) })], out);
          i = j + l;
          done = true;
          break;
        }
      }
      if (done) continue;
      plain += s.slice(i, i + len);
      i += len;
      continue;
    }
    plain += ch;
    i++;
  }
  flush();
}

export function parseLine(line) {
  const pieces = [];
  inline(line, [], pieces);
  return Fragment.fromArray(pieces.map(([t, marks]) => schema.text(t, marks.reduce((set, m) => m.addToSet(set), []))));
}

export function lineNode(line) {
  return SCENE_RE.test(line) ? scene.create({ src: line }) : paragraph.create({ src: line }, parseLine(line));
}

// The file's line ending is kept: CRLF if the file has any, otherwise LF
export function fromText(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return { doc: schema.node("doc", null, text.split(eol).map(lineNode)), eol };
}

// ---- document -> text ------------------------------------------------------------------------------------------

const parsedCache = new Map();
function parsedOnce(line) {
  let f = parsedCache.get(line);
  if (!f) {
    if (parsedCache.size > 5000) parsedCache.clear();
    f = parseLine(line);
    parsedCache.set(line, f);
  }
  return f;
}

// Writes an edited paragraph. Marks open and close around text in nesting order, and spaces at the edges of a bold
// or italic run move outside the markers. Each run's marker character (* or _) starts as the one it was typed with;
// if the result wouldn't read back as the same formatting (e.g. "***", or `_` inside a word), other combinations are
// tried and the first that reads back correctly is used.
const isEmph = (m) => m.type === em || m.type === strong;

function tokens(content) {
  const out = []; // strings, or {mark, open: bool, pair}
  const open = [];
  let pairs = 0;
  const close = () => {
    const tok = open.pop();
    const last = out[out.length - 1];
    const ws = isEmph(tok.mark) && typeof last === "string" ? /\s+$/.exec(last) : null;
    const end = { mark: tok.mark, open: false, pair: tok.pair };
    if (ws) { out[out.length - 1] = last.slice(0, ws.index); out.push(end, ws[0]); }
    else out.push(end);
  };
  // marks of the same type count as one run even if typed with different markers (*a*_b_ is just italic "ab")
  const kids = [];
  content.forEach((c) => kids.push(/^\s+$/.test(c.text) ? c.marks.filter((m) => !isEmph(m)) : c.marks));
  const has = (marks, type) => marks.some((m) => m.type === type);
  const extent = (i, type) => { let j = i; while (j < kids.length && has(kids[j], type)) j++; return j - i; };
  content.forEach((child, _, idx) => {
    let text = child.text;
    const marks = kids[idx];
    let keep = 0;
    while (keep < open.length && has(marks, open[keep].mark.type)) keep++;
    while (open.length > keep) close();
    // runs starting together: the longer one goes outside (so neither has to close and reopen); ties put bold outside
    const opening = marks.filter((m) => !open.some((o) => o.mark.type === m.type))
      .sort((a, b) => extent(idx, b.type) - extent(idx, a.type) || (b.type === strong) - (a.type === strong));
    if (opening.length) {
      const lead = /^\s+/.exec(text);
      if (lead && opening.some(isEmph)) { out.push(lead[0]); text = text.slice(lead[0].length); }
      for (const m of opening) {
        const tok = { mark: m, open: true, pair: pairs++ };
        out.push(tok);
        open.push(tok);
      }
    }
    out.push(text);
  });
  while (open.length) close();
  return { out, pairs };
}

// What a line means, ignoring which markers were used: each visible character with its formatting
function meaning(fragment) {
  let r = "";
  fragment.forEach((c) => {
    const f = c.marks.map((m) => m.type.name[0]).sort().join("");
    for (const ch of c.text) r += ch + (SPACE.test(ch) ? "" : f) + "\u0000";
  });
  return r;
}

export function inlineText(content) {
  const { out, pairs } = tokens(content);
  const emph = [];
  out.forEach((t) => { if (typeof t !== "string" && t.open && isEmph(t.mark)) emph.push(t); });
  const write = (flip) => out.map((t) => {
    if (typeof t === "string") return t;
    if (t.mark.type === note) return t.open ? "[[" : "]]";
    const m = t.mark.attrs.marker;
    const ch = flip.has(t.pair) ? (m[0] === "*" ? "_" : "*") : m[0];
    return ch.repeat(t.mark.type === strong ? 2 : 1);
  }).join("");
  const want = meaning(content);
  const first = write(new Set());
  if (!pairs || meaning(parseLine(first)) === want) return first;
  // try flipping runs' markers, fewest flips first (at most 2^8 combinations)
  const ids = emph.map((t) => t.pair).slice(0, 8);
  const combos = [];
  for (let mask = 1; mask < 1 << ids.length; mask++) combos.push(mask);
  combos.sort((a, b) => popcount(a) - popcount(b));
  for (const mask of combos) {
    const s = write(new Set(ids.filter((_, i) => mask & (1 << i))));
    if (meaning(parseLine(s)) === want) return s;
  }
  return first;
}

function popcount(n) {
  let c = 0;
  while (n) { c += n & 1; n >>= 1; }
  return c;
}

export function blockText(node) {
  if (node.type === scene) return node.attrs.src;
  const src = node.attrs.src;
  if (src != null && parsedOnce(src).eq(node.content)) return src;
  return inlineText(node.content);
}

export function toText(doc, eol = "\n") {
  const lines = [];
  doc.forEach((n) => lines.push(blockText(n)));
  return lines.join(eol);
}

// ---- counting ----------------------------------------------------------------------------------------------------

// Words in a document: notes and scene breaks don't count
export function docStats(doc) {
  let words = 0;
  let notes = 0;
  doc.descendants((n) => {
    if (n.type !== paragraph) return n.type === schema.nodes.doc;
    let text = "";
    let inNote = false;
    n.forEach((c) => {
      const isNote = !!note.isInSet(c.marks);
      if (isNote && !inNote) notes++;
      inNote = isNote;
      text += isNote ? " " : c.text;
    });
    words += (text.match(/\S+/g) || []).length;
    return false;
  });
  return { words, notes };
}

// Same counts straight from a file's text (for chapters that aren't open)
export function textStats(text) {
  let notes = 0;
  const body = text
    .split(/\r?\n/)
    .filter((l) => !SCENE_RE.test(l))
    .join("\n")
    .replace(/\[\[[^\[\]\n]+\]\]/g, () => { notes++; return " "; });
  return { words: (body.match(/\S+/g) || []).length, notes };
}
