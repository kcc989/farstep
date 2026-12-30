/** The boxes that look like one text field but have their field inside a margin. */
const BOXES =
  ".composer, .composer-row, .turn-edit, .review-compose, .doc-composer, .side-chat-foot, .search-field, .repo-search, .st-search, .ask-own";

const FIELDS = "textarea, input:not([type=file], [type=checkbox])";

/** A press on the margin of a text box goes to its field. Else it would take the cursor away. */
export const watchTextBoxes = () => {
  document.addEventListener("mousedown", (event) => {
    const at = event.target;

    // Only the box itself: what stands in it, such as a button or an open menu, has its own press.
    if (event.button !== 0 || !(at instanceof HTMLElement) || !at.matches(BOXES)) return;

    const fields = at.querySelectorAll<HTMLElement>(FIELDS);

    // A form for a command puts more fields in the message box: then no one of them is meant.
    if (fields.length !== 1) return;

    event.preventDefault();

    fields[0]?.focus({ preventScroll: true });
  });
};
