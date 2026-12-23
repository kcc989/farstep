/** What a run does not say in public. */
import * as Schema from "effect/Schema";
import { type Tool, ask } from "./model.ts";

const CLASSIFY: Tool = {
  name: "classify",
  description: "Say if the report can be public.",
  properties: { security: { type: "boolean" }, why: { type: "string" } },
  required: ["security", "why"],
};

const Classified = Schema.Struct({ security: Schema.Boolean });

/**
 * The log, the results and the issues of this repository are public. A report that may show a way
 * to attack a Farstep is not written to any of them. No clear answer counts as yes.
 */
export const isPrivate = async (report: string) => {
  try {
    const { call } = await ask(
      [
        {
          role: "system",
          content:
            "You read a tester's report about a web app where people run AI agents on their code. The report would be public. Call classify. security is true when the report shows or hints that somebody could see, change or run something that they must not: a link that works after it was turned off, data of another person or project, a secret or key shown, a rule, approval or limit that does not hold, HTML or script that runs, a sign-in that can be passed. A thing that is only broken, ugly, slow, missing or not saved is not security. The tester uses the owner's own window, so seeing the owner's own things is not security.",
        },
        { role: "user", content: report },
      ],
      [CLASSIFY],
      true,
    );

    return call === null || Schema.decodeUnknownSync(Classified)(JSON.parse(call.input)).security;
  } catch {
    return true;
  }
};
