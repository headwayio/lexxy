import LexxyExtension from "./lexxy_extension"
import {
  $createParagraphNode,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isNodeSelection,
  $isRangeSelection,
  $isTextNode,
  $parseSerializedNode,
  $setSelection,
  CLICK_COMMAND,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  FORMAT_TEXT_COMMAND,
  HISTORY_MERGE_TAG,
  HISTORY_PUSH_TAG,
  KEY_ESCAPE_COMMAND
} from "lexical"
import { $isListItemNode, $isListNode } from "@lexical/list"
import { $isCodeNode } from "@lexical/code"
import { $isQuoteNode } from "@lexical/rich-text"
import { REMOVE_HIGHLIGHT_COMMAND, TOGGLE_HIGHLIGHT_COMMAND } from "./highlight_extension"
import { getCSSFromStyleObject, getStyleObjectFromCSS } from "@lexical/selection"
import { $isStructuralWrapper, BLOCK_FOCUSED_CLASS, BLOCK_SELECTED_CLASS, BLOCK_SELECTION_ACTIVE_CLASS, NESTED_LISTITEM_CLASS, getNodeKeyFromElement } from "../editor/block_helpers"
import { SelectionHistory } from "../editor/block_selection/selection_history"
import { registerBulletMarkerColorSync } from "../editor/block_selection/bullet_color_sync"
import { $generateNodesFromDOM } from "@lexical/html"
import { parseHtml } from "../helpers/html_helper"

export class BlockSelectionExtension extends LexxyExtension {
  #mode = "edit"
  #selectedBlockKeys = new Set()
  #previousSelectedKeys = new Set()
  #anchorKey = null
  #focusKey = null
  #savedHighlightStyles = new Map() // nodeKey → original style string (before parent color was applied)
  #cleanupFns = []
  // Keys of blocks that were released from a movement-wrapped list-item
  // during the current block-select session (e.g. a code block auto-
  // unwrapped when a mixed-containment group exited a list). The mixed-
  // containment normalize step must NOT re-wrap these — otherwise every
  // subsequent press in the same direction would toggle wrap/exit and the
  // group could never escape the list. Cleared when the selection resets.
  #movementUnwrappedKeys = new Set()
  #deleteNeighbors = null // { next, prev } keys after a delete, for arrow key navigation
  #selectionHistory = new SelectionHistory({
    snapshot: () => this.#snapshotSelectionState(),
    restore: (state) => this.#restoreSelectionState(state)
  })
  #interactionHandlersRegistered = false
  // Elements currently carrying transient selection-group decorations, tracked
  // so cleanup can iterate the set instead of querySelectorAll-ing the root
  // on every selection change (hot path during shift-extend on large docs).
  #selectionGroupElements = new Set()
  #parentHeightElements = new Set()
  #flushTopElements = new Set()
  #isolatedLeafElements = new Set()

  get enabled() {
    return this.editorElement.supportsBlockEditing
  }

  get editor() {
    return this.editorElement.editor
  }

  get root() {
    return this.editor?.getRootElement()
  }

  get isBlockSelectMode() {
    return this.#mode === "block-select"
  }

  initializeEditor() {
    this.editorElement.toggleAttribute("data-block-editing", true)

    // Node transforms must be active before initial content load so that
    // bullet marker colors sync when HTML with highlighted list items is set.
    this.#cleanupFns.push(registerBulletMarkerColorSync(this.editor))

    // All other handlers respond to user-dispatched commands (key presses,
    // clicks, toolbar actions). Deferring them to first interaction keeps
    // editor bootstrap fast — especially when many editors load at once.
    this.#deferInteractionHandlers()
  }

  dispose() {
    this.editorElement.removeAttribute("data-block-editing")
    this.#exitBlockSelectMode()
    for (const fn of this.#cleanupFns) fn()
    this.#cleanupFns = []
  }

  #deferInteractionHandlers() {
    const activate = () => this.#registerInteractionHandlers()

    // mouseenter fires before any mousedown/click, so handlers are ready
    // for the first click. focusin catches keyboard-first users (Tab to focus).
    //
    // Both listeners go on the editor element, not the Lexical root: the root
    // is mounted a frame later (editor.js calls #mountRoot inside a
    // requestAnimationFrame that runs after extensions initialize), so reading
    // this.root here yields null and the listener would be dropped silently.
    // focusin bubbles, so the host element still sees focus landing in the
    // contenteditable.
    this.editorElement.addEventListener("focusin", activate, { once: true })
    this.editorElement.addEventListener("mouseenter", activate, { once: true })
    this.#cleanupFns.push(() => {
      this.editorElement.removeEventListener("focusin", activate)
      this.editorElement.removeEventListener("mouseenter", activate)
    })
  }

  #registerInteractionHandlers() {
    if (this.#interactionHandlersRegistered) return
    this.#interactionHandlersRegistered = true

    this.#registerEscapeHandler()
    this.#registerClickHandler()
    this.#registerDirectKeydownHandler()
    this.#registerBlockSelectFormatHandler()
    this.#cleanupFns.push(...this.#selectionHistory.register(this.editor))
  }

  /** True when one or more blocks are selected (block-select mode). */
  get hasBlockSelection() {
    return this.#mode === "block-select"
  }

  // -- Mode transitions -------------------------------------------------------

  selectAll() {
    const allKeys = this.#getNavigableBlockKeys()
    if (allKeys.length === 0) return

    this.#mode = "block-select"
    this.root?.classList.add(BLOCK_SELECTION_ACTIVE_CLASS)
    this.editor.update(() => { $setSelection(null) })
    this.root?.focus({ preventScroll: true })
    this.#handleSelectAll()
  }

  enterBlockSelectMode(nodeKey) {
    // Only bail if the user clicked the same primary block (anchor) again.
    // If the key is in the set as a child of the current anchor, allow
    // re-selection so clicking a child's handle narrows to just that child.
    if (this.#mode === "block-select" && this.#anchorKey === nodeKey) return

    this.#mode = "block-select"
    this.root?.classList.add(BLOCK_SELECTION_ACTIVE_CLASS)

    // Clear Lexical selection but keep the root element focusable
    this.editor.update(() => {
      $setSelection(null)
    })

    // Ensure the editor root stays focused for keydown events
    this.root?.focus({ preventScroll: true })

    this.#selectBlock(nodeKey)
  }

  #exitBlockSelectMode() {
    if (this.#mode !== "block-select") return

    this.#mode = "edit"
    this.root?.classList.remove(BLOCK_SELECTION_ACTIVE_CLASS)
    this.#savedHighlightStyles.clear() // commit whatever colors are applied
    this.#movementUnwrappedKeys.clear()
    this.#clearAllSelections()
  }

  // -- Selection management ---------------------------------------------------

  #selectBlock(nodeKey, extend = false) {
    // Selecting a Notion-style quote-as-container (QuoteNode inside an LI
    // that's itself in a list) resolves to the wrapping LI instead so the
    // highlight lands on the list-item box rather than a mid-sized
    // <blockquote>-only rectangle.
    nodeKey = this.#resolveSelectionKey(nodeKey)

    this.#deleteNeighbors = null
    // Cement inherited colors when selection changes — extending selection
    // (Shift+Arrow) or switching to a new block means the user has committed
    // to the current colors and doesn't want them restored on further moves.
    if (extend || (this.#selectedBlockKeys.size > 0 && !this.#selectedBlockKeys.has(nodeKey))) {
      this.#savedHighlightStyles.clear()
    }
    // Starting a new selection (non-extending) resets movement-unwrap
    // tracking. Subsequent mixed-containment moves get a fresh wrap/exit
    // cycle — a new selection means a new movement session.
    if (!extend) this.#movementUnwrappedKeys.clear()
    if (!extend) {
      this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
      this.#selectedBlockKeys.clear()
      this.#anchorKey = nodeKey
    }

    this.#selectedBlockKeys.add(nodeKey)
    this.#focusKey = nodeKey

    // Also select children (items in the structural wrapper after this node)
    if (!extend) {
      this.editor.getEditorState().read(() => {
        const node = $getNodeByKey(nodeKey)
        if ($isListItemNode(node)) {
          this.#collectChildKeys(node, this.#selectedBlockKeys)
        }
      })
    }

    if (extend && this.#anchorKey) {
      // The range between anchor and focus covers exactly what should be
      // selected. No need to collect anchor's children separately — they're
      // included when they fall within the range (shift+down jumps to last
      // descendant) and excluded when they don't (shift+up contracting).
      this.#selectRange(this.#anchorKey, nodeKey)
    }

    this.#syncSelectionClasses()
  }

  // Collect keys of items nested under a list item (in its structural wrappers).
  // Walks ALL consecutive structural wrappers after the node — handles cases
  // where multiple wrappers exist (e.g., from list splitting or deep nesting).
  #collectChildKeys(listItemNode, keySet) {
    const childKeys = []

    // Block model: children live in a structural wrapper (next sibling LI)
    let next = listItemNode.getNextSibling()
    while (next && $isListItemNode(next) && $isStructuralWrapper(next)) {
      for (const child of next.getChildren()) {
        if ($isListNode(child)) {
          this.#collectListItemKeys(child, childKeys)
        }
      }
      next = next.getNextSibling()
    }

    // Standard Lexical model: nested ListNode as a direct child of the LI
    for (const child of listItemNode.getChildren()) {
      if ($isListNode(child)) {
        this.#collectListItemKeys(child, childKeys)
      }
    }

    for (const key of childKeys) {
      keySet.add(key)
    }
  }

  // True when pressing arrow in `direction` moves the focus AWAY from the
  // anchor (extending the selection), not back toward it (contracting).
  #isExtendingAway(direction) {
    if (!this.#anchorKey || !this.#focusKey) return true
    const allBlocks = this.#getDocumentOrderBlockKeys()
    const anchorIdx = allBlocks.indexOf(this.#anchorKey)
    const focusIdx = allBlocks.indexOf(this.#focusKey)
    if (anchorIdx === -1 || focusIdx === -1) return true
    // Focus is at or below anchor → pressing down extends away
    // Focus is at or above anchor → pressing up extends away
    if (direction === "down") return focusIdx >= anchorIdx
    return focusIdx <= anchorIdx
  }

  #selectRange(fromKey, toKey) {
    const allBlocks = this.#getNavigableBlockKeys()
    const fromIndex = allBlocks.indexOf(fromKey)
    const toIndex = allBlocks.indexOf(toKey)

    if (fromIndex === -1 || toIndex === -1) return

    const start = Math.min(fromIndex, toIndex)
    const end = Math.max(fromIndex, toIndex)

    // Quotes are atomic for shift-extension when the anchor/focus aren't
    // inside them. Exclude any block whose containing quote isn't shared
    // with an endpoint so a quote looks like a single atomic unit in the
    // range — its inner children don't light up individually.
    const fromQuote = this.#containingQuoteKey(fromKey)
    const toQuote = this.#containingQuoteKey(toKey)

    this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
    this.#selectedBlockKeys.clear()

    for (let i = start; i <= end; i++) {
      const k = allBlocks[i]
      const enclosing = this.#containingQuoteKey(k)
      if (enclosing && enclosing !== fromQuote && enclosing !== toQuote) continue
      // Redirect QuoteNode keys to their wrapping LI (when the quote is a
      // Notion-style container inside a list item) so the selection
      // highlight lands on the list item, not on the mid-sized <blockquote>.
      this.#selectedBlockKeys.add(this.#resolveSelectionKey(k))
    }

    // Atomic parents: any LI in the range that owns a structural-
    // wrapper subtree (parent-with-takeover) drags its FULL subtree
    // into the selection — irrespective of which side of the range it
    // sits on. The user's mental model treats parent-with-takeover as
    // an atomic unit: starting on a child (Foxtrot) and Shift-clicking
    // the parent (Echo) should produce parent + all children, not
    // parent + just the originally-selected child. A parent crossed
    // by the range likewise drags its subtree along.
    //
    // The linear range walks document order via navigable blocks, but
    // a parent's "block children" live in a sibling structural-wrapper
    // LI (Lexxy's block model), so children are NOT necessarily
    // between the anchor and focus in linear order. #collectChildKeys
    // walks the sibling-wrapper chain authoritatively — calling it on
    // every in-range LI restores the atomic-parent invariant after
    // the linear loop.
    //
    // Quotes have a separate atomicity mechanism (the `containingQuoteKey`
    // filter above), so we don't recurse into them here.
    const rangeKeys = [ ...this.#selectedBlockKeys ]
    this.editor.getEditorState().read(() => {
      for (const k of rangeKeys) {
        const node = $getNodeByKey(k)
        if ($isListItemNode(node)) {
          this.#collectChildKeys(node, this.#selectedBlockKeys)
        }
      }
    })

    this.#syncSelectionClasses()
  }

  #clearAllSelections() {
    this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
    this.#selectedBlockKeys.clear()
    this.#anchorKey = null
    this.#focusKey = null
    this.#syncSelectionClasses()
  }

  #syncSelectionClasses() {
    // If a block's ancestor block is also in the selection, the ancestor's
    // highlight already covers it — showing a second highlight on the child
    // produces the nested "rectangle inside a rectangle" look the user sees
    // on a blockquote whose wrapping LI is selected alongside its inner
    // paragraph. Skip these descendants when applying classes.
    const coveredByAncestor = this.#keysCoveredBySelectedAncestor()

    for (const key of this.#previousSelectedKeys) {
      if (!this.#selectedBlockKeys.has(key) || coveredByAncestor.has(key)) {
        const el = this.editor.getElementByKey(key)
        if (el) {
          el.classList.remove(BLOCK_SELECTED_CLASS, BLOCK_FOCUSED_CLASS,
            "lexxy-editor__block--select-first", "lexxy-editor__block--select-last")
        }
      }
    }

    for (const key of this.#selectedBlockKeys) {
      if (coveredByAncestor.has(key)) continue
      const el = this.editor.getElementByKey(key)
      if (el) {
        el.classList.add(BLOCK_SELECTED_CLASS)
        el.classList.toggle(BLOCK_FOCUSED_CLASS, key === this.#focusKey)
      }
    }

    // Remove focused from non-focus keys (and from descendants covered by a
    // selected ancestor).
    for (const key of this.#selectedBlockKeys) {
      if (key !== this.#focusKey || coveredByAncestor.has(key)) {
        const el = this.editor.getElementByKey(key)
        if (el) el.classList.remove(BLOCK_FOCUSED_CLASS)
      }
    }

    // Mark first/last in each contiguous group for border-radius styling.
    // Walk all selected elements in document order, detect group boundaries.
    this.#syncSelectionGroupClasses()

    this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
    this.#syncLeafInsets()
    this.#syncParentSelectionHeight()
  }

  // Return the set of selected keys whose block-level ancestor is also in
  // #selectedBlockKeys. Used to avoid double-highlighting a child whose
  // parent (e.g., a blockquote LI) is already selected.
  #keysCoveredBySelectedAncestor() {
    const covered = new Set()
    if (this.#selectedBlockKeys.size <= 1) return covered
    this.editor.getEditorState().read(() => {
      for (const key of this.#selectedBlockKeys) {
        const node = $getNodeByKey(key)
        if (!node) continue
        let parent = node.getParent()
        while (parent) {
          if (this.#selectedBlockKeys.has(parent.getKey())) {
            covered.add(key)
            break
          }
          parent = parent.getParent()
        }
      }
    })
    return covered
  }

  #syncSelectionGroupClasses() {
    // Clear previous group classes from blocks AND structural wrappers
    for (const el of this.#selectionGroupElements) {
      el.classList.remove("lexxy-editor__block--select-first", "lexxy-editor__block--select-last", "lexxy-editor__block--select-mid")
    }
    this.#selectionGroupElements.clear()

    if (this.#selectedBlockKeys.size === 0) return

    // Mark selected LIs that are adjacent to other selected LIs as
    // lexxy-editor__block--select-mid. This enables contiguous group styling (flattened
    // edges between items with 2px gaps). Items in mixed lists (4px gaps)
    // keep full radius since the wider gaps don't visually merge.
    for (const key of this.#selectedBlockKeys) {
      const el = this.editor.getElementByKey(key)
      if (!el || el.tagName !== "LI") continue
      // Skip structural wrappers — they're handled separately
      if (el.classList.contains("lexxy-nested-listitem")) continue
      // Skip items in mixed lists — 4px gaps are too wide for flat-edge merging
      if (this.#isInMixedList(el)) continue

      // Check if this LI has an adjacent selected sibling (either direction).
      // Skip structural wrappers when looking for neighbors so the full run
      // of text bullets (including ones with nested wrapped content) forms a
      // single continuous highlight band. The parent-fill above a wrapper is
      // visually part of the same list-group — flat-connect with it, don't
      // treat it as its own card.
      let prev = el.previousElementSibling
      if (prev?.classList.contains("lexxy-nested-listitem")) {
        prev = prev.previousElementSibling
      }
      let next = el.nextElementSibling
      if (next?.classList.contains("lexxy-nested-listitem")) next = next.nextElementSibling

      const hasPrev = prev?.classList.contains(BLOCK_SELECTED_CLASS)
      const hasNext = next?.classList.contains(BLOCK_SELECTED_CLASS)

      if (hasPrev || hasNext) {
        el.classList.add("lexxy-editor__block--select-mid")
        this.#selectionGroupElements.add(el)
      }
    }

    // Now assign first/last: selected LIs with lexxy-editor__block--select-mid flatten
    // their touching edges. Items WITHOUT lexxy-editor__block--select-mid keep full radius.
    // Items with lexxy-editor__block--select-mid but no selected neighbor above = first,
    // items with lexxy-editor__block--select-mid but no selected neighbor below = last.
    for (const key of this.#selectedBlockKeys) {
      const el = this.editor.getElementByKey(key)
      if (!el || !el.classList.contains("lexxy-editor__block--select-mid")) continue

      const hasMidAbove = this.#hasSelectedNeighborAbove(el)
      const hasMidBelow = this.#hasSelectedNeighborBelow(el)

      if (!hasMidAbove) el.classList.add("lexxy-editor__block--select-first")
      if (!hasMidBelow) el.classList.add("lexxy-editor__block--select-last")
    }

    // Also mark structural wrappers at group boundaries. Iterate the tracked
    // set (the nested-listitems picked up during the mid-classification pass)
    // instead of querySelectorAll-ing the root.
    for (const wrapper of this.#selectionGroupElements) {
      if (wrapper.tagName !== "LI" || !wrapper.classList.contains("lexxy-nested-listitem")) continue
      if (!this.#hasSelectedNeighborBelow(wrapper)) {
        wrapper.classList.add("lexxy-editor__block--select-last")
      }
    }
  }

  #hasSelectedNeighborAbove(el) {
    let prev = el.previousElementSibling
    if (prev?.classList.contains("lexxy-nested-listitem")) {
      prev = prev.previousElementSibling
    }
    return prev?.classList.contains(BLOCK_SELECTED_CLASS) && prev.classList.contains("lexxy-editor__block--select-mid")
  }

  #hasSelectedNeighborBelow(el) {
    let next = el.nextElementSibling
    if (next?.classList.contains("lexxy-nested-listitem") && next.classList.contains("lexxy-editor__block--select-mid")) {
      return true
    }
    if (next?.classList.contains("lexxy-nested-listitem")) {
      next = next.nextElementSibling
    }
    return next?.classList.contains(BLOCK_SELECTED_CLASS) && next.classList.contains("lexxy-editor__block--select-mid")
  }

  // Check if a DOM LI element is inside a mixed list — one whose DIRECT
  // children include wrapped blocks as siblings to text bullets. Mixed
  // lists use 12px margins / 4px gaps which are too wide for flat-edge
  // contiguous group merging, so items keep full radius.
  //
  // Wrapped content inside a structural wrapper does NOT make the outer
  // list mixed: the wrapper is visually incorporated into its parent
  // bullet's highlight, and the outer text bullets still use the tight
  // 6px rhythm. This mirrors the CSS classification at
  // `:is(ul, ol):has(> li > h1, …)` which only matches direct wrapped
  // children.
  #isInMixedList(el) {
    const list = el.parentElement
    if (!list || (list.tagName !== "UL" && list.tagName !== "OL")) return false
    return !!list.querySelector(
      ":scope > li > h1, :scope > li > h2, :scope > li > h3, :scope > li > h4, :scope > li > h5, :scope > li > h6, " +
      ":scope > li > blockquote, :scope > li > figure, :scope > li > .horizontal-divider, " +
      ":scope > li > pre, :scope > li > code[data-language], :scope > li > .lexxy-content__table-wrapper"
    )
  }

  // -- Block tree traversal ---------------------------------------------------

  #getDocumentOrderBlockKeys() {
    const keys = []
    this.editor.getEditorState().read(() => {
      const root = $getRoot()
      this.#collectBlockKeys(root, keys)
    })
    return keys
  }

  #collectBlockKeys(node, keys) {
    const children = node.getChildren()
    for (const child of children) {
      if ($isListNode(child)) {
        keys.push(child.getKey())
        this.#collectListItemKeys(child, keys)
      } else if ($isQuoteNode(child)) {
        // Notion-style quote-as-container: the quote itself is a block,
        // AND its non-paragraph children (lists, headings, code, figures,
        // tables, nested quotes) are individually navigable. Paragraphs
        // inside a quote are treated as the quote's body text, not
        // separate blocks — matches how paragraphs are handled elsewhere.
        keys.push(child.getKey())
        this.#collectQuoteInnerKeys(child, keys)
      } else {
        keys.push(child.getKey())
      }
    }
  }

  #collectQuoteInnerKeys(quoteNode, keys) {
    for (const child of quoteNode.getChildren()) {
      if ($isListNode(child)) {
        keys.push(child.getKey())
        this.#collectListItemKeys(child, keys)
      } else if ($isQuoteNode(child)) {
        keys.push(child.getKey())
        this.#collectQuoteInnerKeys(child, keys)
      } else {
        keys.push(child.getKey())
      }
    }
  }

  #collectListItemKeys(listNode, keys) {
    const children = listNode.getChildren()
    for (const child of children) {
      if (!$isListItemNode(child)) continue

      if ($isStructuralWrapper(child)) {
        // Skip structural wrappers — recurse into their nested children
        // directly. Children are typically nested lists but can also be
        // Quotes (Notion-style quote containers nested inside a list).
        for (const grandchild of child.getChildren()) {
          if ($isListNode(grandchild)) {
            this.#collectListItemKeys(grandchild, keys)
          } else if ($isQuoteNode(grandchild)) {
            keys.push(grandchild.getKey())
            this.#collectQuoteInnerKeys(grandchild, keys)
          }
        }
      } else {
        // Content item — add its key and recurse into any nested lists
        // or quotes (standard Lexical model where children are inside
        // the item).
        keys.push(child.getKey())
        for (const grandchild of child.getChildren()) {
          if ($isListNode(grandchild)) {
            this.#collectListItemKeys(grandchild, keys)
          } else if ($isQuoteNode(grandchild)) {
            keys.push(grandchild.getKey())
            this.#collectQuoteInnerKeys(grandchild, keys)
          }
        }
      }
    }
  }

  // Navigation helpers take an optional precomputed navigable-keys list so
  // callers in a hot path (ArrowUp/Down handlers) can compute it once and
  // reuse across multiple calls. Falls back to computing on demand.
  #getNextBlockKey(currentKey, allKeys = this.#getNavigableBlockKeys()) {
    const index = allKeys.indexOf(currentKey)
    if (index === -1 || index >= allKeys.length - 1) return null
    return allKeys[index + 1]
  }

  #getPreviousBlockKey(currentKey, allKeys = this.#getNavigableBlockKeys()) {
    const index = allKeys.indexOf(currentKey)
    if (index <= 0) return null
    return allKeys[index - 1]
  }

  // Returns the key of the nearest enclosing QuoteNode for `nodeKey`, or
  // null if the node isn't inside a quote. Used by shift-extension logic
  // so quotes act as atomic units in range selection: extending FROM
  // outside SKIPS the quote's inner blocks; extending FROM inside walks
  // them normally.
  #containingQuoteKey(nodeKey) {
    let result = null
    this.editor.getEditorState().read(() => {
      const node = $getNodeByKey(nodeKey)
      if (!node) return
      for (let p = node.getParent(); p; p = p.getParent()) {
        if ($isQuoteNode(p)) { result = p.getKey(); return }
      }
    })
    return result
  }

  // When shift-extending selection lands on a QuoteNode atomically, prefer
  // the LI that wraps the quote (if the quote is a Notion-style quote-as-
  // container inside a list item). Selecting the LI makes the highlight
  // render on the list item wrapper itself — the bullet + full width the
  // user clicks on — rather than a mid-sized rectangle on the inner
  // <blockquote> element.
  #quoteSelectionKey(quoteKey) {
    return this.#resolveSelectionKey(quoteKey)
  }

  // Generic resolver: any block key whose corresponding node has a more
  // appropriate "selection box" (e.g. a QuoteNode whose parent is an LI in
  // a list) resolves to that container's key. Centralizes the redirect so
  // every selection entry point — shift-extend, click-then-Escape, range
  // collection, drag select — produces a single unambiguous highlight.
  #resolveSelectionKey(nodeKey) {
    let resolved = nodeKey
    this.editor.getEditorState().read(() => {
      const node = $getNodeByKey(nodeKey)
      if (!node) return
      if ($isQuoteNode(node)) {
        const parent = node.getParent()
        if (parent && $isListItemNode(parent) && $isListNode(parent.getParent())) {
          resolved = parent.getKey()
        }
      }
    })
    return resolved
  }

  // Block keys suitable for arrow-key navigation — excludes ListNode
  // containers and hidden elements (provisional paragraphs) since they
  // aren't visually selectable.
  #getNavigableBlockKeys() {
    const allKeys = this.#getDocumentOrderBlockKeys()
    return allKeys.filter(key => {
      let isNavigable = true
      this.editor.getEditorState().read(() => {
        const node = $getNodeByKey(key)
        if ($isListNode(node)) {
          isNavigable = false
          return
        }
        // A QuoteNode that lives inside an LI in a list (Notion-style
        // quote-as-container) resolves its selection to the wrapping LI
        // via #resolveSelectionKey. Keeping the quote in the navigable
        // list would make arrow navigation get stuck: pressing Down from
        // the LI lands on the quote, which redirects right back to the
        // LI. Skip it here so Down proceeds straight to the quote's first
        // inner child.
        if ($isQuoteNode(node)) {
          const parent = node.getParent()
          if (parent && $isListItemNode(parent) && $isListNode(parent.getParent())) {
            isNavigable = false
            return
          }
        }
        const el = this.editor.getElementByKey(key)
        if (el?.hidden || el?.classList.contains("hidden")) isNavigable = false
      })
      return isNavigable
    })
  }

  // Walk up through nested lists to find the TOPMOST selected parent.
  // Returns that parent's key, or null if the item isn't inside a selected group.
  #getTopmostSelectedParentKey(childKey) {
    let topmostKey = null
    this.editor.getEditorState().read(() => {
      let node = $getNodeByKey(childKey)
      while (node && $isListItemNode(node)) {
        const listParent = node.getParent()
        if (!$isListNode(listParent)) break
        const wrapper = listParent.getParent()
        if (!wrapper || !$isListItemNode(wrapper) || !$isStructuralWrapper(wrapper)) break
        const parentItem = wrapper.getPreviousSibling()
        if (!parentItem || !$isListItemNode(parentItem) || !this.#selectedBlockKeys.has(parentItem.getKey())) break
        topmostKey = parentItem.getKey()
        node = parentItem // Keep walking up
      }
    })
    return topmostKey
  }

  // Returns the last descendant key of a parent list item, or null if the
  // item has no children. Used by shift+arrow to jump past an entire subtree.
  #getLastDescendantKey(nodeKey) {
    const childKeys = new Set()
    this.editor.getEditorState().read(() => {
      const node = $getNodeByKey(nodeKey)
      if (!$isListItemNode(node)) return

      this.#collectChildKeys(node, childKeys)

      // Fallback: if collectChildKeys found nothing but a structural
      // wrapper exists, walk it directly. This handles cases where the
      // wrapper detection paths diverge (e.g., non-structural item
      // between the content item and its wrapper).
      if (childKeys.size === 0) {
        const wrapper = this.#getOwnStructuralWrapper(node)
        if (wrapper) {
          for (const child of wrapper.getChildren()) {
            if ($isListNode(child)) {
              this.#collectListItemKeys(child, childKeys)
            }
          }
        }
      }
    })
    if (childKeys.size === 0) return null
    // Find the last child in document order
    const navKeys = this.#getNavigableBlockKeys()
    for (let i = navKeys.length - 1; i >= 0; i--) {
      if (childKeys.has(navKeys[i])) return navKeys[i]
    }
    return null
  }

  #getBlockKeyContainingCursor() {
    let blockKey = null
    this.editor.getEditorState().read(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return

      const anchorNode = selection.anchor.getNode()
      let current = anchorNode

      while (current) {
        const parent = current.getParent()
        if (!parent) break

        if (parent === $getRoot()) {
          blockKey = current.getKey()
          break
        }

        if ($isListItemNode(current)) {
          blockKey = current.getKey()
          break
        }

        current = parent
      }
    })
    return blockKey
  }

  // -- Keyboard handlers ------------------------------------------------------

  // Escape uses Lexical command since it fires reliably even with selection
  #registerEscapeHandler() {
    this.#cleanupFns.push(
      this.editor.registerCommand(KEY_ESCAPE_COMMAND, this.#handleEscape.bind(this), COMMAND_PRIORITY_HIGH)
    )
  }

  // Document-level keydown listener for block-select mode. Lexical's command
  // system doesn't dispatch key commands when selection is null, so we use a
  // direct listener. Registered on document (not the editor element) because
  // Lexical may blur the editor during reconciliation when selection is null,
  // which would prevent element-level listeners from firing.
  #registerDirectKeydownHandler() {
    const handler = this.#handleKeydown.bind(this)
    document.addEventListener("keydown", handler, true)
    this.#cleanupFns.push(() => {
      document.removeEventListener("keydown", handler, true)
    })
  }

  #isPromptOpen() {
    // lexxy-prompt tracks visibility via the popoverElement's
    // .lexxy-prompt-menu--visible class, not an [open] attribute. The popover
    // is appended to lexxy-editor (not inside lexxy-prompt), so query from
    // the editor element directly. Mirror the prompt's own `get open()` getter
    // so Escape and other keys don't enter block-select while a popover is
    // showing.
    return !!this.editorElement.querySelector(".lexxy-prompt-menu--visible")
  }

  #handleKeydown(event) {
    if (!this.editor) return

    // Ignore shortcuts from other editors, dialogs and attachment controls.
    // In particular, Escape belongs to the caption field or toolbar first.
    if (!this.root?.contains(event.target)) return
    if (event.target.closest("input, textarea, select, button")) return

    // ⌘⇧X strikethrough in both edit and block select modes
    // (Lexical doesn't register this shortcut — only the toolbar button works)
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && (event.key === "x" || event.key === "X")) {
      event.preventDefault()
      event.stopPropagation()
      if (this.isBlockSelectMode) {
        this.#applyInlineFormat("strikethrough")
      } else {
        this.editor.dispatchCommand(FORMAT_TEXT_COMMAND, "strikethrough")
      }
      return
    }

    if (!this.isBlockSelectMode) return
    if (this.#isPromptOpen()) return

    switch (event.key) {
      case "ArrowUp": {
        event.preventDefault()
        event.stopPropagation()
        if (!this.#focusKey && this.#deleteNeighbors) {
          // After a delete with no selection, pick the block above the deletion
          const key = this.#deleteNeighbors.prev || this.#deleteNeighbors.next
          if (key) this.#selectBlock(key)
          this.#deleteNeighbors = null
        } else {
          const navKeys = this.#getNavigableBlockKeys()
          let prevKey = this.#getPreviousBlockKey(this.#focusKey, navKeys)
          // When contracting upward through a parent+children group that
          // was selected as a unit (via shift+down), skip the entire group
          // so it deselects atomically — not one child at a time.
          if (prevKey && event.shiftKey && !this.#isExtendingAway("up")) {
            // Check if prevKey belongs to a parent group that's also selected
            const parentOfPrev = this.#getTopmostSelectedParentKey(prevKey)
            if (parentOfPrev) {
              // Jump to the item before the parent to deselect the whole group
              const beforeParent = this.#getPreviousBlockKey(parentOfPrev, navKeys)
              if (beforeParent) prevKey = beforeParent
            }
          }
          // Shift-extension treats quotes atomically: if prevKey lands
          // INSIDE a quote the anchor isn't in, jump to the quote's own
          // key instead of stepping into its last descendant. When the
          // quote is a Notion-style quote-as-container (its parent is an
          // LI that's itself a list child), prefer the wrapping LI so the
          // selection highlight lands on the list item, not the inner
          // blockquote — otherwise the user sees a mid-sized highlight
          // redundant with the LI's own wrapper highlight.
          if (prevKey && event.shiftKey) {
            const anchorQuote = this.#containingQuoteKey(this.#anchorKey)
            let guard = 20
            while (prevKey && guard-- > 0) {
              const q = this.#containingQuoteKey(prevKey)
              if (!q || q === anchorQuote) break
              prevKey = this.#quoteSelectionKey(q)
            }
          }
          if (prevKey) {
            this.#selectBlock(prevKey, event.shiftKey)
            this.#scrollBlockIntoView(prevKey)
          }
        }
        break
      }

      case "ArrowDown": {
        event.preventDefault()
        event.stopPropagation()
        if (!this.#focusKey && this.#deleteNeighbors) {
          // After a delete with no selection, pick the block below the deletion
          const key = this.#deleteNeighbors.next || this.#deleteNeighbors.prev
          if (key) this.#selectBlock(key)
          this.#deleteNeighbors = null
        } else {
          const navKeys = this.#getNavigableBlockKeys()
          let nextKey = this.#getNextBlockKey(this.#focusKey, navKeys)
          // When extending selection downward (Shift+Arrow):
          // 1. Skip past already-selected items (e.g., children of a parent
          //    that was selected non-shift).
          // 2. If landing on a parent, jump focus to its last descendant so
          //    the entire subtree is included in the range selection.
          // When contracting (moving back toward anchor), deselect one at a time.
          if (nextKey && event.shiftKey && this.#isExtendingAway("down")) {
            // Skip past already-selected items to find the first unselected one
            while (nextKey && this.#selectedBlockKeys.has(nextKey)) {
              const after = this.#getNextBlockKey(nextKey, navKeys)
              if (!after) break
              nextKey = after
            }
            // If we ended on a still-selected key (hit end of list), there's
            // nowhere to extend — skip the descendant jump entirely
            if (!this.#selectedBlockKeys.has(nextKey)) {
              const lastDesc = this.#getLastDescendantKey(nextKey)
              if (lastDesc) nextKey = lastDesc
            }
          }
          // Shift-extension treats quotes atomically: if nextKey lands
          // INSIDE a quote the anchor isn't in, skip forward past the
          // entire quote subtree.
          if (nextKey && event.shiftKey) {
            const anchorQuote = this.#containingQuoteKey(this.#anchorKey)
            let guard = 50
            while (nextKey && guard-- > 0) {
              const q = this.#containingQuoteKey(nextKey)
              if (!q || q === anchorQuote) break
              // Walk forward until we land outside quote q.
              let candidate = this.#getNextBlockKey(nextKey, navKeys)
              while (candidate) {
                if (this.#containingQuoteKey(candidate) !== q) break
                candidate = this.#getNextBlockKey(candidate, navKeys)
              }
              if (!candidate) { nextKey = null; break }
              nextKey = candidate
            }
          }
          if (nextKey) {
            this.#selectBlock(nextKey, event.shiftKey)
            this.#scrollBlockIntoView(nextKey)
          }
        }
        break
      }

      case "Enter":
        event.preventDefault()
        event.stopPropagation()
        this.#handleEnter()
        break

      case "Backspace":
      case "Delete":
        event.preventDefault()
        event.stopPropagation()
        this.#handleDelete()
        break

      case "d":
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
          this.#handleDuplicate()
        }
        break

      case "a":
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
          this.#handleSelectAll()
        }
        break

      case "c":
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
          this.#copySelectedBlocks()
        }
        break

      case "x":
        // Cmd+Shift+X (strikethrough) is handled above the block-select guard,
        // so here we only see Cmd+X without shift — the cut shortcut.
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          this.#cutSelectedBlocks()
        }
        break

      case "v":
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
          this.#pasteBlocksFromClipboard()
        }
        break

      case "b":
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
          this.#applyInlineFormat("bold")
        }
        break

      case "i":
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
          this.#applyInlineFormat("italic")
        }
        break

      case "u":
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
          this.#applyInlineFormat("underline")
        }
        break

      // x/X (strikethrough) handled before the block-select guard above

      case "k":
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          event.stopPropagation()
        }
        break

    }
  }

  #handleEscape(event) {
    if (this.#isPromptOpen()) return false

    if (this.isBlockSelectMode) {
      // Block-select → exit and blur the editor. The next Esc will bubble
      // to the parent (slide-over/modal close) since the editor isn't focused.
      this.#exitBlockSelectMode()
      this.editor.update(() => { $setSelection(null) })
      this.root?.blur()
      return true
    }

    // NodeSelection (e.g. clicked attachment shows blue outline) → clear it
    // before falling through to block-select. Without this, Esc on a clicked
    // attachment would jump straight to block-select, which feels surprising.
    let hasNodeSelection = false
    this.editor.getEditorState().read(() => {
      hasNodeSelection = $isNodeSelection($getSelection())
    })
    if (hasNodeSelection) {
      this.editor.update(() => { $setSelection(null) })
      this.root?.blur()
      return true
    }

    // Edit mode → enter block-select on the current block
    const blockKey = this.#getBlockKeyContainingCursor()
    if (blockKey) {
      this.enterBlockSelectMode(blockKey)
      return true
    }

    return false
  }

  #handleEnter() {
    const targetKey = this.#focusKey
    this.#exitBlockSelectMode()

    if (targetKey) {
      this.editor.update(() => {
        const node = $getNodeByKey(targetKey)
        if (node) {
          if (node.selectEnd) {
            node.selectEnd()
          } else if (node.select) {
            node.select()
          }
        }
      })
    }

    this.editor.focus()
  }

  #handleDelete() {
    // Remember position in the document so arrow keys know where to start.
    // Find the neighbors BEFORE deleting.
    const allKeys = this.#getDocumentOrderBlockKeys()
    const keyIdx = new Map(allKeys.map((k, i) => [ k, i ]))
    const selectedSet = new Set(this.#selectedBlockKeys)
    let nextKey = null
    let prevKey = null

    let lastSelectedIdx = -1
    let firstSelectedIdx = allKeys.length
    for (const key of selectedSet) {
      const idx = keyIdx.get(key)
      if (idx == null) continue
      if (idx > lastSelectedIdx) lastSelectedIdx = idx
      if (idx < firstSelectedIdx) firstSelectedIdx = idx
    }
    for (let i = lastSelectedIdx + 1; i < allKeys.length; i++) {
      if (!selectedSet.has(allKeys[i])) { nextKey = allKeys[i]; break }
    }
    for (let i = firstSelectedIdx - 1; i >= 0; i--) {
      if (!selectedSet.has(allKeys[i])) { prevKey = allKeys[i]; break }
    }

    this.editor.update(() => {
      for (const key of this.#selectedBlockKeys) {
        const node = $getNodeByKey(key)
        if (!node) continue

        const root = $getRoot()
        if (root.getChildrenSize() <= 1 && node.getParent() === root) continue

        // For list items, walk up to find the highest ancestor that would
        // become empty if we delete this node. This cleanly removes the
        // entire nesting chain (li → ul → structural-wrapper li → ul → ...)
        // without leaving phantom empty items from Lexical's normalizer.
        const target = this.#findHighestRemovableAncestor(node, root)
        target.remove()
      }
    })

    // Stay in block select mode with NO selection — the user picks
    // the direction with arrow keys (like Notion). Store the position
    // so Up/Down know where to start from.
    this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
    this.#selectedBlockKeys.clear()
    this.#anchorKey = null
    this.#focusKey = null
    this.#deleteNeighbors = { next: nextKey, prev: prevKey }
    this.#syncSelectionClasses()
  }

  #handleSelectAll() {
    // Select all visible blocks. For lists, select the individual LIs
    // (not the invisible UL/OL container) so each item gets its own
    // selection highlight.
    const allKeys = this.#getNavigableBlockKeys()

    if (allKeys.length > 0) {
      this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
      this.#selectedBlockKeys = new Set(allKeys)
      this.#anchorKey = allKeys[0]
      this.#focusKey = allKeys[allKeys.length - 1]
      this.#syncSelectionClasses()
    }
  }

  // Apply color to ALL text nodes in all selected blocks (and their children).
  // Skips code blocks. Pass null values to remove color.
  #applyColorToSelectedBlocks(styleProp, value) {
    const scrollY = window.scrollY

    this.#selectionHistory.push()

    this.editor.update(() => {
      const keys = [ ...this.#selectedBlockKeys ]
      for (const key of keys) {
        const node = $getNodeByKey(key)
        if (!node) continue

        const textNodes = this.#getAllTextNodesForItem(node)

        for (const t of textNodes) {
          const existing = { ...getStyleObjectFromCSS(t.getStyle() || "") }
          if (value) {
            existing[styleProp] = value
          } else {
            delete existing.color
            delete existing["background-color"]
          }
          t.setStyle(getCSSFromStyleObject(existing))
        }
      }
    }, { tag: HISTORY_PUSH_TAG })

    queueMicrotask(() => window.scrollTo(window.scrollX, scrollY))

    requestAnimationFrame(() => this.#syncSelectionClasses())
  }

  #applyInlineFormat(format) {
    this.#selectionHistory.push()
    this.#withTemporarySelection(() => {
      this.editor.dispatchCommand(FORMAT_TEXT_COMMAND, format)
    })
  }

  // Create a temporary RangeSelection over selected blocks, run the callback,
  // then restore null selection for block select mode.
  #withTemporarySelection(callback) {
    this.editor.update(() => {
      const keys = [ ...this.#selectedBlockKeys ]
      if (keys.length === 0) return

      const firstNode = $getNodeByKey(keys[0])
      const lastNode = $getNodeByKey(keys[keys.length - 1])
      if (!firstNode) return

      // Select from start of first block to end of last block.
      // We must avoid calling lastNode.selectEnd() because it creates a
      // new RangeSelection (replacing the one from selectStart). Instead,
      // set the focus point directly on the existing selection.
      firstNode.selectStart()
      const selection = $getSelection()
      if ($isRangeSelection(selection) && lastNode) {
        const lastDescendant = lastNode.getLastDescendant()
        if (lastDescendant) {
          const endOffset = $isElementNode(lastDescendant)
            ? lastDescendant.getChildrenSize()
            : lastDescendant.getTextContentSize()
          selection.focus.set(
            lastDescendant.getKey(),
            endOffset,
            $isElementNode(lastDescendant) ? "element" : "text"
          )
        } else {
          selection.focus.set(lastNode.getKey(), lastNode.getChildrenSize(), "element")
        }
      }

      callback()

      $setSelection(null)
    }, { tag: HISTORY_MERGE_TAG })

    this.#syncAndRefocus()
  }

  #handleDuplicate() {
    this.#selectionHistory.push()
    this.editor.update(() => {
      const allKeys = this.#getDocumentOrderBlockKeys()
      const keyIdx = new Map(allKeys.map((k, i) => [ k, i ]))
      const rootKeys = this.#filterToRootKeys([ ...this.#selectedBlockKeys ])
      rootKeys.sort((a, b) => keyIdx.get(a) - keyIdx.get(b))

      const newKeys = []
      // Insert clones after the LAST root key (+ its wrapper) so the group stays together
      const lastRoot = $getNodeByKey(rootKeys[rootKeys.length - 1])
      let insertAfterNode = lastRoot
      // Skip past structural wrapper if present
      const lastWrapper = insertAfterNode?.getNextSibling()
      if (lastWrapper && $isListItemNode(lastWrapper) && $isStructuralWrapper(lastWrapper)) {
        insertAfterNode = lastWrapper
      }

      for (const key of rootKeys) {
        const node = $getNodeByKey(key)
        if (!node) continue

        // Clone the node (and its structural wrapper children if any)
        const clone = $parseSerializedNode(this.#exportNodeWithChildren(node))
        const ownWrapper = this.#getOwnStructuralWrapper(node)
        let wrapperClone = null
        if (ownWrapper) {
          wrapperClone = $parseSerializedNode(this.#exportNodeWithChildren(ownWrapper))
        }

        if (insertAfterNode) {
          try {
            insertAfterNode.insertAfter(clone)
            if (wrapperClone) clone.insertAfter(wrapperClone)
            insertAfterNode = wrapperClone || clone
          } catch (_) {
            // Fallback: insert at root level
            const root = $getRoot()
            root.append(clone)
            insertAfterNode = clone
          }
        }
        newKeys.push(clone.getKey())
        // Also collect cloned children keys for selection
        if (wrapperClone) {
          function collectKeys(n) {
            if ($isListItemNode(n) && !$isStructuralWrapper(n)) newKeys.push(n.getKey())
            if ($isElementNode(n)) n.getChildren().forEach(collectKeys)
          }
          collectKeys(wrapperClone)
        }
      }

      // Select the duplicated blocks
      if (newKeys.length > 0) {
        this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
        this.#selectedBlockKeys = new Set(newKeys)
        this.#anchorKey = newKeys[0]
        this.#focusKey = newKeys[newKeys.length - 1]
      }
    }, { tag: HISTORY_MERGE_TAG })

    this.#syncAndRefocus()
  }

  // -- Clipboard (block-select copy/cut/paste) --------------------------------
  //
  // Block-select mode runs with Lexical's selection set to null, so the
  // browser won't dispatch native copy/cut/paste events on the focused
  // contenteditable (empty document Selection → no clipboard event). Instead
  // we intercept Cmd+C / Cmd+X / Cmd+V in the block-select keydown switch
  // and drive the system clipboard through navigator.clipboard.
  //
  // Round-trip within Lexxy uses a Lexical-JSON payload base64-encoded into
  // a <div data-lexxy-blocks> wrapper around the HTML — the same pattern
  // Notion/Google Docs use. External apps ignore the data attribute and
  // get the inner HTML (and a plain-text fallback) directly.

  async #copySelectedBlocks() {
    if (this.#selectedBlockKeys.size === 0) return
    const payload = this.#buildClipboardPayload()
    if (!payload) return
    await this.#writeClipboardPayload(payload)
  }

  async #cutSelectedBlocks() {
    if (this.#selectedBlockKeys.size === 0) return
    const payload = this.#buildClipboardPayload()
    if (!payload) return
    await this.#writeClipboardPayload(payload)
    this.#handleDelete()
  }

  async #pasteBlocksFromClipboard() {
    const { html, text } = await this.#readClipboardPayload()
    if (!html && !text) return

    const lexxyJson = html ? this.#extractLexxyJsonFromHtml(html) : null
    if (lexxyJson) {
      this.#insertBlocksFromJson(lexxyJson)
    } else if (html) {
      this.#insertBlocksFromHtml(html)
    } else if (text) {
      this.#insertBlocksFromPlainText(text)
    }
  }

  async #writeClipboardPayload({ html, text }) {
    if (!navigator.clipboard) return

    try {
      if (typeof window.ClipboardItem !== "undefined" && navigator.clipboard.write) {
        const item = new window.ClipboardItem({
          "text/html": new Blob([ html ], { type: "text/html" }),
          "text/plain": new Blob([ text ], { type: "text/plain" })
        })
        await navigator.clipboard.write([ item ])
        return
      }
    } catch (_) { /* fall through to text-only write */ }

    try {
      await navigator.clipboard.writeText(text)
    } catch (_) { /* clipboard write denied; nothing more we can do */ }
  }

  async #readClipboardPayload() {
    if (!navigator.clipboard) return { html: null, text: null }

    try {
      if (navigator.clipboard.read) {
        const items = await navigator.clipboard.read()
        let html = null
        let text = null
        for (const item of items) {
          if (!html && item.types.includes("text/html")) {
            html = await (await item.getType("text/html")).text()
          }
          if (!text && item.types.includes("text/plain")) {
            text = await (await item.getType("text/plain")).text()
          }
        }
        return { html, text }
      }
    } catch (_) { /* fall through to text-only read */ }

    try {
      const text = await navigator.clipboard.readText()
      return { html: null, text }
    } catch (_) {
      return { html: null, text: null }
    }
  }

  #extractLexxyJsonFromHtml(html) {
    const doc = parseHtml(html)
    const container = doc.querySelector("[data-lexxy-blocks]")
    const encoded = container?.getAttribute("data-lexxy-blocks")
    if (!encoded) return null
    try {
      return decodeURIComponent(escape(window.atob(encoded)))
    } catch (_) {
      return null
    }
  }

  // Serialize the selected root blocks (and any structural wrappers carrying
  // their children) into an HTML/text pair. The Lexical JSON for lossless
  // in-Lexxy round-trip is base64-embedded in a <div data-lexxy-blocks>
  // wrapper — external apps ignore the data attribute, Lexxy's paste
  // handler extracts and decodes it.
  //
  // Consecutive selected ListItemNodes sharing a parent ListNode are wrapped
  // in a synthetic ListNode so each top-level entry is a valid root-level
  // node (ListItems by themselves can't sit at the document root).
  #buildClipboardPayload() {
    const entries = []

    this.editor.getEditorState().read(() => {
      const allKeys = this.#getDocumentOrderBlockKeys()
      const keyIdx = new Map(allKeys.map((k, i) => [ k, i ]))
      const rootKeys = this.#filterToRootKeys([ ...this.#selectedBlockKeys ])
      rootKeys.sort((a, b) => (keyIdx.get(a) ?? 0) - (keyIdx.get(b) ?? 0))

      let currentListGroup = null // { parentKey, entry: { node, wrapper }, htmlParts, textParts, container }

      function flushListGroup() {
        if (!currentListGroup) return
        const { entry, container, textParts } = currentListGroup
        entries.push({
          json: entry,
          html: container.outerHTML,
          text: textParts.filter(Boolean).join("\n")
        })
        currentListGroup = null
      }

      for (const key of rootKeys) {
        const node = $getNodeByKey(key)
        if (!node) continue

        const wrapper = this.#getOwnStructuralWrapper(node)
        const parent = node.getParent()

        if ($isListItemNode(node) && $isListNode(parent)) {
          // Group into the parent list. Start a fresh group when the parent
          // list changes so sibling lists stay separate.
          const parentKey = parent.getKey()
          if (!currentListGroup || currentListGroup.parentKey !== parentKey) {
            flushListGroup()
            const listJson = parent.exportJSON()
            listJson.children = []
            const parentEl = this.editor.getElementByKey(parentKey)
            const container = parentEl
              ? parentEl.cloneNode(false)
              : document.createElement(parent.getListType() === "number" ? "ol" : "ul")
            currentListGroup = {
              parentKey,
              entry: { node: listJson, wrapper: null },
              container,
              textParts: []
            }
          }
          currentListGroup.entry.node.children.push(this.#exportNodeWithChildren(node))
          const nodeEl = this.editor.getElementByKey(key)
          if (nodeEl) {
            currentListGroup.container.appendChild(nodeEl.cloneNode(true))
            currentListGroup.textParts.push(nodeEl.innerText || nodeEl.textContent || "")
          }
          if (wrapper) {
            currentListGroup.entry.node.children.push(this.#exportNodeWithChildren(wrapper))
            const wrapperEl = this.editor.getElementByKey(wrapper.getKey())
            if (wrapperEl) {
              currentListGroup.container.appendChild(wrapperEl.cloneNode(true))
              currentListGroup.textParts.push(wrapperEl.innerText || wrapperEl.textContent || "")
            }
          }
          continue
        }

        flushListGroup()

        const nodeEl = this.editor.getElementByKey(key)
        const htmlParts = []
        const textParts = []
        if (nodeEl) {
          htmlParts.push(nodeEl.outerHTML)
          textParts.push(nodeEl.innerText || nodeEl.textContent || "")
        }
        if (wrapper) {
          const wrapperEl = this.editor.getElementByKey(wrapper.getKey())
          if (wrapperEl) {
            htmlParts.push(wrapperEl.outerHTML)
            textParts.push(wrapperEl.innerText || wrapperEl.textContent || "")
          }
        }
        entries.push({
          json: {
            node: this.#exportNodeWithChildren(node),
            wrapper: wrapper ? this.#exportNodeWithChildren(wrapper) : null
          },
          html: htmlParts.join(""),
          text: textParts.filter(Boolean).join("\n")
        })
      }

      flushListGroup()
    })

    if (entries.length === 0) return null

    const nodesJson = JSON.stringify({ version: 1, nodes: entries.map(e => e.json) })
    const encoded = window.btoa(unescape(encodeURIComponent(nodesJson)))
    const html = `<div data-lexxy-blocks="${encoded}">${entries.map(e => e.html).join("")}</div>`
    const text = entries.map(e => e.text).filter(Boolean).join("\n\n")

    return { html, text }
  }

  // Insert a previously serialized block payload at the current selection
  // position. Mirrors #handleDuplicate's placement logic: after the last
  // selected block (plus its wrapper); falls back to deleteNeighbors after
  // a cut, then to the document end.
  #insertBlocksFromJson(jsonString) {
    let parsed
    try { parsed = JSON.parse(jsonString) } catch (_) { return }
    if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) return

    this.#selectionHistory.push()
    this.editor.update(() => {
      const insertAfter = this.#resolveBlockPasteInsertionPoint()
      if (!insertAfter) return

      let cursor = insertAfter
      const newKeys = []

      function collectSelectableKeys(n, out) {
        if ($isListNode(n)) {
          n.getChildren().forEach(child => collectSelectableKeys(child, out))
          return
        }
        if ($isListItemNode(n) && $isStructuralWrapper(n)) {
          n.getChildren().forEach(child => collectSelectableKeys(child, out))
          return
        }
        out.push(n.getKey())
      }

      for (const entry of parsed.nodes) {
        const clone = $parseSerializedNode(entry.node)
        const wrapperClone = entry.wrapper ? $parseSerializedNode(entry.wrapper) : null
        try {
          cursor.insertAfter(clone)
          if (wrapperClone) clone.insertAfter(wrapperClone)
          cursor = wrapperClone || clone
        } catch (_) {
          const root = $getRoot()
          root.append(clone)
          if (wrapperClone) clone.insertAfter(wrapperClone)
          cursor = wrapperClone || clone
        }
        collectSelectableKeys(clone, newKeys)
        if (wrapperClone) collectSelectableKeys(wrapperClone, newKeys)
      }

      if (newKeys.length > 0) {
        this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
        this.#selectedBlockKeys = new Set(newKeys)
        this.#anchorKey = newKeys[0]
        this.#focusKey = newKeys[newKeys.length - 1]
        this.#deleteNeighbors = null
      }
    }, { tag: HISTORY_PUSH_TAG })

    this.#syncAndRefocus()
  }

  #insertBlocksFromHtml(html) {
    this.#selectionHistory.push()
    this.editor.update(() => {
      const insertAfter = this.#resolveBlockPasteInsertionPoint()
      if (!insertAfter) return

      // If the HTML was written by our own copy handler, the blocks live
      // inside a <div data-lexxy-blocks>; unwrap so $generateNodesFromDOM
      // sees them as siblings at the body root. Without this, the whole
      // selection comes through as a single wrapping ElementNode (or just
      // the first child, depending on Lexical's DOM-to-node mapping).
      const doc = parseHtml(html)
      const container = doc.querySelector("[data-lexxy-blocks]")
      if (container) {
        const body = doc.body
        body.innerHTML = ""
        while (container.firstChild) body.appendChild(container.firstChild)
      }

      const nodes = $generateNodesFromDOM(this.editor, doc)
      let cursor = insertAfter
      const newKeys = []
      function collectSelectableKeys(n, out) {
        if ($isListNode(n)) {
          n.getChildren().forEach(child => collectSelectableKeys(child, out))
          return
        }
        if ($isListItemNode(n) && $isStructuralWrapper(n)) {
          n.getChildren().forEach(child => collectSelectableKeys(child, out))
          return
        }
        out.push(n.getKey())
      }
      for (const node of nodes) {
        try {
          cursor.insertAfter(node)
          cursor = node
          collectSelectableKeys(node, newKeys)
        } catch (_) { /* skip nodes that can't sit at root level */ }
      }

      if (newKeys.length > 0) {
        this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
        this.#selectedBlockKeys = new Set(newKeys)
        this.#anchorKey = newKeys[0]
        this.#focusKey = newKeys[newKeys.length - 1]
        this.#deleteNeighbors = null
      }
    }, { tag: HISTORY_PUSH_TAG })

    this.#syncAndRefocus()
  }

  #insertBlocksFromPlainText(text) {
    const lines = text.split(/\r?\n/).filter(line => line.length > 0)
    if (lines.length === 0) return

    this.#selectionHistory.push()
    this.editor.update(() => {
      const insertAfter = this.#resolveBlockPasteInsertionPoint()
      if (!insertAfter) return

      let cursor = insertAfter
      const newKeys = []
      for (const line of lines) {
        const paragraph = $createParagraphNode()
        const textNode = $createTextNode(line)
        paragraph.append(textNode)
        cursor.insertAfter(paragraph)
        cursor = paragraph
        newKeys.push(paragraph.getKey())
      }

      if (newKeys.length > 0) {
        this.#previousSelectedKeys = new Set(this.#selectedBlockKeys)
        this.#selectedBlockKeys = new Set(newKeys)
        this.#anchorKey = newKeys[0]
        this.#focusKey = newKeys[newKeys.length - 1]
        this.#deleteNeighbors = null
      }
    }, { tag: HISTORY_PUSH_TAG })

    this.#syncAndRefocus()
  }

  // Find the node that new blocks should be inserted after. Must run inside
  // an editor.update/read scope.
  #resolveBlockPasteInsertionPoint() {
    const root = $getRoot()

    if (this.#selectedBlockKeys.size > 0) {
      const allKeys = this.#getDocumentOrderBlockKeys()
      const keyIdx = new Map(allKeys.map((k, i) => [ k, i ]))
      const rootKeys = this.#filterToRootKeys([ ...this.#selectedBlockKeys ])
      rootKeys.sort((a, b) => (keyIdx.get(a) ?? 0) - (keyIdx.get(b) ?? 0))
      const lastKey = rootKeys[rootKeys.length - 1]
      const lastNode = $getNodeByKey(lastKey)
      if (lastNode) {
        const wrapper = this.#getOwnStructuralWrapper(lastNode)
        return wrapper || lastNode
      }
    }

    if (this.#deleteNeighbors) {
      const prev = this.#deleteNeighbors.prev && $getNodeByKey(this.#deleteNeighbors.prev)
      if (prev) {
        const wrapper = this.#getOwnStructuralWrapper(prev)
        return wrapper || prev
      }
      const next = this.#deleteNeighbors.next && $getNodeByKey(this.#deleteNeighbors.next)
      if (next) {
        const prevSibling = next.getPreviousSibling()
        if (prevSibling) return prevSibling
      }
    }

    return root.getLastChild()
  }

  // Recursively serialize a node and its children. Lexical's exportJSON()
  // only serializes the node itself (children: []), so we must walk the
  // tree to produce a JSON structure that $parseSerializedNode can recreate.
  #exportNodeWithChildren(node) {
    const json = node.exportJSON()
    if ($isElementNode(node)) {
      json.children = node.getChildren().map(child => this.#exportNodeWithChildren(child))
    }
    return json
  }

  // Sync selection classes after a block action. The document-level keydown
  // listener doesn't depend on focus, so no re-focus is needed.
  #syncAndRefocus() {
    requestAnimationFrame(() => {
      this.#syncSelectionClasses()
    })
  }

  #filterToRootKeys(selectedKeys) {
    const keySet = new Set(selectedKeys)
    const rootKeys = []

    this.editor.getEditorState().read(() => {
      for (const key of selectedKeys) {
        const node = $getNodeByKey(key)
        if (!node) continue

        // Walk up through list structure to check if any ancestor is also selected
        let isChild = false
        let current = node.getParent()
        while (current) {
          if ($isListItemNode(current) && $isStructuralWrapper(current)) {
            // Found a structural wrapper — check if the item BEFORE it is selected
            const textItem = current.getPreviousSibling()
            if (textItem && keySet.has(textItem.getKey())) {
              isChild = true
              break
            }
          }
          current = current.getParent()
        }

        if (!isChild) {
          rootKeys.push(key)
        }
      }
    })

    return rootKeys
  }

  // When a parent item has selected children, set a CSS variable on the parent
  // so its ::after covers the entire parent+children area as one rectangle.
  // Measures actual DOM positions so it works regardless of margins/padding.
  //
  // Context-aware height: flat-level parents use larger extensions (matching
  // flat-list 32px edge items), deeply nested parents use 30px uniform pitch.
  #syncParentSelectionHeight() {
    // Clear previous parent height variables and flush-top class
    for (const el of this.#parentHeightElements) {
      el.style.removeProperty("--parent-selection-height")
    }
    this.#parentHeightElements.clear()
    for (const el of this.#flushTopElements) {
      el.classList.remove("lexxy-editor__block--flush-top")
    }
    this.#flushTopElements.clear()

    for (const key of this.#selectedBlockKeys) {
      const el = this.editor.getElementByKey(key)
      if (!el || el.tagName !== "LI") continue

      const wrapper = el.nextElementSibling
      if (!wrapper?.classList.contains(NESTED_LISTITEM_CLASS)) continue
      if (!wrapper.querySelector(`.${BLOCK_SELECTED_CLASS}`)) continue

      // Deeply nested = inside a structural wrapper (not a root-level item).
      const isDeeplyNested = !!el.closest(`li.${NESTED_LISTITEM_CLASS}`)

      // Read the parent's actual computed ::after top to determine topExt.
      // CSS rules (position-sensitive, mixed-list) may set -2px, -4px, or -6px.
      // Reading the computed value avoids mismatches between JS and CSS.
      const isFirst = el === el.parentElement.firstElementChild && !isDeeplyNested
      const parentAfterTop = parseFloat(getComputedStyle(el, "::after").top)
      let topExt = !isNaN(parentAfterTop) ? Math.abs(parentAfterTop) : (isFirst ? 6 : 2)

      // If the previous sibling is a wrapper with a selected child whose
      // parent is NOT selected, reduce topExt to 0 to leave a 2px gap
      // (child extends 4px below + 0 top + 6px margin = 2px visual gap).
      const prevSib = el.previousElementSibling
      if (prevSib?.classList.contains(NESTED_LISTITEM_CLASS)) {
        const prevParent = prevSib.previousElementSibling
        if (!prevParent?.classList.contains(BLOCK_SELECTED_CLASS) &&
            prevSib.querySelector(`.${BLOCK_SELECTED_CLASS}`)) {
          topExt = 0
          el.classList.add("lexxy-editor__block--flush-top")
          this.#flushTopElements.add(el)
        }
      }

      const parentRect = el.getBoundingClientRect()

      // Parent ::after bottom lands at the same spot the last-selected
      // descendant's individual highlight-bottom would: the descendant's
      // box.bottom + the descendant's computed bottomReach (halfway to
      // its next structural block in document order, including anything
      // past the wrapper). That way the parent-takeover highlight stays
      // in-sync with the leaf-reach system — switching between "parent
      // selected + deep child selected" and "only the deep child
      // selected" doesn't shift where the bottom edge of the fill lands.
      //
      // Fallback to wrapper.bottom + 4 when no descendant is selected
      // (shouldn't happen given the :has check above, but be defensive).
      const selectedChildren = wrapper.querySelectorAll(`.${BLOCK_SELECTED_CLASS}`)
      let bottom
      if (selectedChildren.length > 0) {
        const lastChild = selectedChildren[selectedChildren.length - 1]
        const { bottomReach } = this.#computeLeafReach(lastChild)
        bottom = lastChild.getBoundingClientRect().bottom + (bottomReach ?? 4)
      } else {
        bottom = wrapper.getBoundingClientRect().bottom + 4
      }

      const height = (bottom - parentRect.top) + topExt
      el.style.setProperty("--parent-selection-height", `${height}px`)
      this.#parentHeightElements.add(el)
    }

  }

  // Compute each selected leaf's ::after top/bottom as halfway-to-neighbor
  // (pre-determined from DOM layout, not dependent on which neighbors are
  // selected). The result: the leaf's highlight size is stable as selection
  // grows — when its neighbor is selected too, the two meet at the context's
  // target gap (2px for plain-text lists, 4px for mixed lists and non-list
  // blocks); when the neighbor is unselected, the leaf extends to the
  // midpoint between boxes (visible gap = (distance + targetGap) / 2). The
  // trade-off: slightly larger visible gap to unselected neighbors, in
  // exchange for consistent heights. Parent-takeover highlight (via
  // --parent-selection-height) re-uses this same reach math so it lands
  // exactly where the last child's individual highlight would.
  #syncLeafInsets() {
    for (const el of this.#isolatedLeafElements) {
      el.style.removeProperty("--leaf-top-inset")
      el.style.removeProperty("--leaf-bottom-inset")
      el.classList.remove("lexxy-editor__block--isolated-leaf")
    }
    this.#isolatedLeafElements.clear()

    for (const key of this.#selectedBlockKeys) {
      const el = this.editor.getElementByKey(key)
      if (!el) continue
      if (!this.#isLeafCandidate(el)) continue

      // Skip leaves whose highlight is covered by an ancestor's parent-
      // selection-height (::after is display:none via CSS); setting insets
      // would be wasted work.
      if (this.#hasSelectedAncestor(el)) continue

      const { topReach, bottomReach } = this.#computeLeafReach(el)
      if (topReach !== null) el.style.setProperty("--leaf-top-inset", `-${topReach}px`)
      if (bottomReach !== null) el.style.setProperty("--leaf-bottom-inset", `-${bottomReach}px`)

      if (topReach !== null || bottomReach !== null) {
        el.classList.add("lexxy-editor__block--isolated-leaf")
        this.#isolatedLeafElements.add(el)
      }
    }
  }

  // Elements the leaf-reach system governs. Excludes structural wrappers
  // (handled via parent-selection-height), horizontal-divider (fixed inset
  // pinned to its box), and table-wrapper (uses background-color on box,
  // ::after is display:none). Includes list items and attachment figures
  // since those use ::after for the highlight and benefit from uniform
  // 4px-meet behavior with their neighbors.
  #isLeafCandidate(el) {
    if (el.classList.contains(NESTED_LISTITEM_CLASS)) return false
    if (el.classList.contains("horizontal-divider")) return false
    if (el.classList.contains("lexxy-content__table-wrapper")) return false
    if (el.tagName === "LI") return true
    if (el.tagName === "FIGURE" && el.classList.contains("attachment")) return true
    if (el.classList.contains("attachment-gallery")) return true
    return false
  }

  // Halfway-to-neighbor reach for a block in document order.
  // - Adjacent blocks are found by walking out to the nearest structural
  //   sibling, descending into wrapper li's to the nearest actual leaf
  //   on the side we're measuring from.
  // - Distance is the raw pixel gap between the two boxes (trapped margins
  //   from BFCs are included in the wrapper's box height, so they count).
  // - Reach = (distance - targetGap) / 2. Both sides compute from the
  //   same distance, so when both extend, they meet at targetGap. When
  //   only one side has a highlight, visible gap = distance - reach
  //   = (distance + targetGap) / 2.
  // - targetGap is resolved per-pair by #targetGapBetween: 2px when both
  //   sides are plain-text LIs sharing the same parent list (tight
  //   Notion-style rhythm, works even inside a mixed list when the two
  //   adjacent items happen to both be plain text), 4px otherwise.
  // Returns {topReach, bottomReach} — either may be null if no neighbor
  // exists in that direction or if the distance is non-positive.
  #computeLeafReach(el) {
    const { prev, next } = this.#findAdjacentBlocks(el)
    const rect = el.getBoundingClientRect()
    let topReach = null, bottomReach = null
    if (prev) {
      const d = rect.top - prev.getBoundingClientRect().bottom
      if (d > 0) {
        const target = this.#targetGapBetween(prev, el)
        topReach = Math.max(0, (d - target) / 2)
      }
    }
    if (next) {
      const d = next.getBoundingClientRect().top - rect.bottom
      if (d > 0) {
        const target = this.#targetGapBetween(el, next)
        bottomReach = Math.max(0, (d - target) / 2)
      }
    }
    return { topReach, bottomReach }
  }

  // Target visible gap between two adjacent selected blocks.
  // - Same parent list: the pair shares a rhythm. Plain-text → plain-text
  //   = 2px (tight Notion rhythm), anything else = 4px (mixed rhythm).
  //   Captures Papa↔Quebec inside a wrapper's inner ul (wrapped → 4) and
  //   Tango↔Uniform at the outer OL (both plain → 2).
  // - Different parents: the pair crosses a structural wrapper boundary.
  //   Defaults to 4px (preserves wrapped-leaf rhythm when an individual
  //   deep leaf meets the next outer sibling). Special case: if the
  //   wrapper's outer-level owner is itself parent-taken-over (owner
  //   selected AND wrapper has selected descendants, forming a unified
  //   highlight), the effective pair becomes owner↔outer-sibling — if
  //   both are plain-text lis in the same outer list, use 2px. This is
  //   what makes Oscar's parent-takeover bottom land 2px above Tango.
  #targetGapBetween(a, b) {
    if (a?.parentElement === b?.parentElement) {
      return this.#isPlainTextLi(a) && this.#isPlainTextLi(b) ? 2 : 4
    }
    const wrapper = a?.closest?.(`li.${NESTED_LISTITEM_CLASS}`)
                 ?? b?.closest?.(`li.${NESTED_LISTITEM_CLASS}`)
    if (wrapper && this.#isOwnerParentTakenOver(wrapper)) {
      const owner = this.#wrapperOwner(wrapper)
      const outerSide = a?.closest?.(`li.${NESTED_LISTITEM_CLASS}`) === wrapper ? b : a
      if (this.#isPlainTextLi(owner) && this.#isPlainTextLi(outerSide)
          && owner.parentElement === outerSide.parentElement) {
        return 2
      }
    }
    return 4
  }

  // The outer-level content LI that "owns" a structural wrapper — i.e., the
  // LI that precedes the wrapper in the outer list. Skips hidden elements
  // and consecutive wrappers so deeply-nested structures resolve upward.
  #wrapperOwner(wrapper) {
    let owner = wrapper?.previousElementSibling
    while (owner) {
      const skippable = owner.classList?.contains(NESTED_LISTITEM_CLASS)
        || owner.classList?.contains("hidden")
        || owner.hidden
      if (!skippable && owner.tagName === "LI") return owner
      owner = owner.previousElementSibling
    }
    return null
  }

  // True iff the wrapper's content owner is currently in a parent-takeover
  // state: the owner is selected AND the wrapper has at least one selected
  // descendant. This is the same condition #syncParentSelectionHeight uses
  // to decide whether to set --parent-selection-height on the owner, so
  // classifying a pair by this condition keeps the two sides of the pair
  // (lastChild.bottomReach and Tango.topReach) agreed on the same target.
  #isOwnerParentTakenOver(wrapper) {
    const owner = this.#wrapperOwner(wrapper)
    if (!owner) return false
    if (!owner.classList.contains(BLOCK_SELECTED_CLASS)) return false
    return !!wrapper.querySelector(`.${BLOCK_SELECTED_CLASS}`)
  }

  #isPlainTextLi(el) {
    if (el?.tagName !== "LI") return false
    if (el.classList.contains(NESTED_LISTITEM_CLASS)) return false
    return !el.querySelector(
      ":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, " +
      ":scope > blockquote, :scope > figure, :scope > .horizontal-divider, " +
      ":scope > pre, :scope > code[data-language], :scope > .lexxy-content__table-wrapper"
    )
  }

  #hasSelectedAncestor(el) {
    let p = el.parentElement
    while (p && p !== this.root) {
      if (p.classList.contains(BLOCK_SELECTED_CLASS)) return true
      p = p.parentElement
    }
    return false
  }

  // Walk out to the nearest VISIBLE structural sibling in each direction,
  // then descend into nested-listitem wrappers to reach the actual leaf on
  // the side facing `el`. Skips elements marked .hidden — these are
  // Lexical's provisional separator paragraphs between decorator nodes
  // and do not contribute a real visual boundary for the gap math; using
  // one as the reach target would measure against a zero-/near-zero-
  // height invisible box, giving asymmetric extensions between two
  // adjacent selected decorators.
  #findAdjacentBlocks(el) {
    function isSkippable(n) { return n?.classList.contains("hidden") }

    let node = el
    let prev = null
    while (node && node !== this.root) {
      let sib = node.previousElementSibling
      while (sib && isSkippable(sib)) sib = sib.previousElementSibling
      if (sib) { prev = sib; break }
      node = node.parentElement
    }
    node = el
    let next = null
    while (node && node !== this.root) {
      let sib = node.nextElementSibling
      while (sib && isSkippable(sib)) sib = sib.nextElementSibling
      if (sib) { next = sib; break }
      node = node.parentElement
    }
    return {
      prev: prev ? this.#descendToLastLeaf(prev) : null,
      next: next ? this.#descendToFirstLeaf(next) : null,
    }
  }

  #descendToLastLeaf(el) {
    while (el && el.classList.contains(NESTED_LISTITEM_CLASS)) {
      const innerLis = el.querySelectorAll(":scope > ul > li, :scope > ol > li")
      if (!innerLis.length) break
      el = innerLis[innerLis.length - 1]
    }
    return el
  }

  #descendToFirstLeaf(el) {
    while (el && el.classList.contains(NESTED_LISTITEM_CLASS)) {
      const firstLi = el.querySelector(":scope > ul > li, :scope > ol > li")
      if (!firstLi) break
      el = firstLi
    }
    return el
  }

  // -- Selection state snapshot/restore ---------------------------------------
  // Called by the SelectionHistory module (src/editor/block_selection/
  // selection_history.js) via its snapshot/restore callbacks. Kept here
  // because they mutate extension-private state (selectedBlockKeys, anchor,
  // focus, mode) that can't cleanly cross the module boundary.

  #snapshotSelectionState() {
    return {
      keys: new Set(this.#selectedBlockKeys),
      anchor: this.#anchorKey,
      focus: this.#focusKey,
      mode: this.#mode
    }
  }

  #restoreSelectionState(state) {
    if (state.mode === "block-select") {
      this.#mode = "block-select"
      this.root?.classList.add(BLOCK_SELECTION_ACTIVE_CLASS)
      this.#selectedBlockKeys = new Set(state.keys)
      this.#anchorKey = state.anchor
      this.#focusKey = state.focus
      this.editor.update(() => { $setSelection(null) })
      this.root?.focus({ preventScroll: true })
      this.#syncSelectionClasses()
    } else {
      this.#exitBlockSelectMode()
    }
  }

  #countRealItems(listNode) {
    let count = 0
    for (const child of listNode.getChildren()) {
      if ($isListItemNode(child) && !$isStructuralWrapper(child)) {
        count++
      }
    }
    return count
  }

  // Get the structural wrapper (children container) that immediately follows
  // a list item, if any. Returns null if the node has no children.
  #getOwnStructuralWrapper(node) {
    const next = node.getNextSibling()
    if (next && $isListItemNode(next) && $isStructuralWrapper(next)) {
      return next
    }
    return null
  }

  // Walk up from a node to find the highest ancestor that would become empty
  // if we delete this node. For a wrapped block in a nested list like:
  //   li(structural) → ul → li(structural) → ul → li(wraps HR) → figure
  // If the inner li is the only real item in its ul, and that ul is the only
  // child of its structural wrapper li, we can delete the outermost wrapper
  // instead — removing the entire empty chain in one shot.
  #findHighestRemovableAncestor(node, root) {
    let target = node

    while (true) {
      const parent = target.getParent()
      if (!parent || parent === root) break

      if ($isListNode(parent)) {
        // Is this the only real (non-structural) item in the list?
        if (this.#countRealItems(parent) <= 1) {
          // The list would be empty — check if we can remove its wrapper too
          const wrapper = parent.getParent()
          if (wrapper && $isListItemNode(wrapper) && wrapper !== root) {
            target = wrapper
            continue // keep walking up
          }
          // List is a root child — remove the whole list
          target = parent
        }
        break
      } else if ($isListItemNode(parent)) {
        // Node is content inside a list item — can we remove the whole item?
        // Only if it has no other meaningful content (just this node)
        const siblings = parent.getChildren().filter(c => !$isListNode(c))
        if (siblings.length <= 1) {
          target = parent
          continue // keep walking up
        }
        break
      } else {
        break
      }
    }

    return target
  }

  // -- Format/highlight command interception ----------------------------------

  // Intercept FORMAT_TEXT_COMMAND in block-select mode — toolbar buttons
  // dispatch this directly but there's no Lexical selection to apply to.
  // We handle it by creating a temporary selection before re-dispatching.
  #registerBlockSelectFormatHandler() {
    this.#cleanupFns.push(
      this.editor.registerCommand(FORMAT_TEXT_COMMAND, (format) => {
        if (!this.isBlockSelectMode) return false
        // Don't re-dispatch — directly create selection and apply the format
        // within a single editor.update() to avoid recursive command dispatch.
        // Save scroll position — selectStart() causes Lexical to set DOM
        // selection which triggers browser scroll-into-view.
        const scrollY = window.scrollY
        this.editor.update(() => {
          const keys = [ ...this.#selectedBlockKeys ]
          if (keys.length === 0) return
          const firstNode = $getNodeByKey(keys[0])
          const lastNode = $getNodeByKey(keys[keys.length - 1])
          if (!firstNode) return
          firstNode.selectStart()
          const selection = $getSelection()
          if ($isRangeSelection(selection) && lastNode) {
            const lastDescendant = lastNode.getLastDescendant()
            if (lastDescendant) {
              const endOffset = $isElementNode(lastDescendant)
                ? lastDescendant.getChildrenSize()
                : lastDescendant.getTextContentSize()
              selection.focus.set(lastDescendant.getKey(), endOffset, $isElementNode(lastDescendant) ? "element" : "text")
            }
          }
          selection?.formatText(format)
          $setSelection(null)
        })
        // Restore scroll after Lexical's DOM reconciliation
        queueMicrotask(() => window.scrollTo(window.scrollX, scrollY))
        this.root?.focus({ preventScroll: true })
        requestAnimationFrame(() => this.#syncSelectionClasses())
        return true
      }, COMMAND_PRIORITY_CRITICAL),

      // Intercept highlight commands so the toolbar dropdown works in
      // block-select mode (where there's no Lexical range selection).
      this.editor.registerCommand(TOGGLE_HIGHLIGHT_COMMAND, (styles) => {
        if (!this.isBlockSelectMode) return false

        for (const [ prop, value ] of Object.entries(styles || {})) {
          if (value) {
            this.#applyColorToSelectedBlocks(prop, value)
          } else {
            this.#applyColorToSelectedBlocks(null, null)
          }
        }

        this.root?.focus({ preventScroll: true })
        return true
      }, COMMAND_PRIORITY_CRITICAL),

      this.editor.registerCommand(REMOVE_HIGHLIGHT_COMMAND, () => {
        if (!this.isBlockSelectMode) return false
        this.#applyColorToSelectedBlocks(null, null)
        this.root?.focus({ preventScroll: true })
        return true
      }, COMMAND_PRIORITY_CRITICAL)
    )
  }

  // Collect all text nodes for a block item, including any children carried
  // by its structural wrapper. Skips code blocks (they have their own syntax
  // colors). This is the primary entry point — use instead of calling
  // #collectTextNodes + #getOwnStructuralWrapper manually.
  #getAllTextNodesForItem(node) {
    const result = []
    this.#collectTextNodes(node, result)
    const ownWrapper = $isListItemNode(node) ? this.#getOwnStructuralWrapper(node) : null
    if (ownWrapper) this.#collectAllDescendantTextNodes(ownWrapper, result)
    return result
  }

  #collectTextNodes(node, result) {
    if ($isCodeNode(node)) return
    if ($isTextNode(node)) result.push(node)
    else if (node.getChildren) node.getChildren().forEach(c => this.#collectTextNodes(c, result))
  }

  #collectAllDescendantTextNodes(node, result) {
    if ($isCodeNode(node)) return
    if ($isTextNode(node)) { result.push(node); return }
    if (node.getChildren) {
      for (const child of node.getChildren()) {
        this.#collectAllDescendantTextNodes(child, result)
      }
    }
  }

  static MAX_NESTING_DEPTH = 10

  // -- Click handling ---------------------------------------------------------

  #registerClickHandler() {
    this.#cleanupFns.push(
      this.editor.registerCommand(CLICK_COMMAND, this.#handleClick.bind(this), COMMAND_PRIORITY_CRITICAL)
    )
  }

  #handleClick(event) {
    if (this.#isPromptOpen()) return false

    const rootElement = this.root
    if (!rootElement) return false

    const target = event.target
    if (!rootElement.contains(target)) {
      if (this.isBlockSelectMode) {
        this.#exitBlockSelectMode()
      }
      return false
    }

    const blockElement = this.#findBlockElementFromDOM(target)
    if (!blockElement) {
      if (this.isBlockSelectMode) {
        this.#exitBlockSelectMode()
      }
      return false
    }

    const editorRect = rootElement.getBoundingClientRect()
    const gutterThreshold = editorRect.left + 4
    const isGutterClick = event.clientX < gutterThreshold

    if (isGutterClick) {
      const nodeKey = getNodeKeyFromElement(blockElement)
      if (nodeKey) {
        if (event.shiftKey && this.isBlockSelectMode) {
          this.#selectBlock(nodeKey, true)
        } else {
          this.enterBlockSelectMode(nodeKey)
        }
        return true
      }
    }

    if (this.isBlockSelectMode) {
      this.#exitBlockSelectMode()
      return false
    }

    return false
  }

  #findBlockElementFromDOM(element) {
    const rootElement = this.root
    if (!rootElement) return null

    let current = element
    while (current && current !== rootElement) {
      if (current.parentElement === rootElement) return current
      if (current.tagName === "LI") return current
      current = current.parentElement
    }
    return null
  }

  // -- Utilities --------------------------------------------------------------

  #scrollBlockIntoView(nodeKey) {
    const el = this.editor.getElementByKey(nodeKey)
    if (el) {
      el.scrollIntoView({ block: "nearest", behavior: "smooth" })
    }
  }

  // -- Public API for drag-and-drop -------------------------------------------

  getSelectedBlockKeys() {
    return new Set(this.#selectedBlockKeys)
  }

  selectBlockByKey(nodeKey) {
    this.enterBlockSelectMode(nodeKey)
  }
}
