import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"

test.describe("Action menu theme", () => {
  test.beforeEach(async ({ page, editor }) => {
    await page.goto("/?slash-commands")
    await page.waitForSelector("lexxy-toolbar[connected]")
    await page.addStyleTag({ content: `
      :root {
        --lexxy-color-ink: #e5e7eb;
        --lexxy-color-ink-medium: #bec4cf;
        --lexxy-color-ink-lighter: #464b54;
        --lexxy-color-ink-lightest: #2c2f35;
        --lexxy-color-ink-inverted: #18191c;
      }
    ` })
    await editor.setValue("<h2>Northwoods of Wisconsin</h2>")
    await editor.select("of")
  })

  test("slash commands use text colors for hints and the shortcut search", async ({ page }) => {
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Control+/")
    const menu = page.locator(".lexxy-slash-menu")
    await expect(menu.getByText("Basic blocks")).toHaveCSS("color", "rgb(190, 196, 207)")
    await expect(menu.locator(".lexxy-slash-command__shortcut").first()).toHaveCSS("color", "rgb(190, 196, 207)")
    await page.keyboard.type("heading")
    const filter = menu.locator(".lexxy-prompt-menu__filter")
    await expect(filter).toHaveText("/heading")
    await expect(filter).toHaveCSS("color", "rgb(229, 231, 235)")
    await expect(menu.locator(".lexxy-slash-command__filter-suffix").first()).toHaveCSS("color", "rgb(190, 196, 207)")
  })

})
