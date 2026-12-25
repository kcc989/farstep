import { expect, it } from "vitest";
import { type View, checkDocument, problemsOf, viewsIn } from "./PageCheck.ts";

const view: View = {
  width: 400,
  stuck: false,
  faults: [],
  needs: 400,
  widest: "",
  empty: false,
  text: "Dune",
  script: null,
  failedStep: null,
  controls: ['button "Add"'],
  changes: [],
};

const documentOf = (views: ReadonlyArray<View>) =>
  `<body><pre id="farstep-check" data-done="1">${encodeURIComponent(JSON.stringify(views))}</pre>`;

it("holds the page as text that cannot leave its script", () => {
  const document = checkDocument({
    html: "<script>'</script><!--'</script>",
    data: { ok: true, json: '{"items":[{"key":"a","value":"</script>","at":1}],"next":null}' },
  });

  expect(document.match(/<\/script>/g)).toHaveLength(1);
});

it("reads what the browser left, and names each problem once", () => {
  const fault = { kind: "script" as const, text: "nope is not defined" };

  const views = viewsIn(
    documentOf([
      { ...view, faults: [fault], needs: 700, widest: "<table>" },
      { ...view, width: 1000, faults: [fault] },
    ]),
  );

  expect(problemsOf(views ?? [])).toEqual([
    "nope is not defined",
    "At 400 pixels wide the content is 700 pixels wide, so the page scrolls sideways. The widest element is <table>.",
  ]);
  expect(viewsIn("<body>")).toBeNull();
});
