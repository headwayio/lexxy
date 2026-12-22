const options = new URLSearchParams(location.search)
for (const editor of document.querySelectorAll("lexxy-editor")) {
  for (const name of [ "block-editing", "mixed-lists", "slash-commands" ]) {
    if (options.has(name)) editor.setAttribute(name, "")
  }
}
