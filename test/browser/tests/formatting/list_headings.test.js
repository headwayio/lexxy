import { expect } from "@playwright/test"
import { test } from "../../test_helper.js"

test("a heading shortcut preserves the list item", async ({ page, editor }) => {
  await page.goto("/?block-editing")
  await editor.waitForConnected()
  await editor.setValue("<ul><li>First</li></ul>")
  await editor.select("First")
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Enter")
  await page.keyboard.type("# Delivery")
  await expect(editor.content.locator("ul > li > h1")).toHaveText("Delivery")
})
