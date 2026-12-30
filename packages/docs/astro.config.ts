import starlight from "@astrojs/starlight";
import { cssVariables, font } from "@farstep/design/Tokens";
import { defineConfig } from "astro/config";
import linksValidator from "starlight-links-validator";

const REPOSITORY = "https://github.com/kcc989/farstep";

/** The address the site is served at, for canonical links and the sitemap. Unset in a preview. */
const domain = (process.env["FARSTEP_DOCS_DOMAIN"] ?? "").trim();

const site = domain === "" ? {} : { site: `https://${domain}` };

export default defineConfig({
  ...site,
  // Starlight's Markdown parser is a native module: bundled, it cannot find its binary.
  vite: { ssr: { external: ["satteri"] } },
  integrations: [
    starlight({
      title: "Farstep",
      plugins: [linksValidator()],
      description: "Run coding agents in the cloud, on your own Cloudflare account.",
      logo: { src: "./public/favicon.svg", alt: "" },
      favicon: "/favicon.svg",
      social: [{ icon: "github", label: "GitHub", href: REPOSITORY }],
      editLink: { baseUrl: `${REPOSITORY}/edit/main/packages/docs/` },
      customCss: ["./src/styles/farstep.css"],
      // The app's own tokens and font, so a change to them changes this site too.
      head: [
        { tag: "link", attrs: { rel: "preconnect", href: "https://fonts.googleapis.com" } },
        {
          tag: "link",
          attrs: { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: true },
        },
        { tag: "link", attrs: { rel: "stylesheet", href: font.href } },
        { tag: "style", content: cssVariables() },
      ],
      expressiveCode: {
        defaultProps: { frame: "none" },
        themes: ["github-dark", "github-light"],
        styleOverrides: {
          borderRadius: "var(--radius-card)",
          borderColor: "var(--line)",
          codeFontFamily: "var(--font-mono)",
          codeFontSize: "0.8125rem",
          codeBackground: "var(--sunken)",
          frames: { shadowColor: "transparent" },
        },
      },
      sidebar: [
        {
          label: "Start",
          items: [
            { slug: "index", label: "Overview" },
            "start/deploy",
            "start/first-project",
            "start/how-it-works",
          ],
        },
        {
          label: "Work with agents",
          items: [
            "use/chats",
            "use/threads",
            "use/review",
            "use/issues",
            "use/feedback",
            "use/goals",
            "use/workflows",
            "use/context",
            "use/memory",
            "use/artifacts",
            "use/automations",
            "use/extensions",
            "use/browser",
            "use/mac-folders",
            "use/sharing",
            "use/shortcuts",
          ],
        },
        {
          label: "Set up agents",
          items: [
            "agents/models",
            "agents/controls",
            "agents/environments",
            "agents/skills",
            "agents/checks",
          ],
        },
        {
          label: "Connect your tools",
          items: [
            "connect/github",
            "connect/git-hosts",
            "connect/cloudflare",
            "connect/linear",
            "connect/mcp",
            "connect/outside-agents",
          ],
        },
        {
          label: "Run a deployment",
          items: [
            "deploy/people",
            "deploy/organization",
            "deploy/domain",
            "deploy/access",
            "deploy/update",
            "deploy/backups",
            "deploy/usage",
            "deploy/security",
            "deploy/troubleshooting",
          ],
        },
        {
          label: "Reference",
          items: [
            "reference/apps",
            "reference/cli",
            "reference/settings",
            "reference/limits",
            "reference/develop",
          ],
        },
      ],
    }),
  ],
});
