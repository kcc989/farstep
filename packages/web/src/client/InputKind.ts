/** What the last press was on, until a key is used. Safari gives a pressed button no focus. */
let pressed: HTMLElement | null = null;

export const lastPressed = () => pressed;

/** Whether the last input was a key. */
export const usesKeys = () => document.documentElement.hasAttribute("data-keys");

/**
 * Marks the page while the last input was a key. A menu or window opened with a key is used many
 * times a day and must be there at once, so the styles let only the pointer's ones move in.
 */
export const watchInputKind = () => {
  const { documentElement } = document;

  document.addEventListener(
    "keydown",
    () => {
      documentElement.toggleAttribute("data-keys", true);
      pressed = null;
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    "pointerdown",
    ({ target }) => {
      documentElement.toggleAttribute("data-keys", false);

      pressed =
        target instanceof Element
          ? target.closest<HTMLElement>("button, a[href], [tabindex]")
          : null;
    },
    { capture: true, passive: true },
  );
};
