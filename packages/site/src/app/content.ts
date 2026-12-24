/** The models in the menu, with the sign-in that each one runs on. */
export const models = [
  {
    name: "Opus 5.6",
    signIn: "Claude plan",
    runs: "Claude Code, in the thread's container",
  },
  {
    name: "Sonnet 5.6",
    signIn: "Anthropic API key",
    runs: "Farstep's own agent",
  },
  {
    name: "GPT-6.3 Astra",
    signIn: "ChatGPT Plus or Pro",
    runs: "Farstep's own agent",
  },
  {
    name: "Gemini 4 Argon",
    signIn: "Google Antigravity",
    runs: "Antigravity CLI, in the thread's container",
  },
  {
    name: "Any model on OpenRouter",
    signIn: "OpenRouter",
    runs: "Farstep's own agent",
  },
] as const;

/** The threads of the Farstep project. Each one explains one part of the product. */
export const topics = [
  { id: "cloudflare", title: "Run it on Cloudflare", note: "Containers, Workers and R2" },
  { id: "models", title: "Use any model", note: "Claude, ChatGPT, Gemini, OpenRouter" },
  { id: "yours", title: "Make it yours", note: "Skills, tools, rules and machines" },
  { id: "pages", title: "Get a page, not only an answer", note: "Reports, trackers, dashboards" },
] as const;

export const questions = [
  { id: "cost", title: "What does it cost?" },
  { id: "team", title: "Can my team use it?" },
  { id: "install", title: "How do I install it?" },
] as const;

/** What the sample thread "Fix sign-in on Safari" asks. */
export const safariChoices = [
  { label: "7 days", says: "Safer on a shared device. People sign in each week." },
  { label: "30 days", says: "Fewer sign-ins. Most shops do this.", best: true },
] as const;

/** The change in the sample thread "Make search faster". */
export const diff = [
  {
    file: "src/search/schema.sql",
    rows: [
      ["context", 11, "create table products (id text primary key, name text);"],
      ["add", 12, "create index products_name on products (lower(name));"],
    ],
  },
  {
    file: "src/search/SearchBox.ts",
    rows: [
      ["context", 20, 'const input = field("Search products");'],
      ["del", 21, 'input.on("input", search);'],
      ["add", 21, "// Wait for a pause, so one word is one question."],
      ["add", 22, 'input.on("input", debounce(search, 150));'],
    ],
  },
] as const;

export const efforts = ["Default", "Low", "Medium", "High", "Extra high", "Max"] as const;
