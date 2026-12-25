import { expect, it } from "vitest";
import { checkDocument } from "./PageCheck.ts";

it("holds the page as text that cannot leave its script", () => {
  const document = checkDocument({
    html: "<script>'</script><!--'</script>",
    data: { ok: true, json: '{"items":[{"key":"a","value":"</script>","at":1}],"next":null}' },
  });

  expect(document.match(/<\/script>/g)).toHaveLength(1);
});
