import type { NetworkSecret } from "@farstep/contract/Environment";
import {
  basicTemplate,
  basicUserOf,
  curlOf,
  headersOf,
  hostsOf,
  needsValue,
  prefixOf,
  secretProblem,
  templateOf,
  valueProblem,
} from "@farstep/contract/Secrets";
import * as Schema from "effect/Schema";
import type { Html } from "effect/ui/html";
import { Dropdown } from "../components/Dropdown.ts";
import { icon } from "./Icons.ts";

/** The form of a network secret: in the project's settings, and in the prompt for a key in a chat. */

const HeaderDraft = Schema.Struct({
  /** What its key ends with. Empty: the first one, whose key is the secret's name. */
  id: Schema.String,
  header: Schema.String,
  prefix: Schema.String,
  value: Schema.String,
  /** The row came with a secret that is there, so its key can have a value already. */
  stored: Schema.Boolean,
});

type HeaderDraft = typeof HeaderDraft.Type;

const Kind = Schema.Literals(["bearer", "basic", "custom"]);

type Kind = typeof Kind.Type;

export const SecretDraft = Schema.Struct({
  name: Schema.String,
  kind: Kind,
  /** As typed, with commas or spaces between them. */
  websites: Schema.String,
  paths: Schema.String,
  user: Schema.String,
  headers: Schema.Array(HeaderDraft),
  example: Schema.Boolean,
});

export type SecretDraft = typeof SecretDraft.Type;

const BEARER = { header: "Authorization", prefix: "Bearer" };

const KINDS: ReadonlyArray<{ readonly value: Kind; readonly label: string }> = [
  { value: "bearer", label: "Bearer" },
  { value: "basic", label: "User name and password" },
  { value: "custom", label: "Custom header" },
];

export const newSecret: SecretDraft = {
  name: "",
  kind: "bearer",
  websites: "",
  paths: "",
  user: "",
  headers: [{ id: "", ...BEARER, value: "", stored: false }],
  example: false,
};

export const secretDraft = (secret: NetworkSecret): SecretDraft => {
  const user = basicUserOf(secret.template);
  const isAuthorization = secret.header.toLowerCase() === "authorization";
  const { moreHeaders = [] } = secret;
  const basic = user !== null && isAuthorization && moreHeaders.length === 0;

  return {
    ...newSecret,
    name: secret.name,
    kind: basic
      ? "basic"
      : isAuthorization && prefixOf(secret.template) === BEARER.prefix
        ? "bearer"
        : "custom",
    websites: hostsOf(secret).join(", "),
    paths: (secret.paths ?? []).join(", "),
    user: user ?? "",
    headers: headersOf(secret).map(({ header, key, template }) => ({
      id: key.slice(secret.name.length + 1),
      header,
      prefix: prefixOf(template),
      value: "",
      stored: true,
    })),
  };
};

const listOf = (text: string) => [...new Set(text.split(/[\s,]+/).filter((item) => item !== ""))];

const toSecret = (draft: SecretDraft): NetworkSecret => {
  const name = draft.name.trim().toUpperCase();
  const [host = "", ...otherHosts] = listOf(draft.websites.toLowerCase());
  const [first, ...more] = draft.headers;

  return {
    name,
    host,
    otherHosts,
    paths: listOf(draft.paths),
    header: draft.kind === "basic" ? BEARER.header : (first?.header.trim() ?? ""),
    template: draft.kind === "basic" ? basicTemplate(draft.user) : templateOf(first?.prefix ?? ""),
    moreHeaders:
      draft.kind === "basic"
        ? []
        : more.map(({ header, id, prefix }) => ({
            header: header.trim(),
            template: templateOf(prefix),
            key: `${name}/${id}`,
          })),
  };
};

/**
 * The secret with its new values by key, or what is wrong. `before` is what is stored: a value that
 * is left empty then stays, unless it would go to another place.
 */
export const secretOf = (
  draft: SecretDraft,
  before: NetworkSecret | null,
):
  | { readonly secret: NetworkSecret; readonly values: Readonly<Record<string, string>> }
  | { readonly problem: string } => {
  const secret = toSecret(draft);
  const problem = secretProblem(secret);

  if (problem !== null) return { problem };

  if (draft.kind === "basic" && draft.user.includes("}"))
    return { problem: "A user name cannot have a } in it." };

  const needed = needsValue(secret, before ?? undefined);
  const values: Record<string, string> = {};

  for (const [index, { header, key }] of headersOf(secret).entries()) {
    const row = draft.headers[index];
    const value = row?.value.trim() ?? "";
    // The first row was taken away: the stored value of the first key is not for this header.
    const moved = index === 0 && row?.id !== "";
    const isStored = row?.stored === true;

    // A new row can have the key of one that was taken away, and must not get its value.
    if (value === "" && isStored && !needed.includes(key) && !moved) continue;

    const wrong =
      value === "" && isStored && before !== null
        ? `Paste the value of ${header} again, because this secret goes to another place now.`
        : valueProblem(value);

    if (wrong !== null) return { problem: wrong };

    values[key] = value;
  }

  return { secret, values };
};

type H<M> = Html.H<M>;

const field = <M>(
  h: H<M>,
  label: string,
  value: string,
  changed: (value: string) => M,
  options: {
    readonly placeholder?: string;
    readonly secret?: boolean;
    readonly note?: string;
    readonly disabled?: boolean | undefined;
  } = {},
) =>
  h.label.class("field").children(
    h.span.class("field-label small").children(label),
    h.input
      .class("mono")
      .attr("type", options.secret === true ? "password" : "text")
      .attr("autocomplete", "off")
      .attr("autocapitalize", "off")
      .attr("spellcheck", "false")
      .attr("placeholder", options.placeholder ?? "")
      .disabled(options.disabled === true)
      .value(value)
      .on("input", (event) => changed(event.value)),
    options.note === undefined ? null : h.span.class("field-hint").children(options.note),
  );

const STORED = "••••••••";

/** What a value field says while it is empty. */
const valueHint = (row: HeaderDraft | undefined, stored: boolean) =>
  stored && row?.stored === true ? STORED : "Paste the key";

const withRow = (draft: SecretDraft, index: number, part: Partial<HeaderDraft>): SecretDraft => ({
  ...draft,
  headers: draft.headers.map((row, at) => (at === index ? { ...row, ...part } : row)),
});

const nextId = (rows: ReadonlyArray<HeaderDraft>) =>
  String(1 + Math.max(1, ...rows.map(({ id }) => (id === "" ? 1 : Number(id) || 1))));

const withKind = (draft: SecretDraft, kind: Kind): SecretDraft => {
  const [first, ...more] = draft.headers;
  const value = first?.value ?? "";
  const start = kind === "custom" ? { header: "", prefix: "" } : BEARER;

  return {
    ...draft,
    kind,
    headers: [
      { id: first?.id ?? "", ...start, value, stored: first?.stored ?? false },
      ...(kind === "basic" ? [] : more),
    ],
  };
};

const headerRows = <M>(
  h: H<M>,
  draft: SecretDraft,
  changed: (draft: SecretDraft) => M,
  stored: boolean,
) =>
  h.div.class("secret-part").children(
    h.span.class("field-label small").children("Custom headers"),
    h.p
      .class("field-hint")
      .children(
        "Farstep adds them to each request to these websites. Use the header name from the API's docs, such as Authorization or X-API-Key. Leave Prefix empty if the API takes the key alone.",
      ),
    ...draft.headers.map((row, index) =>
      h.div
        .key(row.id === "" ? "first" : row.id)
        .class("secret-header")
        .children(
          field(
            h,
            "Header name",
            row.header,
            (header) => changed(withRow(draft, index, { header })),
            { placeholder: "X-API-Key" },
          ),
          field(h, "Prefix", row.prefix, (prefix) => changed(withRow(draft, index, { prefix }))),
          field(h, "Value", row.value, (value) => changed(withRow(draft, index, { value })), {
            secret: true,
            placeholder: valueHint(row, stored),
          }),
          h.button
            .class("icon-button")
            .attr("type", "button")
            .attr("aria-label", `Remove the header ${row.header}`)
            .attr("title", "Remove this header")
            .disabled(draft.headers.length === 1)
            .on(
              "click",
              changed({ ...draft, headers: draft.headers.filter((_, at) => at !== index) }),
            )
            .children(icon(h, "close", 14, 2)),
        ),
    ),
    h.button
      .key("add")
      .class("button button-quiet button-small secret-add")
      .attr("type", "button")
      .on(
        "click",
        changed({
          ...draft,
          headers: [
            ...draft.headers,
            { id: nextId(draft.headers), header: "", prefix: "", value: "", stored: false },
          ],
        }),
      )
      .children(icon(h, "plus", 14, 2), "Add header"),
  );

/** The fields. The name is only there for a new secret: agents and checks know a secret by it. */
export const secretFields = <M>(
  h: H<M>,
  draft: SecretDraft,
  changed: (draft: SecretDraft) => M,
  options: { readonly named: boolean; readonly stored: boolean },
) => {
  const [first] = draft.headers;

  return h.div.class("secret-fields").children(
    options.named
      ? field(h, "Name", draft.name, (name) => changed({ ...draft, name }), {
          placeholder: "STRIPE_API_KEY",
          note: "Agents see the name and the websites, never the value.",
        })
      : null,
    h.label.class("field").children(
      h.span.class("field-label small").children("Secret type"),
      Dropdown(h, {
        key: "kind",
        props: { label: "Secret type", options: KINDS, value: draft.kind },
        onEmit: {
          Picked: ({ value }) =>
            changed(withKind(draft, KINDS.find((kind) => kind.value === value)?.value ?? "bearer")),
        },
      }),
    ),
    field(h, "Allowed websites", draft.websites, (websites) => changed({ ...draft, websites }), {
      placeholder: "api.example.com",
      note: "Farstep sends the key only to these websites. For all subdomains, use * at the start (*.example.com).",
    }),
    field(h, "Path prefixes (optional)", draft.paths, (paths) => changed({ ...draft, paths }), {
      placeholder: "/api/v1/",
      note: "Only requests under these paths get the key. Leave it empty for the whole website.",
    }),
    draft.kind === "basic"
      ? h.div
          .key("basic")
          .class("secret-pair")
          .children(
            field(h, "User name", draft.user, (user) => changed({ ...draft, user })),
            field(
              h,
              "Password",
              first?.value ?? "",
              (value) => changed(withRow(draft, 0, { value })),
              { secret: true, placeholder: valueHint(first, options.stored) },
            ),
          )
      : headerRows(h, draft, changed, options.stored),
    h.div
      .key("example")
      .class("secret-part")
      .children(
        h.button
          .class("secret-example")
          .attr("type", "button")
          .attr("aria-expanded", draft.example ? "true" : "false")
          .on("click", changed({ ...draft, example: !draft.example }))
          .children(
            icon(h, draft.example ? "chevronDown" : "chevronRight", 13, 2),
            "See what a request looks like",
          ),
        draft.example ? h.pre.class("secret-curl mono").children(curlOf(exampleOf(draft))) : null,
      ),
  );
};

/** What is not typed yet has the words of its field. */
const exampleOf = (draft: SecretDraft): NetworkSecret => {
  const secret = toSecret(draft);

  return {
    ...secret,
    host: secret.host || "api.example.com",
    header: secret.header || "X-API-Key",
  };
};

/** Only the fields for the values: the agent filled in the rest. */
export const valueFields = <M>(
  h: H<M>,
  draft: SecretDraft,
  changed: (draft: SecretDraft) => M,
  disabled: boolean,
) =>
  h.div
    .class("secret-fields")
    .children(
      ...draft.headers.map((row, index) =>
        h.div
          .key(row.id === "" ? "first" : row.id)
          .children(
            field(
              h,
              draft.kind === "basic"
                ? `Password of ${draft.user}`
                : draft.headers.length === 1
                  ? "Key"
                  : row.header,
              row.value,
              (value) => changed(withRow(draft, index, { value })),
              { secret: true, placeholder: "Paste the key", disabled },
            ),
          ),
      ),
    );
