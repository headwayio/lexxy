import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"
import { assertEditorHtml } from "../../helpers/assertions.js"
import { HELLO_EVERYONE } from "../../helpers/toolbar.js"

test.describe("Selection shortcuts", () => {
  test.beforeEach(async ({ page, editor }) => {
    await page.goto("/")
    await page.waitForSelector("lexxy-toolbar[connected]")
    await editor.setValue(HELLO_EVERYONE)
    await editor.select("everyone")
  })

  test("Control+/ opens formatting and Color keeps the selected text", async ({ page, editor }) => {
    await page.keyboard.press("Control+/")
    const menu = page.getByRole("menu", { name: "Text formatting" })
    await expect(menu.locator("[name=paragraph]")).toBeFocused()

    await page.keyboard.press("ArrowUp")
    await page.keyboard.press("ArrowUp")
    await expect(menu.getByRole("menuitem", { name: "Color" })).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(menu).toBeHidden()
    await expect(page.locator("lexxy-highlight-dropdown [name=color-0]")).toBeFocused()
    await page.keyboard.press("Enter")
    await assertEditorHtml(editor, '<p>Hello <mark style="color: var(--highlight-1);">everyone</mark></p>')
  })

  test("Control+Alt+H opens the palette for keyboard selection", async ({ page, editor }) => {
    await page.keyboard.press("Control+Alt+h")
    await expect(page.locator("lexxy-highlight-dropdown [name=color-0]")).toBeFocused()
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Enter")
    await assertEditorHtml(editor, '<p>Hello <mark style="color: var(--highlight-2);">everyone</mark></p>')
    await expect(editor.content).toBeFocused()
  })

  test("Control+Shift+H reuses a color chosen with Control+Alt+H", async ({ page, editor }) => {
    await page.keyboard.press("Control+Alt+h")
    await expect(page.locator("lexxy-highlight-dropdown [name=color-0]")).toBeFocused()
    await page.keyboard.press("Enter")
    await editor.select("Hello")
    await page.keyboard.press("Control+Shift+h")
    await assertEditorHtml(editor, '<p><mark style="color: var(--highlight-1);">Hello</mark> <mark style="color: var(--highlight-1);">everyone</mark></p>')
  })

  test("Command shortcuts return to the selection on Escape", async ({ page, editor }) => {
    for (const key of [ "Meta+/", "Meta+Alt+h" ]) {
      await page.keyboard.press(key)
      await expect(page.locator("lexxy-toolbar [data-dropdown-panel]:visible")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(editor.content).toBeFocused()
      await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe("everyone")
    }
  })

  test("a host shortcut receives Control+/ only at a caret", async ({ page }) => {
    await page.evaluate(() => {
      window.slashes = 0
      document.addEventListener("keydown", event => {
        if (event.ctrlKey && event.key === "/" && !event.defaultPrevented) window.slashes++
      })
    })
    await page.keyboard.press("Control+/")
    await expect(page.getByRole("menu", { name: "Text formatting" })).toBeVisible()
    await page.keyboard.press("Escape")
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Control+/")
    await expect(page.getByRole("menu", { name: "Text formatting" })).toBeHidden()
    expect(await page.evaluate(() => window.slashes)).toBe(1)
  })
})
