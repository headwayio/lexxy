require "application_system_test_case"

class BlockEditingRoundTripTest < ApplicationSystemTestCase
  test "a heading inside a list remains editable after saving" do
    visit edit_post_path(posts(:empty))
    wait_for_editor
    find_editor.value = "<ul><li><h2>Delivery</h2></li><li>Support</li></ul>"
    click_on "Update Post"

    within "article.post" do
      assert_selector "ul > li > h2", text: "Delivery"
      assert_selector "ul > li", text: "Support"
    end

    click_on "Edit this post"
    wait_for_editor
    assert_selector "lexxy-editor [contenteditable] ul > li > h2", text: "Delivery"
    assert_selector "lexxy-editor [contenteditable] ul > li", text: "Support"
  end
end
