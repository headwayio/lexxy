import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"

test.describe("Built-in slash commands", () => {
  test("works without attachments, leaves upload out, and makes a heading", async ({ page, editor }) => {
    await page.goto("/attachments-disabled.html?slash-commands")
    await editor.waitForConnected()
    await editor.send("/")
    const menu = page.locator(".lexxy-slash-menu")
    await expect(menu).toBeVisible()
    await expect(menu.getByText("Upload file")).toHaveCount(0)
    await menu.getByText("Heading 1", { exact: true }).first().click()
    await expect(editor.content.locator("h1")).toBeVisible()
    await editor.send("Overview")
    await expect.poll(() => editor.value()).toBe("<h1>Overview</h1>")
  })

  test("a link opened over a selection keeps that selection", async ({ page, editor }) => {
    await page.goto("/?slash-commands")
    await editor.waitForConnected()
    await editor.setValue("<p>See the brief today</p>")
    await editor.select("the brief")
    await editor.send("/")
    const menu = page.locator(".lexxy-slash-menu")
    await menu.getByText("Link", { exact: true }).click()
    const url = page.locator("lexxy-link-dropdown input")
    await expect(url).toBeFocused()
    await url.fill("https://example.org/brief")
    await url.press("Enter")
    await expect(editor.content.locator("a")).toHaveText("the brief")
    await expect(editor.content.locator("a")).toHaveAttribute("href", "https://example.org/brief")
  })

  test("defers the palette, honors a host slash prompt, and cleans up on reconnect", async ({ page, editor }) => {
    await page.goto("/?slash-commands")
    await editor.waitForConnected()
    const prompt = editor.locator.locator("lexxy-prompt[trigger='/']")
    await expect(prompt).toHaveCount(0)
    await editor.focus()
    await expect(prompt).toHaveCount(1)
    await editor.locator.evaluate(el => {
      el.remove()
      const custom = document.createElement("lexxy-prompt")
      custom.setAttribute("trigger", "/")
      custom.setAttribute("insert-editable-text", "")
      el.appendChild(custom)
      document.body.appendChild(el)
    })
    await editor.waitForConnected()
    await editor.focus()
    await expect(prompt).toHaveCount(1)
    await expect(prompt).toHaveAttribute("insert-editable-text", "")
  })

  test("a compact editor can disable the palette and block editing independently", async ({ page, editor }) => {
    await page.goto("/?slash-commands")
    await editor.waitForConnected()
    await editor.locator.evaluate(el => {
      el.remove()
      el.setAttribute("slash-commands", "false")
      el.setAttribute("block-editing", "false")
      document.body.appendChild(el)
    })
    await editor.waitForConnected()
    await editor.send("/")
    await expect(editor.locator.locator("lexxy-prompt, .lexxy-block-handle")).toHaveCount(0)
    await expect.poll(() => editor.value()).toBe("<p>/</p>")
  })
})
