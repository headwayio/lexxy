import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"

test.describe("Block editor inset", () => {
  test.beforeEach(async ({ page, editor }) => {
    await page.goto("/attachments-enabled.html")
    await editor.waitForConnected()
    await editor.content.evaluate(content => {
      content.style.lineHeight = "1.5"
      content.style.setProperty("--lexxy-block-handle-gutter", "54px")
    })
  })

  test("the first line of text follows the handle gutter as the block changes", async ({ editor }) => {
    for (const html of [
      "<p>Hello</p>",
      "<h1>Hello</h1>",
      "<h3>Hello</h3>",
      "<ul><li>Hello</li></ul>",
      "<ol><li><h1>Hello</h1></li></ol>"
    ]) {
      await editor.setValue(html)
      const inset = await editor.content.evaluate(content => {
        const block = content.querySelector("span").parentElement
        const style = getComputedStyle(block)
        const context = document.createElement("canvas").getContext("2d")
        context.font = style.font
        const height = context.measureText("H").actualBoundingBoxAscent
        const leading = (parseFloat(style.lineHeight) - height) / 2
        return block.getBoundingClientRect().top - content.getBoundingClientRect().top + leading
      })
      expect(Math.abs(inset - 54), html).toBeLessThan(2)
    }
  })

  test("the visible edge of a first divider, table, quote or code block matches the gutter", async ({ editor }) => {
    for (const [ html, selector ] of [
      [ "<hr>", "hr" ],
      [ "<ul><li><hr></li></ul>", "hr" ],
      [ '<figure class="horizontal-divider"><hr></figure>', "hr" ],
      [ "<table><tbody><tr><td>Cell</td></tr></tbody></table>", "table" ],
      [ "<blockquote>Hello</blockquote>", "blockquote" ],
      [ "<pre>Hello</pre>", "code" ]
    ]) {
      await editor.setValue(html)
      const inset = await editor.content.evaluate((content, selector) =>
        content.querySelector(selector).getBoundingClientRect().top - content.getBoundingClientRect().top, selector)
      expect(Math.abs(inset - 54), html).toBeLessThan(2)
    }
  })

  test("a first image and gallery account for the frame around the preview", async ({ editor }) => {
    const image = '<action-text-attachment content-type="image/png" url="/test.png" filename="test.png" filesize="1024" width="100" height="100"></action-text-attachment>'
    for (const html of [ image, `<div class="attachment-gallery">${image}${image}</div>` ]) {
      await editor.setValue(html)
      const inset = await editor.content.evaluate(content => {
        const preview = content.querySelector(".attachment img")
        return preview.getBoundingClientRect().top + parseFloat(getComputedStyle(preview).paddingTop) - content.getBoundingClientRect().top
      })
      expect(Math.abs(inset - 54), html).toBeLessThan(2)
    }
  })

  test("turning off block handles restores compact padding", async ({ editor }) => {
    await editor.content.evaluate(content => content.style.removeProperty("--lexxy-block-handle-gutter"))
    await editor.locator.evaluate(element => element.setAttribute("block-handles", "false"))
    await editor.setValue("<h1>Hello</h1>")
    const inset = await editor.content.evaluate(content =>
      content.firstElementChild.getBoundingClientRect().top - content.getBoundingClientRect().top)
    expect(inset).toBeGreaterThan(0)
    expect(inset).toBeLessThan(16)
  })
})
