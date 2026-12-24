import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import {
  Controls,
  decide,
  patchControls,
  resolveControls,
  webPatch,
  webRuleOf,
} from "./Controls.ts";
import { kindOf, parseCustomization, parseSettings } from "./Customization.ts";
import { CredentialId } from "./Ids.ts";
import { isTextFile, modelOf, normalizeFilePath } from "./Project.ts";

describe("project file paths", () => {
  it("keeps relative paths and trims slashes", () => {
    expect(normalizeFilePath("/notes/plan.md/")).toBe("notes/plan.md");
  });

  it("refuses paths that leave the project or are empty", () => {
    expect(normalizeFilePath("../secrets")).toBeNull();
    expect(normalizeFilePath("a//b")).toBeNull();
    expect(normalizeFilePath("a\\b")).toBeNull();
    expect(normalizeFilePath("  ")).toBeNull();
  });

  it("knows text files by type or extension", () => {
    expect(isTextFile("notes/plan.md", "application/octet-stream")).toBe(true);
    expect(isTextFile("data", "application/json")).toBe(true);
    expect(isTextFile("board.png", "image/png")).toBe(false);
  });
});

describe(".claude customization", () => {
  it("reads a skill's frontmatter, folded descriptions included", () => {
    const skill = parseCustomization(
      "skill",
      ".claude/skills/review/SKILL.md",
      "---\ndescription: >\n  Review a diff\n  for bugs.\ndisable-model-invocation: true\n---\n# Review\n",
    );

    expect(skill).toMatchObject({
      name: "review",
      description: "Review a diff for bugs.",
      modelInvocable: false,
    });
    expect(kindOf(".claude/commands/frontend/test.md")).toBe("command");
    expect(kindOf(".claude/skills/review/notes.md")).toBeNull();
  });

  it("reads marketplaces, enabled plugins and hook events from settings.json", () => {
    const settings = parseSettings(
      JSON.stringify({
        extraKnownMarketplaces: { team: { source: { source: "github", repo: "acme/plugins" } } },
        enabledPlugins: { "lint@team": true, "old@team": false },
        hooks: { PostToolUse: [{ hooks: [] }], Stop: [] },
      }),
    );

    expect(settings).toEqual({
      marketplaces: ["acme/plugins"],
      plugins: ["lint@team"],
      hooks: ["PostToolUse"],
      error: null,
    });
  });
});

describe("agent controls", () => {
  it("lets the chat layer win and a null patch hand the value back", () => {
    const chat = patchControls({ effort: "low", servers: { linear: false } }, { effort: null });
    const controls = resolveControls({ effort: "high" }, { servers: { linear: true } }, chat);

    expect(controls.effort).toBe("high");
    expect(controls.servers["linear"]).toBe(false);
  });

  it("runs every tool, except where a rule says ask or deny", () => {
    const controls = resolveControls({ rules: { mcp__github: "deny", bash: "ask" } });

    expect(decide(controls, "edit")).toBe("allow");
    expect(decide(controls, "bash")).toBe("ask");
    expect(decide(controls, "mcp__github__create_issue")).toBe("deny");
    expect(decide(resolveControls({ webSearch: false }), "web_search")).toBe("deny");
  });

  it("lets the nearest layer win for the web, however each layer says it", () => {
    const off = patchControls({}, webPatch("deny"));

    for (const on of [patchControls({}, webPatch("allow")), { webSearch: true }]) {
      expect(decide(resolveControls(off, on), "web_search")).toBe("allow");
      expect(decide(resolveControls(on, off), "web_fetch")).toBe("deny");
    }

    expect(decide(resolveControls(off, patchControls({}, webPatch("ask"))), "web_fetch")).toBe(
      "ask",
    );
    expect(patchControls(off, webPatch(null))).toEqual({});
  });

  it("reads one rule for the web from a layer", () => {
    expect(webRuleOf({})).toBeNull();
    expect(webRuleOf({ webSearch: false })).toBe("deny");
    expect(webRuleOf({ webSearch: true })).toBe("allow");
    expect(webRuleOf(patchControls({}, webPatch("ask")))).toBe("ask");
    expect(webRuleOf({ rules: { web_fetch: "deny" } })).toBe("mixed");
  });

  it("ignores a permission mode that was saved before modes were removed", () => {
    const saved = Schema.decodeUnknownSync(Controls)({ mode: "plan", webSearch: false });

    expect(saved).toEqual({ webSearch: false });
    expect(decide(resolveControls(saved), "edit")).toBe("allow");
  });
});

describe("project models", () => {
  const opus = { credentialId: CredentialId.make("cred_1"), model: "claude-opus-5-5" };
  const haiku = { credentialId: CredentialId.make("cred_1"), model: "claude-haiku-5-5" };

  it("keeps one model for both until the orchestrator has its own", () => {
    expect(modelOf({ model: opus }, "orchestrator")).toEqual(opus);
    expect(modelOf({ model: opus, orchestratorModel: haiku }, "orchestrator")).toEqual(haiku);
    expect(modelOf({ model: opus, orchestratorModel: haiku }, "worker")).toEqual(opus);
  });
});
