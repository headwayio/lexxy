import { test } from "../../test_helper.js"
import { assertBlockHtml } from "../../helpers/assertions.js"

const modifier = process.platform === "darwin" ? "Meta" : "Control"

test.beforeEach(async ({ page }) => {
  await page.goto("/")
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

test("moves a divider into, through and back out of a list", async ({ editor, page }) => {
  await editor.setValue("<p>Before</p><hr><ul><li>A</li></ul><p>After</p>")
  await editor.select("Before")
  await page.keyboard.press("Escape")
  await page.keyboard.press("ArrowDown")
  const states = [
    "<hr><ul><li>A</li></ul>",
    "<ul><li><hr></li><li>A</li></ul>",
    "<ul><li>A<ul><li><hr></li></ul></li></ul>",
    "<ul><li>A</li><li><hr></li></ul>",
    "<ul><li>A</li></ul><hr>"
  ]
  for (const direction of [ "ArrowDown", "ArrowUp" ]) {
    for (const state of states.slice(1)) {
      await page.keyboard.press(`${modifier}+Shift+${direction}`)
      await assertBlockHtml(editor, "<p>Before</p>" + state + "<p>After</p>")
    }
    states.reverse()
  }
})

test("changes only the selected item's marker from the block menu", async ({ editor, page }) => {
  await editor.setValue("<ul><li>First</li><li>Second</li><li>Last</li></ul>")
  await editor.select("Second")
  await page.keyboard.press("Escape")
  await page.keyboard.press(`${modifier}+/`)
  await page.locator("lexxy-block-actions").waitFor({ state: "visible" })
  await page.keyboard.press("ArrowRight")
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await assertBlockHtml(editor, "<ul><li>First</li></ul><ol><li>Second</li></ol><ul><li>Last</li></ul>")
})

test("keeps imported markers and markers typed in the middle of a line literal", async ({ editor, page }) => {
  await editor.setValue("<ol><li>* Example</li></ol>")
  await editor.select("Example")
  await page.keyboard.press("ArrowRight")
  await page.keyboard.type(" + More")
  await assertBlockHtml(editor, "<ol><li>* Example + More</li></ol>")
})
