import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Web search and fetch steps, shared by the server (Mode A tools write this
 * format) and the clients (they read sources from any agent's search step).
 * The text format is the one Claude Code's WebSearch tool returns, so one
 * reader covers Mode A and Mode B.
 */
export interface Source {
  readonly title: string;
  readonly url: string;
}

const SearchLinks = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ title: Schema.optional(Schema.String), url: Schema.String })),
);

const decodeLinks = Schema.decodeUnknownOption(SearchLinks);

/** Tool names (last `__` part, lower case) that search the web, in any run mode. */
const SEARCH_TOOLS = new Set(["websearch", "web_search", "google_web_search", "search_web"]);

/** Tool names that fetch one page. */
const FETCH_TOOLS = new Set(["webfetch", "web_fetch", "fetch", "read_url_content", "fetch_url"]);

const shortName = (name: string) => (name.split("__").at(-1) ?? name).toLowerCase();

export const isSearchTool = (name: string) => SEARCH_TOOLS.has(shortName(name));

export const isFetchTool = (name: string) => FETCH_TOOLS.has(shortName(name));

/** One search result as tool output text, in Claude Code's WebSearch format. */
export const formatSearch = (query: string, sources: ReadonlyArray<Source>, summary: string) =>
  [
    `Web search results for query: "${query}"`,
    `Links: ${JSON.stringify(sources.map((source) => ({ title: source.title, url: source.url })))}`,
    summary.trim(),
    "Cite the sources you use as markdown links.",
  ]
    .filter((part) => part !== "")
    .join("\n\n");

const isWebUrl = (value: string) => /^https?:\/\//i.test(value);

const dedupe = (sources: ReadonlyArray<Source>) => {
  const seen = new Set<string>();

  return sources.filter((source) => {
    if (seen.has(source.url)) return false;
    seen.add(source.url);

    return true;
  });
};

/**
 * The sources in a search step's output: Claude Code `Links: [...]` lines first,
 * then markdown links, then bare URLs (other CLIs print sources as text).
 */
export const sourcesOf = (output: string): ReadonlyArray<Source> => {
  const linked = output
    .split("\n")
    .filter((line) => line.startsWith("Links: "))
    .flatMap((line) =>
      Option.match(decodeLinks(line.slice("Links: ".length)), {
        onNone: () => [],
        onSome: (links) =>
          links
            .filter((link) => isWebUrl(link.url))
            .map((link) => ({ title: link.title ?? hostOf(link.url), url: link.url })),
      }),
    );

  if (linked.length > 0) return dedupe(linked);

  const markdown = [...output.matchAll(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g)].map(
    ([, title = "", url = ""]) => ({ title, url }),
  );

  const bare = [...output.matchAll(/https?:\/\/[^\s)"'<>\]]+/g)].map(([url]) => ({
    title: hostOf(url),
    url,
  }));

  return dedupe([...markdown, ...bare]);
};

/** The host of a URL without `www.`, or the text itself when it is not a URL. */
export const hostOf = (url: string) => {
  const match = /^https?:\/\/([^/?#:]+)/i.exec(url);

  return (match?.[1] ?? url).replace(/^www\./i, "");
};

/** The hosts of every web link in a text (a message, search results, a page that was read). */
export const linkedHosts = (text: string): ReadonlyArray<string> => [
  ...new Set(sourcesOf(text).map((source) => hostOf(source.url).toLowerCase())),
];

/**
 * May an agent read this host although the network level does not list it? Yes when the
 * owner or a search result named it: `known` holds those hosts, without `www.`.
 */
export const isKnownWebHost = (known: ReadonlyArray<string>, host: string) =>
  known.includes(host.toLowerCase().replace(/^www\./, ""));
