require "application_system_test_case"

class MixedListsTest < ApplicationSystemTestCase
  test "native list runs retain their markers through Action Text" do
    visit edit_post_path(posts(:empty))
    wait_for_editor
    find_editor.value = "<ul><li>Before</li></ul><ol><li>First</li></ol><ul><li>After</li></ul>"
    click_on "Update Post"
    assert_selector "article.post ul + ol + ul", text: "After"
    click_on "Edit this post"
    wait_for_editor
    assert_selector "lexxy-editor [contenteditable] ul + ol", text: "First"
    assert_selector "lexxy-editor [contenteditable] ol + ul", text: "After"
  end
end
