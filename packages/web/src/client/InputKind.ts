/**
 * Marks the page while the last input was a key. A menu or window opened with a key is used many
 * times a day and must be there at once, so the styles let only the pointer's ones move in.
 */
export const watchInputKind = () => {
  const { documentElement } = document;

  document.addEventListener("keydown", () => documentElement.toggleAttribute("data-keys", true), {
    capture: true,
    passive: true,
  });

  document.addEventListener(
    "pointerdown",
    () => documentElement.toggleAttribute("data-keys", false),
    { capture: true, passive: true },
  );
};
