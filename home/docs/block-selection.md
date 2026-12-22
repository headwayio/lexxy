# Block selection

Use `block-editing` on a multiline rich text editor or `configure({ default: { blockEditing: true } })` for all eligible editors. Set `block-editing="false"` to opt out. Escape selects the current block. Arrow keys move the selection. Shift+Arrow extends it. Enter resumes editing. Use `editor.hasBlockSelection` to check whether blocks are selected.
