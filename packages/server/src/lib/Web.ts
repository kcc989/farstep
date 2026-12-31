import { formatSearch, type Source } from "@farstep/contract/Web";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { AccessGrant } from "./Secrets.ts";

/**
 * Mode A web tools, on Cloudflare only. Search uses the model provider's own
 * server-side search on the thread's credential. Fetch goes through the Egress
 * loopback, so the environment's network level decides which hosts it reaches.
 */

export class WebError extends Schema.TaggedError<WebError>()("WebError", {
  message: Schema.String,
  /** The site turned the reader away. `robots`: it was a check for robots, so all its pages do. */
  refused: Schema.optionalKey(Schema.Struct({ url: Schema.String, robots: Schema.Boolean })),
  /** Egress did not let it through, and would after a yes to this address. */
  unnamed: Schema.optionalKey(Schema.Boolean),
}) {}

const SEARCH_INSTRUCTIONS =
  "Search the web for the user's query. Reply with the facts you found, short but complete: when the answer is a list or a table (standings, prices, results, a schedule), give every row with its numbers. Say what date or time the facts are from. Keep each fact next to its source.";

const MAX_SOURCES = 10;

/* ---------- ChatGPT (Codex): OpenAI web_search tool ---------- */

const CODEX_URL = "https://chatgpt.com/backend-api/codex/responses";

const Annotation = Schema.Struct({
  type: Schema.String,
  url: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
});

const CodexItem = Schema.Struct({
  type: Schema.String,
  action: Schema.optional(
    Schema.Struct({
      query: Schema.optional(Schema.String),
      sources: Schema.optional(
        Schema.Array(
          Schema.Struct({
            url: Schema.optional(Schema.String),
            /** OpenAI's own live data has a name (`oai-sports`) and no address. */
            name: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  ),
  content: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optional(Schema.String),
        annotations: Schema.optional(Schema.Array(Annotation)),
      }),
    ),
  ),
});

const CodexEvent = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    response: Schema.optional(Schema.Struct({ output: Schema.Array(CodexItem) })),
  }),
);

const decodeCodexEvent = Schema.decodeUnknownOption(CodexEvent);

/** The final output items of a Codex SSE stream (`response.completed`). */
const codexOutput = (sse: string) =>
  sse
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .flatMap((line) =>
      Option.match(decodeCodexEvent(line.slice(6)), {
        onNone: () => [],
        onSome: (event) =>
          event.type === "response.completed" || event.type === "response.done"
            ? (event.response?.output ?? [])
            : [],
      }),
    );

const codexSearch = (token: string, accountId: string | null, model: string, query: string) =>
  Effect.gen(function* () {
    const headers = new Headers({
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "text/event-stream",
      "OpenAI-Beta": "responses=experimental",
      originator: "farstep",
    });

    if (accountId !== null) headers.set("chatgpt-account-id", accountId);

    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(CODEX_URL, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model,
            store: false,
            stream: true,
            instructions: SEARCH_INSTRUCTIONS,
            input: [
              { type: "message", role: "user", content: [{ type: "input_text", text: query }] },
            ],
            // Codex can also search a stored copy of the web, which is of no use for today's facts.
            tools: [{ type: "web_search", external_web_access: true }],
            tool_choice: "auto",
            include: ["web_search_call.action.sources"],
          }),
        }),
      catch: (cause) => new WebError({ message: `search request failed: ${String(cause)}` }),
    });

    const body = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) => new WebError({ message: `search response failed: ${String(cause)}` }),
    });

    if (!response.ok)
      return yield* new WebError({
        message: `search failed (${response.status}): ${body.slice(0, 300)}`,
      });

    const output = codexOutput(body);

    const cited = output.flatMap((item) =>
      (item.content ?? []).flatMap((part) =>
        (part.annotations ?? []).flatMap((note) =>
          note.type === "url_citation" && note.url !== undefined
            ? [{ title: note.title ?? note.url, url: note.url }]
            : [],
        ),
      ),
    );

    const found = output.flatMap((item) =>
      (item.action?.sources ?? []).flatMap((source) =>
        source.url === undefined ? [] : [{ title: source.url, url: source.url }],
      ),
    );

    const summary = output
      .flatMap((item) => (item.type === "message" ? (item.content ?? []) : []))
      .map((part) => part.text ?? "")
      .join("");

    const feeds = output.flatMap((item) =>
      (item.action?.sources ?? []).flatMap((source) =>
        source.url === undefined && source.name !== undefined ? [source.name] : [],
      ),
    );

    return {
      sources: [...cited, ...found],
      summary:
        feeds.length === 0
          ? summary
          : `From the search provider's live data (${[...new Set(feeds)].join(", ")}), which has no page to open.\n\n${summary}`,
    };
  });

/* ---------- OpenRouter: web plugin ---------- */

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

const OpenRouterReply = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({
      message: Schema.Struct({
        content: Schema.optional(Schema.NullOr(Schema.String)),
        annotations: Schema.optional(
          Schema.Array(
            Schema.Struct({
              type: Schema.String,
              url_citation: Schema.optional(
                Schema.Struct({ url: Schema.String, title: Schema.optional(Schema.String) }),
              ),
            }),
          ),
        ),
      }),
    }),
  ),
});

const openRouterSearch = (key: string, model: string, query: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(OPENROUTER_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: SEARCH_INSTRUCTIONS },
              { role: "user", content: query },
            ],
            plugins: [{ id: "web", max_results: MAX_SOURCES }],
          }),
        }),
      catch: (cause) => new WebError({ message: `search request failed: ${String(cause)}` }),
    });

    const json = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: (cause) => new WebError({ message: `search response failed: ${String(cause)}` }),
    });

    if (!response.ok)
      return yield* new WebError({
        message: `search failed (${response.status}): ${JSON.stringify(json).slice(0, 300)}`,
      });

    const reply = yield* Schema.decodeUnknownEffect(OpenRouterReply)(json).pipe(
      Effect.mapError(() => new WebError({ message: "search reply was not understood" })),
    );

    const message = reply.choices[0]?.message;

    const sources = (message?.annotations ?? []).flatMap((note) =>
      note.url_citation === undefined
        ? []
        : [{ title: note.url_citation.title ?? note.url_citation.url, url: note.url_citation.url }],
    );

    return { sources, summary: message?.content ?? "" };
  });

/**
 * OpenAI adds this mark to the addresses it cites. An agent leaves it out when it opens the
 * page, and the page would then not be one that the search found (`Pages.ts`).
 */
export const withoutMark = (text: string) =>
  text.replaceAll(
    /([?&])utm_source=openai(&|(?![\w%.-]))/g,
    (_whole, before: string, after: string) => (after === "&" ? before : ""),
  );

/** Search the web with the provider of the thread's credential. Returns tool output text. */
export const search = (grant: AccessGrant, model: string, query: string) =>
  Effect.gen(function* () {
    const result = yield* AccessGrant.match(grant, {
      ApiKey: (key) => openRouterSearch(key.key, model, query),
      Bearer: (bearer) => codexSearch(bearer.token, bearer.accountId, model, query),
      ClaudeToken: () =>
        Effect.fail(new WebError({ message: "this credential has no web search" })),
      AgyCache: () => Effect.fail(new WebError({ message: "this credential has no web search" })),
    });

    const seen = new Set<string>();

    const sources: Array<Source> = result.sources.flatMap((source) => {
      const url = withoutMark(source.url);

      if (seen.has(url)) return [];
      seen.add(url);

      return [{ title: withoutMark(source.title), url }];
    });

    return formatSearch(query, sources.slice(0, MAX_SOURCES), withoutMark(result.summary));
  });

/* ---------- Fetch through Egress ---------- */

/** The Egress loopback: same host rules as the thread's container. */
export interface Proxy {
  readonly fetch: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>;
}

const MAX_REDIRECTS = 5;

/** Below this much text, an HTML page is taken to need JavaScript, and is rendered. */
const THIN_TEXT = 400;

/**
 * Renders a page that needs JavaScript as Markdown (Kitesurf on Browser Run).
 * Called only after Egress let the plain GET of the same URL through.
 */
export type Render<R> = (url: string) => Effect.Effect<string | null, never, R>;

const MAX_CHARS = 60_000;

/** Set by Egress on a page that only the web page tier let through, not the network access. */
export const PAGE_HEADER = "x-farstep-page";

/** Set by Egress when it refuses a page only because nobody named its address. */
export const UNNAMED_HEADER = "x-farstep-unnamed";

export const Page = Schema.Struct({
  url: Schema.String,
  status: Schema.Number,
  text: Schema.String,
  /** The page is outside the network access: no command of an agent can write to its host. */
  outside: Schema.Boolean,
});

export type Page = typeof Page.Type;

/** Pages with these answers refuse the reader. */
const REFUSED = new Set([401, 403, 429, 451, 503]);

/** What checks for robots say. Only looked for in a short page: an article can say it too. */
const CHECK_WORDS =
  /just a moment|verify (?:that )?you are (?:a )?human|are you (?:a robot|human)|not a robot|unusual traffic|enable javascript and cookies|press (?:and|&) hold|captcha|pardon our interruption/i;

const CHECK_LENGTH = 1500;

/**
 * Whether a site sent a check for robots in place of its page: AWS and Cloudflare say so in a
 * header, some answer 202 with a script only, and others say it in a few words. No model looks
 * at it: that would slow down every page, and these signs cost nothing.
 */
const isRobotCheck = (
  { status, headers }: Pick<HttpClientResponse.HttpClientResponse, "status" | "headers">,
  text: string,
) =>
  headers["x-amzn-waf-action"] !== undefined ||
  headers["cf-mitigated"] !== undefined ||
  (status === 202 && text.length < THIN_TEXT) ||
  (text.length < CHECK_LENGTH && CHECK_WORDS.test(text));

/** Fetch one page as text. Each redirect goes back through Egress, so each host is checked. */
export const fetchPage = <R = never>(proxy: Proxy, rawUrl: string, render?: Render<R>) =>
  Effect.gen(function* () {
    let url = yield* Effect.try({
      try: () => new URL(rawUrl),
      catch: () => new WebError({ message: `not a URL: ${rawUrl}` }),
    });

    if (url.protocol !== "https:" && url.protocol !== "http:")
      return yield* new WebError({ message: "only http and https URLs can be fetched" });

    // Egress sends secrets only over HTTPS; pages are read over HTTPS too.
    if (url.protocol === "http:") url = new URL(url.href.replace(/^http:/, "https:"));

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = yield* proxy
        .fetch(
          HttpClientRequest.get(url.href, {
            headers: {
              "user-agent": "farstep-agent/1.0",
              accept: "text/html,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.5",
            },
          }),
        )
        .pipe(
          Effect.mapError((cause) => new WebError({ message: `fetch failed: ${String(cause)}` })),
        );

      const location = response.headers["location"];

      if (response.status >= 300 && response.status < 400 && location !== undefined) {
        url = new URL(location, url);
        continue;
      }

      const body = yield* response.text.pipe(
        Effect.mapError(() => new WebError({ message: "the page body could not be read" })),
      );

      // Egress refusals say so in plain text: pass them to the agent as they are.
      if (body.startsWith("farstep egress:"))
        return yield* new WebError({
          message: body.trim(),
          unnamed: response.headers[UNNAMED_HEADER] !== undefined,
        });

      const type = response.headers["content-type"] ?? "";
      const html = /html/i.test(type);
      const plain = html ? htmlToText(body, url.href) : body;

      const turnedAway = (robots: boolean) =>
        new WebError({
          message: `${url.hostname} does not let automated readers in (status ${response.status}). Use another site that the search found`,
          refused: { url: url.href, robots },
        });

      if (html && isRobotCheck(response, plain)) return yield* turnedAway(true);

      // Only a page: an API's refusal says why, which the agent needs.
      if (html && REFUSED.has(response.status)) return yield* turnedAway(false);

      // A JavaScript app sends a near-empty shell: render it to read what a person sees.
      const rendered =
        html && response.status < 400 && render !== undefined && plain.length < THIN_TEXT
          ? yield* render(url.href)
          : null;

      if (rendered !== null && isRobotCheck(response, rendered)) return yield* turnedAway(true);

      const text = rendered ?? plain;

      return {
        url: url.href,
        status: response.status,
        text:
          text.length > MAX_CHARS
            ? `${text.slice(0, MAX_CHARS)}\n\n[cut at ${MAX_CHARS} characters]`
            : text,
        outside: response.headers[PAGE_HEADER] !== undefined,
      } satisfies Page;
    }

    return yield* new WebError({ message: "too many redirects" });
  });

const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

const decodeEntities = (text: string) =>
  text.replaceAll(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X"))
      return String.fromCodePoint(Number.parseInt(code.slice(2), 16));

    if (code.startsWith("#")) return String.fromCodePoint(Number.parseInt(code.slice(1), 10));

    return ENTITIES.get(code.toLowerCase()) ?? whole;
  });

/** A link's full address, or null for one that opens no page. */
const linkTo = (href: string, base: string | undefined) => {
  const target = decodeEntities(href.trim());

  if (target.startsWith("#") || !URL.canParse(target, base)) return null;

  const url = new URL(target, base);

  return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
};

/** A table cell that holds only text and links, so its row can stay on one line. */
const PLAIN_CELL = /<(t[dh])\b[^>]*>((?:(?!<(?:t[dhr]|table|pre|li|h[1-6])\b)[\s\S])*?)<\/\1>/gi;

/** Each table row on a line of its own with `|` between the cells: without it, 22 and 8 read as 228. */
const rowsToLines = (html: string) =>
  html
    .replaceAll(
      PLAIN_CELL,
      (_whole, tag: string, inner: string) =>
        `<${tag}>${inner.replaceAll(/<\/?(?:p|div|section|article|br|hr)\b[^>]*>|\s+/gi, " ")}</${tag}>`,
    )
    .replaceAll(/<\/t[dhr]>/gi, "")
    .replaceAll(/(?<!\s)\s*<t[dh]\b[^>]*>\s*/gi, " | ")
    .replaceAll(/(?<!\s)\s*<tr\b[^>]*>/gi, "\n");

/**
 * HTML as readable text: drops scripts and styles, keeps headings, list items, table rows and links.
 * `base` is the page's own address, for its relative links.
 */
export const htmlToText = (html: string, base?: string) => {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? "";

  const shown = html
    .replaceAll(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, "")
    .replaceAll(/<!--[\s\S]*?-->/g, "");

  const body = rowsToLines(shown)
    .replaceAll(/<h([1-6])[^>]*>/gi, (_whole, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replaceAll(/<li[^>]*>/gi, "\n- ")
    .replaceAll(
      /<a\b[^>]*?\bhref=(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
      (_whole, double: string | undefined, single: string | undefined, inner: string) => {
        const text = inner.replaceAll(/<[^>]+>/g, "").trim();
        const href = linkTo(double ?? single ?? "", base);

        return href === null ? text : `[${text}](${href.replaceAll("&", "&amp;")})`;
      },
    )
    .replaceAll(/<(br|hr)\s*\/?>/gi, "\n")
    .replaceAll(/<\/(p|div|section|article|h[1-6]|ul|ol|table|blockquote|pre)>/gi, "\n\n")
    .replaceAll(/<[^>]+>/g, "");

  const text = decodeEntities(body)
    .split("\n")
    .map((line) => line.replaceAll(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();

  return title === "" ? text : `# ${decodeEntities(title)}\n\n${text}`;
};
