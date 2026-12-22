# Attachment actions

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
