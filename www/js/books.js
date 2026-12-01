// lesswrite · Copyright © 2026 wafflemoon softworks · AGPL-3.0-only (see LICENSE)
// Books page: nginx's JSON listing of ~/writing as a terminal-style `ls -l`. Each folder is a book; the size column
// is its number of chapters. ↑↓ / j k move, enter opens, n makes a new book, t changes the theme.
import { $, enc, bookUrl, fileUrl, setTheme, getTheme, cycleTheme, badName, byName, lsDate, dialog, dialogHTML } from "./ui.js";

const list = $("list");
const total = $("total");
dialogHTML();
setTheme(getTheme());
$("theme").addEventListener("click", cycleTheme);
$("new").addEventListener("click", newBook);

const editLink = (book) => "/edit.html#/" + enc(book) + "/";

function span(cls, text) {
  const s = document.createElement("span");
  s.className = cls;
  s.textContent = text;
  return s;
}

function message(text) {
  const li = document.createElement("li");
  li.className = "msg";
  li.textContent = text;
  return li;
}

const isChapter = (e) => e.type === "file" && /\.txt$/i.test(e.name) && !e.name.startsWith(".");
const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");

async function load() {
  let books;
  try {
    const res = await fetch("/files/", { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(res.status + " " + res.statusText);
    books = (await res.json()).filter((e) => e.type === "directory" && !e.name.startsWith(".")).sort(byName);
  } catch (e) {
    list.replaceChildren(message(`ls: cannot access '~/writing': ${e.message}`));
    return;
  }
  // chapter counts, one small listing per book
  const counts = await Promise.all(books.map(async (b) => {
    try {
      const r = await fetch(bookUrl(b.name), { headers: { Accept: "application/json" } });
      return r.ok ? (await r.json()).filter(isChapter).length : null;
    } catch (e) { return null; }
  }));
  total.textContent = `total ${plural(books.length, "book")} · ${plural(counts.reduce((a, n) => a + (n || 0), 0), "chapter")}`;
  const frag = document.createDocumentFragment();
  books.forEach((b, i) => {
    const li = document.createElement("li");
    li.className = "dir";
    const a = document.createElement("a");
    a.href = editLink(b.name);
    a.textContent = b.name + "/";
    const n = span("name", "");
    n.append(a);
    li.append(span("perm", "drwxr-xr-x"), span("owner", "debian"), span("size", counts[i] == null ? "-" : String(counts[i])),
      span("date", lsDate(b.mtime)), n, span("read", ""));
    frag.append(li);
  });
  if (!books.length) frag.append(message("(no books yet: press n to start one)"));
  list.replaceChildren(frag);
  highlight();
}

async function newBook() {
  let name = "";
  for (;;) {
    const r = await dialog({ message: "Name of the new book:", text: name, buttons: [{ label: "create", value: "ok" }, { label: "cancel", value: null }] });
    if (!r.value) return;
    name = r.text;
    const bad = badName(name);
    if (bad) { await dialog({ message: bad, buttons: [{ label: "ok", value: "ok" }] }); continue; }
    const res = await fetch(bookUrl(name), { method: "MKCOL" });
    if (res.status === 405) { await dialog({ message: `"${name}" already exists.`, buttons: [{ label: "ok", value: "ok" }] }); continue; }
    if (!res.ok) { await dialog({ message: `Couldn't create it (${res.status}).`, buttons: [{ label: "ok", value: "ok" }] }); return; }
    await fetch(fileUrl(name, "01 Chapter 1.txt"), { method: "PUT", body: "", headers: { "Content-Type": "text/plain; charset=utf-8" } });
    location.href = editLink(name) + enc("01 Chapter 1.txt");
    return;
  }
}

// ---- keyboard: the inverse-video selection shows once the keyboard is used ----
let sel = 0;
const rows = () => [...list.querySelectorAll("li")].filter((li) => li.querySelector("a"));
function highlight() {
  const items = rows();
  const on = document.body.classList.contains("kbd");
  sel = Math.max(0, Math.min(sel, items.length - 1));
  items.forEach((li, i) => li.classList.toggle("sel", on && i === sel));
  if (on && items[sel]) items[sel].scrollIntoView({ block: "nearest" });
}
document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || $("dialog").open) return;
  if (e.target.closest && e.target.closest("button, a") && e.key === "Enter") return;
  const move = (d) => { document.body.classList.add("kbd"); sel += d; highlight(); e.preventDefault(); };
  if (e.key === "ArrowDown" || e.key === "j") move(1);
  else if (e.key === "ArrowUp" || e.key === "k") move(-1);
  else if (e.key === "Enter" && document.body.classList.contains("kbd")) { const it = rows()[sel]; if (it) it.querySelector("a").click(); }
  else if (e.key === "n" || e.key === "N") { e.preventDefault(); newBook(); }
  else if (e.key === "t" || e.key === "T") cycleTheme();
});
document.addEventListener("pointerdown", () => { document.body.classList.remove("kbd"); highlight(); });

load();
