import { test } from "../../test_helper.js"
import { expect } from "@playwright/test"
import { mockActiveStorageUploads } from "../../helpers/active_storage_mock.js"
import { attachmentTag, selectAttachment } from "../../helpers/attachment_helpers.js"

test("the opt-in preview opens and closes without changing the attachment", async ({ page, editor }) => {
  await page.route("**/*.png", route => route.fulfill({ path: "test/fixtures/files/example.png", contentType: "image/png" }))
  await page.goto("/attachment-preview.html")
  await editor.waitForConnected()
  await editor.setValue(attachmentTag("a", "canoe.png", { caption: "On the river" }))
  await editor.flush()
  const original = await editor.value()
  await editor.focus()
  await selectAttachment(page.locator("figure.attachment"))
  await page.getByRole("button", { name: "Preview file" }).click()
  const dialog = page.getByRole("dialog", { name: "canoe.png" })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole("img", { name: "canoe.png" })).toHaveAttribute("src", /canoe\.png$/)
  await expect(dialog.getByRole("link", { name: "Download" })).toHaveAttribute("download", "canoe.png")
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  expect(await editor.value()).toBe(original)
})

test("a non-previewable upload still inserts its signed attachment without a URL template", async ({ page, editor }) => {
  await page.goto("/attachments.html")
  await editor.waitForConnected()
  await mockActiveStorageUploads(page)
  await editor.locator.evaluate(el => el.removeAttribute("data-blob-url-template"))
  await editor.uploadFile("test/fixtures/files/note.txt", { via: "file" })
  await expect(editor.content.locator(".attachment__name")).toHaveText("note.txt")
  await expect.poll(() => editor.value()).toContain('sgid="mock-sgid-')
})

test("host file actions bubble from the editor and preview can be canceled", async ({ page, editor }) => {
  await page.goto("/attachment-preview.html")
  await editor.waitForConnected()
  await editor.setValue('<action-text-attachment sgid="doc" url="/brief.md" filename="brief.md" content-type="text/markdown"></action-text-attachment>')
  await editor.flush()
  await page.evaluate(() => {
    window.actions = []
    for (const type of [ "lexxy:preview-attachment", "lexxy:edit-attachment" ]) {
      document.addEventListener(type, event => {
        event.preventDefault()
        window.actions.push([ event.target.tagName, type, event.detail.fileName, new URL(event.detail.fileUrl).pathname ])
      })
    }
  })
  await editor.focus()
  await selectAttachment(page.locator("figure.attachment"))
  await page.getByRole("button", { name: "Preview file" }).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.getByRole("button", { name: "Edit file" }).click()
  expect(await page.evaluate(() => window.actions)).toEqual([
    [ "LEXXY-EDITOR", "lexxy:preview-attachment", "brief.md", "/brief.md" ],
    [ "LEXXY-EDITOR", "lexxy:edit-attachment", "brief.md", "/brief.md" ]
  ])
})
