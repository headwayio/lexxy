import { test } from "../../test_helper.js"
import { assertBlockHtml } from "../../helpers/assertions.js"

const modifier = process.platform === "darwin" ? "Meta" : "Control"

test.beforeEach(async ({ page }) => {
  await page.goto("/?block-editing")
  await page.waitForSelector("lexxy-editor[connected]")
})

test("changes only the selected item's marker from the block menu", async ({ editor, page }) => {
  await editor.setValue("<ul><li>First</li><li>Second</li><li>Last</li></ul>")
  await editor.select("Second")
  await page.keyboard.press("Escape")
  await page.keyboard.press(`${modifier}+/`)
  await page.locator("lexxy-block-actions").waitFor({ state: "visible" })
  await page.keyboard.press("ArrowRight")
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await assertBlockHtml(editor, "<ul><li>First</li></ul><ol><li>Second</li></ol><ul><li>Last</li></ul>")
})
