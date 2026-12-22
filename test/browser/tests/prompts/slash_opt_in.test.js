import { expect } from "@playwright/test"
import { test } from "../../test_helper.js"

test("the default editor leaves a slash as text", async ({ page, editor }) => {
  await page.goto("/")
  await editor.waitForConnected()
  await editor.content.click()
  await page.keyboard.type("/")
  await expect(editor.content).toHaveText("/")
  await expect(page.locator(".lexxy-slash-menu")).toHaveCount(0)
})
