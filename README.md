# Lexxy

A modern rich text editor for Rails.

[Documentation](https://lexxy.dev/docs/) | <mark>[Try it out!](https://lexxy.dev/sandbox/)</mark>

## Features

- Built on top of [Lexical](https://lexical.dev), the powerful text editor framework from Meta.
- Good HTML semantics. Paragraphs are real `<p>` tags, as they should be.
- Designed with [accessibility](https://lexxy.dev/docs/accessibility.html) in mind.
- Markdown support: shortcuts, auto-formatting on paste.
- Real-time code syntax highlighting.
- Create links by pasting URLs on selected text.
- Configurable prompts. Support for mentions and other interactive prompts with multiple loading and filtering strategies.
- Preview attachments like PDFs and Videos in the editor.
- Works seamlessly with Action Text, generating the same canonical HTML format it expects for attachments.

![Lexxy editor screenshot](home/docs/images/home.screenshot.png)

## Headway block editing

This branch combines the block editor from `rebase/standalone-onto-v0.9.28` and
the slash palette and caret controls from `block-based-editing` on top of
Basecamp's `main`. Use a commit reference when testing the fork. Its version
number still matches the upstream package.

Multiline rich text editors enable block editing and slash commands by default.

- Type `/` to insert or convert a block. Select text first to format that range
  or make it a link. An existing `<lexxy-prompt trigger="/">` takes precedence.
- At a caret, Ctrl+/ or Cmd+/ opens the same slash commands without inserting a
  slash or search text. With text selected, the shortcut opens formatting.
  Press the shortcut again to close the menu.
- Press Escape to select a block, then use the arrow keys to navigate. Use
  Shift with the arrows to extend the selection. Cmd+/ or Ctrl+/ opens block
  actions. Drag the gutter handle to move a block.
- Use `block-handles="false"` to hide the gutter. Use `block-editing="false"`
  to disable block selection and dragging, or `slash-commands="false"` to
  disable the built-in palette. Set these options before connecting the editor.
- Use `immediate-block-shortcuts` to convert three dashes or three backticks
  as soon as the third character is typed. The default preserves upstream
  Markdown behavior, including language names after code fences.
- The slash palette offers H1 through H4. The toolbar keeps the headings
  configured by the host, which default to H2 through H4.

### File actions

To let the host handle previews and editing, configure the editor before it
connects and listen for `lexxy:preview-attachment` and `lexxy:edit-attachment`.
Both events bubble from the editor. Their `detail` includes `fileUrl`,
`fileName`, `contentType` and `caption`. Only text, JSON and CSV files offer Edit.

```js
import { configure } from "@37signals/lexxy"

configure({ global: { attachmentActions: true } })
```

For a built-in dialog, set `global.previewModal` to `true`. This enables
preview without requiring a host handler. Call `event.preventDefault()` in a
preview handler to suppress that dialog. Media uses native browser controls.
Documents use a server-provided preview image when available or a download
link. Custom attachment controls keep their own UI.

The host still supplies any collaboration provider, access control and
persistence. Enabling these editing tools does not open a shared document.

## Contributing

- Bug reports and pull requests are welcome on [GitHub Issues](https://github.com/basecamp/lexxy/issues). Help is especially welcome with [those tagged as "Help Wanted"](https://github.com/basecamp/lexxy/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22help%20wanted%22).
- For questions and general Lexxy discussion, please use the [Discussions section](https://github.com/basecamp/lexxy/discussions)
- To build with a development version of Lexical, use `bin/link-to-local-lexical`.

## License

The gem is available as open source under the terms of the [MIT License](https://opensource.org/licenses/MIT).

---

[![CI](https://github.com/basecamp/lexxy/actions/workflows/ci.yml/badge.svg)](https://github.com/basecamp/lexxy/actions/workflows/ci.yml)
