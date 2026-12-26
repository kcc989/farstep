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
  { id: "yours", title: "Make it yours", note: "Say it in the chat, bring your skills" },
  { id: "pages", title: "Get a page, not only an answer", note: "Trackers, dashboards, plans" },
] as const;

export const questions = [
  { id: "cost", title: "What does it cost?" },
  { id: "devices", title: "Can I use it on my Mac and phone?" },
  { id: "team", title: "Can my team use it?" },
  { id: "install", title: "How do I install it?" },
] as const;

/** What the sample thread "Fix sign-in on Safari" asks. */
export const safariChoices = [
  { label: "7 days", says: "Safer on a shared device. People sign in each week." },
  { label: "30 days", says: "Fewer sign-ins. Most shops do this.", best: true },
] as const;

/** One line of a change. Some lines are only there before or after the comment in the browser. */
type DiffRow = readonly [
  kind: "context" | "add" | "del",
  line: number,
  text: string,
  when?: "before" | "after",
];

/** The change in the sample thread "Make search faster". */
export const diff: ReadonlyArray<{ file: string; rows: ReadonlyArray<DiffRow> }> = [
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
      ["context", 20, 'const input = field("Search products");', "before"],
      ["del", 20, 'const input = field("Search products");', "after"],
      ["add", 20, 'const input = field("Search 2,400 products");', "after"],
      ["del", 21, 'input.on("input", search);'],
      ["add", 21, "// Wait for a pause, so one word is one question."],
      ["add", 22, 'input.on("input", debounce(search, 150));'],
    ],
  },
];

/** What the verifier did with the change in "Make search faster". */
export const scenarios = [
  "Find a product by its name",
  "Type fast: the page asks one time",
  "Search for a product that is not there",
  "Clear the field: all products come back",
  "Open a product and go back to the results",
] as const;

export const efforts = ["Low", "Medium", "High", "Extra high", "Max"] as const;

/** The level that the sample starts at: the one that the maker of the first model suggests. */
export const EFFORT = efforts[1];
