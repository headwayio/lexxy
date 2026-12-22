import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"

test("configured editors handle slash, Escape, block actions and inline formatting", async ({ page, editor }) => {
  await page.goto("/configured-block-editor.html")
  await editor.waitForConnected()
  await expect(editor.locator).toHaveAttribute("data-block-editing", "")
  await editor.setValue("<p>Example</p>")
  await editor.select("Example")
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Control+/")
  await expect(page.locator(".lexxy-slash-menu")).toBeVisible()
  await page.keyboard.press("Control+/")
  await expect(page.locator(".lexxy-slash-menu")).toBeHidden()
  await page.keyboard.press("Escape")
  await page.keyboard.press("Control+/")
  await expect(page.locator("lexxy-block-actions:visible [data-action=duplicate]")).toBeVisible()
  await page.keyboard.press("Control+/")
  await page.keyboard.press("Enter")
  await editor.select("Example")
  await page.keyboard.press("Control+/")
  await expect(page.getByRole("menu", { name: "Text formatting" })).toBeVisible()
})
