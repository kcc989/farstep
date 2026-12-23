/**
 * What a GraphQL document changes. The proxy decides about a request by the mutations in it,
 * so it reads the document as GitHub does and not by a search for words.
 */

/** Strings and comments first, so that nothing inside them counts. A lone quote is an error. */
const TOKENS =
  /"""(?:\\"""|[\s\S])*?"""|"(?:\\.|[^"\\\n\r])*"|#[^\n\r]*|\.\.\.|[A-Za-z_]\w*|[{}()[\]:@"]/g;

const NAME = /^[A-Za-z_]/;
const OPERATIONS = new Set(["query", "mutation", "subscription", "fragment"]);

/**
 * The mutations that a document can run, in any of its operations; empty when it only reads.
 * Null when it cannot be read, or when a fragment holds the mutations.
 */
export const mutationsOf = (document: string): ReadonlyArray<string> | null => {
  const tokens = (document.match(TOKENS) ?? []).filter(
    (token) => !token.startsWith("#") && (token === '"' || !token.startsWith('"')),
  );

  const found: Array<string> = [];
  let kind: string | null = null;
  let depth = 0;
  let inArguments = 0;

  for (const [index, token] of tokens.entries()) {
    if (token === '"') return null;

    if (token === "(" || token === "[") inArguments++;
    else if (token === ")" || token === "]") inArguments--;
    else if (inArguments > 0) continue;
    else if (token === "{") {
      kind ??= "query";
      depth++;
    } else if (token === "}") {
      depth--;

      if (depth === 0) kind = null;
    } else if (depth === 0 && kind === null) {
      if (!OPERATIONS.has(token)) return null;

      kind = token;
    } else if (depth === 1 && kind === "mutation") {
      if (token === "...") return null;

      // An alias, or the name of a directive, is not the field.
      if (NAME.test(token) && tokens[index + 1] !== ":" && tokens[index - 1] !== "@")
        found.push(token);
    }

    if (depth < 0 || inArguments < 0) return null;
  }

  return depth === 0 && inArguments === 0 && kind === null ? found : null;
};
