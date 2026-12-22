import { test } from "../../test_helper.js"
import { assertBlockHtml } from "../../helpers/assertions.js"

const modifier = process.platform === "darwin" ? "Meta" : "Control"

test.beforeEach(async ({ page }) => {
  await page.goto("/?block-editing")
  await page.waitForSelector("lexxy-editor[connected]")
})

test("moves a divider into, through and back out of a list", async ({ editor, page }) => {
  await editor.setValue("<p>Before</p><hr><ul><li>A</li></ul><p>After</p>")
  await editor.select("Before")
  await page.keyboard.press("Escape")
  await page.keyboard.press("ArrowDown")
  const states = [
    "<hr><ul><li>A</li></ul>",
    "<ul><li><hr></li><li>A</li></ul>",
    "<ul><li>A<ul><li><hr></li></ul></li></ul>",
    "<ul><li>A</li><li><hr></li></ul>",
    "<ul><li>A</li></ul><hr>"
  ]
  for (const direction of [ "ArrowDown", "ArrowUp" ]) {
    for (const state of states.slice(1)) {
      await page.keyboard.press(`${modifier}+Shift+${direction}`)
      await assertBlockHtml(editor, "<p>Before</p>" + state + "<p>After</p>")
    }
    states.reverse()
  }
})
