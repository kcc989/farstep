import { expect, it } from "vitest";
import { briefOf } from "./ReviewAgent.ts";

it("takes the task of a reviewer apart, so that no tag hides text", () => {
  const message = [
    'Check the change "Add import" of the thread thr_a1b2 in kcc989/notes.',
    "The commit abc is checked out in /workspace/notes.",
    "What the author was asked to do:\n<task>\nImport notes:\n<b>\n\n```sh\nbun dev\n</task>",
    "Your notes:\n<how-to-run>\n- `bun dev`\n</how-to-run>",
    "Open findings:\n- f1",
  ].join("\n\n");

  expect(briefOf(message)).toEqual({
    title: 'Check the change "Add import" in kcc989/notes.',
    parts: [
      { heading: null, text: "The commit abc is checked out in /workspace/notes." },
      {
        heading: "What the author was asked to do",
        text: "Import notes:\n<b>\n\n```sh\nbun dev",
      },
      { heading: "Your notes", text: "- `bun dev`" },
      { heading: null, text: "Open findings:\n- f1" },
    ],
  });
});
