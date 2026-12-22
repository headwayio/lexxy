import Lexxy from "../config/lexxy"
import { isMenuShortcut } from "../helpers/accessibility_helper"
import { createElement, generateDomId, parseHtml } from "../helpers/html_helper"
import { getNonce } from "../helpers/csp_helper"
import { $createParagraphNode, $createRangeSelection, $createTextNode, $getNodeByKey, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, $setSelection, COMMAND_PRIORITY_CRITICAL, INPUT_COMMAND, KEY_ARROW_DOWN_COMMAND, KEY_ARROW_UP_COMMAND, KEY_DOWN_COMMAND, KEY_ENTER_COMMAND, KEY_SPACE_COMMAND, KEY_TAB_COMMAND } from "lexical"
import { $textBeforeOffset, isEditorFocused } from "../helpers/lexical_helper"
import { CustomActionTextAttachmentNode } from "../nodes/custom_action_text_attachment_node"
import InlinePromptSource from "../editor/prompt/inline_source"
import DeferredPromptSource from "../editor/prompt/deferred_source"
import RemoteFilterSource from "../editor/prompt/remote_filter_source"
import { debounce, nextFrame } from "../helpers/timing_helper"
import { ListenerBin, registerEventListener } from "../helpers/listener_helper"

const NOTHING_FOUND_DEFAULT_MESSAGE = "Nothing found"
const DEFAULT_FILTER_PARAM = "filter"
const FILTER_DEBOUNCE_INTERVAL = 50
const COMPLETING_PUNCTUATION = [ ",", ".", "!", "?", ";", ":", ")", "'", "’" ]

// Start of line, or after a space or newline, optionally followed by an opening parenthesis.
const DEFAULT_ONLY_AT_PATTERN = "(?:^|[ \\n])\\(?"

export class LexicalPromptElement extends HTMLElement {
  #globalListeners = new ListenerBin()
  #popoverListeners = new ListenerBin()
  #shownFilter
  #shortcutFilter = null
  #debouncedFilterOptions = debounce(() => this.#filterOptions(), FILTER_DEBOUNCE_INTERVAL)
  #selectionAtTrigger = null
  #triggerArmed = false

  constructor() {
    super()
    this.showPopoverId = 0
    this.#keyboardFocusTimer = null
  }
  #keyboardFocusTimer = null

  static observedAttributes = [ "connected" ]

  connectedCallback() {
    if (!this.isConnected || !this.#editorElement) return
    this.source = this.#createSource()

    this.#addTriggerListener()
    this.#registerSelectionCaptureListener()
    this.#removePopoverBeforeTurboCaches()
    this.toggleAttribute("connected", true)
  }

  disconnectedCallback() {
    clearTimeout(this.#keyboardFocusTimer)
    this.#popoverListeners.dispose()
    this.#globalListeners.dispose()
    this.source = null
    this.#removePopover()
  }


  attributeChangedCallback(name, oldValue, newValue) {
    if (name === "connected" && this.isConnected && oldValue != null && oldValue !== newValue) {
      requestAnimationFrame(() => this.#reconnect())
    }
  }

  get name() {
    return this.getAttribute("name")
  }

  get trigger() {
    return this.getAttribute("trigger")
  }

  get supportsSpaceInSearches() {
    return this.hasAttribute("supports-space-in-searches")
  }

  get onlyAt() {
    return this.getAttribute("only-at")
  }

  get verticalDirection() {
    return this.getAttribute("vertical-direction")
  }

  get open() {
    return this.popoverElement?.classList?.contains("lexxy-prompt-menu--visible")
  }

  get closed() {
    return !this.open
  }

  get #filterParam() {
    return this.getAttribute("filter-param") || DEFAULT_FILTER_PARAM
  }

  get #doesSpaceSelect() {
    return !this.supportsSpaceInSearches
  }

  #createSource() {
    const src = this.getAttribute("src")
    if (src) {
      if (this.hasAttribute("remote-filtering")) {
        return new RemoteFilterSource(src, this.#filterParam)
      } else {
        return new DeferredPromptSource(src)
      }
    } else {
      return new InlinePromptSource(this.querySelectorAll("lexxy-prompt-item"))
    }
  }

  #addTriggerListener() {
    if (this.#triggerArmed || !this.isConnected || !this.#editorElement) return
    if (!this.#editor || !this.#promptContentTypePermitted) return

    this.#triggerArmed = true
    this.#popoverListeners.track(this.#editor.registerUpdateListener(({ editorState }) => {
      // A value set while focus is elsewhere, such as a restored draft that ends in
      // the trigger, leaves no cursor to anchor the menu to: it opened at a
      // meaningless spot and stayed there once the user came back to the editor.
      if (!this.isConnected || !this.#editorElement || !isEditorFocused(this.#editor)) return

      editorState.read(() => {
        if (this.#selection.isInsideCodeBlock) return

        const { node, offset } = this.#selection.selectedNodeWithOffset()
        if (!node) return

        if ($isTextNode(node)) {
          const fullText = node.getTextContent()
          const triggerLength = this.trigger.length

          // Check if we have enough characters for the trigger
          if (offset >= triggerLength) {
            const textBeforeCursor = fullText.slice(offset - triggerLength, offset)

            if (textBeforeCursor === this.trigger) {
              const textBeforeTrigger = $textBeforeOffset(node, offset - triggerLength)

              // A stashed selection bypasses the start-of-word gate: the
              // trigger was deliberately typed over highlighted text, which
              // usually ends mid-sentence.
              if (this.#selectionAtTrigger || this.#onlyAtRegExp.test(textBeforeTrigger)) {
                this.#showPopover()
              }
            }
          }
        }
      })
    }))
  }

  get #onlyAtRegExp() {
    return new RegExp(`(?:${this.onlyAt ?? DEFAULT_ONLY_AT_PATTERN})$`)
  }

  // When the trigger is typed over a highlighted range, stash that range and
  // collapse to its end so the trigger character lands after the text instead
  // of replacing it. The stashed range is re-applied when a command item is
  // dispatched, so "select text → / → Red text" colors exactly the selection.
  #registerSelectionCaptureListener() {
    if (!this.hasAttribute("dispatch-command")) return
    if (this.trigger?.length !== 1) return

    this.#globalListeners.track(
      this.#editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
        if (this.trigger === "/" && isMenuShortcut(event)) return this.#openFromShortcut(event)
        if (event.key !== this.trigger || event.metaKey || event.ctrlKey || event.altKey) return false

        this.#selectionAtTrigger = null
        this.#editor.getEditorState().read(() => {
          const selection = $getSelection()
          if (!$isRangeSelection(selection) || selection.isCollapsed()) return

          // Store block key + absolute character offsets, not point node keys:
          // typing the query and removing it splits/merges text nodes, so node
          // keys don't survive until dispatch — the block and the character
          // positions before the trigger do.
          const anchor = this.#absolutePointPosition(selection.anchor)
          const focus = this.#absolutePointPosition(selection.focus)
          if (anchor && focus) this.#selectionAtTrigger = { anchor, focus }
        })

        if (this.#selectionAtTrigger) {
          this.#editor.update(() => {
            const selection = $getSelection()
            if (!$isRangeSelection(selection) || selection.isCollapsed()) return

            const end = selection.isBackward() ? selection.anchor : selection.focus
            const { key, offset, type } = end
            selection.anchor.set(key, offset, type)
            selection.focus.set(key, offset, type)
          })
        }

        return false
      }, COMMAND_PRIORITY_CRITICAL)
    )
  }

  #absolutePointPosition(point) {
    if (point.type !== "text") return null

    const node = point.getNode()
    const block = node.getTopLevelElement()
    if (!block) return null

    let offset = 0
    for (const textNode of block.getAllTextNodes()) {
      if (textNode.getKey() === node.getKey()) {
        return { blockKey: block.getKey(), offset: offset + point.offset }
      }
      offset += textNode.getTextContentSize()
    }
    return null
  }

  #resolveAbsolutePosition({ blockKey, offset }) {
    const block = $getNodeByKey(blockKey)
    if (!block || !$isElementNode(block)) return null

    let remaining = offset
    for (const textNode of block.getAllTextNodes()) {
      const size = textNode.getTextContentSize()
      if (remaining <= size) return { key: textNode.getKey(), offset: remaining }
      remaining -= size
    }
    return null
  }

  #restoreStashedSelection({ anchor, focus }) {
    const anchorPoint = this.#resolveAbsolutePosition(anchor)
    const focusPoint = this.#resolveAbsolutePosition(focus)
    if (!anchorPoint || !focusPoint) return false

    const selection = $createRangeSelection()
    selection.anchor.set(anchorPoint.key, anchorPoint.offset, "text")
    selection.focus.set(focusPoint.key, focusPoint.offset, "text")
    $setSelection(selection)
    return true
  }

  get #promptContentTypePermitted() {
    // `insert-editable-text` prompts never create attachments, so the
    // editor's attachment support and content-type allowlist don't apply.
    if (this.hasAttribute("insert-editable-text") || this.hasAttribute("dispatch-command")) return true

    const el = this.#editorElement
    if (!el.supportsAttachments) {
      return false
    } else {
      const templates = Array.from(this.querySelectorAll("template[type='editor']"))
      const types = templates.length
        ? templates.map(t => t.getAttribute("content-type") || this.#defaultPromptContentType)
        : [ this.#defaultPromptContentType ]
      return types.some(t => el.permitsAttachmentContentType(t))
    }
  }

  #addCursorPositionListener() {
    this.#popoverListeners.track(this.#editor.registerUpdateListener(({ editorState }) => {
      if (this.closed) return

      editorState.read(() => {
        if (this.#selection.isInsideCodeBlock) {
          this.#hidePopover()
          return
        }

        const { node, offset } = this.#selection.selectedNodeWithOffset()
        if (!node) return

        if (this.#cursorIsTypingSearchTerm(node, offset)) {
          if (!this.popoverElement.hasAttribute("data-anchored")) {
            this.#positionPopover()
          }
        } else {
          this.#hidePopover()
        }
      })
    }))
  }

  // The popover should stay open only while the cursor sits at the end of the
  // trigger and its search term. When the cursor moves away — before the
  // trigger, or past the token into later text — the text between the trigger
  // and the cursor breaks that run and we dismiss. A newline always breaks the
  // run; a space breaks it only for triggers that don't support spaces in
  // searches, since those that do (e.g. `person:`) expect multi-word terms.
  #cursorIsTypingSearchTerm(node, offset) {
    if (!$isTextNode(node) || offset === 0) return false

    const textBeforeCursor = node.getTextContent().slice(0, offset)
    const lastTriggerIndex = textBeforeCursor.lastIndexOf(this.trigger)
    if (lastTriggerIndex === -1) return false

    const searchTerm = textBeforeCursor.slice(lastTriggerIndex + this.trigger.length)
    const breakPattern = this.supportsSpaceInSearches ? /\n/ : /[ \n]/
    return !breakPattern.test(searchTerm)
  }

  get #editor() {
    return this.#editorElement.editor
  }

  get #editorElement() {
    return this.closest("lexxy-editor")
  }

  get #selection() {
    return this.#editorElement.selection
  }

  // A shortcut has no trigger text to replace. Keep its search local to
  // the menu so opening, filtering and cancelling never edit the document.
  #openFromShortcut(event) {
    if (event.defaultPrevented || this.#editorElement.hasOpenPrompt || this.#editorElement.hasBlockSelection) return false
    const selection = $getSelection()
    if (!$isRangeSelection(selection) || !selection.isCollapsed() || this.#selection.isInsideCodeBlock) return false

    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return true
    if (this.#shortcutFilter !== null) {
      this.#hidePopover()
    } else {
      this.#selectionAtTrigger = null
      this.#shortcutFilter = ""
      this.#showPopover()
    }
    return true
  }

  async #showPopover() {
    this.#triggerArmed = false
    this.#popoverListeners.dispose()
    const showId = ++this.showPopoverId
    if (!this.popoverElement) {
      const listItems = await this.source.buildListItems()
      if (this.showPopoverId !== showId) return this.#rearmAfterAbortedShow()
      this.popoverElement = this.#buildPopover(listItems)
    }

    this.#resetPopoverPosition()
    await this.#filterOptions()
    if (this.showPopoverId !== showId) return this.#rearmAfterAbortedShow()

    this.popoverElement.classList.toggle("lexxy-prompt-menu--visible", true)
    this.#selectFirstOption()

    // Only a shortcut search needs to intercept Backspace before Lexical.
    const fromShortcut = this.#shortcutFilter !== null
    this.#popoverListeners.track(registerEventListener(this.#editorElement, "keydown", this.#handleKeydownOnPopover, fromShortcut))
    this.#registerKeyListeners()
    if (!fromShortcut) {
      this.#popoverListeners.track(registerEventListener(this.#editorElement, "lexxy:change", this.#debouncedFilterOptions))
      this.#addCursorPositionListener()
    } else {
      this.#popoverListeners.track(
        registerEventListener(this.#editorContentElement, "beforeinput", this.#filterShortcutInput, true),
        registerEventListener(this.#editorContentElement, "pointerdown", () => this.#hidePopover()),
        registerEventListener(this.#editorContentElement, "blur", () => this.#hidePopover()),
        registerEventListener(this.popoverElement, "mousedown", event => event.preventDefault()),
        this.#editor.registerUpdateListener(() => {
          if (this.#editorElement.hasBlockSelection) this.#hidePopover()
        })
      )
    }
  }

  #registerKeyListeners() {
    // We can't use a regular keydown for Enter as Lexical handles it first
    this.#popoverListeners.track(
      this.#editor.registerCommand(KEY_ENTER_COMMAND, this.#handleSelectedOption.bind(this), COMMAND_PRIORITY_CRITICAL),
      this.#editor.registerCommand(KEY_TAB_COMMAND, this.#handleSelectedOption.bind(this), COMMAND_PRIORITY_CRITICAL)
    )

    if (this.#doesSpaceSelect) {
      this.#popoverListeners.track(this.#editor.registerCommand(KEY_SPACE_COMMAND, this.#handleSelectedOption.bind(this), COMMAND_PRIORITY_CRITICAL))
      this.#popoverListeners.track(this.#editor.registerCommand(INPUT_COMMAND, this.#handleInputCommand.bind(this), COMMAND_PRIORITY_CRITICAL))
    }

    // Register arrow keys with CRITICAL priority to prevent Lexical's selection handlers from running
    this.#popoverListeners.track(
      this.#editor.registerCommand(KEY_ARROW_UP_COMMAND, this.#handleArrowUp.bind(this), COMMAND_PRIORITY_CRITICAL),
      this.#editor.registerCommand(KEY_ARROW_DOWN_COMMAND, this.#handleArrowDown.bind(this), COMMAND_PRIORITY_CRITICAL)
    )
  }

  #handleArrowUp(event) {
    this.#moveSelectionUp()
    event.preventDefault()
    return true
  }

  #handleArrowDown(event) {
    this.#moveSelectionDown()
    event.preventDefault()
    return true
  }

  #selectFirstOption() {
    const firstOption = this.#listItemElements[0]

    if (firstOption) {
      this.#selectOption(firstOption)
    }
  }

  get #listItemElements() {
    return Array.from(this.popoverElement.querySelectorAll(".lexxy-prompt-menu__item"))
  }

  #selectOption(listItem, direction) {
    this.#clearListItemSelection()
    listItem.setAttribute("aria-selected", "true")

    // Keyboard navigation sets the outline ring and suppresses hover bg
    if (direction) {
      if (this.#keyboardFocusTimer) clearTimeout(this.#keyboardFocusTimer)
      listItem.toggleAttribute("data-keyboard-focus", true)
      this.popoverElement.classList.add("lexxy-prompt-menu--keyboard-active")
      this.#scrollWithLookahead(listItem, direction)
    }

    this.#setEditorAssociationAttribute("aria-controls", this.popoverElement.id)
    this.#setEditorAssociationAttribute("aria-activedescendant", listItem.id)
    this.#setEditorAssociationAttribute("aria-haspopup", "listbox")
  }

  #clearListItemSelection() {
    this.#listItemElements.forEach((item) => { item.removeAttribute("aria-selected"); item.removeAttribute("data-keyboard-focus") })
  }

  #clearSelection() {
    this.#clearListItemSelection()
    this.#clearEditorAssociation()
  }

  #clearEditorAssociation() {
    this.#editorContentElement.removeAttribute("aria-controls")
    this.#editorContentElement.removeAttribute("aria-activedescendant")
    this.#editorContentElement.removeAttribute("aria-haspopup")
  }

  #setEditorAssociationAttribute(name, value) {
    if (this.#editorContentElement.getAttribute(name) !== value) {
      this.#editorContentElement.setAttribute(name, value)
    }
  }

  #scrollWithLookahead(listItem, direction = "down") {
    const container = this.popoverElement
    const items = this.#listItemElements
    const index = items.indexOf(listItem)
    const lookahead = 2

    const padding = 6
    const footer = container.querySelector(".lexxy-prompt-menu__footer")
    const footerHeight = footer ? footer.offsetHeight + 8 : 0
    const containerRect = container.getBoundingClientRect()
    const visibleTop = containerRect.top + padding
    const visibleBottom = containerRect.bottom - footerHeight

    // First ensure the selected item itself is visible
    if (index === 0) {
      container.scrollTop = 0
    } else {
      const itemRect = listItem.getBoundingClientRect()
      if (itemRect.top < visibleTop) {
        container.scrollTop -= visibleTop - itemRect.top
      } else if (itemRect.bottom > visibleBottom) {
        container.scrollTop += itemRect.bottom - visibleBottom
      }
    }

    // Then scroll the lookahead target into view
    const targetIndex = direction === "down"
      ? Math.min(index + lookahead, items.length - 1)
      : Math.max(index - lookahead, 0)

    // When near the top, scroll all the way to reveal section headers
    if (direction === "up" && targetIndex <= 1) {
      container.scrollTop = 0
    } else if (direction === "down" && targetIndex >= items.length - 2) {
      container.scrollTop = container.scrollHeight
    } else {
      const target = items[targetIndex]
      if (target && target !== listItem) {
        const targetRect = target.getBoundingClientRect()
        if (direction === "down" && targetRect.bottom > visibleBottom) {
          container.scrollTop += targetRect.bottom - visibleBottom
        } else if (direction === "up" && targetRect.top < visibleTop) {
          container.scrollTop -= visibleTop - targetRect.top
        }
      }
    }

    this.#updateScrollFades()
  }

  #updateScrollFades() {
    const container = this.popoverElement
    if (!container) return

    const atTop = container.scrollTop <= 1
    const footer = container.querySelector(".lexxy-prompt-menu__footer")
    const footerHeight = footer ? footer.offsetHeight + 4 : 0
    const atBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - footerHeight

    container.classList.toggle("lexxy-prompt-menu--fade-top", !atTop)
    container.classList.toggle("lexxy-prompt-menu--fade-bottom", !atBottom)
  }

  // Right after a Turbo history restore the editor reconnects before the DOM selection
  // is re-established, so the cursor geometry is momentarily unavailable. Anchoring then
  // would pin the menu to the editor's left edge for the rest of the open cycle, so we
  // skip it and let a later reposition anchor it once the selection is ready. The menu
  // stays hidden until anchored (see the `[data-anchored]` rule in the stylesheet).
  #positionPopover() {
    const cursorPosition = this.#selection.cursorPosition
    if (!cursorPosition) return

    const { x, y, fontSize } = cursorPosition
    const editorRect = this.#editorElement.getBoundingClientRect()
    const contentRect = this.#editorContentElement.getBoundingClientRect()
    const verticalOffset = contentRect.top - editorRect.top

    if (!this.popoverElement.hasAttribute("data-anchored")) {
      this.#setPopoverOffsetX(x)
      this.#setPopoverOffsetY(y + verticalOffset)
      this.popoverElement.toggleAttribute("data-anchored", true)
    }

    const popoverRect = this.popoverElement.getBoundingClientRect()

    if (popoverRect.right > editorRect.right) {
      this.popoverElement.toggleAttribute("data-clipped-at-right", true)
    }

    const forceTop = this.verticalDirection === "top"
    const forceBottom = this.verticalDirection === "bottom"

    if (!forceBottom && (forceTop || this.#fitsBetterAbove(popoverRect, fontSize))) {
      this.#setPopoverOffsetY(contentRect.height - y + fontSize)
      this.popoverElement.toggleAttribute("data-clipped-at-bottom", true)
    }
  }

  #fitsBetterAbove(popoverRect, fontSize) {
    const { top, bottom } = this.#visibleBounds()
    const overflowsBelow = popoverRect.bottom > bottom
    const roomAbove = popoverRect.top - fontSize - top
    const roomBelow = bottom - popoverRect.top

    return overflowsBelow && roomAbove > roomBelow
  }

  // A scroll container or modal around the editor clips the menu at its scrollport before the
  // window does, so the visible area is the window narrowed by every clipping ancestor. A fixed
  // ancestor escapes the clipping of everything up to its containing block: the window, or the
  // nearest ancestor that a transform, filter or containment makes contain fixed descendants.
  // A top-layer ancestor, such as a modal dialog, escapes everything outside it.
  #visibleBounds() {
    let top = 0
    let bottom = window.innerHeight
    let escapingToContainingBlock = false

    for (let node = this.#editorElement; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node)

      if (style.display !== "contents" && (!escapingToContainingBlock || containsFixedDescendants(style))) {
        escapingToContainingBlock = style.position === "fixed"

        if (clipsDescendants(style)) {
          const scrollport = scrollportBounds(node)
          top = Math.max(top, scrollport.top)
          bottom = Math.min(bottom, scrollport.bottom)
        }
      }

      if (node.matches(":modal, :popover-open")) break
    }

    return { top, bottom }
  }

  #setPopoverOffsetX(value) {
    this.popoverElement.style.setProperty("--lexxy-prompt-offset-x", `${value}px`)
  }

  #setPopoverOffsetY(value) {
    this.popoverElement.style.setProperty("--lexxy-prompt-offset-y", `${value}px`)
  }

  #resetPopoverPosition() {
    this.popoverElement.removeAttribute("data-clipped-at-bottom")
    this.popoverElement.removeAttribute("data-clipped-at-right")
    this.popoverElement.removeAttribute("data-anchored")
  }

  // A show superseded by another show/hide bails after the trigger listener
  // already disposed itself. Without re-arming, the prompt would never open
  // again for the rest of the editor session. Only re-arm while closed — a
  // winning concurrent show re-arms through its own #hidePopover later.
  #rearmAfterAbortedShow() {
    if (this.closed) this.#addTriggerListener()
  }

  async #hidePopover() {
    this.#shortcutFilter = null
    this.showPopoverId++
    this.#selectionAtTrigger = null
    if (this.popoverElement) this.#clearSelection()
    this.popoverElement?.classList.toggle("lexxy-prompt-menu--visible", false)
    this.#triggerArmed = false
    this.#popoverListeners.dispose()

    await nextFrame()
    this.#addTriggerListener()
  }

  // The popover is appended to the <lexxy-editor> subtree, so Turbo serializes it
  // into the page cache. Removing it before caching prevents an orphaned, unmanaged
  // popover from being restored on history back/forward. Turbo also caches without
  // navigating (on a same-page anchor), so the prompt must stay armed afterwards.
  #removePopoverBeforeTurboCaches() {
    this.#globalListeners.track(
      registerEventListener(document, "turbo:before-cache", this.#closeBeforeTurboCaches)
    )
  }

  #closeBeforeTurboCaches = () => {
    this.#clearEditorAssociation()
    this.#removePopover()
    this.#addTriggerListener()
  }

  #removePopover() {
    this.#shortcutFilter = null
    this.showPopoverId++
    this.#triggerArmed = false
    this.#popoverListeners.dispose()
    this.popoverElement?.remove()
    this.popoverElement = null
  }

  get #hasTrigger() {
    return this.#shortcutFilter !== null || this.#editorContents.containsTextBackUntil(this.trigger)
  }

  #filterOptions = async () => {
    if (this.initialPrompt) {
      this.initialPrompt = false
      return
    }

    if (!this.popoverElement) return

    const showId = this.showPopoverId
    if (this.#hasTrigger) {
      await this.#showFilteredOptions()
      if (this.showPopoverId !== showId) return

      // Re-check after async operation — the trigger may have been consumed
      // (e.g. markdown heading shortcut converted "# " to h1 during the fetch)
      if (!this.#hasTrigger) {
        this.#hidePopover()
        return
      }

      // A typed trigger can move the caret. A shortcut leaves it in place,
      // so start listening for filter input before the next keystroke.
      if (this.#shortcutFilter === null) await nextFrame()
      if (this.showPopoverId !== showId) return
      this.#positionPopover()
    } else {
      this.#hidePopover()
    }
  }

  async #showFilteredOptions() {
    const showId = this.showPopoverId
    const filter = this.#shortcutFilter ?? this.#editorContents.textBackUntil(this.trigger)
    const filteredListItems = await this.source.buildListItems(filter)
    if (this.showPopoverId !== showId) return
    if (!this.#hasTrigger) return

    this.popoverElement.innerHTML = ""
    this.#shownFilter = filter

    if (filteredListItems.length > 0) {
      this.#showResults(filteredListItems)
    } else {
      this.#showEmptyResults()
    }
    this.#selectFirstOption()
  }

  #showResults(filteredListItems) {
    this.popoverElement.classList.remove("lexxy-prompt-menu--empty")
    this.popoverElement.append(...filteredListItems)
    if (this.hasAttribute("dispatch-command")) {
      this.popoverElement.appendChild(this.#buildFooter())
    }
    this.popoverElement.scrollTop = 0
    requestAnimationFrame(() => this.#updateScrollFades())
  }

  #buildFooter() {
    const footer = createElement("li", { role: "presentation" })
    footer.classList.add("lexxy-prompt-menu__footer")
    footer.innerHTML = "<span>Close menu</span><span class=\"lexxy-prompt-menu__footer-key\">esc</span>"
    if (this.#shortcutFilter) {
      const label = footer.firstElementChild
      label.textContent = "/" + this.#shortcutFilter
      label.classList.add("lexxy-prompt-menu__filter")
    }
    return footer
  }

  #showEmptyResults() {
    this.popoverElement.classList.add("lexxy-prompt-menu--empty")
    const el = createElement("li", { textContent: this.#emptyResultsMessage })
    el.classList.add("lexxy-prompt-menu__item--empty")
    this.popoverElement.append(el)
    if (this.#shortcutFilter) this.popoverElement.append(this.#buildFooter())
  }

  get #emptyResultsMessage() {
    return this.getAttribute("empty-results") || NOTHING_FOUND_DEFAULT_MESSAGE
  }

  #filterShortcutInput = (event) => {
    if (event.inputType !== "insertText" || !event.data || !event.cancelable) {
      this.#hidePopover()
      return
    }

    event.preventDefault()
    event.stopPropagation()
    this.#shortcutFilter += event.data
    this.#filterOptions()
  }

  #handleKeydownOnPopover = (event) => {
    if (event.key === "Escape" || isMenuShortcut(event)) {
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      this.#hidePopover()
      this.#editorElement.focus()
    } else if (this.#shortcutFilter !== null) {
      if (event.key === "Backspace") {
        event.preventDefault()
        event.stopPropagation()
        if (!this.#shortcutFilter) return this.#hidePopover()
        this.#shortcutFilter = this.#shortcutFilter.slice(0, -1)
        this.#filterOptions()
      } else if ([ "ArrowLeft", "ArrowRight", "Home", "End", "Delete" ].includes(event.key)) {
        this.#hidePopover()
      }
    } else if (this.#isCompletingPunctuation(event)) {
      this.#completeWithPunctuation(event)
    }
    // Arrow keys are handled via Lexical commands
  }

  #isCompletingPunctuation(event) {
    return COMPLETING_PUNCTUATION.includes(event.key) && event.key !== this.trigger && !event.isComposing && !this.#isShortcut(event)
  }

  // AltGr reports as Ctrl+Alt on Windows, but types characters rather than running shortcuts.
  #isShortcut(event) {
    return (event.ctrlKey || event.metaKey) && !event.getModifierState("AltGraph")
  }

  #completeWithPunctuation(event) {
    const filter = this.#editorContents.textBackUntil(this.trigger)

    if (!this.#selectedListItem || this.#isEmptyQueryPunctuation(filter, event.key)) {
      this.#hidePopover()
    } else if (this.#selectedOptionMatches(filter) && !this.source.anyCandidateMatches(filter + event.key)) {
      event.preventDefault()
      event.stopPropagation()
      this.#optionWasSelected(event.key)
    }
  }

  // Punctuation straight after the trigger is more often an emoticon, as in ":)",
  // than a pick, so it closes the prompt. A comma still picks, as it always has.
  #isEmptyQueryPunctuation(filter, key) {
    return !filter && key !== ","
  }

  #selectedOptionMatches(filter) {
    return filter === this.#shownFilter || this.source.listItemMatches(this.#selectedListItem, filter)
  }

  // Android Mobile keyboard doesn't trigger KEY_SPACE_COMMAND
  #handleInputCommand(event) {
    if (event.inputType === "insertText" && event.data === " ") return this.#handleSelectedOption(event)
  }

  #moveSelectionDown() {
    this.#moveSelectionBy(1)
  }

  #moveSelectionUp() {
    this.#moveSelectionBy(-1)
  }

  #moveSelectionBy(offset) {
    const items = this.#listItemElements

    if (items.length > 0) {
      const index = (this.#selectedIndex + offset + items.length) % items.length
      this.#selectOption(items[index], offset > 0 ? "down" : "up")
    }
  }

  get #selectedIndex() {
    return this.#listItemElements.findIndex((item) => item.hasAttribute("aria-selected"))
  }

  get #selectedListItem() {
    return this.#listItemElements[this.#selectedIndex]
  }

  #handleSelectedOption(event) {
    event.preventDefault()
    event.stopPropagation()
    this.#optionWasSelected()
    return true
  }

  #optionWasSelected(followedBy = "") {
    const fromShortcut = this.#shortcutFilter !== null
    this.#replaceTriggerWithSelectedItem(followedBy)
    this.#hidePopover()
    if (!fromShortcut) this.#editorElement.focus()
  }

  #replaceTriggerWithSelectedItem(followedBy) {
    const promptItem = this.source.promptItemFor(this.#selectedListItem)

    if (!promptItem) { return }

    const stringToReplace = this.#shortcutFilter !== null ? null : `${this.trigger}${this.#editorContents.textBackUntil(this.trigger)}`

    if (this.hasAttribute("dispatch-command")) {
      this.#dispatchCommandFromPromptItem(promptItem, stringToReplace)
    } else {
      const templates = Array.from(promptItem.querySelectorAll("template[type='editor']"))

      if (this.hasAttribute("insert-editable-text")) {
        this.#insertTemplatesAsEditableText(templates, stringToReplace, { followedBy })
      } else {
        this.#insertTemplatesAsAttachments(templates, stringToReplace, { fallbackSgid: promptItem.getAttribute("sgid"), followedBy })
      }
    }
  }

  #dispatchCommandFromPromptItem(promptItem, stringToReplace) {
    const command = promptItem.getAttribute("data-slash-command")
    if (!command) return

    const payloadStr = promptItem.getAttribute("data-slash-command-payload")
    const payload = payloadStr ? JSON.parse(payloadStr) : undefined
    const selectBlock = promptItem.hasAttribute("data-slash-command-select-block")
    const insertBelow = promptItem.hasAttribute("data-insert-below")
    const keepsSelection = promptItem.hasAttribute("data-slash-command-keeps-selection")

    // Take the stash synchronously — #hidePopover clears it right after this
    // call stack, before the deferred dispatch below runs.
    const stashedSelection = this.#selectionAtTrigger
    this.#selectionAtTrigger = null

    if (stringToReplace) {
      this.#editor.update(() => {
        this.#editorContents.replaceTextBackUntil(stringToReplace, [ $createTextNode("") ])
      })
    }

    const editor = this.#editor
    const dispatch = () => {
      if (!this.isConnected || editor !== this.#editorElement?.editor) return

      editor.update(() => {
        if (stringToReplace) this.#removeTrailingWhitespaceNode()

        // Text highlighted when the trigger was typed wins over the
        // whole-block fallback: the command applies to exactly that range.
        if (stashedSelection && this.#restoreStashedSelection(stashedSelection)) {
          this.#editor.dispatchCommand(command, payload)

          // Collapse to the end so the cursor lands after the styled text —
          // unless the command needs the selection kept (e.g. link dialog).
          if (!keepsSelection) {
            const afterSel = $getSelection()
            if ($isRangeSelection(afterSel)) {
              afterSel.anchor.set(afterSel.focus.key, afterSel.focus.offset, afterSel.focus.type)
            }
          }
          return
        }

        if (insertBelow) {
          this.#insertNewBlockBelow()
        } else if (selectBlock) {
          const sel = $getSelection()
          if ($isRangeSelection(sel)) {
            const node = sel.anchor.getNode()
            const block = $isElementNode(node) ? node : node.getParentOrThrow()
            block.select(0, block.getChildrenSize())
            this.#editor.dispatchCommand(command, payload)
            // Collapse selection to end so cursor stays inside the styled text
            const afterSel = $getSelection()
            if ($isRangeSelection(afterSel)) {
              afterSel.anchor.set(afterSel.focus.key, afterSel.focus.offset, afterSel.focus.type)
            }
            return
          }
        }
        this.#editor.dispatchCommand(command, payload)
      })
    }

    // Only a typed trigger needs to wait for the deletion to reconcile.
    // At a shortcut caret the very next keystroke belongs in the new block.
    if (stringToReplace) requestAnimationFrame(dispatch)
    else dispatch()
  }

  #insertNewBlockBelow() {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return

    const anchorNode = selection.anchor.getNode()
    const topLevelElement = anchorNode.getTopLevelElementOrThrow()

    // Always insert below when inside a list, or when the block has content
    const isListBlock = topLevelElement.getType() === "list"
    const blockHasContent = topLevelElement.getTextContent().trim() !== ""

    if (isListBlock || blockHasContent) {
      const newParagraph = $createParagraphNode()
      topLevelElement.insertAfter(newParagraph)
      newParagraph.selectStart()
    }
    // Otherwise, the command will convert the current empty block in place
  }

  #removeTrailingWhitespaceNode() {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return

    const anchorNode = selection.anchor.getNode()
    if ($isTextNode(anchorNode) && anchorNode.getTextContent().trim() === "") {
      anchorNode.setTextContent("")
      anchorNode.select(0, 0)
    }
  }

  #insertTemplatesAsEditableText(templates, stringToReplace, { followedBy }) {
    this.#editor.update(() => {
      const nodes = templates.flatMap(template => this.#buildEditableTextNodes(template))
      this.#editorContents.replaceTextBackUntil(stringToReplace, nodes, { followedBy })
    })
  }

  #buildEditableTextNodes(template) {
    return this.#editorElement.$generateNodesFromDOM(parseHtml(`${template.innerHTML}`))
  }

  #insertTemplatesAsAttachments(templates, stringToReplace, { fallbackSgid, followedBy }) {
    this.#editor.update(() => {
      const attachmentNodes = this.#buildAttachmentNodes(templates, fallbackSgid)
      const spacedAttachmentNodes = attachmentNodes.flatMap(node => [ node, this.#getSpacerTextNode() ]).slice(0, -1)
      this.#editorContents.replaceTextBackUntil(stringToReplace, spacedAttachmentNodes, { followedBy })
    })
  }

  #buildAttachmentNodes(templates, fallbackSgid = null) {
    return templates
      .filter(template => this.#editorElement.permitsAttachmentContentType(
        template.getAttribute("content-type") || this.#defaultPromptContentType))
      .map(template => this.#buildAttachmentNode(
        template.innerHTML,
        template.getAttribute("content-type") || this.#defaultPromptContentType,
        template.getAttribute("sgid") || fallbackSgid
      ))
  }

  #getSpacerTextNode() {
    return $createTextNode(" ")
  }

  get #defaultPromptContentType() {
    const attachmentContentTypeNamespace = Lexxy.global.get("attachmentContentTypeNamespace")
    return `application/vnd.${attachmentContentTypeNamespace}.${this.name}`
  }

  #buildAttachmentNode(innerHtml, contentType, sgid) {
    return new CustomActionTextAttachmentNode({ sgid, contentType, innerHtml })
  }

  get #editorContents() {
    return this.#editorElement.contents
  }

  get #editorContentElement() {
    return this.#editorElement.editorContentElement
  }

  #buildPopover(listItems) {
    const popoverContainer = createElement("ul", { role: "listbox", id: generateDomId("prompt-popover") }) // Avoiding [popover] due to not being able to position at an arbitrary X, Y position.
    popoverContainer.classList.add("lexxy-prompt-menu")
    popoverContainer.style.position = "absolute"
    if (this.hasAttribute("dispatch-command")) popoverContainer.classList.add("lexxy-slash-menu")
    popoverContainer.setAttribute("nonce", getNonce())
    popoverContainer.append(...listItems)
    popoverContainer.addEventListener("click", this.#handlePopoverClick)
    if (this.hasAttribute("dispatch-command")) popoverContainer.addEventListener("mousemove", this.#handlePopoverMousemove)
    popoverContainer.addEventListener("scroll", this.#handlePopoverScroll, { passive: true })
    this.#editorElement.appendChild(popoverContainer)
    return popoverContainer
  }

  #handlePopoverClick = (event) => {
    if (event.target.closest(".lexxy-prompt-menu__footer")) {
      this.#hidePopover()
      this.#editorElement.focus()
      return
    }

    const listItem = event.target.closest(".lexxy-prompt-menu__item")
    if (listItem) {
      this.#selectOption(listItem)
      this.#optionWasSelected()
    }
  }

  #handlePopoverMousemove = (event) => {
    this.popoverElement.classList.remove("lexxy-prompt-menu--keyboard-active")

    const listItem = event.target.closest(".lexxy-prompt-menu__item")
    if (!listItem || listItem.hasAttribute("aria-selected")) return

    // Clear keyboard focus outline after a short delay when mouse moves to a different item
    if (this.#keyboardFocusTimer) clearTimeout(this.#keyboardFocusTimer)
    const currentKeyboardItem = this.popoverElement.querySelector("[data-keyboard-focus]")
    if (currentKeyboardItem && currentKeyboardItem !== listItem) {
      this.#keyboardFocusTimer = setTimeout(() => {
        currentKeyboardItem.removeAttribute("data-keyboard-focus")
      }, 500)
    }

    // Silently update selection tracking so keyboard continues from here
    this.#clearSelection()
    listItem.toggleAttribute("aria-selected", true)
    this.#editorContentElement.setAttribute("aria-activedescendant", listItem.id)
  }

  #handlePopoverScroll = () => {
    this.#updateScrollFades()
  }

  #reconnect() {
    this.disconnectedCallback()
    this.connectedCallback()
  }
}

export default LexicalPromptElement

function clipsDescendants(style) {
  return style.overflowY !== "visible" || /paint|strict|content/.test(style.contain) || style.contentVisibility === "auto"
}

// The bounding rect is in viewport coordinates, already scaled by any transform, while
// clientTop and clientHeight are untransformed layout sizes, so they're scaled to match.
function scrollportBounds(element) {
  const rect = element.getBoundingClientRect()
  const scale = rect.height / element.offsetHeight || 1
  const top = rect.top + element.clientTop * scale

  return { top, bottom: top + element.clientHeight * scale }
}

function containsFixedDescendants(style) {
  return [ style.transform, style.translate, style.rotate, style.scale, style.perspective, style.filter, style.backdropFilter ]
    .some(value => value && value !== "none") ||
    /transform|translate|rotate|scale|perspective|filter/.test(style.willChange) ||
    /paint|layout|strict|content/.test(style.contain) ||
    /size/.test(style.containerType) ||
    style.contentVisibility === "auto"
}
