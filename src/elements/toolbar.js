import {
  $getSelection,
  $isNodeSelection,
  $isRangeSelection,
  CAN_REDO_COMMAND,
  CAN_UNDO_COMMAND,
  COMMAND_PRIORITY_LOW,
  SKIP_DOM_SELECTION_TAG
} from "lexical"
import { getNonce } from "../helpers/csp_helper"
import { ListenerBin, registerEventListener } from "../helpers/listener_helper"
import { focusWithoutNeedlessScroll, handleRollingTabIndex, isKeyboardActivation, tabStopsIn } from "../helpers/accessibility_helper"
import ToolbarIcons from "./toolbar_icons"
import { generateDomId, isActiveAndVisible } from "../helpers/html_helper"

export class LexicalToolbarElement extends HTMLElement {
  static observedAttributes = [ "connected" ]
  #listeners = new ListenerBin()
  #refreshToolbarAF = null
  #selectionMenu = null

  constructor() {
    super()
    this.internals = this.attachInternals()
    this.internals.role = "toolbar"

    this.#createEditorPromise()
  }

  connectedCallback() {
    this.requestOverflowRefresh()
    this.setAttribute("role", "toolbar")
    this.#installResizeObserver()
  }

  disconnectedCallback() {
    this.dispose()
  }

  dispose() {
    this.#selectionMenu?.remove()
    this.#selectionMenu = null
    this.#listeners.dispose()

    cancelAnimationFrame(this.#refreshToolbarAF)

    this.editorElement = null
    this.editor = null
    this.selection = null
    this.#refreshToolbarAF = null

    this.#createEditorPromise()
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (name === "connected" && this.isConnected && oldValue != null && oldValue !== newValue) {
      requestAnimationFrame(() => this.#reconnect())
    }
  }

  configure(config) {
    if (typeof config === "object" && config !== null) {
      for (const [ button, value ] of Object.entries(config)) {
        this.setAttribute(`data-${button}`, value)
      }
    }
  }

  setEditor(editorElement) {
    this.editorElement = editorElement
    this.editor = editorElement.editor
    this.selection = editorElement.selection
    this.#bindButtons()
    this.#bindHotkeys()
    this.#resetTabIndexValues()
    this.#monitorSelectionChanges()
    this.#monitorHistoryChanges()
    this.requestOverflowRefresh()
    this.#bindFocusListeners()

    this.resolveEditorPromise(editorElement)

    this.toggleAttribute("connected", true)
  }

  async getEditorElement() {
    return this.editorElement || await this.editorPromise
  }

  requestOverflowRefresh() {
    if (this.#refreshToolbarAF != null) return

    this.#refreshToolbarAF = requestAnimationFrame(() => {
      this.#refreshToolbarAF = null
      this.#refreshOverflow()
    })
  }

  closeDropdowns({ except } = {}) {
    this.#dropdowns.forEach((dropdown) => {
      if (dropdown !== except) {
        dropdown.close({ focusEditor: false })
      }
    })
  }

  #reconnect() {
    this.disconnectedCallback()
    this.connectedCallback()
  }

  async #createEditorPromise() {
    this.editorPromise = new Promise((resolve) => {
      this.resolveEditorPromise = resolve
    })

    this.editorElement = await this.editorPromise
  }

  #installResizeObserver() {
    const resizeObserver = new ResizeObserver(() => this.requestOverflowRefresh())
    resizeObserver.observe(this)
    this.#listeners.track(() => resizeObserver.disconnect())
  }

  #bindButtons() {
    this.#listeners.track(registerEventListener(this, "click", this.#handleButtonClicked))
  }

  #handleButtonClicked = (event) => {
    if (event.target.closest("button[name='format-color']")) {
      this.querySelector("lexxy-highlight-dropdown").trigger.click()
      return
    }

    this.#handleTargetClicked(event, "[data-command]", this.#dispatchButtonCommand.bind(this))
  }

  #handleTargetClicked(event, selector, callback) {
    const button = event.target.closest(selector)
    if (button) {
      callback(event, button)
    }
  }

  #dispatchButtonCommand(event, button) {
    if (button.ariaDisabled === "true") return

    const { command, payload } = button.dataset
    const shouldKeepToolbarFocus = isKeyboardActivation(event) && button === document.activeElement && !this.#belongsToDropdown(button)

    this.editor.update(() => {
      this.editor.dispatchCommand(command, payload)
    }, { tag: shouldKeepToolbarFocus ? SKIP_DOM_SELECTION_TAG : undefined })

    if (this.#belongsToDropdown(button)) this.closeDropdowns()
    if (!shouldKeepToolbarFocus && !this.editorElement.hasBlockSelection) this.editor.focus()
  }

  #belongsToDropdown(button) {
    return button.closest("[data-dropdown-panel]") != null
  }

  #bindHotkeys() {
    this.#listeners.track(registerEventListener(this.editorElement, "keydown", this.#handleHotkey))
  }

  #handleHotkey = (event) => {
    if (event.defaultPrevented || event.isComposing) return
    if (event.ctrlKey && event.getModifierState("AltGraph")) return
    if (event.target !== this.editorElement.editorContentElement) return

    const combination = this.#keyCombinationFor(event)
    for (const button of this.querySelectorAll("[data-hotkey]")) {
      const hotkeys = button.dataset.hotkey.toLowerCase().split(/\s+/)
      if (!hotkeys.includes(combination)) continue
      if ((button.name === "format" || button.name === "highlight") && !this.editorElement.supportsBlockEditing) continue
      if (button.ariaDisabled === "true" || !isActiveAndVisible(button)) continue
      if (button.hasAttribute("data-requires-selection") && !this.#hasSelectedText()) continue

      event.preventDefault()
      event.stopPropagation()
      if (button.name === "format" || button.name === "highlight") {
        this.#openSelectionMenu(button)
      } else {
        button.click()
      }
      return
    }
  }

  #openSelectionMenu(button) {
    const editorElement = this.editorElement
    const root = this.editor.getRootElement()
    const selection = window.getSelection()
    let anchor = root.querySelector(".lexxy-editor__block--focused")
    if (!anchor && selection.rangeCount && root.contains(selection.anchorNode)) {
      anchor = selection.getRangeAt(0).cloneRange()
    }

    const commands = new Map()
    if (button.name === "format") {
      for (const command of this.#formattingButtons) {
        if (!command.disabled && command.ariaDisabled !== "true") commands.set(command.name, command)
      }
    }

    const menu = document.createElement("lexxy-block-actions")
    menu.hidden = true
    menu.setAttribute("data-selection-menu", "")
    menu.setAttribute("aria-label", button.title)
    editorElement.appendChild(menu)
    this.#selectionMenu = menu
    menu.showSelection({
      anchor: anchor || root,
      editorElement,
      commands: commands.values(),
      onAction: (action) => {
        if (action.type === "color") {
          this.editor.dispatchCommand("toggleHighlight", { [action.style]: action.value })
        } else if (action.type === "remove-color") {
          this.editor.dispatchCommand("removeHighlight")
        } else {
          commands.get(action.type)?.click()
        }
      },
      onClose: () => {
        this.#selectionMenu = null
        menu.remove()
        if (editorElement.hasBlockSelection) {
          root.focus({ preventScroll: true })
        } else {
          this.editor.focus()
        }
      }
    })
  }

  get #formattingButtons() {
    // Keep a stable order even when the toolbar moves buttons into overflow.
    const inline = [ "bold", "italic", "strikethrough", "underline" ]
    const buttons = inline.map(name => this.querySelector(`button[name="${name}"]`))
    const formats = this.querySelectorAll("button[name=paragraph], .lexxy-heading-button, button[name=clear-formatting]")
    return [ ...buttons.filter(Boolean), ...formats ]
  }

  #hasSelectedText() {
    if (this.editorElement.hasBlockSelection) return false

    return this.editor.getEditorState().read(() => {
      const selection = $getSelection()
      return $isRangeSelection(selection) && !selection.isCollapsed() && selection.getTextContent().length > 0
    })
  }

  #keyCombinationFor(event) {
    // Option can change the character reported by event.key on macOS.
    let pressedKey = event.key.toLowerCase()
    if (event.altKey && event.code === "KeyH") pressedKey = "h"

    const modifiers = [
      event.ctrlKey ? "ctrl" : null,
      event.metaKey ? "cmd" : null,
      event.altKey ? "alt" : null,
      event.shiftKey ? "shift" : null,
    ].filter(Boolean)

    return [ ...modifiers, pressedKey ].join("+")
  }

  #bindFocusListeners() {
    this.#listeners.track(
      registerEventListener(this.editorElement, "lexxy:focus", this.#handleEditorFocus),
      registerEventListener(this.editorElement, "lexxy:blur", this.#handleEditorBlur),
      registerEventListener(this, "keydown", this.#handleKeydown),
      registerEventListener(this.editorElement, "keydown", this.#handleEditorShiftTab)
    )
  }

  #handleEditorFocus = () => {
    const firstVisibleButton = this.#toolbarButtons.find(isActiveAndVisible)
    if (firstVisibleButton) firstVisibleButton.tabIndex = 0
  }

  #handleEditorBlur = () => {
    this.#resetTabIndexValues()
  }

  #handleKeydown = (event) => {
    handleRollingTabIndex(this.#toolbarButtons, event)
  }

  // Shift+Tab from the text moves focus to the toolbar, and the browser scrolls the page
  // to show the button even when it is on screen (see focusWithoutNeedlessScroll). When
  // the browser would land on this toolbar's button, focus it here instead. A Shift+Tab
  // the editor uses, such as outdenting a list item, is already prevented, and one from a
  // control inside the text, such as a link in an attachment, keeps its own order.
  #handleEditorShiftTab = (event) => {
    if (event.key !== "Tab" || !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return

    const content = this.editorElement.editorContentElement
    const tabStop = this.#toolbarButtons.find((button) => button.tabIndex === 0 && isActiveAndVisible(button))

    if (content && event.target === content && tabStop && this.#isTabStopBefore(content, tabStop)) {
      event.preventDefault()
      focusWithoutNeedlessScroll(tabStop)
    }
  }

  #isTabStopBefore(content, tabStop) {
    if (content.tabIndex !== 0) return false

    const tabStops = tabStopsIn(this.editorElement).filter((element) => element.tabIndex === 0)
    return tabStops[tabStops.indexOf(content) - 1] === tabStop
  }

  #resetTabIndexValues() {
    this.#toolbarButtons.forEach((button) => {
      button.tabIndex = -1
    })
  }

  #monitorSelectionChanges() {
    this.#listeners.track(this.editor.registerUpdateListener(({ editorState, prevEditorState }) => {
      editorState.read(() => this.#updateButtonStates())
      if (this.#selectionChanged(editorState, prevEditorState)) this.closeDropdowns()
    }))
  }

  #selectionChanged(editorState, prevEditorState) {
    const selection = editorState.read($getSelection)
    const previousSelection = prevEditorState.read($getSelection)

    if (selection === null || previousSelection === null) {
      return selection !== previousSelection
    } else {
      return !selection.is(previousSelection)
    }
  }

  #monitorHistoryChanges() {
    this.#listeners.track(
      this.editor.registerCommand(CAN_UNDO_COMMAND, (enabled) => { this.#setButtonDisabled("undo", !enabled) }, COMMAND_PRIORITY_LOW),
      this.editor.registerCommand(CAN_REDO_COMMAND, (enabled) => { this.#setButtonDisabled("redo", !enabled) }, COMMAND_PRIORITY_LOW),
    )
  }

  #updateButtonStates() {
    const selection = $getSelection()
    // In block select mode, the selection is an internal implementation detail
    // (used temporarily for commands like color/highlight). Don't reflect it.
    if (this.editor.getRootElement()?.classList.contains("lexxy-editor--block-selection-active")) {
      this.#clearAllPressedStates()
      return
    }

    this.#setButtonDisabled("link", $isNodeSelection(selection) && !this.selection.hasLinkableAttachment)

    if ($isNodeSelection(selection)) {
      this.#setButtonPressed("link", this.selection.isInLink)
    } else if ($isRangeSelection(selection)) {
      this.#updateFormatButtonStates(selection)
    }
  }

  #updateFormatButtonStates(selection) {
    const anchorNode = selection.anchor.getNode()
    if (!anchorNode.getParent()) { return }

    const { isBold, isItalic, isStrikethrough, isUnderline, isHighlight, isInLink, isInQuote, isInHeading,
      headingTag, isInCode, isInList, listType, isInTable } = this.selection.getFormat()

    this.#setButtonPressed("bold", isBold)
    this.#setButtonPressed("italic", isItalic)
    this.#setButtonPressed("strikethrough", isStrikethrough)
    this.#setButtonPressed("underline", isUnderline)

    this.#setButtonPressed("format", isInHeading)
    this.#setButtonChecked("paragraph", !isInHeading)

    this.querySelector("lexxy-heading-dropdown")
      ?.updateActiveHeading(headingTag)

    this.#setButtonPressed("lists", isInList)
    this.#setButtonPressed("unordered-list", isInList && listType === "bullet")
    this.#setButtonPressed("ordered-list", isInList && listType === "number")

    this.#setButtonPressed("highlight", isHighlight)
    this.#setButtonPressed("link", isInLink)
    this.#setButtonPressed("quote", isInQuote)
    this.#setButtonPressed("code", isInCode)

    this.#setButtonPressed("table", isInTable)
  }

  #setButtonPressed(name, isPressed) {
    const button = this.querySelector(`[name="${name}"]`)
    if (button) button.ariaPressed = isPressed
  }

  #setButtonChecked(name, isChecked) {
    const button = this.querySelector(`[name="${name}"]`)
    if (button) button.ariaChecked = isChecked
  }

  #setButtonDisabled(name, isDisabled) {
    const button = this.querySelector(`[name="${name}"]`)
    if (button) button.ariaDisabled = isDisabled
  }

  #refreshOverflow() {
    // Toolbar markup supplied by the page (an external toolbar, or a
    // <lexxy-toolbar> inside the editor) is used as-is, so it may lack the
    // overflow menu or predate its current markup. Without one there is
    // nowhere to overflow buttons into.
    if (!this.#overflowMenuDropdown) return

    this.#hideOverflowMenuButton()
    this.#resetToolbarOverflow()
    this.#reindexToolbarItems()
    this.#compactMenu()

    const isOverflowing = this.#overflowMenuDropdown.children.length > 0

    this.toggleAttribute("overflowing", isOverflowing)
    this.#setOverflowMenuNonce()
    this.#showOverflowMenuButton(isOverflowing)
  }

  #resetToolbarOverflow() {
    const items = Array.from(this.#overflowMenuDropdown.children)
    items.sort((a, b) => this.#itemPosition(b) - this.#itemPosition(a))

    for (const item of items) {
      const nextItem = this.querySelector(`[data-position="${this.#itemPosition(item) + 1}"]`) ?? this.#overflowMenuButton
      item.removeAttribute("role")
      this.insertBefore(item, nextItem)
    }
  }

  #showOverflowMenuButton(show = true) {
    this.#overflowMenuDropdown.toggleAttribute("disabled", !show)
    this.#overflowMenuButton.style.display = show ? "block" : "none"
  }

  #hideOverflowMenuButton() {
    this.#showOverflowMenuButton(false)
  }

  #itemPosition(item) {
    return parseInt(item.dataset.position ?? "999")
  }

  #reindexToolbarItems() {
    this.#toolbarItems.forEach((item, index) => {
      item.dataset.position = index
    })
  }

  #clearAllPressedStates() {
    for (const button of this.querySelectorAll("[aria-pressed='true']")) {
      button.setAttribute("aria-pressed", "false")
    }
  }

  #compactMenu() {
    const overflowWidth = this.#getOverflowWidth()

    if (overflowWidth > 0) {
      this.#showOverflowMenuButton()
      const gap = this.#getToolbarGap()
      const spaceForOverflow = gap + this.#overflowMenuButton.offsetWidth
      this.#reclaimWidth(overflowWidth + spaceForOverflow, { gap })
    }
  }

  #getOverflowWidth() {
    return this.scrollWidth - this.clientWidth
  }

  #reclaimWidth(overflowWidth, { gap }) {
    const buttons = this.#overflowableButtons
    const overflowButtons = []
    let recoveredWidth = 0

    while (recoveredWidth < overflowWidth && buttons.length) {
      const button = buttons.pop()

      overflowButtons.push(button)
      button.role = "menuitem"
      recoveredWidth += button.offsetWidth + gap
    }

    this.#overflowMenuDropdown.append(...overflowButtons.reverse())
  }

  #setOverflowMenuNonce() {
    this.#overflowMenuButton.setAttribute("nonce", getNonce())
  }

  #getToolbarGap() {
    return parseFloat(window.getComputedStyle(this).columnGap) || 0
  }

  get #dropdowns() {
    return this.querySelectorAll(":scope .lexxy-editor__toolbar-dropdown")
  }

  get #overflowMenuButton() {
    return this.querySelector(".lexxy-editor__toolbar-overflow")
  }

  get #overflowMenuDropdown() {
    return this.#overflowMenuButton?.querySelector(":scope > [data-dropdown-panel]")
  }

  get #overflowableButtons() {
    return Array.from(this.querySelectorAll(":scope > button:not([data-prevent-overflow])"))
  }

  get #toolbarButtons() {
    return Array.from(this.querySelectorAll(":scope button")).filter((button) => {
      return !button.closest("[data-dropdown-panel]")
    })
  }

  get #toolbarItems() {
    return Array.from(this.querySelectorAll(":scope > *:not(.lexxy-editor__toolbar-overflow)"))
  }

  // Parsing the default template string into DOM is one of the biggest fixed
  // per-editor costs (14+ buttons, nested dropdowns, inline SVG icons). Cache
  // a <template> element so additional editors clone the parsed fragment
  // instead of re-parsing the HTML.
  static #templateNode = null

  static cloneDefaultTemplate() {
    if (!this.#templateNode) {
      this.#templateNode = document.createElement("template")
      this.#templateNode.innerHTML = this.defaultTemplate
    }

    const fragment = this.#templateNode.content.cloneNode(true)

    // defaultTemplate mints a fresh id on every call so that two editors on the
    // same page don't collide. Caching the PARSED template would freeze one id
    // into every clone, so re-mint it here.
    const linkInput = fragment.querySelector("input[inputmode='url']")
    if (linkInput) linkInput.id = generateDomId("lexxy-link-url")

    return fragment
  }

  static get defaultTemplate() {
    const linkInputId = generateDomId("lexxy-link-url")


    return `
      <button class="lexxy-editor__toolbar-button" type="button" name="image" data-command="uploadImage" data-prevent-overflow="true" title="Add images and video">
        ${ToolbarIcons.image}
      </button>

      <button class="lexxy-editor__toolbar-button lexxy-editor__toolbar-group-end" type="button" name="file" data-command="uploadFile" title="Upload files">
        ${ToolbarIcons.attachment}
      </button>

      <button class="lexxy-editor__toolbar-button" type="button" name="bold" data-command="bold" title="Bold">
        ${ToolbarIcons.bold}
      </button>

      <button class="lexxy-editor__toolbar-button" type="button" name="italic" data-command="italic" title="Italic">
      ${ToolbarIcons.italic}
      </button>

      <button class="lexxy-editor__toolbar-button" type="button" name="strikethrough" data-command="strikethrough" title="Strikethrough">
        ${ToolbarIcons.strikethrough}
      </button>

      <button class="lexxy-editor__toolbar-button lexxy-editor__toolbar-group-end" type="button" name="underline" data-command="underline" title="Underline">
        ${ToolbarIcons.underline}
      </button>

      <lexxy-toolbar-dropdown class="lexxy-editor__toolbar-dropdown">
        <button data-dropdown-trigger class="lexxy-editor__toolbar-button lexxy-editor__toolbar-button--chevron" type="button" name="format" title="Text formatting" data-hotkey="ctrl+/ cmd+/" data-requires-selection aria-keyshortcuts="Control+/ Meta+/" aria-haspopup="menu" aria-expanded="false">
          ${ToolbarIcons.heading}
        </button>
        <div data-dropdown-panel role="menu" aria-label="Text formatting" class="lexxy-editor__toolbar-dropdown-list" hidden>
          <button type="button" name="paragraph" data-command="setFormatParagraph" title="Paragraph" role="menuitemradio">
            ${ToolbarIcons.paragraph} <span>Normal</span>
          </button>
          <lexxy-heading-dropdown>
            <div class="lexxy-heading-options"></div>
          </lexxy-heading-dropdown>
          <div class="lexxy-editor__toolbar-separator" role="separator"></div>
          <button type="button" name="format-color" role="menuitem" aria-haspopup="menu">
            ${ToolbarIcons.highlight} <span>Color</span>
          </button>
          <button type="button" name="clear-formatting" data-command="clearFormatting" title="Clear formatting" role="menuitem">
            ${ToolbarIcons.clearFormatting} <span>Clear formatting</span>
          </button>
        </div>
      </lexxy-toolbar-dropdown>

      <lexxy-highlight-dropdown class="lexxy-editor__toolbar-dropdown lexxy-editor__toolbar-dropdown--highlight">
        <button data-dropdown-trigger class="lexxy-editor__toolbar-button lexxy-editor__toolbar-button--chevron" type="button" name="highlight" title="Color highlight" data-hotkey="ctrl+alt+h cmd+alt+h" aria-keyshortcuts="Control+Alt+H Meta+Alt+H" aria-haspopup="menu" aria-expanded="false">
          ${ToolbarIcons.highlight}
        </button>
        <div data-dropdown-panel role="menu" aria-label="Color highlight" hidden>
          <div class="lexxy-highlight-colors"></div>
          <button data-command="removeHighlight" type="button" class="lexxy-editor__toolbar-button lexxy-editor__toolbar-dropdown-reset" role="menuitem">Remove all coloring</button>
        </div>
      </lexxy-highlight-dropdown>

      <lexxy-link-dropdown class="lexxy-editor__toolbar-dropdown lexxy-editor__toolbar-dropdown--link">
        <button data-dropdown-trigger class="lexxy-editor__toolbar-button lexxy-editor__toolbar-group-end" type="button" name="link" title="Link" data-hotkey="cmd+k ctrl+k" aria-haspopup="dialog" aria-expanded="false">
          ${ToolbarIcons.link}
        </button>
        <div data-dropdown-panel role="dialog" aria-label="Link" hidden>
          <input type="text" inputmode="url" autocapitalize="off" spellcheck="false" pattern="[a-zA-Z][a-zA-Z0-9+.\\-]*:.+|[\\/#].*" title="A full URL, or a path such as /about" placeholder="Enter a URL…" class="input" id="${linkInputId}">
          <div class="lexxy-editor__toolbar-dropdown-actions">
            <button type="button" class="lexxy-editor__toolbar-button" value="link">Link</button>
            <button type="button" class="lexxy-editor__toolbar-button" value="unlink">Unlink</button>
          </div>
        </div>
      </lexxy-link-dropdown>

      <button class="lexxy-editor__toolbar-button" type="button" name="quote" data-command="insertQuoteBlock" title="Quote">
        ${ToolbarIcons.quote}
      </button>

      <button class="lexxy-editor__toolbar-button" type="button" name="code" data-command="insertCodeBlock" title="Code">
        ${ToolbarIcons.code}
      </button>

      <button class="lexxy-editor__toolbar-button" type="button" name="unordered-list" data-command="insertUnorderedList" title="Bullet list">
        ${ToolbarIcons.ul}
      </button>
      <button class="lexxy-editor__toolbar-button lexxy-editor__toolbar-group-end" type="button" name="ordered-list" data-command="insertOrderedList" title="Numbered list">
        ${ToolbarIcons.ol}
      </button>

      <button class="lexxy-editor__toolbar-button" type="button" name="table" data-command="insertTable" title="Insert a table">
        ${ToolbarIcons.table}
      </button>

      <button class="lexxy-editor__toolbar-button" type="button" name="divider" data-command="insertHorizontalDivider" title="Insert a divider">
        ${ToolbarIcons.hr}
      </button>

      <button class="lexxy-editor__toolbar-button lexxy-editor__toolbar-button--push-right" type="button" name="undo" data-command="undo" title="Undo" aria-disabled="true">
        ${ToolbarIcons.undo}
      </button>

      <button class="lexxy-editor__toolbar-button" type="button" name="redo" data-command="redo" title="Redo" aria-disabled="true">
        ${ToolbarIcons.redo}
      </button>

      <lexxy-toolbar-dropdown class="lexxy-editor__toolbar-dropdown lexxy-editor__toolbar-button--push-right lexxy-editor__toolbar-overflow">
        <button data-dropdown-trigger class="lexxy-editor__toolbar-button" type="button" title="More options" aria-haspopup="menu" aria-expanded="false">
          ${ToolbarIcons.overflow}
        </button>
        <div data-dropdown-panel role="menu" class="lexxy-editor__toolbar-overflow-menu" aria-label="More options" hidden></div>
      </lexxy-toolbar-dropdown>
    `
  }
}

export default LexicalToolbarElement
