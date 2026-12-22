import { $getNodeByKey, $getSelection, $isParagraphNode, $isRangeSelection, $isTextNode } from "lexical"
import { $isListItemNode, $isListNode } from "@lexical/list"
import { $setItemMarker } from "../list_item_marker"
export function registerListMarkerShortcuts(editor) {
  return editor.registerUpdateListener(({ tags, dirtyLeaves, editorState, prevEditorState }) => {
    if (tags.has("historic") || tags.has("collaboration")) return
    if (editor.isComposing()) return

    const selection = editorState.read($getSelection)
    if (!$isRangeSelection(selection) || !selection.isCollapsed()) return

    const anchorKey = selection.anchor.key
    const anchorOffset = selection.anchor.offset

    if (!dirtyLeaves.has(anchorKey)) return

    editorState.read(() => {
      const anchorNode = $getNodeByKey(anchorKey)
      if (!$isTextNode(anchorNode)) return

      // Only trigger inside list items
      const listItem = findParentListItem(anchorNode)
      if (!listItem) return

      // Must be the first text node in the list item (not inside a wrapped block)
      const parent = anchorNode.getParent()
      if (parent && !$isListItemNode(parent) && !$isParagraphNode(parent)) return

      const textContent = anchorNode.getTextContent()

      const marker = textContent.slice(0, anchorOffset)
      const list = listItem.getParent()
      if ($isListNode(list) && !anchorNode.getPreviousSibling() &&
          (parent === listItem || listItem.getFirstChild() === parent) &&
          ((list.getListType() === "bullet" && /^\d{1,9}\. $/.test(marker)) ||
           (list.getListType() === "number" && /^[-*+] $/.test(marker)))) {
        editor.update(() => {
          const text = $getNodeByKey(anchorKey)
          if (!$isTextNode(text) || !text.getTextContent().startsWith(marker)) return
          const item = findParentListItem(text)
          if (!item) return
          const number = parseInt(marker, 10)
          $setItemMarker(item, Number.isNaN(number) ? "bullet" : "number", number || 1)
          text.spliceText(0, marker.length, "", true)
        }, { tag: "history-push" })
        return
      }

    })
  })
}

function findParentListItem(node) {
  let current = node
  while (current) {
    if ($isListItemNode(current)) return current
    current = current.getParent()
  }
  return null
}
