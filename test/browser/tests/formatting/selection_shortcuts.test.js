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

  test("Control+/ anchors formatting to the selection and navigates the color flyout", async ({ page, editor }) => {
    const selection = await page.evaluate(() => window.getSelection().getRangeAt(0).getBoundingClientRect().toJSON())
    await page.keyboard.press("Control+/")
    const menu = page.getByRole("menu", { name: "Text formatting" })
    await expect(menu).toBeFocused()
    await expect(page.locator("lexxy-toolbar [data-dropdown-panel]:visible")).toHaveCount(0)
    const box = await menu.boundingBox()
    expect(Math.abs(box.x - selection.left)).toBeLessThan(8)
    expect(Math.abs(box.y - selection.bottom)).toBeLessThan(8)

    const active = menu.locator(".lexxy-block-actions__item--focused")
    await expect(active).toHaveText(/Color/)
    await page.keyboard.press("ArrowDown")
    await expect(active).toHaveText("Bold")
    await page.keyboard.press("ArrowUp")
    await page.keyboard.press("ArrowRight")
    await expect(active).toHaveText(/Yellow text/)
    await page.keyboard.press("ArrowLeft")
    await expect(active).toHaveText(/Color/)
    await page.keyboard.press("Enter")
    await expect(active).toHaveText(/Yellow text/)
    await page.keyboard.press("Enter")
    await expect(menu).toBeHidden()
    await assertEditorHtml(editor, '<p>Hello <mark style="color: var(--highlight-1);">everyone</mark></p>')
  })

  test("the menu escapes a clipped drawer and opens the palette to the left near the edge", async ({ page, editor }) => {
    await page.setViewportSize({ width: 800, height: 600 })
    await editor.content.evaluate(content => {
      const drawer = content.closest("lexxy-editor").parentElement
      drawer.style.cssText = "position: fixed; right: 12px; bottom: 16px; width: 300px; transform: translateX(0); overflow: hidden;"
      content.style.textAlign = "right"
    })
    await editor.select("everyone")
    await page.keyboard.press("Control+/")
    const menu = page.getByRole("menu", { name: "Text formatting" })
    await expect(menu).toBeFocused()
    await expect(menu).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press("ArrowRight")
    const colors = menu.locator("[data-panel=color]")
    await expect(colors).toBeInViewport({ ratio: 0.99 })
    expect((await colors.boundingBox()).x).toBeLessThan((await menu.boundingBox()).x)
    await page.keyboard.press("Escape")
    await expect(colors).toBeHidden()
    await expect(menu).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await assertEditorHtml(editor, "<p>Hello <strong>everyone</strong></p>")
  })

  test("the inline menu scrolls only when space is limited and expands again on resize", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 })
    const selection = await page.evaluate(() => window.getSelection().getRangeAt(0).getBoundingClientRect().toJSON())
    await page.keyboard.press("Control+/")
    const menu = page.getByRole("menu", { name: "Text formatting" })
    const panel = menu.locator("[data-panel=main]")
    const overflow = () => panel.evaluate(element => element.scrollHeight - element.clientHeight)
    await expect(menu).toBeFocused()
    expect(await overflow()).toBe(0)

    await page.setViewportSize({ width: 900, height: 240 })
    await expect.poll(overflow).toBeGreaterThan(0)
    await expect.poll(async () => (await panel.boundingBox()).x).toBeGreaterThanOrEqual(selection.right)
    await page.keyboard.press("End")
    await expect(menu.getByText("Clear formatting")).toBeInViewport({ ratio: 0.99 })

    await page.setViewportSize({ width: 900, height: 900 })
    await expect.poll(overflow).toBe(0)
    await expect(panel).toBeInViewport({ ratio: 0.99 })
  })

  test("keyboard formatting applies only to the selected text", async ({ page, editor }) => {
    await page.keyboard.press("Control+/")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await assertEditorHtml(editor, "<p>Hello <strong>everyone</strong></p>")
    await expect(editor.content).toBeFocused()
  })

  test("Control+Alt+H opens the inline palette directly", async ({ page, editor }) => {
    await page.keyboard.press("Control+Alt+h")
    const menu = page.getByRole("menu", { name: "Color highlight" })
    await expect(menu).toBeFocused()
    await expect(page.locator("lexxy-toolbar [data-dropdown-panel]:visible")).toHaveCount(0)
    await page.keyboard.press("ArrowDown")
    await expect(menu.locator(".lexxy-block-actions__item--focused")).toHaveText(/Orange text/)
    await page.keyboard.press("Enter")
    await assertEditorHtml(editor, '<p>Hello <mark style="color: var(--highlight-2);">everyone</mark></p>')
    await expect(editor.content).toBeFocused()
  })

  test("the color list scrolls through backgrounds and remove color", async ({ page, editor }) => {
    await page.keyboard.press("Control+Alt+h")
    const menu = page.getByRole("menu", { name: "Color highlight" })
    await page.keyboard.press("End")
    const active = menu.locator(".lexxy-block-actions__item--focused")
    await expect(active).toHaveText("Remove color")
    await expect(active).toBeInViewport()
    await page.keyboard.press("ArrowUp")
    await expect(active).toHaveText(/background/)
    await page.keyboard.press("Enter")
    await expect(editor.content.locator("mark")).toHaveText("everyone")
    await page.keyboard.press("Control+Alt+h")
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
    await assertEditorHtml(editor, HELLO_EVERYONE)
  })

  test("Control+Shift+H reuses a color chosen with Control+Alt+H", async ({ page, editor }) => {
    await page.keyboard.press("Control+Alt+h")
    await expect(page.getByRole("menu", { name: "Color highlight" })).toBeFocused()
    await page.keyboard.press("Enter")
    await editor.select("Hello")
    await page.keyboard.press("Control+Shift+h")
    await assertEditorHtml(editor, '<p><mark style="color: var(--highlight-1);">Hello</mark> <mark style="color: var(--highlight-1);">everyone</mark></p>')
  })

  test("Command shortcuts return to the selection on Escape", async ({ page, editor }) => {
    for (const key of [ "Meta+/", "Meta+Alt+h" ]) {
      await page.keyboard.press(key)
      await expect(page.locator("lexxy-block-actions")).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(editor.content).toBeFocused()
      await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe("everyone")
    }
  })

  test("Home and Space navigate and apply the first color", async ({ page, editor }) => {
    await page.keyboard.press("Control+Alt+h")
    await page.keyboard.press("End")
    await page.keyboard.press("Home")
    const menu = page.getByRole("menu", { name: "Color highlight" })
    const yellow = menu.getByRole("menuitem", { name: "Yellow text" })
    await expect(menu).toHaveAttribute("aria-activedescendant", await yellow.getAttribute("id"))
    await page.keyboard.press("Space")
    await assertEditorHtml(editor, '<p>Hello <mark style="color: var(--highlight-1);">everyone</mark></p>')
  })

  test("closing the menu outside the editor allows it to open again", async ({ page, editor }) => {
    await page.keyboard.press("Control+/")
    const menu = page.getByRole("menu", { name: "Text formatting" })
    await expect(menu).toBeFocused()
    await editor.content.click()
    await expect(menu).toHaveCount(0)
    await editor.select("everyone")
    await page.keyboard.press("Control+/")
    await expect(menu).toBeFocused()
    await page.keyboard.press("End")
    await page.keyboard.press("ArrowUp")
    await expect(menu.locator(".lexxy-block-actions__item--focused")).toHaveText("Small Heading")
    await page.keyboard.press("Enter")
    await expect(editor.content.locator("h4")).toHaveText("Hello everyone")
    await expect(editor.content).toBeFocused()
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

  test("Control+/ closes the whole formatting menu and keeps the text selection", async ({ page, editor }) => {
    await page.keyboard.press("Control+/")
    await page.keyboard.press("ArrowRight")
    await expect(page.locator("[data-panel=color]")).toBeVisible()
    await page.keyboard.press("Control+/")
    await expect(page.locator("lexxy-block-actions")).toHaveCount(0)
    await expect(editor.content).toBeFocused()
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe("everyone")
  })

  test("Control+/ toggles block actions without losing block selection", async ({ page, editor }) => {
    await page.keyboard.press("Escape")
    await page.keyboard.press("Control+/")
    const menu = page.locator("lexxy-block-actions")
    await expect(menu).toBeFocused()
    await page.keyboard.press("Control+/")
    await expect(menu).toBeHidden()
    await expect(editor.content).toBeFocused()
    await expect(editor.content.locator(".lexxy-editor__block--focused")).toHaveText("Hello everyone")
    await page.keyboard.press("Control+/")
    await expect(menu).toBeFocused()
  })
})
