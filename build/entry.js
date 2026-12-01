// The ProseMirror modules lesswrite uses, bundled into one ES module (www/vendor/prosemirror.js)
export { Schema, Fragment, Slice, DOMParser, DOMSerializer } from "prosemirror-model";
export { EditorState, TextSelection, NodeSelection, Plugin, PluginKey } from "prosemirror-state";
export { EditorView, Decoration, DecorationSet } from "prosemirror-view";
export { keymap } from "prosemirror-keymap";
export { history, undo, redo } from "prosemirror-history";
export { baseKeymap, toggleMark, chainCommands } from "prosemirror-commands";
export { inputRules, InputRule, smartQuotes, ellipsis, emDash, undoInputRule } from "prosemirror-inputrules";
