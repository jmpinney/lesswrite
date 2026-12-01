// lesswrite · Copyright © 2026 wafflemoon softworks · AGPL-3.0-only (see LICENSE)
// The editor: edit.html#/<book>/<chapter file>. One ProseMirror view edits one chapter file at a time.
//
// Saving: every 10 s if anything changed, and when switching chapters, hiding the tab or pressing ^S. Before each
// save the file's ETag is checked; if the file changed elsewhere since it was opened, saving stops and asks. Every
// edit is also kept as a draft in this browser's localStorage until it's saved, so nothing is lost while offline.
import {
  EditorState, EditorView, TextSelection, Plugin, PluginKey, Decoration, DecorationSet, Slice,
  keymap, history as undoHistory, undo, redo, baseKeymap, toggleMark, inputRules, InputRule, smartQuotes, ellipsis, emDash, undoInputRule,
} from "../vendor/prosemirror.js";
import { schema, fromText, toText, blockText, docStats, textStats, SCENE_RE } from "./format.js";
import { $, store, enc, bookUrl, fileUrl, THEMES, getTheme, setTheme, badName, byName, fmt, dialog, dialogHTML } from "./ui.js";

const SAVE_EVERY = 10000;
const TEXT_HEADERS = { "Content-Type": "text/plain; charset=utf-8" };
dialogHTML();

// ---- settings: font, size, paragraph look, smart punctuation (per browser) ----
const FONTS = {
  serif: '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif',
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  vt323: '"VT323", ui-monospace, monospace',
};
const settings = { font: "serif", size: 19, paras: "indent", smart: true };
try { Object.assign(settings, JSON.parse(store.get("lesswrite.settings", "{}"))); } catch (e) { /* defaults */ }
if (!FONTS[settings.font]) settings.font = "serif";

function applySettings() {
  const body = document.body.style;
  body.setProperty("--text-font", FONTS[settings.font]);
  // VT323 is small for its size; bump it so it reads like the others
  body.setProperty("--text-size", Math.round(settings.size * (settings.font === "vt323" ? 1.3 : 1)) + "px");
  $("editor").className = settings.paras;
  $("sizeVal").textContent = settings.size;
  const choice = (el, values, current, set) => {
    $(el).replaceChildren(...values.map((v) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = v;
      b.setAttribute("aria-pressed", String(v === current));
      b.addEventListener("click", () => set(v));
      return b;
    }));
  };
  choice("fonts", Object.keys(FONTS), settings.font, (v) => change({ font: v }));
  choice("paras", ["indent", "spaced"], settings.paras, (v) => change({ paras: v }));
  choice("smart", ["on", "off"], settings.smart ? "on" : "off", (v) => change({ smart: v === "on" }));
  choice("themes", THEMES, getTheme(), (v) => { setTheme(v); applySettings(); });
}
function change(patch) {
  const smartBefore = settings.smart;
  Object.assign(settings, patch);
  settings.size = Math.max(12, Math.min(32, settings.size));
  store.set("lesswrite.settings", JSON.stringify(settings));
  applySettings();
  if (settings.smart !== smartBefore && view) view.updateState(view.state.reconfigure({ plugins: plugins() }));
}
$("sizeDown").addEventListener("click", () => change({ size: settings.size - 1 }));
$("sizeUp").addEventListener("click", () => change({ size: settings.size + 1 }));
setTheme(getTheme());
applySettings();

// ---- editing rules ----

// *x* -> italic etc. as you type. The rule fires on the closing marker's last character (not yet in the document);
// the markers are removed and the text between them gets the mark.
function markRule(re, type, attrs, openLen, closeLen) {
  return new InputRule(re, (state, match, start, end) => {
    const from = start + match[1].length;
    const innerFrom = from + openLen;
    const innerTo = end - (closeLen - 1);
    if (innerTo <= innerFrom || state.doc.rangeHasMark(innerFrom, innerTo, schema.marks.note)) return null;
    const tr = state.tr;
    if (closeLen > 1) tr.delete(innerTo, end);
    tr.addMark(innerFrom, innerTo, type.create(attrs));
    tr.delete(from, innerFrom);
    tr.removeStoredMark(type);
    return tr;
  });
}
const { em, strong, note } = schema.marks;
const markRules = [
  markRule(/(^|[^*])\*\*([^\s*](?:.*?[^\s*])?)\*\*$/, strong, { marker: "**" }, 2, 2),
  markRule(/(^|[^\p{L}\p{N}_])__([^\s_](?:.*?[^\s_])?)__$/u, strong, { marker: "__" }, 2, 2),
  markRule(/(^|[^*])\*([^\s*](?:[^*]*[^\s*])?)\*$/, em, { marker: "*" }, 1, 1),
  markRule(/(^|[^\p{L}\p{N}_])_([^\s_](?:[^_]*[^\s_])?)_$/u, em, { marker: "_" }, 1, 1),
  markRule(/()\[\[([^[\]]+)\]\]$/, note, null, 2, 2),
];
const rulesSmart = inputRules({ rules: [...markRules, ...smartQuotes, ellipsis, emDash] });
const rulesPlain = inputRules({ rules: markRules });

// Enter at the end of a line that reads "* * *" (or ***, #, ⁂) turns it into a scene break
function sceneOnEnter(state, dispatch) {
  const { $from, empty } = state.selection;
  const para = $from.parent;
  if (!empty || para.type !== schema.nodes.paragraph || $from.parentOffset !== para.content.size) return false;
  const text = para.textContent;
  if (!text || !SCENE_RE.test(text)) return false;
  if (dispatch) {
    const start = $from.before();
    const tr = state.tr.replaceWith(start, $from.after(), [schema.nodes.scene.create({ src: text }), schema.nodes.paragraph.create()]);
    tr.setSelection(TextSelection.create(tr.doc, start + 2));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

// ---- find: highlights every match in the open chapter ----
const findKey = new PluginKey("find");
function findMatches(doc, q) {
  const out = [];
  if (!q) return out;
  const needle = q.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = "";
    const at = [];
    node.forEach((child, offset) => {
      const t = child.isText ? child.text : "￼";
      for (let k = 0; k < t.length; k++) at.push(pos + 1 + offset + k);
      text += t;
    });
    const hay = text.toLowerCase();
    for (let i = hay.indexOf(needle); i >= 0 && hay.length === text.length; i = hay.indexOf(needle, i + needle.length)) {
      out.push({ from: at[i], to: at[i + needle.length - 1] + 1 });
    }
    return false;
  });
  return out;
}
const findPlugin = new Plugin({
  key: findKey,
  state: {
    init: () => ({ query: "", matches: [], index: -1, decos: DecorationSet.empty }),
    apply(tr, prev, _old, state) {
      const meta = tr.getMeta(findKey);
      if (!meta && !tr.docChanged) return prev;
      const query = meta && meta.query !== undefined ? meta.query : prev.query;
      const matches = findMatches(state.doc, query);
      let index = meta && meta.index !== undefined ? meta.index : prev.index;
      if (index >= matches.length) index = matches.length - 1;
      const decos = DecorationSet.create(state.doc, matches.map((m, i) =>
        Decoration.inline(m.from, m.to, { class: i === index ? "hit cur" : "hit" })));
      return { query, matches, index, decos };
    },
  },
  props: { decorations: (state) => findKey.getState(state).decos },
});

// ---- the view ----
const historyPlugin = undoHistory();
const keys = keymap({
  "Mod-z": undo,
  "Shift-Mod-z": redo,
  "Mod-y": redo,
  "Mod-i": toggleMark(em),
  "Mod-b": toggleMark(strong),
  Backspace: undoInputRule,
  Enter: sceneOnEnter,
});
const baseKeys = keymap(baseKeymap);
const plugins = () => [settings.smart ? rulesSmart : rulesPlain, keys, baseKeys, historyPlugin, findPlugin];
const newState = (doc) => EditorState.create({ doc, plugins: plugins() });

// Pasted plain text is read as lesswrite text (so *x* pastes as italic); copied text is written the same way
function pasteText(text) {
  const { doc } = fromText(text.replace(/\r\n?/g, "\n"));
  const c = doc.content;
  return new Slice(c, c.firstChild.isTextblock ? 1 : 0, c.lastChild.isTextblock ? 1 : 0);
}
function copyText(slice) {
  const first = slice.content.firstChild;
  if (first && first.isInline) return blockText(schema.nodes.paragraph.create(null, slice.content));
  const lines = [];
  slice.content.forEach((n) => lines.push(blockText(n)));
  return lines.join("\n");
}

let view = null;
function createView(doc) {
  $("editor").replaceChildren();
  view = new EditorView($("editor"), {
    state: newState(doc),
    attributes: { spellcheck: "true", autocapitalize: "sentences", "aria-label": "Chapter text", lang: document.documentElement.lang },
    clipboardTextParser: pasteText,
    clipboardTextSerializer: copyText,
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr));
      if (tr.docChanged) edited();
      if (tr.selectionSet || tr.docChanged) rememberPosition();
    },
  });
}

// ---- book and chapter state ----
const route = () => {
  const m = /^#\/([^/]+)\/?(.*)$/.exec(location.hash);
  return m ? { book: decodeURIComponent(m[1]), chapter: m[2] ? decodeURIComponent(m[2]) : null } : null;
};
let book = null;
let chapters = [];            // listing entries { name, mtime, size }, in order
const texts = new Map();      // chapter name -> last known file text (for counts and book-wide find)
let cur = null;               // open chapter name
let base = null;              // ETag of the file as last read or written
let savedText = "";           // the file's text as last read or written
let eol = "\n";
let dirty = false;            // edited since the last save
let conflict = false;         // the file changed elsewhere; saving is paused
let saving = null;            // the save in progress

const parseName = (name) => {
  const m = /^(\d+)\s+(.*)\.txt$/i.exec(name);
  return m ? { num: parseInt(m[1], 10), width: m[1].length, title: m[2] } : { num: null, width: 2, title: name.replace(/\.txt$/i, "") };
};
const makeName = (num, width, title) => (num == null ? "" : String(num).padStart(width, "0") + " ") + title + ".txt";
const isChapter = (e) => e.type === "file" && /\.txt$/i.test(e.name) && !e.name.startsWith(".");
const key = (kind, name = cur) => `lesswrite.${kind}:${book}/${name}`;

function setStatus(text, cls = "") {
  const s = $("status");
  s.textContent = text;
  s.className = cls;
}
const time = (d = new Date()) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

async function tell(message) { await dialog({ message, buttons: [{ label: "ok", value: "ok" }] }); }
async function confirm(message, yes = "yes") {
  return (await dialog({ message, buttons: [{ label: yes, value: true }, { label: "cancel", value: null }] })).value === true;
}

// ---- drafts: unsaved text kept in this browser ----
let draftTimer = 0;
function edited() {
  dirty = true;
  if (!conflict) setStatus("edited", "edited");
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (!cur) return;
    store.set(key("draft"), JSON.stringify({ etag: base, text: toText(view.state.doc, eol), t: Date.now() }));
  }, 800);
  scheduleCounts();
}
const readDraft = (name) => { try { return JSON.parse(store.get(key("draft", name), "null")); } catch (e) { return null; } };
const dropDraft = (name = cur) => store.del(key("draft", name));

let posTimer = 0;
function rememberPosition() {
  clearTimeout(posTimer);
  const name = cur;
  posTimer = setTimeout(() => { if (name === cur) store.set(key("pos", name), String(view.state.selection.head)); }, 500);
}

// ---- saving ----
async function head(url) {
  const r = await fetch(url, { method: "HEAD", cache: "no-store" });
  return { status: r.status, etag: r.headers.get("ETag") };
}

function save() {
  if (saving) return saving.then(() => (dirty ? save() : undefined));
  if (!cur || conflict) return Promise.resolve();
  saving = (async () => {
    const name = cur;
    const url = fileUrl(book, name);
    const text = toText(view.state.doc, eol);
    if (text === savedText) {
      dirty = false;
      dropDraft(name);
      setStatus("saved " + time(lastSaved));
      return;
    }
    setStatus("saving…", "edited");
    try {
      const before = await head(url);
      if (before.status !== 200 || before.etag !== base) { await onConflict(name, before.status); return; }
      const r = await fetch(url, { method: "PUT", body: text, headers: TEXT_HEADERS });
      if (!r.ok) throw new Error(String(r.status));
      base = (await head(url)).etag;
      savedText = text;
      texts.set(name, text);
      lastSaved = new Date();
      if (cur === name && toText(view.state.doc, eol) === text) { dirty = false; dropDraft(name); }
      setStatus(dirty ? "edited" : "saved " + time(lastSaved), dirty ? "edited" : "");
    } catch (e) {
      setStatus("not saved · retrying", "err");
    }
  })().finally(() => { saving = null; });
  return saving;
}
let lastSaved = new Date();
setInterval(() => { if (dirty) save(); }, SAVE_EVERY);
document.addEventListener("visibilitychange", () => { if (document.hidden && dirty) save(); });
// Leaving the page: one last unchecked save (the draft in this browser covers the rest)
window.addEventListener("pagehide", () => {
  if (!dirty || conflict || !cur) return;
  const text = toText(view.state.doc, eol);
  if (text.length < 60000) fetch(fileUrl(book, cur), { method: "PUT", body: text, headers: TEXT_HEADERS, keepalive: true }).catch(() => {});
});

// The file changed (or vanished) since it was opened here. Never overwrite silently.
async function onConflict(name, status) {
  conflict = true;
  setStatus("changed elsewhere", "err");
  const gone = status === 404;
  const r = await dialog({
    message: gone
      ? `"${parseName(name).title}" was renamed or moved to the trash somewhere else. Save your version under its old name?`
      : `"${parseName(name).title}" was changed somewhere else since you opened it here. Which version do you want?`,
    buttons: gone
      ? [{ label: "save mine", value: "mine" }, { label: "not now", value: null }]
      : [{ label: "keep mine", value: "mine" }, { label: "load the other", value: "theirs" }, { label: "decide later", value: null }],
  });
  if (cur !== name) return;
  if (r.value === "mine" && gone) {
    // the old name is free again: write it there as a new file
    const text = toText(view.state.doc, eol);
    const w = await fetch(fileUrl(book, name), { method: "PUT", body: text, headers: TEXT_HEADERS });
    if (!w.ok) { setStatus("not saved", "err"); return; }
    base = (await head(fileUrl(book, name))).etag;
    savedText = text;
    conflict = false;
    dirty = false;
    dropDraft(name);
    setStatus("saved " + time());
    await loadBook();
  } else if (r.value === "mine") {
    base = (await head(fileUrl(book, name))).etag;
    conflict = false;
    await save();
  } else if (r.value === "theirs") {
    // keep this version in the book's trash, then load the other one
    await trashCopy(name, toText(view.state.doc, eol), "replaced");
    conflict = false;
    dirty = false;
    dropDraft(name);
    await open(name, { skipSave: true });
  } else {
    setStatus("not saved · changed elsewhere", "err");
  }
}

// ---- trash: <book>/.trash/, nothing is ever deleted ----
const stamp = () => new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "-");
async function ensureTrash() { await fetch(bookUrl(book) + ".trash/", { method: "MKCOL" }); }
async function moveTo(fromName, toPath) {
  return fetch(fileUrl(book, fromName), {
    method: "MOVE",
    headers: { Destination: location.origin + "/files/" + enc(book + "/" + toPath), Overwrite: "F" },
  });
}
// Writes text as a new chapter-like file, then moves it into the trash (PUT can't write into .trash directly)
async function trashCopy(name, text, why) {
  const tmp = `${parseName(name).title} (${why} ${stamp()}).txt`;
  const r = await fetch(fileUrl(book, tmp), { method: "PUT", body: text, headers: TEXT_HEADERS });
  if (!r.ok) return false;
  await ensureTrash();
  return (await moveTo(tmp, ".trash/" + tmp)).ok;
}

// ---- loading ----
async function loadBook() {
  const res = await fetch(bookUrl(book), { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(res.status === 404 ? "There's no book called “" + book + "”." : "Couldn't read the book (" + res.status + ").");
  chapters = (await res.json()).filter(isChapter).sort(byName);
  await Promise.all(chapters.map(async (c) => {
    if (texts.has(c.name) && c.name === cur) return;
    try {
      const r = await fetch(fileUrl(book, c.name), { cache: "no-store" });
      if (r.ok) texts.set(c.name, await r.text());
    } catch (e) { /* counts only */ }
  }));
  drawChapters();
}

async function open(name, { skipSave = false } = {}) {
  if (cur && !skipSave) {
    await save();
    if (dirty && !conflict && !(await confirm("This chapter couldn't be saved just now. Switch anyway? Your changes stay in this browser and come back when you reopen it.", "switch"))) return false;
  }
  let res;
  try {
    res = await fetch(fileUrl(book, name), { cache: "no-store" });
  } catch (e) {
    setStatus("offline", "err");
    return false;
  }
  if (!res.ok) { await tell(`Couldn't open “${name}” (${res.status}).`); return false; }
  const text = await res.text();
  cur = name;
  base = res.headers.get("ETag");
  savedText = text;
  texts.set(name, text);
  conflict = false;
  dirty = false;
  let parsed = fromText(text);
  eol = parsed.eol;

  // unsaved changes from an earlier visit?
  const d = readDraft(name);
  let restored = false;
  if (d && d.text !== text) {
    const when = new Date(d.t).toLocaleString();
    let restore = d.etag === base;
    if (!restore) {
      const r = await dialog({
        message: `There are unsaved changes to “${parseName(name).title}” in this browser from ${when}, but the file has changed since. Use your unsaved version? (The file's version goes to the book's trash.)`,
        buttons: [{ label: "use unsaved", value: "draft" }, { label: "discard unsaved", value: "file" }],
      });
      restore = r.value === "draft";
      if (restore) await trashCopy(name, text, "replaced");
    }
    if (restore) { parsed = { doc: fromText(d.text).doc, eol }; restored = true; }
    else dropDraft(name);
  } else if (d) dropDraft(name);

  if (!view) createView(parsed.doc);
  else view.updateState(newState(parsed.doc));
  if (restored) { dirty = true; setStatus("restored unsaved changes", "edited"); }
  else setStatus("opened " + time());

  // back to where you were
  const pos = Math.min(Number(store.get(key("pos"), 0)) || 0, view.state.doc.content.size);
  try { view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos))).scrollIntoView()); } catch (e) { /* start */ }
  store.set(`lesswrite.last:${book}`, name);
  window.history.replaceState(null, "", "#/" + enc(book) + "/" + enc(name));
  document.title = `${parseName(name).title} · ${book} · lesswrite`;
  $("chapterTitle").textContent = book + "/" + parseName(name).title;
  drawChapters();
  if (findKey.getState(view.state).query) runFind();
  if (window.matchMedia("(max-width: 899px)").matches) toggleSide(false);
  view.focus();
  return true;
}

// ---- sidebar: chapters with word and note counts ----
function statsFor(name) {
  return name === cur && view ? docStats(view.state.doc) : textStats(texts.get(name) || "");
}
function drawChapters() {
  $("bookName").textContent = book + "/";
  $("bookLink").textContent = "~/writing/";
  const frag = document.createDocumentFragment();
  let words = 0;
  let notes = 0;
  for (const c of chapters) {
    const s = statsFor(c.name);
    words += s.words;
    notes += s.notes;
    const li = document.createElement("li");
    if (c.name === cur) li.className = "cur";
    const a = document.createElement("a");
    a.href = "#/" + enc(book) + "/" + enc(c.name);
    const p = parseName(c.name);
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = (p.num == null ? "" : String(p.num).padStart(p.width, "0") + " ") + p.title;
    const w = document.createElement("span");
    w.className = "w";
    w.textContent = fmt(s.words);
    const n = document.createElement("span");
    n.className = "n";
    n.textContent = s.notes ? "•" + s.notes : "";
    n.title = s.notes ? s.notes + " note" + (s.notes === 1 ? "" : "s") : "";
    a.append(t, w, n);
    a.addEventListener("click", (e) => { e.preventDefault(); if (c.name !== cur) open(c.name); else toggleSide(false); });
    li.append(a);
    frag.append(li);
  }
  $("chapters").replaceChildren(frag);
  $("bookTotal").textContent = `${chapters.length} chapter${chapters.length === 1 ? "" : "s"} · ${fmt(words)} words` + (notes ? ` · ${notes} note${notes === 1 ? "" : "s"}` : "");
  const s = cur && view ? docStats(view.state.doc) : { words: 0 };
  $("words").textContent = `${fmt(s.words)} words · book ${fmt(words)}`;
}
let countTimer = 0;
const scheduleCounts = () => { clearTimeout(countTimer); countTimer = setTimeout(drawChapters, 400); };

function toggleSide(force) {
  const narrow = window.matchMedia("(max-width: 899px)").matches;
  if (narrow) {
    const openNow = force ?? !document.body.classList.contains("side-open");
    document.body.classList.toggle("side-open", openNow);
  } else {
    const closed = force === undefined ? !document.body.classList.contains("side-closed") : !force;
    document.body.classList.toggle("side-closed", closed);
    store.set("lesswrite.side", closed ? "closed" : "open");
  }
}
if (store.get("lesswrite.side") === "closed") document.body.classList.add("side-closed");
$("sideBtn").addEventListener("click", () => toggleSide());
$("sideKey").addEventListener("click", () => toggleSide());
$("scroller").addEventListener("pointerdown", () => { if (document.body.classList.contains("side-open")) toggleSide(false); });

// ---- chapter actions ----
async function askTitle(message, value) {
  for (;;) {
    const r = await dialog({ message, text: value, buttons: [{ label: "ok", value: "ok" }, { label: "cancel", value: null }] });
    if (!r.value) return null;
    const bad = badName(r.text);
    if (!bad) return r.text;
    await tell(bad);
    value = r.text;
  }
}

async function newChapter() {
  const nums = chapters.map((c) => parseName(c.name)).filter((p) => p.num != null);
  const next = nums.length ? Math.max(...nums.map((p) => p.num)) + 1 : chapters.length + 1;
  const width = Math.max(2, ...nums.map((p) => p.width), String(next).length);
  const title = await askTitle("Title of the new chapter:", "Chapter " + next);
  if (!title) return;
  const name = makeName(next, width, title);
  if (chapters.some((c) => c.name === name)) { await tell("A chapter with that name already exists."); return; }
  await save();
  const r = await fetch(fileUrl(book, name), { method: "PUT", body: "", headers: TEXT_HEADERS });
  if (!r.ok) { await tell(`Couldn't create it (${r.status}).`); return; }
  texts.set(name, "");
  await loadBook();
  await open(name);
}
$("newKey").addEventListener("click", newChapter);

// Renames chapter `from` to `to` on the server and everywhere here; false if it couldn't
async function renameFile(from, to) {
  const r = await moveTo(from, to);
  if (r.status === 412) { await tell(`“${to}” already exists.`); return false; }
  if (!r.ok) { await tell(`Couldn't rename it (${r.status}).`); return false; }
  if (texts.has(from)) { texts.set(to, texts.get(from)); texts.delete(from); }
  const pos = store.get(key("pos", from));
  if (pos != null) { store.set(key("pos", to), pos); store.del(key("pos", from)); }
  if (cur === from) {
    cur = to;
    base = (await head(fileUrl(book, to))).etag;
    window.history.replaceState(null, "", "#/" + enc(book) + "/" + enc(to));
    $("chapterTitle").textContent = book + "/" + parseName(to).title;
    document.title = `${parseName(to).title} · ${book} · lesswrite`;
  }
  return true;
}

$("renameCh").addEventListener("click", async () => {
  if (!cur) return;
  const p = parseName(cur);
  const title = await askTitle("New title for this chapter:", p.title);
  if (!title || title === p.title) return;
  await save();
  if (dirty) { await tell("Save the chapter first (it couldn't be saved just now)."); return; }
  if (await renameFile(cur, makeName(p.num, p.width, title))) { store.set(`lesswrite.last:${book}`, cur); await loadBook(); }
});

// Moving swaps the numbers of two neighbouring chapters
async function moveChapter(dir) {
  const i = chapters.findIndex((c) => c.name === cur);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= chapters.length) return;
  const a = parseName(chapters[i].name);
  const b = parseName(chapters[j].name);
  if (a.num == null || b.num == null) { await tell("Only numbered chapters (like “03 Title”) can be moved. Rename it to start with a number."); return; }
  await save();
  if (dirty) { await tell("Save the chapter first (it couldn't be saved just now)."); return; }
  const aName = chapters[i].name;
  const bName = chapters[j].name;
  const aTo = makeName(b.num, b.width, a.title);
  const bTo = makeName(a.num, a.width, b.title);
  const tmp = makeName(a.num, a.width, a.title + " (moving " + Date.now() + ")");
  if (!(await renameFile(aName, tmp))) return;
  if (!(await renameFile(bName, bTo))) { await renameFile(tmp, aName); await loadBook(); return; }
  await renameFile(tmp, aTo);
  await loadBook();
}
$("upCh").addEventListener("click", () => moveChapter(-1));
$("downCh").addEventListener("click", () => moveChapter(1));

$("trashCh").addEventListener("click", async () => {
  if (!cur) return;
  const p = parseName(cur);
  if (!(await confirm(`Move “${p.title}” to the trash? (It stays in ${book}/.trash/ and can be restored from there.)`, "move to trash"))) return;
  await save();
  await ensureTrash();
  const name = cur;
  const r = await moveTo(name, `.trash/${p.title} (deleted ${stamp()}).txt`);
  if (!r.ok) { await tell(`Couldn't move it (${r.status}).`); return; }
  dropDraft(name);
  store.del(key("pos", name));
  texts.delete(name);
  const i = chapters.findIndex((c) => c.name === name);
  cur = null;
  dirty = false;
  await loadBook();
  if (!chapters.length) {
    await fetch(fileUrl(book, "01 Chapter 1.txt"), { method: "PUT", body: "", headers: TEXT_HEADERS });
    await loadBook();
  }
  await open(chapters[Math.max(0, Math.min(i, chapters.length - 1))].name, { skipSave: true });
});

$("renameBook").addEventListener("click", async () => {
  const title = await askTitle("New name for this book:", book);
  if (!title || title === book) return;
  await save();
  if (dirty) { await tell("Save the chapter first (it couldn't be saved just now)."); return; }
  const r = await fetch(bookUrl(book), { method: "MOVE", headers: { Destination: location.origin + bookUrl(title), Overwrite: "F" } });
  if (r.status === 412) { await tell(`“${title}” already exists.`); return; }
  if (!r.ok) { await tell(`Couldn't rename it (${r.status}).`); return; }
  location.replace("/edit.html#/" + enc(title) + "/" + enc(cur));
  location.reload();
});

// ---- find and replace ----
let scope = "chapter";
const findState = () => findKey.getState(view.state);
function setFind(meta) { view.dispatch(view.state.tr.setMeta(findKey, meta)); }

function showFind(on = true) {
  $("find").hidden = !on;
  $("findKey").setAttribute("aria-expanded", String(on));
  if (on) {
    const { from, to } = view.state.selection;
    const picked = view.state.doc.textBetween(from, to, " ");
    if (picked && !picked.includes("\n") && picked.length < 80) $("findQ").value = picked;
    $("findQ").focus();
    $("findQ").select();
    runFind();
  } else {
    setFind({ query: "", index: -1 });
    $("bookHits").hidden = true;
    view.focus();
  }
}

function countIn(text, q) {
  if (!q) return 0;
  const hay = text.toLowerCase();
  const needle = q.toLowerCase();
  let n = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

function runFind() {
  const q = $("findQ").value;
  const st = findState();
  // first match at or after the cursor
  const matches = findMatches(view.state.doc, q);
  const at = view.state.selection.from;
  let index = matches.findIndex((m) => m.from >= at);
  if (index < 0) index = matches.length ? 0 : -1;
  setFind({ query: q, index: q === st.query ? Math.max(st.index, -1) : index });
  drawFindCount();
  if (scope === "book") drawBookHits();
}
function drawFindCount() {
  const st = findState();
  $("findCount").textContent = st.query ? (st.matches.length ? `${st.index + 1}/${st.matches.length}` : "0/0") : "";
}
function drawBookHits() {
  const q = $("findQ").value;
  const list = $("bookHits");
  list.hidden = scope !== "book" || !q;
  if (list.hidden) return;
  const frag = document.createDocumentFragment();
  let total = 0;
  for (const c of chapters) {
    const n = c.name === cur ? findState().matches.length : countIn(texts.get(c.name) || "", q);
    if (!n) continue;
    total += n;
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = "#";
    a.textContent = parseName(c.name).title;
    const s = document.createElement("span");
    s.textContent = String(n);
    a.append(s);
    a.addEventListener("click", async (e) => {
      e.preventDefault();
      if (c.name !== cur && !(await open(c.name))) return;
      setFind({ query: q, index: -1 });
      step(1);
    });
    li.append(a);
    frag.append(li);
  }
  if (!total) { const li = document.createElement("li"); li.textContent = "(no matches in the book)"; frag.append(li); }
  list.replaceChildren(frag);
}

function step(d) {
  const st = findState();
  if (!st.matches.length) return;
  const index = st.index < 0 ? (d > 0 ? 0 : st.matches.length - 1) : (st.index + d + st.matches.length) % st.matches.length;
  const m = st.matches[index];
  const tr = view.state.tr.setMeta(findKey, { index }).setSelection(TextSelection.create(view.state.doc, m.from, m.to)).scrollIntoView();
  view.dispatch(tr);
  drawFindCount();
}

function replaceOne() {
  const st = findState();
  const m = st.matches[st.index];
  if (!m) { step(1); return; }
  const { from, to } = view.state.selection;
  if (from !== m.from || to !== m.to) { step(0); return; }
  view.dispatch(view.state.tr.insertText($("replQ").value, m.from, m.to));
  const next = findState();
  if (next.matches.length) {
    const i = next.matches.findIndex((x) => x.from >= m.from);
    setFind({ index: i < 0 ? 0 : i - 1 });
    step(1);
  }
  drawFindCount();
  if (scope === "book") drawBookHits();
}

function replaceAllHere() {
  const st = findState();
  if (!st.matches.length) return 0;
  const tr = view.state.tr;
  for (let i = st.matches.length - 1; i >= 0; i--) tr.insertText($("replQ").value, st.matches[i].from, st.matches[i].to);
  view.dispatch(tr);
  return st.matches.length;
}

async function replaceAll() {
  const q = $("findQ").value;
  if (!q) return;
  if (scope === "chapter") {
    const n = replaceAllHere();
    setStatus(`replaced ${n}`, "edited");
    drawFindCount();
    return;
  }
  const others = chapters.filter((c) => c.name !== cur && countIn(texts.get(c.name) || "", q));
  const here = findState().matches.length;
  const total = here + others.reduce((n, c) => n + countIn(texts.get(c.name) || "", q), 0);
  if (!total) return;
  if (!(await confirm(`Replace ${total} match${total === 1 ? "" : "es"} in ${others.length + (here ? 1 : 0)} chapter${others.length + (here ? 1 : 0) === 1 ? "" : "s"}?`, "replace all"))) return;
  replaceAllHere();
  const needle = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  const repl = $("replQ").value;
  let failed = 0;
  for (const c of others) {
    try {
      const r = await fetch(fileUrl(book, c.name), { cache: "no-store" });
      const text = await r.text();
      const etag = r.headers.get("ETag");
      const out = text.replace(needle, () => repl);
      if (out === text) continue;
      if ((await head(fileUrl(book, c.name))).etag !== etag) { failed++; continue; }
      const w = await fetch(fileUrl(book, c.name), { method: "PUT", body: out, headers: TEXT_HEADERS });
      if (!w.ok) { failed++; continue; }
      texts.set(c.name, out);
    } catch (e) { failed++; }
  }
  await save();
  drawChapters();
  drawFindCount();
  drawBookHits();
  if (failed) await tell(`${failed} chapter${failed === 1 ? "" : "s"} couldn't be changed (changed elsewhere or offline).`);
}

$("findQ").addEventListener("input", runFind);
$("findQ").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
});
$("replQ").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); replaceOne(); } });
$("findNext").addEventListener("click", () => step(1));
$("findPrev").addEventListener("click", () => step(-1));
$("replOne").addEventListener("click", replaceOne);
$("replAll").addEventListener("click", replaceAll);
$("findClose").addEventListener("click", () => showFind(false));
$("findKey").addEventListener("click", () => showFind($("find").hidden));
$("scope").addEventListener("click", () => {
  scope = scope === "chapter" ? "book" : "chapter";
  $("scope").textContent = scope;
  drawBookHits();
});

// ---- keys and buttons ----
$("saveKey").addEventListener("click", () => save());
$("panelBtn").addEventListener("click", () => { $("panel").hidden = !$("panel").hidden; });
document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && (e.key === "s" || e.key === "S")) { e.preventDefault(); save(); }
  else if (mod && !e.altKey && (e.key === "j" || e.key === "J")) { e.preventDefault(); toggleSide(); }
  else if (mod && !e.altKey && (e.key === "f" || e.key === "F")) { e.preventDefault(); showFind(true); }
  else if (mod && e.shiftKey && !e.altKey && e.key === "Enter") { e.preventDefault(); if (!$("dialog").open) newChapter(); }
  else if (e.key === "Escape" && !$("dialog").open) {
    if (!$("panel").hidden) $("panel").hidden = true;
    else if (!$("find").hidden) showFind(false);
    else if (document.body.classList.contains("side-open")) toggleSide(false);
  }
});
document.addEventListener("pointerdown", (e) => {
  if (!$("panel").hidden && !e.target.closest("#panel, #panelBtn")) $("panel").hidden = true;
});
window.addEventListener("hashchange", () => {
  const r = route();
  if (!r) return;
  if (r.book !== book) { location.reload(); return; }
  if (r.chapter && r.chapter !== cur) open(r.chapter);
});

// ---- start ----
async function start() {
  const r = route();
  if (!r) { location.replace("/"); return; }
  book = r.book;
  $("bookName").textContent = book + "/";
  try {
    await loadBook();
  } catch (e) {
    $("editor").innerHTML = "";
    const p = document.createElement("p");
    p.className = "msg";
    p.textContent = e.message;
    $("editor").append(p);
    setStatus("");
    return;
  }
  if (!chapters.length) {
    await fetch(fileUrl(book, "01 Chapter 1.txt"), { method: "PUT", body: "", headers: TEXT_HEADERS });
    await loadBook();
  }
  const last = store.get(`lesswrite.last:${book}`);
  const pick = [r.chapter, last].find((n) => n && chapters.some((c) => c.name === n)) || chapters[0].name;
  await open(pick, { skipSave: true });
}
start();
