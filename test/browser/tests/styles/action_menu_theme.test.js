import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"

test.describe("Action menu theme", () => {
  test.beforeEach(async ({ page, editor }) => {
    await page.goto("/?block-editing")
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

  test("selected text and nested color choices use the editor palette", async ({ page }) => {
    await page.keyboard.press("Control+/")
    const menu = page.getByRole("menu", { name: "Text formatting" })
    await expect(menu).toBeFocused()
    await expect(menu.locator("[data-panel=main]")).toHaveCSS("background-color", "rgb(24, 25, 28)")
    await expect(menu.getByRole("menuitem", { name: "Bold" })).toHaveCSS("color", "rgb(229, 231, 235)")
    await expect(menu.locator(".lexxy-block-actions__chevron")).toHaveCSS("color", "rgb(190, 196, 207)")
    await page.keyboard.press("ArrowRight")
    const colors = menu.locator("[data-panel=color]")
    await expect(colors).toHaveCSS("background-color", "rgb(24, 25, 28)")
    await expect(colors.getByText("Text color", { exact: true })).toHaveCSS("color", "rgb(190, 196, 207)")
  })

  test("block actions and the direct palette share the editor background", async ({ page }) => {
    await page.keyboard.press("Control+Alt+h")
    const main = page.locator("lexxy-block-actions:visible [data-panel=main]")
    await expect(main).toHaveCSS("background-color", "rgb(24, 25, 28)")
    await page.keyboard.press("Escape")
    await page.keyboard.press("Escape")
    await page.keyboard.press("Control+/")
    await expect(main.locator("[data-action=duplicate]")).toBeVisible()
    await expect(main).toHaveCSS("background-color", "rgb(24, 25, 28)")
  })
})
