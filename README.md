# lesswrite

A tiny self-hosted editor for writing books in plain text. A book is a folder, each chapter is a `.txt` file, and the editor changes those files directly. Write in the browser on your phone or computer. Your book stays a folder of ordinary text files that any other editor, `grep` or `git` can read.

lesswrite is a few static files served by nginx. It has no database, no app server and no login of its own. Its look comes from its sister project, [lessbook](https://github.com/jmpinney/lessbook).

## Features

- **Plain text, styled while you write**: `*italic*` and `**bold**` show as real italics and bold, and the markers stay in the file. Scene breaks (`* * *` on a line of their own) show as a centred break, and `[[notes to yourself]]` are highlighted.
- **Files are never rewritten behind your back**: opening and saving a chapter keeps every line you didn't edit byte for byte, including the original markers, spacing and line endings.
- **Autosave** every 10 seconds, plus when you switch chapters, leave the page or press `Ctrl`/`⌘`+`S`.
- **Safe across devices**: before saving, lesswrite checks that the file hasn't changed elsewhere. If it has, it asks which version to keep and puts the other in the book's trash.
- **Offline-tolerant**: unsaved changes are also kept in the browser and offered back the next time you open the chapter.
- **Chapters**: create (**new chapter** in the bottom bar, or `Ctrl`/`⌘`+`Shift`+`Enter`), rename, reorder and trash them. Word counts per chapter and for the whole book, plus note counts.
- **Find and replace** in the chapter or across the whole book.
- **Smart punctuation**: typing `"` gives “ ”, `--` gives —, `...` gives …. It can be turned off.
- **Fonts and themes**: serif, sans, mono or VT323; indented book-style paragraphs or spaced ones; Dracula (default), auto, light, dark and sepia.
- **Nothing is deleted**: trashed chapters go to `<book>/.trash/`.
- **Self-contained**: nothing loads from a CDN.

## The Text Format

lesswrite understands only a few conventions. Everything else is plain text, kept exactly as written.

| In the file | In the editor |
|---|---|
| One line | One paragraph. Blank lines are kept as empty paragraphs. |
| `*italic*` or `_italic_` | *italic*. The marker you used is kept; `_` inside a word (`snake_case`) stays literal. |
| `**bold**` or `__bold__` | **bold** |
| `***both***` | ***bold italic*** |
| `[[note]]` | A highlighted note to yourself. Notes don't count as words. |
| `* * *`, `***`, `#` or `⁂` alone on a line | A scene break |

Typing the markers formats as you go (type `*word*` and it turns italic), as do `Ctrl`/`⌘`+`I` and `Ctrl`/`⌘`+`B`. Pressing Enter after `* * *` makes a scene break. Pasted plain text is read the same way, and copied text keeps its markers.

**Limits of plain text:** there is no escaping, so a stray `*` or `_` next to formatting can occasionally be read differently. Lines you don't touch are always saved exactly as they were.

## Files

```
lesswrite/
├── LICENSE                 AGPL-3.0
├── docker-compose.yml
├── nginx.conf              nginx site config: listings and WebDAV saves, with the rules below
├── package.json            `npm test` runs the format tests
├── tests/format.test.js    round-trip tests for the text format
├── build/                  builds www/vendor/prosemirror.js (npm run build)
└── www/
    ├── index.html          books page
    ├── edit.html           editor
    ├── style.css           styles and themes
    ├── js/
    │   ├── format.js       plain text <-> editor document
    │   ├── editor.js       the editor: saving, chapters, find
    │   ├── books.js        the books page
    │   └── ui.js           shared helpers
    └── vendor/
        ├── prosemirror.js  ProseMirror, bundled (see build/package.json for versions)
        ├── prosemirror-LICENSE.txt
        └── fonts/
            ├── vt323-latin.woff2
            └── VT323-OFL.txt
```

## Quick Start

1. Get the files:

   ```sh
   git clone https://github.com/jmpinney/lesswrite.git
   cd lesswrite
   ```

2. Create the writing folder **before** starting the container, as the user who will own the books. If Docker creates it, it belongs to root and saving fails.

   ```sh
   mkdir writing
   ```

3. Set `user:` in `docker-compose.yml` to your `id -u`:`id -g`, so saved chapters belong to you. Then start it:

   ```sh
   docker compose up -d
   ```

4. Open `http://localhost:8080`. The compose file publishes the port on `127.0.0.1` only; put a reverse proxy with authentication in front for anything else.

## Authentication

lesswrite doesn't handle logins, and **anyone who can reach it can edit your books**. Put it behind something that does, for example an auth proxy such as [Authelia](https://www.authelia.com/), [Authentik](https://goauthentik.io/) or [tinyauth](https://tinyauth.app/), HTTP basic auth on your reverse proxy, or a VPN such as WireGuard or Tailscale. It must protect every path, including `/files/`.

## What the Server Allows

The browser saves with WebDAV requests that nginx handles itself (see `nginx.conf`):

| Request | Allowed on | Used for |
|---|---|---|
| `GET` | books, chapters, a book's trash | reading, JSON folder listings |
| `PUT` | `<book>/<chapter>.txt` only, up to 20 MB | saving, new chapters |
| `MKCOL` | `<book>/` and `<book>/.trash/` | new books |
| `MOVE` | a chapter or a book folder; never overwrites | rename, reorder, trash |
| anything else, including `DELETE` | nothing | |

Names may not start with a dot, and nothing outside a book folder can be written. Saves are written to `writing/.lesswrite-tmp` and then renamed into place, so a chapter is never left half-written.

## Using It

| Key | Action |
|---|---|
| `Ctrl`/`⌘`+`S` | Save now |
| `Ctrl`/`⌘`+`Shift`+`Enter` | New chapter (also **new chapter** in the bottom bar) |
| `Ctrl`/`⌘`+`J` | Show or hide the chapter list |
| `Ctrl`/`⌘`+`F` | Find and replace (`Enter` next, `Shift`+`Enter` previous) |
| `Ctrl`/`⌘`+`I`, `Ctrl`/`⌘`+`B` | Italic, bold |
| `Esc` | Close a panel |
| **aa** button | Font, size, paragraph style, smart punctuation, theme |

On the books page: `↑` `↓` or `j` `k` to move, `Enter` to open, `n` for a new book, `t` for the theme.

**Chapter order** is the number at the start of each file name (`01 Opening.txt`, `02 The Storm.txt`). Moving a chapter up or down swaps two numbers. Files without a number sort after the numbered ones and can't be moved until you rename them with one.

## Backups

Keep the `writing` folder backed up. Because it's just text, `git` works well. For example, a cron job or systemd timer that runs:

```sh
cd writing && git add -A && git diff --cached --quiet || git commit -qm "snapshot $(date '+%F %R')"
```

Folders starting with `.` (like `.git`) don't appear in lesswrite and can't be reached through it.

## Development

```sh
npm test                    # format round-trip tests (Node 18+)
cd build && npm install && npm run build   # rebuild www/vendor/prosemirror.js
```

## License

Copyright © 2026 wafflemoon softworks

lesswrite is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version where others can use it over a network, you must offer them its source code. The bundled third-party files below keep their own licences.

## Third-Party Software

- [ProseMirror](https://prosemirror.net/) by Marijn Haverbeke and others, MIT licence (`www/vendor/prosemirror-LICENSE.txt`).
- [VT323](https://fonts.google.com/specimen/VT323) by Peter Hull, SIL Open Font License 1.1 (`www/vendor/fonts/VT323-OFL.txt`).
