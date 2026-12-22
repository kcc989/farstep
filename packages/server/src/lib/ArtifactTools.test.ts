import { type Controls, resolveControls } from "@farstep/contract/Controls";
import { describe, expect, it } from "vitest";
import { verdictOf } from "./ArtifactTools.ts";

const call = { server: "crm", tool: "delete_lead" };

const verdict = (input: Partial<Parameters<typeof verdictOf>[0]>, controls: Controls = {}) =>
  verdictOf({
    declared: [call],
    call,
    connected: true,
    controls: resolveControls(controls),
    readOnly: false,
    allowed: false,
    grant: "none",
    ...input,
  }).kind;

describe("tool calls from an artifact page", () => {
  it("asks the owner first, in every mode and for read-only tools", () => {
    expect(verdict({})).toBe("ask");
    expect(verdict({ readOnly: true })).toBe("ask");
    expect(verdict({ grant: "once" })).toBe("run");
    expect(verdict({ allowed: true })).toBe("run");
  });

  it("refuses undeclared, unconnected and denied tools, whatever the owner answered before", () => {
    const sure = { allowed: true, grant: "always" as const };

    expect(verdict({ ...sure, declared: [] })).toBe("refused");
    expect(verdict({ ...sure, connected: false })).toBe("refused");
    expect(verdict(sure, { servers: { crm: false } })).toBe("refused");
    expect(verdict(sure, { rules: { mcp__crm__delete_lead: "deny" } })).toBe("refused");
    expect(verdict(sure, { rules: { mcp__crm: "deny" } })).toBe("refused");
    expect(verdict(sure, { mode: "plan" })).toBe("refused");
  });
});
