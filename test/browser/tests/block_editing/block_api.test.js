import { expect } from "@playwright/test"
import { test } from "../../test_helper.js"

test.describe("Block editing public API", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/?block-editing")
    await page.waitForSelector("lexxy-editor[connected]")
  })

  test("hasBlockSelection returns false in edit mode", async ({ editor, page }) => {
    await editor.setValue("<p>Hello</p>")

    const result = await editor.locator.evaluate(el => el.hasBlockSelection)
    expect(result).toBe(false)
  })

  test("hasBlockSelection returns true after entering block-select mode", async ({ editor, page }) => {
    await editor.setValue("<p>Hello</p>")
    await editor.select("Hello")
    await page.keyboard.press("Escape")

    await expect(editor.content.locator(".lexxy-editor__block--focused")).toHaveCount(1)

    const result = await editor.locator.evaluate(el => el.hasBlockSelection)
    expect(result).toBe(true)
  })

  test("hasBlockSelection returns false after exiting block-select mode", async ({ editor, page }) => {
    await editor.setValue("<p>Hello</p>")
    await editor.select("Hello")
    await page.keyboard.press("Escape")

    await expect(editor.content.locator(".lexxy-editor__block--focused")).toHaveCount(1)
    expect(await editor.locator.evaluate(el => el.hasBlockSelection)).toBe(true)

    // Enter exits block-select mode
    await page.keyboard.press("Enter")
    await expect(editor.content.locator(".lexxy-editor__block--focused")).toHaveCount(0)

    expect(await editor.locator.evaluate(el => el.hasBlockSelection)).toBe(false)
  })
})
