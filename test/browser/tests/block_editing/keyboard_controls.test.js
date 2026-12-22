import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"

test("moving the caret to another paragraph also moves its block controls", async ({ page, editor }) => {
  await page.goto("/")
  await editor.waitForConnected()
  await editor.setValue("<p>One</p><p>Two</p>")
  await editor.content.locator("p").first().click()
  const handle = editor.locator.locator(".lexxy-block-handle--visible")
  await expect(handle).toBeVisible()
  const first = await handle.boundingBox()

  await page.keyboard.press("ArrowDown")
  await expect.poll(async () => (await handle.boundingBox())?.y).toBeGreaterThan(first.y)
})

test("the strike shortcut acts only on the active editor", async ({ page, editor }) => {
  await page.goto("/")
  await editor.waitForConnected()
  await editor.send("First")
  await editor.select("First")
  await page.evaluate(() => {
    const el = document.createElement("lexxy-editor")
    el.id = "second"
    document.body.appendChild(el)
  })
  const second = page.locator("#second .lexxy-editor__content")
  await second.click()
  await page.keyboard.type("Other")
  await page.keyboard.press("Shift+Home")
  await page.keyboard.press("Control+Shift+x")
  await expect.poll(() => page.locator("#second").evaluate(el => el.value)).toBe("<p><s>Other</s></p>")
  expect(await page.locator("lexxy-editor").first().evaluate(el => el.value)).toBe("<p>First</p>")
})

test("the immediate divider shortcut is opt-in", async ({ page, editor }) => {
  await page.goto("/")
  await editor.waitForConnected()
  await editor.locator.evaluate(el => {
    el.remove()
    el.setAttribute("immediate-block-shortcuts", "")
    document.body.appendChild(el)
  })
  await editor.waitForConnected()
  await editor.send("---")
  await expect(editor.content.locator("figure.horizontal-divider hr")).toBeVisible()
  await editor.send("Text")
  await expect.poll(() => editor.value()).toBe("<hr><p>Text</p>")
})
