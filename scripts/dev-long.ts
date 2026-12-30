/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-runtime-typeof -- it changes texts by the name of their field in any answer, and leaves all else as it is. */
/**
 * Long words for dev-api.ts (`FARSTEP_DEV_LONG=1`): each name, title, branch, address and file name
 * that a person or an agent can choose gets longer on its way out, and short again on its way in.
 * So each screen shows what it does with a text that does not fit (scripts/text-fit).
 */

/** For a text with spaces, which can go on over lines. */
const WORDS = " and keep each word of a name that goes on for much too long";

/** For a text with no space, which has no place to break. */
const ONE_WORD = "-with-a-long-name-that-has-no-space-to-break";

/** For a sentence: the longest thing that agents write in one. */
const ADDRESS =
  " See https://dash.cloudflare.example/a7d3e9f1a5c2046b8d7e3f9a1b5c2d4e/workers/services/view/farstep-api-prod/production/observability/logs";

/** What people and agents name. */
const NAMES = new Set([
  "agentName",
  "author",
  "branch",
  "doing",
  "email",
  "file",
  "host",
  "label",
  "mac",
  "name",
  "path",
  "previousPath",
  "repository",
  "slug",
  "threadTitle",
  "title",
]);

/** What they write in sentences. */
const SENTENCES = new Set([
  "asks",
  "body",
  "description",
  "error",
  "explanation",
  "hint",
  "message",
  "note",
  "notes",
  "problem",
  "question",
  "reason",
  "said",
  "says",
  "summary",
  "text",
  "waitingReason",
]);

const longName = (value: string) => {
  // The host of a repository is one of these words, not an address.
  if (value === "" || value.includes("\n") || value === "github" || value === "farstep")
    return value;

  if (/\s/.test(value)) return value + WORDS;

  // Before the end of an email address or a file name, which can have a meaning.
  return value.replace(/(?=@|\.\w+$|$)/, ONE_WORD);
};

/** Not a text with a format of its own: a card, code or a file. */
const longSentence = (value: string) =>
  value === "" || /```|^[[{<]|^---/.test(value) ? value : value + ADDRESS;

const lengthen = (value: unknown, key = ""): unknown => {
  if (typeof value === "string") {
    if (NAMES.has(key)) return longName(value);

    return SENTENCES.has(key) ? longSentence(value) : value;
  }

  if (Array.isArray(value)) return value.map((item) => lengthen(item, key));

  if (typeof value !== "object" || value === null) return value;

  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, lengthen(item, name)]),
  );
};

/** An answer of the Api, which has one JSON value on each line. */
export const longAnswer = (response: Response) => {
  if (response.body === null) return response;

  let rest = "";

  const lines = new TransformStream<string, string>({
    transform: (chunk, controller) => {
      const parts = (rest + chunk).split("\n");

      rest = parts.pop() ?? "";

      for (const line of parts)
        controller.enqueue(`${line === "" ? "" : JSON.stringify(lengthen(JSON.parse(line)))}\n`);
    },
    flush: (controller) => {
      if (rest !== "") controller.enqueue(JSON.stringify(lengthen(JSON.parse(rest))));
    },
  });

  const body = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(lines)
    .pipeThrough(new TextEncoderStream());

  return new Response(body, { status: response.status, headers: response.headers });
};

const short = (text: string) =>
  [WORDS, ONE_WORD, ADDRESS].reduce((left, added) => left.replaceAll(added, ""), text);

/** The names of a question as the sample data has them. */
export const shortRequest = async (request: Request) => {
  const { headers, method } = request;
  const body = method === "POST" ? short(await request.text()) : null;

  return new Request(short(request.url), { method, headers, body });
};
