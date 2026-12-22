import { expect } from "@playwright/test"
import { test } from "../../test_helper.js"

test("Escape leaves block selection off by default", async ({ page, editor }) => {
  await page.goto("/")
  await editor.waitForConnected()
  await editor.content.click()
  await page.keyboard.press("Escape")
  await expect(editor.locator).not.toHaveAttribute("data-block-editing")
  await expect(editor.content.locator(".lexxy-editor__block--focused")).toHaveCount(0)
})
