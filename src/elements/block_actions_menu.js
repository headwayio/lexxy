import { IS_APPLE } from "@lexical/utils"
import { isMenuShortcut } from "../helpers/accessibility_helper"
import ToolbarIcons from "./toolbar_icons"
import { VIEWPORT_PADDING } from "../editor/block_helpers"
import { createElement, generateDomId } from "../helpers/html_helper"
import { getLastUsedColor, saveLastUsedColor } from "../helpers/storage_helper"

const PALETTE_ICON = `<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
  <path d="M8 1C4.136 1 1 4.136 1 8s3.136 7 7 7c.644 0 1.167-.523 1.167-1.167 0-.303-.117-.573-.292-.77a1.15 1.15 0 01-.292-.763c0-.644.523-1.167 1.167-1.167h1.377c2.254 0 4.083-1.829 4.083-4.083C14.21 3.757 11.454 1 8 1zM3.917 8a1.167 1.167 0 110-2.333 1.167 1.167 0 010 2.333zm2.333-3.5a1.167 1.167 0 110-2.333 1.167 1.167 0 010 2.333zm3.5 0a1.167 1.167 0 110-2.333 1.167 1.167 0 010 2.333zm2.333 3.5a1.167 1.167 0 110-2.333 1.167 1.167 0 010 2.333z" fill="currentColor"/>
</svg>`

const COLOR_TRIGGER = `
  <button type="button" role="menuitem" data-submenu="color" aria-haspopup="menu" class="lexxy-block-actions__item">
    <span class="lexxy-block-actions__icon">${PALETTE_ICON}</span>
    <span class="lexxy-block-actions__label">Color</span>
    <span class="lexxy-block-actions__chevron" aria-hidden="true">›</span>
  </button>
`

const TURN_INTO_OPTIONS = [
  { command: "setFormatParagraph", label: "Text", icon: ToolbarIcons.paragraph },
  { command: "setFormatHeadingLarge", label: "Heading 2", icon: ToolbarIcons.h2 },
  { command: "setFormatHeadingMedium", label: "Heading 3", icon: ToolbarIcons.h3 },
  { command: "setFormatHeadingSmall", label: "Heading 4", icon: ToolbarIcons.h4 },
  { command: "insertUnorderedList", label: "Bullet list", wrapLabel: "Wrap in bullet list", unwrapLabel: "Unwrap from bullet list", icon: ToolbarIcons.ul },
  { command: "insertOrderedList", label: "Numbered list", wrapLabel: "Wrap in numbered list", unwrapLabel: "Unwrap from numbered list", icon: ToolbarIcons.ol },
  { command: "insertQuoteBlock", label: "Quote", wrapLabel: "Wrap in quote", unwrapLabel: "Unwrap from quote", icon: ToolbarIcons.quote },
  { command: "insertCodeBlock", label: "Code block", icon: ToolbarIcons.code },
]

const COLOR_NAMES = [ "Yellow", "Orange", "Red", "Pink", "Purple", "Blue", "Green", "Brown", "Gray" ]

// Derives a human-readable label ("Yellow text", "Orange background") from
// a CSS var referencing the default highlight palette. Exported so the
// highlight dropdown can record the same label when saving last-used-color.
export function colorLabel(cssVar, style) {
  const match = cssVar.match(/--highlight-(?:bg-)?(\d+)/)
  const name = match ? COLOR_NAMES[parseInt(match[1]) - 1] || `Color ${match[1]}` : cssVar
  return style === "background-color" ? `${name} background` : `${name} text`
}

export class BlockActionsMenu extends HTMLElement {
  #onClose = null
  #onAction = null
  #focusedIndex = -1
  #openSubmenuName = null
  #clickOutsideHandler = null
  #mouseActivated = false
  #editorElement = null
  #lastMouseX = -1
  #lastMouseY = -1
  #anchorElement = null
  #scrollHandler = null
  #resizeHandler = null

  connectedCallback() {
    this.setAttribute("role", "menu")
    this.setAttribute("tabindex", "-1")
    if (!this.hasAttribute("data-selection-menu")) this.#render()
    this.addEventListener("click", this.#handleClick)
    this.addEventListener("keydown", this.#handleKeydown)
    this.addEventListener("mouseenter", this.#handleMouseenter, true)
    this.addEventListener("mouseleave", this.#handleMouseleave, true)
  }

  disconnectedCallback() {
    this.removeEventListener("click", this.#handleClick)
    this.removeEventListener("keydown", this.#handleKeydown)
    this.removeEventListener("mouseenter", this.#handleMouseenter, true)
    this.removeEventListener("mouseleave", this.#handleMouseleave, true)
    document.removeEventListener("mousemove", this.#handleMousemove)
    this.#removeClickOutsideListener()
    this.#removeScrollResizeListeners()
    this.#editorElement?.classList.remove("lexxy-editor--keyboard-menu")
  }

  showSelection({ anchor, editorElement, commands, onAction, onClose }) {
    this.#editorElement = editorElement
    this.#onAction = onAction
    this.#onClose = onClose
    this.#anchorElement = anchor

    const main = createElement("div", { className: "lexxy-block-actions__panel", dataset: { panel: "main" } })
    this.append(main)
    let colors = main
    const items = Array.from(commands, command => this.#formattingItem(command))
    if (items.length) {
      main.innerHTML = COLOR_TRIGGER
      main.append(...items)
      colors = createElement("div", {
        className: "lexxy-block-actions__panel lexxy-block-actions__flyout", dataset: { panel: "color" }, hidden: true
      })
      this.append(colors)
    }
    this.#buildColorSubmenu(editorElement.config.get("highlight.buttons"), colors)

    // Keep viewport coordinates even inside a transformed drawer or a scrolling dialog.
    this.setAttribute("popover", "manual")
    this.hidden = false
    this.showPopover?.()
    this.#present(anchor.getBoundingClientRect())
    this.focus({ preventScroll: true })
  }

  show({ anchorElement, anchorRect, editorElement, onAction, onClose, blockRestriction = null, canUnwrapFromQuote = false, unwrapListType = null, isPlainParagraph = false }) {
    this.#onAction = onAction
    this.#onClose = onClose
    this.#anchorElement = anchorElement || null
    this.#editorElement = editorElement
    this.#closeAllSubmenus()

    // Build color options from editor config
    const colorConfig = editorElement.config.get("highlight.buttons")
    if (colorConfig) {
      this.#buildColorSubmenu(colorConfig)
    }

    this.#applyBlockRestrictions(blockRestriction, { listType: unwrapListType, inQuote: canUnwrapFromQuote, isPlainParagraph })

    // Contextual top-level actions. Only visible when the focused block
    // actually has a wrapper we can remove — a blockquote wrapping non-text
    // content, or a list item wrapping non-text content. For decorators
    // (images, HR, attachments) these are the only discoverable way to get
    // the content out of its wrapper, since Turn into Text isn't available.
    const removeQuoteBtn = this.querySelector("[data-action='remove-quote']")
    if (removeQuoteBtn) removeQuoteBtn.hidden = !canUnwrapFromQuote

    const removeListBtn = this.querySelector("[data-action='remove-list']")
    if (removeListBtn) {
      removeListBtn.hidden = unwrapListType === null
      const label = removeListBtn.querySelector(".lexxy-block-actions__label")
      if (label) label.textContent = unwrapListType === "number" ? "Remove Numbered" : "Remove Bullet"
    }

    const rect = anchorElement ? anchorElement.getBoundingClientRect() : anchorRect
    this.#present(rect)
  }

  #present(rect) {
    this.#position(rect)
    this.hidden = false
    this.#deactivateMouse()
    this.#focusFirstEnabledItem()
    this.#addClickOutsideListener()
    document.addEventListener("mousemove", this.#handleMousemove)
    this.#addScrollResizeListeners()
  }

  // Two independent axes determine what shows and how it's labeled:
  //
  //   Content-shape restriction (controls turn-into enablement, whether the
  //   block can be wrapped at all, and color):
  //     code:      Text + Headings convert; cannot be wrapped; no color
  //     table:     No turn-into (every conversion wipes cell data); cannot
  //                be wrapped from the single-block menu; color
  //     decorator: No turn-into (no text to convert to), but CAN be wrapped
  //                in a list or quote — and stays wrappable wherever it
  //                already sits, since the command targets its container;
  //                no color
  //     null:      All turn-into enabled; wrapping per the matrix; color
  //
  //   Wrap state (controls wrap-command label + enablement, independent of
  //   content shape):
  //     listType: "bullet" | "number" | null — type of the nearest
  //               enclosing list, if any
  //     inQuote:  true if the focused block has a blockquote ancestor
  //
  // Per-command label rule:
  //     Current wrapper matches target       → disabled, plain label
  //                                             (top-level "Remove X" unwraps)
  //     Different list type (UL in OL etc.)  → enabled, plain label (whole-
  //                                             list swap)
  //     Plain text paragraph                 → enabled, plain label (just
  //                                             a content-type change, no
  //                                             inner block to preserve)
  //     Other block (heading, code, …)       → enabled, "Wrap in X" label
  //                                             (the inner block survives)
  //     Conflicting wrappers (UL + quote)    → disabled, plain label
  //                                             (handler doesn't double-wrap;
  //                                             menu items always show)
  #applyBlockRestrictions(restriction, currentWrap = { listType: null, inQuote: false, isPlainParagraph: false }) {
    const HEADINGS = [ "setFormatHeadingLarge", "setFormatHeadingMedium", "setFormatHeadingSmall" ]

    // Turn-into (non-wrap) commands allowed per content shape. Wrap commands
    // are gated separately by the per-command matrix below — they're not in
    // these sets because content shape doesn't determine whether you can
    // wrap something.
    const turnIntoAllowed = {
      code:      new Set([ "setFormatParagraph", ...HEADINGS ]),
      table:     new Set(),
      decorator: new Set(),
    }

    // Whether the wrap commands (lists, quote) are offered at all, per content
    // shape. This is a separate axis from turnIntoAllowed because the two
    // disagree: a decorator has no text to convert but sits inside a list or
    // quote perfectly well, whereas a code block converts to text fine but
    // cannot host one. A table can do neither — every conversion loses cells.
    const wrapAllowed = {
      code:      false,
      table:     false,
      decorator: true,
    }

    const inQuote = currentWrap.inQuote
    const isPlainParagraph = currentWrap.isPlainParagraph

    // Per-wrap-command decision: one of "wrap", "convert", "swap", or
    // "disabled". Wrap commands always render (no "hide") so the Turn
    // into menu has a stable, predictable layout.
    //   wrap     → "Wrap in X" label, enabled (preserves inner block)
    //   convert  → plain "X" label, enabled (plain text → wrapper)
    //   swap     → plain "X" label, enabled (UL ↔ OL whole-list swap)
    //   disabled → plain "X" label, button greyed out (already in X,
    //              or wrapping it would create an unsupported combo)
    function wrapDecision(command) {
      if (command === "insertUnorderedList") {
        // Already a plain bullet → nothing to do. But a WRAPPED block sitting
        // in a bullet (heading, code, quote, …) can still be turned into a
        // plain bullet, which unwraps it, so it stays enabled.
        if (currentWrap.listType === "bullet") return isPlainParagraph ? "disabled" : "convert"
        if (currentWrap.listType === "number") return "swap"
        if (inQuote) return "disabled"
        return isPlainParagraph ? "convert" : "wrap"
      }
      if (command === "insertOrderedList") {
        if (currentWrap.listType === "number") return isPlainParagraph ? "disabled" : "convert"
        if (currentWrap.listType === "bullet") return "swap"
        if (inQuote) return "disabled"
        return isPlainParagraph ? "convert" : "wrap"
      }
      if (command === "insertQuoteBlock") {
        if (inQuote) return "disabled"
        // LI + quote (Notion-style) is supported by the handler — fall
        // through to wrap/convert branches.
        return isPlainParagraph ? "convert" : "wrap"
      }
      return null
    }

    const rule = restriction ? { allowed: turnIntoAllowed[restriction], color: restriction === "table" } : null

    for (const button of this.querySelectorAll("[data-action=\"turn-into\"]")) {
      const command = button.dataset.blockCommand
      if (command === "insertCodeBlock" && !this.#editorElement.supportsCodeBlocks) {
        button.hidden = true
        continue
      }

      const option = TURN_INTO_OPTIONS.find(o => o.command === command)
      const label = button.querySelector(".lexxy-block-actions__label")
      const decision = wrapDecision(command)
      const isWrapCommand = decision !== null

      if (isWrapCommand) {
        // Wrap commands always render (never hidden) so the Turn into
        // menu's layout stays stable across selections.
        button.hidden = false
        // Three cases, in order: a shape that can't be wrapped at all; a
        // decorator, where the current wrapper is irrelevant because the
        // command acts on the decorator's container rather than on text it
        // doesn't have; and everything else, decided by the wrap matrix.
        let disable
        if (restriction && wrapAllowed[restriction] === false) {
          disable = true
        } else if (restriction === "decorator") {
          disable = false
        } else {
          disable = decision === "disabled"
        }
        button.toggleAttribute("disabled", disable)
        button.setAttribute("aria-disabled", String(disable))
        if (label && option) {
          if (decision === "wrap" && option.wrapLabel) label.textContent = option.wrapLabel
          else label.textContent = option.label
        }
      } else {
        // Turn-into command (Text/Heading/Code). Gated by content shape.
        button.hidden = false
        const disable = rule ? !rule.allowed.has(command) : false
        button.toggleAttribute("disabled", disable)
        button.setAttribute("aria-disabled", String(disable))
        if (label && option) label.textContent = option.label
      }
    }

    for (const button of this.querySelectorAll("[data-submenu=\"color\"]")) {
      const disable = rule ? !rule.color : false
      button.toggleAttribute("disabled", disable)
      button.setAttribute("aria-disabled", String(disable))
    }
  }

  #focusFirstEnabledItem() {
    const items = [ ...this.querySelectorAll("[role=\"menuitem\"]") ]
    const idx = items.findIndex(b => !b.hasAttribute("disabled"))
    this.#focusItem(idx >= 0 ? idx : 0)
  }

  close() {
    this.hidden = true
    this.#anchorElement = null
    this.#closeAllSubmenus()
    this.#removeClickOutsideListener()
    this.#removeScrollResizeListeners()
    document.removeEventListener("mousemove", this.#handleMousemove)
    this.#editorElement?.classList.remove("lexxy-editor--keyboard-menu")
    this.#editorElement = null
    this.#onClose?.()
  }

  #render() {
    this.innerHTML = `
      <div class="lexxy-block-actions__panel" data-panel="main">
        <div class="lexxy-block-actions__section">
          <button type="button" role="menuitem" data-submenu="turn-into" class="lexxy-block-actions__item">
            <span class="lexxy-block-actions__label">Turn into</span>
            <span class="lexxy-block-actions__chevron">›</span>
          </button>
          ${COLOR_TRIGGER}
          <button type="button" role="menuitem" data-action="remove-quote" class="lexxy-block-actions__item" hidden>
            <span class="lexxy-block-actions__label">Remove Quote</span>
          </button>
          <button type="button" role="menuitem" data-action="remove-list" class="lexxy-block-actions__item" hidden>
            <span class="lexxy-block-actions__label">Remove Bullet</span>
          </button>
        </div>
        <div class="lexxy-block-actions__divider"></div>
        <div class="lexxy-block-actions__section">
          <button type="button" role="menuitem" data-action="duplicate" class="lexxy-block-actions__item">
            <span class="lexxy-block-actions__label">Duplicate</span>
            <span class="lexxy-block-actions__shortcut">${IS_APPLE ? "⌘D" : "Ctrl+D"}</span>
          </button>
          <button type="button" role="menuitem" data-action="delete" class="lexxy-block-actions__item">
            <span class="lexxy-block-actions__label">Delete</span>
            <span class="lexxy-block-actions__shortcut">${IS_APPLE ? "⌫" : "Backspace"}</span>
          </button>
        </div>
      </div>
      <div class="lexxy-block-actions__panel lexxy-block-actions__flyout" data-panel="turn-into" hidden>
        ${TURN_INTO_OPTIONS.map(opt => `
          <button type="button" role="menuitem" data-action="turn-into" data-block-command="${opt.command}" class="lexxy-block-actions__item">
            <span class="lexxy-block-actions__icon">${opt.icon}</span>
            <span class="lexxy-block-actions__label">${opt.label}</span>
          </button>
        `).join("")}
      </div>
      <div class="lexxy-block-actions__panel lexxy-block-actions__flyout" data-panel="color" hidden></div>
    `
  }

  #formattingItem(command) {
    const item = createElement("button", {
      type: "button",
      role: "menuitem",
      className: "lexxy-block-actions__item",
      dataset: { action: command.name }
    })
    const icon = command.querySelector("svg")
    if (icon) {
      const wrapper = createElement("span", { className: "lexxy-block-actions__icon" })
      wrapper.append(icon.cloneNode(true))
      item.append(wrapper)
    }
    item.append(createElement("span", { className: "lexxy-block-actions__label", textContent: command.title }))
    return item
  }

  #buildColorSubmenu(colorConfig, panel = this.querySelector("[data-panel='color']")) {
    if (!panel) return

    // Build via DOM API rather than innerHTML string interpolation. `last`
    // comes from localStorage (persisted across page loads) — a prior
    // same-origin XSS or a host app that writes user-controlled values to
    // that key would otherwise persist a payload that fires every time
    // this menu is built. textContent + dataset + style.setProperty escape
    // untrusted values by construction.
    panel.replaceChildren()

    const last = getLastUsedColor()
    if (last) {
      panel.appendChild(this.#colorSectionLabel("Last used"))
      panel.appendChild(this.#colorButton({
        style: last.style,
        value: last.value,
        label: last.label,
        shortcut: IS_APPLE ? "⌘⇧H" : "Ctrl+Shift+H"
      }))
      panel.appendChild(createElement("div", { className: "lexxy-block-actions__divider" }))
    }

    if (colorConfig.color?.length) {
      panel.appendChild(this.#colorSectionLabel("Text color"))
      for (const entry of colorConfig.color) {
        const c = entry.value ?? entry
        panel.appendChild(this.#colorButton({ style: "color", value: c, label: colorLabel(c, "color") }))
      }
    }

    if (colorConfig["background-color"]?.length) {
      panel.appendChild(this.#colorSectionLabel("Background color"))
      for (const entry of colorConfig["background-color"]) {
        const c = entry.value ?? entry
        panel.appendChild(this.#colorButton({ style: "background-color", value: c, label: colorLabel(c, "background-color") }))
      }
    }

    panel.appendChild(createElement("div", { className: "lexxy-block-actions__divider" }))

    const removeBtn = createElement("button", {
      type: "button",
      role: "menuitem",
      className: "lexxy-block-actions__item"
    })
    removeBtn.dataset.action = "remove-color"
    const removeLabel = createElement("span", { className: "lexxy-block-actions__label", textContent: "Remove color" })
    removeBtn.appendChild(removeLabel)
    panel.appendChild(removeBtn)
  }

  #colorSectionLabel(text) {
    return createElement("div", { className: "lexxy-block-actions__color-label", textContent: text })
  }

  #colorButton({ style, value, label, shortcut }) {
    const button = createElement("button", {
      type: "button",
      role: "menuitem",
      className: "lexxy-block-actions__item"
    })
    button.dataset.action = "color"
    button.dataset.style = style
    button.dataset.value = value

    const swatch = createElement("span", { className: "lexxy-block-actions__color-swatch" })
    swatch.style.setProperty(style, value)
    swatch.setAttribute("aria-hidden", "true")
    if (style === "color") swatch.textContent = "A"
    button.appendChild(swatch)

    button.appendChild(createElement("span", { className: "lexxy-block-actions__label", textContent: label }))

    if (shortcut) {
      button.appendChild(createElement("span", { className: "lexxy-block-actions__shortcut", textContent: shortcut }))
    }
    return button
  }

  #position(anchorRect) {
    const mainPanel = this.querySelector("[data-panel=\"main\"]")

    // Measure dimensions — if menu is already visible we can read directly,
    // otherwise show off-screen momentarily to measure.
    let menuWidth, menuHeight
    if (!this.hidden && mainPanel) {
      menuWidth = mainPanel.offsetWidth
      menuHeight = mainPanel.offsetHeight
    } else if (mainPanel) {
      const prevLeft = this.style.left
      const prevTop = this.style.top
      this.style.left = "-9999px"
      this.style.top = "-9999px"
      this.hidden = false
      menuWidth = mainPanel.offsetWidth
      menuHeight = mainPanel.offsetHeight
      this.hidden = true
      this.style.left = prevLeft
      this.style.top = prevTop
    } else {
      menuWidth = 200
      menuHeight = 180
    }

    let left = anchorRect.left
    let top = anchorRect.bottom + 4

    // Clamp right edge
    if (left + menuWidth > window.innerWidth - VIEWPORT_PADDING) {
      left = window.innerWidth - menuWidth - VIEWPORT_PADDING
    }
    // Flip above anchor if not enough room below
    if (top + menuHeight > window.innerHeight - VIEWPORT_PADDING) {
      top = anchorRect.top - menuHeight - 4
    }
    // A tall palette may fit the viewport but neither side vertically.
    // Keep the selection visible by placing the panel beside it if possible.
    if (top < VIEWPORT_PADDING && this.hasAttribute("data-selection-menu")) {
      if (anchorRect.right + 4 + menuWidth <= window.innerWidth - VIEWPORT_PADDING) {
        left = anchorRect.right + 4
      } else if (anchorRect.left - 4 - menuWidth >= VIEWPORT_PADDING) {
        left = anchorRect.left - 4 - menuWidth
      }
      top = Math.min(anchorRect.top, window.innerHeight - menuHeight - VIEWPORT_PADDING)
    }
    if (left < VIEWPORT_PADDING) left = VIEWPORT_PADDING
    if (top < VIEWPORT_PADDING) top = VIEWPORT_PADDING

    this.style.left = `${left}px`
    this.style.top = `${top}px`
  }

  // -- Scroll & resize tracking -----------------------------------------------

  #addScrollResizeListeners() {
    this.#scrollHandler = () => this.#repositionFromAnchor()
    this.#resizeHandler = () => this.#repositionFromAnchor()

    // Listen on the capture phase so we catch scrolls on any ancestor
    window.addEventListener("scroll", this.#scrollHandler, true)
    window.addEventListener("resize", this.#resizeHandler)
  }

  #removeScrollResizeListeners() {
    if (this.#scrollHandler) {
      window.removeEventListener("scroll", this.#scrollHandler, true)
      this.#scrollHandler = null
    }
    if (this.#resizeHandler) {
      window.removeEventListener("resize", this.#resizeHandler)
      this.#resizeHandler = null
    }
  }

  #repositionFromAnchor() {
    if (!this.#anchorElement || this.hidden) return

    const rect = this.#anchorElement.getBoundingClientRect()

    // If the anchor has scrolled entirely out of view, close the menu
    if (rect.bottom < 0 || rect.top > window.innerHeight ||
        rect.right < 0 || rect.left > window.innerWidth) {
      this.close()
      return
    }

    this.#position(rect)
    // Reposition any open submenu too
    if (this.#openSubmenuName) {
      this.#positionSubmenu(this.#openSubmenuName)
    }
  }

  // -- Focus management -------------------------------------------------------

  get #activePanel() {
    if (this.#openSubmenuName) {
      return this.querySelector(`[data-panel="${this.#openSubmenuName}"]`)
    }
    return this.querySelector("[data-panel=\"main\"]")
  }

  get #menuItems() {
    const panel = this.#activePanel
    // Exclude hidden items (e.g. contextual "Remove Quote") from keyboard
    // navigation so ArrowDown lands on a visible item.
    return panel ? [ ...panel.querySelectorAll("button[role='menuitem']") ].filter(b => !b.hidden) : []
  }

  #focusItem(index, { openSubmenu = false } = {}) {
    // Clear all focused states across all panels
    for (const item of this.querySelectorAll(".lexxy-block-actions__item--focused")) {
      item.classList.remove("lexxy-block-actions__item--focused")
    }

    const items = this.#menuItems
    if (items.length === 0) return

    this.#focusedIndex = Math.max(0, Math.min(index, items.length - 1))
    const focused = items[this.#focusedIndex]
    focused.id ||= generateDomId("lexxy-action")
    this.setAttribute("aria-activedescendant", focused.id)
    focused.classList.add("lexxy-block-actions__item--focused")
    focused.scrollIntoView({ block: "nearest" })

    // Auto-open/close submenus when navigating the main panel with keyboard
    if (openSubmenu && !this.#openSubmenuName && focused?.dataset.submenu) {
      this.#openSubmenu(focused.dataset.submenu)
    } else if (openSubmenu && !this.#openSubmenuName && !focused?.dataset.submenu) {
      this.#closeAllSubmenus()
    }
  }

  // -- Click outside ----------------------------------------------------------

  #addClickOutsideListener() {
    this.#clickOutsideHandler = (event) => {
      if (!this.contains(event.target)) this.close()
    }
    // Use setTimeout so the current click that opened the menu doesn't
    // immediately trigger the outside handler.
    setTimeout(() => {
      document.addEventListener("pointerdown", this.#clickOutsideHandler, true)
    }, 0)
  }

  #removeClickOutsideListener() {
    if (this.#clickOutsideHandler) {
      document.removeEventListener("pointerdown", this.#clickOutsideHandler, true)
      this.#clickOutsideHandler = null
    }
  }

  // -- Submenu management -----------------------------------------------------

  #openSubmenu(name, { focusSubmenu = true } = {}) {
    this.#closeAllSubmenus()

    const panel = this.querySelector(`[data-panel="${name}"]`)
    if (!panel) return

    panel.hidden = false
    this.#positionSubmenu(name)

    const trigger = this.querySelector(`[data-submenu="${name}"]`)
    trigger?.setAttribute("aria-expanded", "true")
    trigger?.classList.add("lexxy-block-actions__item--active")

    if (focusSubmenu) {
      // Enter the submenu — keyboard focus moves into the flyout
      this.#openSubmenuName = name
      this.#focusItem(0)
    }
    // When focusSubmenu is false, the submenu is visible but
    // keyboard focus stays on the main panel trigger item
  }

  #positionSubmenu(name) {
    const panel = this.querySelector(`[data-panel="${name}"]`)
    if (!panel) return

    const trigger = this.querySelector(`[data-submenu="${name}"]`)
    if (!trigger) return

    const triggerRect = trigger.getBoundingClientRect()
    const mainPanel = this.querySelector("[data-panel=\"main\"]")
    const mainRect = mainPanel.getBoundingClientRect()
    panel.style.left = ""
    const fitsRight = mainRect.right + panel.offsetWidth <= window.innerWidth - VIEWPORT_PADDING
    if (!fitsRight) {
      const left = Math.max(VIEWPORT_PADDING - mainRect.left, 4 - panel.offsetWidth)
      panel.style.left = `${left}px`
    }

    const flyoutHeight = panel.offsetHeight

    // Default: align top of flyout with the trigger row
    let topOffset = triggerRect.top - mainRect.top
    const flyoutTop = mainRect.top + topOffset

    // Clamp: if it would overflow below the viewport, shift it up
    if (flyoutTop + flyoutHeight > window.innerHeight - VIEWPORT_PADDING) {
      topOffset = (window.innerHeight - VIEWPORT_PADDING - flyoutHeight) - mainRect.top
    }
    // Clamp: don't let it go above the viewport
    if (mainRect.top + topOffset < VIEWPORT_PADDING) {
      topOffset = VIEWPORT_PADDING - mainRect.top
    }

    panel.style.top = `${topOffset}px`
  }

  #closeAllSubmenus() {
    for (const panel of this.querySelectorAll(".lexxy-block-actions__flyout")) {
      panel.hidden = true
    }
    for (const item of this.querySelectorAll(".lexxy-block-actions__item--active")) {
      item.setAttribute("aria-expanded", "false")
      item.classList.remove("lexxy-block-actions__item--active")
    }
    this.#openSubmenuName = null
  }

  // -- Mouse hover for submenus -----------------------------------------------

  // Ignore mouse events until the user actually moves inside the menu.
  // When the menu opens via Cmd+/, the cursor may already be over an item,
  // firing mouseenter immediately and stealing focus from the keyboard.
  #handleMousemove = (event) => {
    if (this.#mouseActivated) return

    // Only activate once the cursor has actually moved AND is over the menu.
    if (this.#lastMouseX === -1) {
      this.#lastMouseX = event.clientX
      this.#lastMouseY = event.clientY
      return
    }

    if (event.clientX !== this.#lastMouseX || event.clientY !== this.#lastMouseY) {
      // Mouse actually moved — restore cursor everywhere
      this.#editorElement?.classList.remove("lexxy-editor--keyboard-menu")

      // Only activate menu mouse mode if cursor is within menu bounds
      const rect = this.getBoundingClientRect()
      if (event.clientX >= rect.left && event.clientX <= rect.right &&
          event.clientY >= rect.top && event.clientY <= rect.bottom) {
        this.#mouseActivated = true
        this.classList.add("lexxy-block-actions--mouse-active")
      }
      this.#lastMouseX = event.clientX
      this.#lastMouseY = event.clientY
    }
  }

  #handleMouseenter = (event) => {
    if (!this.#mouseActivated) return

    const button = event.target.closest("button[role='menuitem']")
    if (!button) return

    // Clear ALL focused states first, then highlight only the hovered item.
    // This ensures only one item across all panels is highlighted at a time.
    for (const item of this.querySelectorAll(".lexxy-block-actions__item--focused")) {
      item.classList.remove("lexxy-block-actions__item--focused")
    }
    button.classList.add("lexxy-block-actions__item--focused")

    // Keep the submenu trigger visually active (different from focused)
    // when hovering inside its submenu — handled by --active class

    const mainPanel = this.querySelector("[data-panel=\"main\"]")
    if (!mainPanel?.contains(button)) return

    if (button.dataset.submenu) {
      // Hovering over a submenu trigger — reveal the flyout but keep
      // keyboard focus on the trigger. Mouse enter on submenu items
      // will update the highlight as the user moves into the flyout.
      const submenuName = button.dataset.submenu
      if (this.#openSubmenuName !== submenuName) {
        this.#openSubmenu(submenuName, { focusSubmenu: false })
      }
    } else {
      // Hovering over a non-submenu item — close any open submenu
      this.#closeAllSubmenus()
    }
  }

  #handleMouseleave = (_event) => {
    // No-op: submenus stay visible until a different item is hovered or the menu closes.
    // This prevents flicker when moving between the trigger and the flyout panel.
  }

  // -- Event handlers ---------------------------------------------------------

  #handleClick = (event) => {
    const button = event.target.closest("button")
    if (!button) return
    if (button.hasAttribute("disabled")) return

    const submenuName = button.dataset.submenu
    if (submenuName) {
      this.#openSubmenu(submenuName)
      return
    }

    if (button.dataset.action === "color") {
      const { style, value } = button.dataset
      saveLastUsedColor({ style, value, label: colorLabel(value, style) })
      this.#onAction?.({ type: "color", style, value })
      this.close()
      return
    }

    if (button.dataset.action === "remove-color") {
      this.#onAction?.({ type: "remove-color" })
      this.close()
      return
    }

    if (button.dataset.action === "turn-into") {
      this.#onAction?.({ type: "turn-into", command: button.dataset.blockCommand })
      this.close()
      return
    }

    const action = button.dataset.action
    if (action) {
      this.#onAction?.({ type: action })
      this.close()
    }
  }

  #deactivateMouse() {
    this.#mouseActivated = false
    this.#lastMouseX = -1
    this.#lastMouseY = -1
    this.classList.remove("lexxy-block-actions--mouse-active")
    this.#editorElement?.classList.add("lexxy-editor--keyboard-menu")

    // Hiding a focused popover would drop keyboard focus.
    if (this.hasAttribute("popover")) return

    // Force browser to clear :hover state by triggering a reflow.
    // Changing pointer-events alone doesn't make the browser re-evaluate
    // :hover on elements the cursor is already over.
    this.style.display = "none"
    this.offsetHeight // force reflow
    this.style.display = ""
  }

  #handleKeydown = (event) => {
    if (isMenuShortcut(event)) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) this.close()
      return
    }

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault()
        event.stopPropagation()
        this.#deactivateMouse()
        this.#focusItem(this.#focusedIndex + 1)
        break
      case "ArrowUp":
        event.preventDefault()
        event.stopPropagation()
        this.#deactivateMouse()
        this.#focusItem(this.#focusedIndex - 1)
        break
      case "ArrowRight": {
        event.preventDefault()
        event.stopPropagation()
        this.#deactivateMouse()
        if (!this.#openSubmenuName) {
          const items = this.#menuItems
          const focused = items[this.#focusedIndex]
          if (focused?.dataset.submenu) {
            this.#openSubmenu(focused.dataset.submenu)
          }
        }
        break
      }
      case "ArrowLeft":
        event.preventDefault()
        event.stopPropagation()
        this.#deactivateMouse()
        if (this.#openSubmenuName) {
          const submenuName = this.#openSubmenuName
          this.#closeAllSubmenus()
          const mainItems = this.#menuItems
          const triggerIndex = mainItems.findIndex(item => item.dataset.submenu === submenuName)
          this.#focusItem(triggerIndex >= 0 ? triggerIndex : 0)
        }
        break
      case "Home":
      case "End":
        event.preventDefault()
        event.stopPropagation()
        this.#deactivateMouse()
        this.#focusItem(event.key === "Home" ? 0 : this.#menuItems.length - 1)
        break
      case "Tab":
        this.close()
        break
      case " ":
      case "Enter": {
        event.preventDefault()
        event.stopPropagation()
        const items = this.#menuItems
        items[this.#focusedIndex]?.click()
        break
      }
      case "Escape":
        event.preventDefault()
        event.stopPropagation()
        if (this.#openSubmenuName) {
          const submenuName = this.#openSubmenuName
          this.#closeAllSubmenus()
          const mainItems = this.#menuItems
          const triggerIndex = mainItems.findIndex(item => item.dataset.submenu === submenuName)
          this.#focusItem(triggerIndex >= 0 ? triggerIndex : 0)
        } else {
          this.close()
        }
        break
    }
  }

}

export default BlockActionsMenu
