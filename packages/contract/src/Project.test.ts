import { describe, expect, it } from "vitest";
import { decide, patchControls, resolveControls } from "./Controls.ts";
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
    const chat = patchControls({ mode: "plan", servers: { linear: false } }, { mode: null });
    const controls = resolveControls({ mode: "ask" }, { servers: { linear: true } }, chat);

    expect(controls.mode).toBe("ask");
    expect(controls.servers["linear"]).toBe(false);
  });

  it("denies first, keeps plan read-only, and asks per mode", () => {
    const ask = resolveControls({ mode: "ask", rules: { mcp__github: "deny" } });

    expect(decide(ask, "mcp__github__create_issue", false)).toBe("deny");
    expect(decide(ask, "bash", false)).toBe("ask");
    expect(decide(ask, "read", true)).toBe("allow");
    expect(decide(resolveControls({ mode: "plan" }), "edit", false)).toBe("deny");
    expect(decide(resolveControls({ webSearch: false }), "web_search", false)).toBe("deny");
    expect(decide(resolveControls({ mode: "acceptEdits" }), "edit", false)).toBe("allow");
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
