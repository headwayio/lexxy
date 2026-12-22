import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"

test("the immediate divider shortcut is opt-in", async ({ page, editor }) => {
  await page.goto("/?block-editing")
  await editor.waitForConnected()
  await editor.locator.evaluate(el => {
    el.remove()
    el.setAttribute("immediate-block-shortcuts", "")
    document.body.appendChild(el)
  })
  await editor.waitForConnected()
  await editor.send("---")
  await expect(editor.content.locator("figure.horizontal-divider hr")).toBeVisible()
  await editor.send("Text")
  await expect.poll(() => editor.value()).toBe("<hr><p>Text</p>")
})
