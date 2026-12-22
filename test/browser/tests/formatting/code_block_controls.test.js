import { expect } from "@playwright/test"
import { test } from "../../test_helper.js"

test("a code block offers a copy control and accepts a tab", async ({ page, editor }) => {
  await page.goto("/")
  await editor.waitForConnected()
  await editor.setValue("<pre>example</pre>")
  await editor.select("example")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("Tab")
  await expect.poll(() => editor.content.textContent()).toBe("\texample")
  await expect(page.locator(".lexxy-code-copy-button")).toBeVisible()
  await page.keyboard.press("Shift+Tab")
  await expect.poll(() => editor.content.textContent()).toBe("example")
})
