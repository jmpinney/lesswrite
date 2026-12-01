// lesswrite · Copyright © 2026 wafflemoon softworks · AGPL-3.0-only (see LICENSE)
// Shared by the books page and the editor: storage, paths, theme, names, and the one dialog.
export const $ = (id) => document.getElementById(id);

export const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } },
};

export const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
export const bookUrl = (book) => "/files/" + enc(book) + "/";
export const fileUrl = (book, name) => "/files/" + enc(book + "/" + name);

// ---- theme: dracula by default; "auto" follows the device ----
export const THEMES = ["dracula", "auto", "light", "dark", "sepia"];
export function getTheme() {
  const t = store.get("lesswrite.theme", "dracula");
  return THEMES.includes(t) ? t : "dracula";
}
export function setTheme(t) {
  store.set("lesswrite.theme", t);
  if (t === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  document.querySelectorAll("[data-theme-label]").forEach((el) => { el.textContent = t; });
}
export function cycleTheme() {
  const t = getTheme();
  setTheme(THEMES[(THEMES.indexOf(t) + 1) % THEMES.length]);
}

// ---- names: a book is a folder, a chapter is "NN Title.txt" ----
// Returns an error message, or "" if the name can be used for a file or folder
export function badName(s) {
  if (!s) return "a name is needed";
  if (s.length > 120) return "that name is too long";
  if (/[/\\\u0000-\u001f\u007f]/.test(s)) return "names can't contain / or \\";
  if (s.startsWith(".")) return "names can't start with a dot";
  return "";
}

export const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

// ls style dates: "Nov 13 17:47" within six months, otherwise "Nov 13  2025"
export function lsDate(s) {
  const d = new Date(s);
  if (isNaN(d)) return "";
  const mon = d.toLocaleString("en-US", { month: "short" });
  const day = String(d.getDate()).padStart(2, " ");
  const recent = Math.abs(Date.now() - d) < 182 * 864e5;
  const tail = recent
    ? String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0")
    : " " + d.getFullYear();
  return `${mon} ${day} ${tail}`;
}

export const fmt = (n) => n.toLocaleString("en-US");

// ---- the dialog: a message, an optional text field, and buttons. Resolves to { value, text } ----
// The first button is the default (Enter); Escape resolves to { value: null }.
export function dialog({ message, text = null, buttons = [{ label: "ok", value: "ok" }, { label: "cancel", value: null }] }) {
  const dlg = $("dialog");
  const input = $("dialogInput");
  $("dialogMsg").textContent = message;
  input.hidden = text === null;
  input.value = text ?? "";
  const row = $("dialogButtons");
  row.replaceChildren(...buttons.map((b, i) => {
    const btn = document.createElement("button");
    btn.textContent = b.label;
    btn.value = i;
    if (i === 0) btn.className = "default";
    return btn;
  }));
  return new Promise((resolve) => {
    dlg.returnValue = "";
    dlg.addEventListener("close", () => {
      const b = buttons[Number(dlg.returnValue)];
      resolve({ value: dlg.returnValue === "" || !b ? null : b.value, text: input.value.trim() });
    }, { once: true });
    dlg.showModal();
    if (!input.hidden) { input.focus(); input.select(); }
    else row.firstChild.focus();
  });
}

// The dialog markup, shared by both pages
export function dialogHTML() {
  const d = document.createElement("dialog");
  d.id = "dialog";
  d.innerHTML = `<form method="dialog"><p id="dialogMsg"></p>
    <input id="dialogInput" autocomplete="off" autocapitalize="sentences" spellcheck="false" enterkeyhint="done">
    <p id="dialogButtons" class="buttons"></p></form>`;
  // Enter in the text field picks the first button
  d.querySelector("form").addEventListener("submit", (e) => {
    if (!e.submitter) { e.preventDefault(); d.close("0"); }
  });
  document.body.append(d);
}
