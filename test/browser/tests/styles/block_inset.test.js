import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"

test.describe("Block editor inset", () => {
  test.beforeEach(async ({ page, editor }) => {
    await page.goto("/attachments-enabled.html?block-editing")
    await editor.waitForConnected()
    await editor.content.evaluate(content => {
      // Measure intrinsic content spacing without extra space from the minimum row count.
      content.style.minBlockSize = "0"
      content.style.lineHeight = "1.5"
      content.style.setProperty("--lexxy-block-handle-gutter", "54px")
    })
  })

  test("the top and bottom text insets follow the handle gutter as the block changes", async ({ editor }) => {
    for (const html of [
      "<p>Hello</p>",
      "<h2>Start</h2><p>Last line</p>",
      "<h1>Hello</h1>",
      "<h3>Hello</h3>",
      "<ul><li>Hello</li></ul>",
      "<ol><li><h1>Hello</h1></li></ol>"
    ]) {
      await editor.setValue(html)
      const [ top, bottom ] = await editor.content.evaluate(content => {
        const bounds = content.getBoundingClientRect()
        const lines = content.querySelectorAll("span")
        const context = document.createElement("canvas").getContext("2d")
        function leading(block) {
          const style = getComputedStyle(block)
          context.font = style.font
          const height = context.measureText("H").actualBoundingBoxAscent
          return (parseFloat(style.lineHeight) - height) / 2
        }
        const first = lines[0].parentElement
        const last = lines[lines.length - 1].parentElement
        return [
          first.getBoundingClientRect().top - bounds.top + leading(first),
          bounds.bottom - last.getBoundingClientRect().bottom + leading(last)
        ]
      })
      expect(Math.abs(top - 54), html).toBeLessThan(2)
      expect(Math.abs(bottom - 54), html).toBeLessThan(2)
    }
  })

  test("both visible edges of a divider, table, quote or code block match the gutter", async ({ editor }) => {
    for (const [ html, selector ] of [
      [ "<hr>", "hr" ],
      [ "<ul><li><hr></li></ul>", "hr" ],
      [ '<figure class="horizontal-divider"><hr></figure>', "hr" ],
      [ "<table><tbody><tr><td>Cell</td></tr></tbody></table>", "table" ],
      [ "<blockquote>Hello</blockquote>", "blockquote" ],
      [ "<pre>Hello</pre>", "code" ]
    ]) {
      await editor.setValue(html)
      const [ top, bottom ] = await editor.content.evaluate((content, selector) => {
        const block = content.querySelector(selector).getBoundingClientRect()
        const bounds = content.getBoundingClientRect()
        return [ block.top - bounds.top, bounds.bottom - block.bottom ]
      }, selector)
      expect(Math.abs(top - 54), html).toBeLessThan(2)
      expect(Math.abs(bottom - 54), html).toBeLessThan(2)
    }
  })

  test("image and gallery insets include the caption and reserve the trailing caret line", async ({ editor }) => {
    const image = '<action-text-attachment content-type="image/png" url="/test.png" filename="test.png" filesize="1024" width="100" height="100"></action-text-attachment>'
    for (const html of [ image, `<div class="attachment-gallery">${image}${image}</div>` ]) {
      await editor.setValue(html)
      const [ top, bottom ] = await editor.content.evaluate(content => {
        const bounds = content.getBoundingClientRect()
        const preview = content.querySelector(".attachment img")
        const frame = content.querySelector(":scope > .attachment, :scope > .attachment-gallery")
        return [
          preview.getBoundingClientRect().top + parseFloat(getComputedStyle(preview).paddingTop) - bounds.top,
          bounds.bottom - frame.getBoundingClientRect().bottom
        ]
      })
      expect(Math.abs(top - 54), html).toBeLessThan(2)
      expect(Math.abs(bottom - 54), html).toBeLessThan(2)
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
    const [ top, bottom ] = await editor.content.evaluate(content => {
      const style = getComputedStyle(content)
      return [ style.paddingTop, style.paddingBottom ]
    })
    expect(bottom).toEqual(top)
  })
})
