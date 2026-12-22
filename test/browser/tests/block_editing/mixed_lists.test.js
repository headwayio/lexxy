import { test } from "../../test_helper.js"
import { assertBlockHtml } from "../../helpers/assertions.js"

test.beforeEach(async ({ page }) => {
  await page.goto("/?mixed-lists")
  await page.waitForSelector("lexxy-editor[connected]")
})

test("switches list markers as you type, continues on Enter, and survives reload", async ({ editor, page }) => {
  await editor.setValue("<ul><li>First</li></ul>")
  await editor.select("First")
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Enter")
  await page.keyboard.type("1. Next")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Again")
  await page.keyboard.press("Enter")
  await page.keyboard.type("* Last")
  const mixed = "<ul><li>First</li></ul><ol><li>Next</li><li>Again</li></ol><ul><li>Last</li></ul>"
  await assertBlockHtml(editor, mixed)
  await editor.setValue(await editor.value())
  await assertBlockHtml(editor, mixed)
})

test("preserves surrounding items and children when changing a marker mid-list", async ({ editor, page }) => {
  await editor.setValue("<ul><li>A</li><li>Middle<ul><li>Child</li></ul></li><li>B</li></ul>")
  await editor.select("Middle")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.type("1. ")
  await assertBlockHtml(editor, "<ul><li>A</li></ul><ol><li>Middle<ul><li>Child</li></ul></li></ol><ul><li>B</li></ul>")
})

test("keeps mixed items at their original depth", async ({ editor, page }) => {
  await editor.setValue("<ul><li>First<ul><li>Child</li></ul></li><li>Last</li></ul>")
  await editor.select("Child")
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Enter")
  await page.keyboard.type("1. Next")
  await assertBlockHtml(editor, "<ul><li>First<ul><li>Child</li></ul><ol><li>Next</li></ol></li><li>Last</li></ul>")
})

test("keeps imported markers and markers typed in the middle of a line literal", async ({ editor, page }) => {
  await editor.setValue("<ol><li>* Example</li></ol>")
  await editor.select("Example")
  await page.keyboard.press("ArrowRight")
  await page.keyboard.type(" + More")
  await assertBlockHtml(editor, "<ol><li>* Example + More</li></ol>")
})
