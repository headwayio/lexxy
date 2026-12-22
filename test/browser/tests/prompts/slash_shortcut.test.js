import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"
import { assertEditorHtml } from "../../helpers/assertions.js"
import { HELLO_EVERYONE } from "../../helpers/toolbar.js"

test.describe("Selection shortcuts", () => {
  test.beforeEach(async ({ page, editor }) => {
    await page.goto("/?slash-commands")
    await page.waitForSelector("lexxy-toolbar[connected]")
    await editor.setValue(HELLO_EVERYONE)
    await editor.select("everyone")
  })
  test("Control+/ toggles slash commands at the caret without typing in the document", async ({ page, editor }) => {
    await page.evaluate(() => {
      window.slashes = 0
      document.addEventListener("keydown", event => {
        if (event.ctrlKey && event.key === "/" && !event.defaultPrevented) window.slashes++
      })
    })
    await page.keyboard.press("ArrowRight")
    const menu = page.locator(".lexxy-slash-menu")
    await page.keyboard.press("Control+/")
    await expect(menu).toBeVisible()
    await expect(menu.getByText("Basic blocks")).toBeVisible()
    await expect(page.locator("lexxy-block-actions")).toHaveCount(0)
    await page.keyboard.type("headi")
    await expect(menu.getByText("Quote", { exact: true })).toHaveCount(0)
    await page.keyboard.press("Backspace")
    await expect(menu.locator(".lexxy-prompt-menu__filter")).toHaveText("/head")
    await page.keyboard.press("Control+/")
    await expect(menu).toBeHidden()
    await expect(editor.content).toBeFocused()
    await assertEditorHtml(editor, HELLO_EVERYONE)
    await page.keyboard.type("!")
    await assertEditorHtml(editor, "<p>Hello everyone!</p>")
    expect(await page.evaluate(() => window.slashes)).toBe(0)
  })

  test("Command+/ filters and runs the same slash commands on an empty line", async ({ page, editor }) => {
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Enter")
    await page.keyboard.press("Meta+/")
    await page.keyboard.type("heading 2")
    const menu = page.locator(".lexxy-slash-menu")
    await expect(menu).toBeVisible()
    await expect(menu.locator("[aria-selected=true]")).toContainText("Heading 2")
    await page.keyboard.press("Enter")
    await expect(menu).toBeHidden()
    await page.keyboard.type("Next")
    await assertEditorHtml(editor, "<p>Hello everyone</p><h2>Next</h2>")
  })

  test("the shortcut leaves an existing slash alone and accepts a click at the caret", async ({ page, editor }) => {
    await editor.setValue("<p>one/two</p>")
    await editor.select("two")
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Control+/")
    const menu = page.locator(".lexxy-slash-menu")
    await menu.getByText("Heading 1", { exact: true }).first().click()
    await expect(editor.content.locator("h1")).toBeVisible()
    await expect(editor.content.locator("p")).toHaveText("one/two")
    await expect(editor.content).toBeFocused()
  })

  test("Control+/ closes a typed slash prompt and preserves the literal slash", async ({ page, editor }) => {
    await page.keyboard.press("ArrowRight")
    await page.keyboard.type(" /")
    const menu = page.locator(".lexxy-slash-menu")
    await expect(menu).toBeVisible()
    await page.keyboard.press("Control+/")
    await expect(menu).toBeHidden()
    await assertEditorHtml(editor, "<p>Hello everyone /</p>")
  })

})
