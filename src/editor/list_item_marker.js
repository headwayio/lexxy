import { $createListNode, $isListNode } from "@lexical/list"
import { $isStructuralWrapper } from "./block_helpers"

// Keep the marker in native HTML so copy, reload and collaboration agree.
// A nested list in a structural sibling belongs to the item before it.
export function $setItemMarker(item, type, start = 1) {
  const list = item.getParent()
  if (!$isListNode(list) || list.getListType() === type || list.getListType() === "check") return

  const rest = item.getNextSiblings()
  const group = [ item ]
  while ($isStructuralWrapper(rest[0])) group.push(rest.shift())

  if (rest.length) {
    const number = list.getListType() === "number" ? rest[0].getValue() : 1
    const tail = $createListNode(list.getListType(), number)
    list.insertAfter(tail)
    tail.append(...rest)
  }
  const changed = $createListNode(type, start)
  list.insertAfter(changed)
  changed.append(...group)
  if (list.isEmpty()) list.remove()
}
