import LexxyExtension from "./lexxy_extension"
import { createElement } from "../helpers/html_helper"
import ToolbarIcons from "../elements/toolbar_icons"

const COLOR_NAMES = [ "Yellow", "Orange", "Red", "Pink", "Purple", "Blue", "Green", "Brown", "Gray" ]

function colorName(cssVar) {
  const match = cssVar.match(/--highlight-(?:bg-)?(\d+)/)
  return match ? COLOR_NAMES[parseInt(match[1]) - 1] || `Color ${match[1]}` : cssVar
}

const CONVERTIBLE_BLOCK_ITEMS = [
  { command: "setFormatParagraph", label: "Text", search: "paragraph normal text plain", icon: ToolbarIcons.paragraph },
  { command: "applyHeadingFormat", payload: "h1", label: "Heading 1", search: "heading 1 title h1 xlarge", icon: ToolbarIcons.h1, shortcut: "#" },
  { command: "applyHeadingFormat", payload: "h2", label: "Heading 2", search: "heading 2 title h2 large", icon: ToolbarIcons.h2, shortcut: "##" },
  { command: "applyHeadingFormat", payload: "h3", label: "Heading 3", search: "heading 3 title h3 medium", icon: ToolbarIcons.h3, shortcut: "###" },
  { command: "applyHeadingFormat", payload: "h4", label: "Heading 4", search: "heading 4 title h4 small", icon: ToolbarIcons.h4, shortcut: "####" },
  { command: "insertUnorderedList", label: "Bullet list", search: "bullet list unordered", icon: ToolbarIcons.ul, shortcut: "-" },
  { command: "insertOrderedList", label: "Numbered list", search: "numbered list ordered", icon: ToolbarIcons.ol, shortcut: "1." },
  { command: "insertQuoteBlock", label: "Quote", search: "quote blockquote", icon: ToolbarIcons.quote, shortcut: "> | \"" },
  { command: "insertCodeBlock", label: "Code block", search: "code block pre", icon: ToolbarIcons.code, shortcut: "```" },
]

const INSERT_ONLY_ITEMS = [
  { command: "insertTable", label: "Table", search: "table grid", icon: ToolbarIcons.table },
  { command: "insertHorizontalDivider", label: "Divider", search: "divider horizontal rule line separator", icon: ToolbarIcons.hr, shortcut: "---" },
]

const SLASH_COMMAND_SECTIONS = [
  {
    section: "Basic blocks",
    items: [
      ...CONVERTIBLE_BLOCK_ITEMS.map(item => ({ ...item, insertBelow: true })),
      ...INSERT_ONLY_ITEMS,
    ]
  },
  {
    section: "Turn into",
    items: CONVERTIBLE_BLOCK_ITEMS.map(({ shortcut, ...item }) => ({ ...item, search: `${item.search} turn into`, filterSuffix: "Turn into" })),
  },
  {
    section: "Inline",
    items: [
      { command: "bold", label: "Bold", search: "bold strong", icon: ToolbarIcons.bold, shortcut: "**text**" },
      { command: "italic", label: "Italic", search: "italic emphasis", icon: ToolbarIcons.italic, shortcut: "_text_" },
      { command: "underline", label: "Underline", search: "underline", icon: ToolbarIcons.underline },
      { command: "strikethrough", label: "Strikethrough", search: "strikethrough strike", icon: ToolbarIcons.strikethrough, shortcut: "~~text~~" },
      { command: "openLinkDialog", label: "Link", search: "link url href", icon: ToolbarIcons.link, keepsSelection: true },
    ]
  },
  {
    section: "Media",
    items: [
      { command: "uploadFile", label: "Upload file", search: "upload file attachment image media", icon: ToolbarIcons.attachment },
    ]
  },
]

export class SlashCommandsExtension extends LexxyExtension {
  #promptElement = null
  #onFocus = () => this.#buildPromptElement()

  get enabled() {
    if (!this.editorElement.supportsRichText || !this.editorElement.supportsMultiLine) return false

    const attribute = this.editorElement.getAttribute("slash-commands")
    if (attribute === null) return this.editorConfig.get("slashCommands") === true
    return attribute !== "false"
  }

  initializeEditor() {
    this.editorElement.addEventListener("focusin", this.#onFocus, { once: true })
  }

  dispose() {
    this.editorElement.removeEventListener("focusin", this.#onFocus)
    this.#promptElement?.remove()
    this.#promptElement = null
  }

  #buildPromptElement() {
    if (this.editorElement.querySelector("lexxy-prompt[trigger='/']")) return

    const prompt = createElement("lexxy-prompt")
    prompt.setAttribute("trigger", "/")
    prompt.setAttribute("dispatch-command", "")
    prompt.setAttribute("supports-space-in-searches", "")

    // Static command sections
    for (const { section, items } of SLASH_COMMAND_SECTIONS) {
      for (const item of items) {
        if (item.command === "openLinkDialog" && !this.editorElement.toolbar?.querySelector("lexxy-link-dropdown")) continue
        if (item.command === "uploadFile" && !this.editorElement.supportsAttachments) continue
        if (item.command === "insertCodeBlock" && !this.editorElement.supportsCodeBlocks) continue
        if (item.command === "insertTable" && !this.editorElement.supportsTables) continue

        prompt.appendChild(this.#buildCommandItem({ ...item, section }))
      }
    }

    // Dynamic color sections from editor config
    const colorConfig = this.editorElement.config.get("highlight.buttons")
    if (colorConfig) {
      this.#appendColorItems(prompt, colorConfig)
    }

    this.editorElement.appendChild(prompt)
    this.#promptElement = prompt
  }

  #buildCommandItem({ command, label, search, icon, section, payload, selectBlock, shortcut, insertBelow, filterSuffix, keepsSelection }) {
    const item = createElement("lexxy-prompt-item")
    item.setAttribute("search", search)
    item.setAttribute("data-slash-command", command)
    if (section) item.setAttribute("data-section", section)
    if (payload) item.setAttribute("data-slash-command-payload", JSON.stringify(payload))
    if (selectBlock) item.setAttribute("data-slash-command-select-block", "")
    if (insertBelow) item.setAttribute("data-insert-below", "")
    if (filterSuffix) item.setAttribute("data-filter-suffix", filterSuffix)
    if (keepsSelection) item.setAttribute("data-slash-command-keeps-selection", "")

    const shortcutHtml = shortcut
      ? `<span class="lexxy-slash-command__shortcut">${shortcut}</span>`
      : ""

    const menuTemplate = document.createElement("template")
    menuTemplate.setAttribute("type", "menu")
    menuTemplate.innerHTML = `<span class="lexxy-slash-command__icon">${icon}</span><span class="lexxy-slash-command__label">${label}</span>${shortcutHtml}`

    item.appendChild(menuTemplate)
    return item
  }

  #buildColorItem({ label, search, section, style, value }) {
    const item = createElement("lexxy-prompt-item")
    item.setAttribute("search", search)
    item.setAttribute("data-slash-command", "toggleHighlight")
    item.setAttribute("data-slash-command-payload", JSON.stringify({ [style]: value }))
    item.setAttribute("data-slash-command-select-block", "")
    item.setAttribute("data-section", section)

    const swatch = createElement("span", { className: "lexxy-slash-command__color-swatch" })
    swatch.style.setProperty(style, value)
    if (style === "color") swatch.textContent = "A"

    const menuTemplate = document.createElement("template")
    menuTemplate.setAttribute("type", "menu")
    menuTemplate.content.append(swatch, createElement("span", { className: "lexxy-slash-command__label", textContent: label }))

    item.appendChild(menuTemplate)
    return item
  }

  #appendColorItems(prompt, colorConfig) {
    if (colorConfig.color?.length) {
      for (const entry of colorConfig.color) {
        const value = entry.value ?? entry
        const name = entry.label ?? colorName(value)
        prompt.appendChild(this.#buildColorItem({
          label: `${name} text`,
          search: `${name} text color`,
          section: "Text color",
          style: "color",
          value,
        }))
      }
    }

    if (colorConfig["background-color"]?.length) {
      for (const entry of colorConfig["background-color"]) {
        const value = entry.value ?? entry
        const name = entry.label ?? colorName(value)
        prompt.appendChild(this.#buildColorItem({
          label: `${name} background`,
          search: `${name} background color`,
          section: "Background color",
          style: "background-color",
          value,
        }))
      }
    }
  }
}
