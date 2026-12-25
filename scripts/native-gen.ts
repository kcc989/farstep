/**
 * Generates the native Mac app's Rust sources from the TypeScript sources of truth:
 *
 * - `native/mac/contract/openrpc.json`: the Api contract as OpenRPC (JSON Schema),
 *   compiled from the Effect Schema group in packages/contract by Effect's own OpenRpc.
 * - `native/mac/src/generated/contract.rs`: serde types and one marker type per RPC,
 *   compiled from that document. Type names come from the contract's exports.
 * - `native/mac/src/generated/tokens.rs`: the design tokens from packages/design.
 * - `native/mac/src/generated/icons.rs`: the web app's line icons as SVG, one per stroke width.
 * - `native/mac/src/generated/network.rs`: the package manager hosts that Limited network access allows.
 * - `native/mac/src/generated/sandbox.rs`: the MCP Apps sandbox proxy page.
 * - `native/mac/src/generated/artifact.rs`: the script of the page around an artifact.
 *
 *   bun scripts/native-gen.ts           # write the files
 *   bun scripts/native-gen.ts --check   # fail if a committed file is out of date (CI)
 */
import { Api } from "@farstep/contract/Api";
import { CLOUDFLARE_TOKEN_URL, CLOUDFLARE_USAGE_TOKEN_URL } from "@farstep/contract/Cloudflare";
import { PACKAGE_MANAGER_HOSTS } from "@farstep/contract/Network";
import { MCP_SANDBOX_HTML } from "@farstep/contract/McpSandbox";
import * as Tokens from "@farstep/design/Tokens";
import { iconPaths, markPaths } from "@farstep/web/ui/Icons";
import * as Schema from "effect/Schema";
import { OpenRpc } from "effect/rpc";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");
const out = join(root, "native/mac");
const check = process.argv.includes("--check");

/* ---------- The JSON Schema subset the contract compiles to ---------- */

type EnumValue = string | number | boolean | null;

interface Node {
  readonly type?: string;
  readonly enum?: ReadonlyArray<EnumValue>;
  readonly anyOf?: ReadonlyArray<Node>;
  readonly properties?: { readonly [field: string]: Node };
  readonly required?: ReadonlyArray<string>;
  readonly items?: Node | ReadonlyArray<Node>;
  readonly additionalProperties?: Node | boolean;
  readonly $ref?: string;
  /** Set by this script: a JSON-codec number (a number, "NaN", "Infinity" or "-Infinity"). */
  readonly codecNumber?: boolean;
}

const NodeSchema: Schema.Codec<Node> = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  enum: Schema.optionalKey(
    Schema.Array(Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null])),
  ),
  anyOf: Schema.optionalKey(Schema.Array(Schema.suspend(() => NodeSchema))),
  properties: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => NodeSchema),
    ),
  ),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
  items: Schema.optionalKey(
    Schema.Union([
      Schema.suspend(() => NodeSchema),
      Schema.Array(Schema.suspend(() => NodeSchema)),
    ]),
  ),
  additionalProperties: Schema.optionalKey(
    Schema.Union([Schema.suspend(() => NodeSchema), Schema.Boolean]),
  ),
  $ref: Schema.optionalKey(Schema.String),
  codecNumber: Schema.optionalKey(Schema.Boolean),
});

const Definitions = Schema.Record(Schema.String, NodeSchema);

const OpenRpcDocument = Schema.Struct({
  methods: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      result: Schema.Struct({ schema: NodeSchema }),
      "x-effect-params-schema": Schema.optionalKey(NodeSchema),
      "x-effect-stream": Schema.optionalKey(Schema.Struct({ itemSchema: NodeSchema })),
    }),
  ),
  components: Schema.Struct({ schemas: Definitions }),
});

/* ---------- OpenRPC document ---------- */

const spec = OpenRpc.fromRpcGroup(Api, { info: { title: "Farstep Api", version: "1" } });
const contract = Schema.decodeUnknownSync(OpenRpcDocument)(spec);
const components = contract.components.schemas;

const isList = (value: Node | ReadonlyArray<Node>): value is ReadonlyArray<Node> =>
  Array.isArray(value);

const isNull = (node: Node) => node.type === "null";
const isNanEnum = (node: Node) => node.type === "string" && (node.enum ?? []).includes("NaN");

/** Resolves `$ref`s and drops what does not change the Rust type, so equal types compare equal. */
const canonical = (node: Node, defs: { readonly [name: string]: Node }): Node => {
  if (node.$ref !== undefined) {
    const target = defs[node.$ref.split("/").at(-1) ?? ""];

    return canonical(target ?? {}, defs);
  }

  const resolve = (child: Node) => canonical(child, defs);
  const result: { -readonly [K in keyof Node]: Node[K] } = {};

  if (node.type !== undefined) result.type = node.type;

  if (node.enum !== undefined) result.enum = node.enum;

  if (node.anyOf !== undefined) result.anyOf = node.anyOf.map(resolve);

  if (node.properties !== undefined) {
    result.properties = Object.fromEntries(
      Object.entries(node.properties).map(([field, child]) => [field, resolve(child)]),
    );
  }

  if (node.required !== undefined) result.required = node.required;

  if (node.items !== undefined) {
    result.items = isList(node.items) ? node.items.map(resolve) : resolve(node.items);
  }

  // Exports allow excess keys and the RPC codec does not; the Rust type is the same.
  const extra = node.additionalProperties;

  if (extra !== undefined && extra !== true && extra !== false) {
    result.additionalProperties = resolve(extra);
  }

  if (node.codecNumber === true) result.codecNumber = true;

  return result;
};

const keyOf = (node: Node) => JSON.stringify(node);

/* ---------- Names from the contract's exports ---------- */

const names = new Map<string, string>();
const contractDir = join(root, "packages/contract/src");

const moduleFiles = readdirSync(contractDir)
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  .toSorted();

for (const file of moduleFiles) {
  const exported: ReadonlyArray<[string, Schema.Top]> = Object.entries(
    await import(join(contractDir, file)),
  ).flatMap(([name, value]) => (Schema.isSchema(value) ? [[name, value]] : []));

  for (const [exportName, schema] of exported.toSorted(([a], [b]) => a.localeCompare(b))) {
    const document = Schema.toJsonSchemaDocument(schema);
    const defs = Schema.decodeUnknownSync(Definitions)(document.definitions);
    const node = canonical(Schema.decodeUnknownSync(NodeSchema)(document.schema), defs);
    const nameable = node.type === "object" || node.anyOf !== undefined || node.enum !== undefined;
    const key = keyOf(node);

    if (nameable && !names.has(key)) names.set(key, exportName);
  }
}

/* ---------- Rust emitter ---------- */

const RUST_KEYWORDS = new Set([
  "type",
  "ref",
  "move",
  "match",
  "fn",
  "mod",
  "use",
  "impl",
  "self",
  "super",
  "crate",
  "loop",
  "where",
  "async",
  "await",
  "dyn",
  "box",
  "struct",
  "enum",
  "trait",
  "static",
  "const",
  "in",
]);

const pascal = (value: string) =>
  value
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

const snake = (value: string) => {
  const result = value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();

  return RUST_KEYWORDS.has(result) ? `r#${result}` : result;
};

const items: Array<string> = [];
const emitted = new Map<string, string>();
const taken = new Set<string>();

const uniqueName = (wanted: string) => {
  let name = wanted;
  let n = 2;

  while (taken.has(name)) name = `${wanted}${n++}`;

  taken.add(name);

  return name;
};

const tagOf = (node: Node): string | null => {
  const tag = node.properties?.["_tag"]?.enum;

  if (node.type !== "object" || tag?.length !== 1) return null;

  const [value] = tag;

  return value === undefined || value === null ? null : String(value);
};

const docLine = (text: string) => `/// ${text}`;

/** The Rust type for a schema. `hint` names an anonymous type after where it sits. */
const rustType = (input: Node, hint: string): string => {
  const node = canonical(input, components);

  if (keyOf(node) === "{}") return "serde_json::Value";

  if (node.codecNumber === true) return "Num";

  const anyOf = node.anyOf;

  if (anyOf !== undefined) {
    // A JSON-codec number, alone or inside a wider union.
    const nanIndex = anyOf.findIndex(isNanEnum);

    if (nanIndex >= 0) {
      const merged = anyOf
        .filter((_, index) => index !== nanIndex)
        .map((branch) => (branch.type === "number" ? { codecNumber: true } : branch));

      return merged.length === 1 && merged[0] !== undefined
        ? rustType(merged[0], hint)
        : rustType({ anyOf: merged }, hint);
    }

    const rest = anyOf.filter((branch) => !isNull(branch));

    if (rest.length < anyOf.length) {
      const [only] = rest;

      if (only === undefined) return "()";

      return `Option<${rest.length === 1 ? rustType(only, hint) : rustType({ anyOf: rest }, hint)}>`;
    }

    return namedType(node, hint);
  }

  switch (node.type) {
    case "string":
      return node.enum === undefined ? "String" : namedType(node, hint);
    case "number":
      return "f64";
    case "integer":
      return "i64";
    case "boolean":
      return "bool";
    case "null":
      return "()";
    case "array":
      return node.items === undefined || isList(node.items)
        ? "Vec<serde_json::Value>"
        : `Vec<${rustType(node.items, hint)}>`;
    case "object": {
      const extra = node.additionalProperties;

      if (
        node.properties === undefined &&
        extra !== undefined &&
        extra !== true &&
        extra !== false
      ) {
        return `std::collections::BTreeMap<String, ${rustType(extra, hint)}>`;
      }

      return namedType(node, hint);
    }

    default:
      return "serde_json::Value";
  }
};

/** Emits a struct or enum once per type and returns its name. */
const namedType = (node: Node, hint: string): string => {
  const key = keyOf(node);
  const existing = emitted.get(key);

  if (existing !== undefined) return existing;

  const name = uniqueName(names.get(key) ?? pascal(hint));

  emitted.set(key, name);

  if (node.anyOf !== undefined) {
    emitUnion(name, node.anyOf);

    return name;
  }

  if (node.enum !== undefined) {
    emitStringEnum(name, node.enum);

    return name;
  }

  items.push(
    [
      "#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]",
      `pub struct ${name} {`,
      structBody(node, name, false),
      "}",
    ].join("\n"),
  );

  return name;
};

const emitUnion = (name: string, branches: ReadonlyArray<Node>) => {
  const tags = branches.map(tagOf);

  if (tags.every((tag) => tag !== null)) {
    const variants = branches.map((branch, index) => {
      const tag = tags[index] ?? "";
      const body = structBody(branch, `${name}${pascal(tag)}`, true);

      return `    #[serde(rename = "${tag}")]\n    ${pascal(tag)}${body === "" ? "" : ` {\n${body}    }`},`;
    });

    items.push(
      [
        "#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]",
        '#[serde(tag = "_tag")]',
        `pub enum ${name} {`,
        ...variants,
        "}",
      ].join("\n"),
    );

    return;
  }

  if (branches.every((branch) => branch.type === "string" && branch.enum !== undefined)) {
    emitStringEnum(
      name,
      branches.flatMap((branch) => branch.enum ?? []),
    );

    return;
  }

  const variants = branches.map(
    (branch, index) => `    V${index}(${rustType(branch, `${name}V${index}`)}),`,
  );

  items.push(
    [
      "#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]",
      "#[serde(untagged)]",
      `pub enum ${name} {`,
      ...variants,
      "}",
    ].join("\n"),
  );
};

const emitStringEnum = (name: string, values: ReadonlyArray<EnumValue>) => {
  const variants = values.map((value) => {
    const text = String(value);
    const variant = (text.startsWith("-") ? "Neg" : "") + (pascal(text) || "Empty");

    return `    #[serde(rename = ${JSON.stringify(text)})]\n    ${/^[0-9]/.test(variant) ? `V${variant}` : variant},`;
  });

  items.push(
    [
      "#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]",
      `pub enum ${name} {`,
      ...variants,
      "}",
    ].join("\n"),
  );
};

/** Struct fields. In a tagged enum variant the `_tag` field is left to serde. */
const structBody = (node: Node, name: string, inVariant: boolean): string => {
  const required = new Set(node.required ?? []);
  const indent = inVariant ? "        " : "    ";
  const lines: Array<string> = [];

  for (const [field, child] of Object.entries(node.properties ?? {})) {
    if (inVariant && field === "_tag") continue;

    const base = rustType(child, `${name}${pascal(field)}`);
    const nullable = base.startsWith("Option<");
    const optional = !required.has(field) || nullable;
    /* An optional `NullOr` key has three states: missing, null and a value. */
    const tristate = !required.has(field) && nullable;
    const fieldType = tristate || !nullable ? (optional ? `Option<${base}>` : base) : base;
    const rustName = snake(field);

    const attrs = [
      ...(rustName.replace("r#", "") === field ? [] : [`rename = ${JSON.stringify(field)}`]),
      /* A required `NullOr` field must still be sent, as null; only a missing key may be left out. */
      ...(optional ? ["default"] : []),
      ...(required.has(field) ? [] : ['skip_serializing_if = "Option::is_none"']),
      ...(tristate ? ['with = "crate::rpc::tristate"'] : []),
    ];

    if (attrs.length > 0) lines.push(`${indent}#[serde(${attrs.join(", ")})]`);

    lines.push(`${indent}${inVariant ? "" : "pub "}${rustName}: ${fieldType},`);
  }

  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
};

/* ---------- Methods ---------- */

const methodItems = contract.methods.map((method) => {
  const tag = method.name;
  const params = method["x-effect-params-schema"];

  const payloadType =
    params === undefined
      ? "()"
      : keyOf(canonical(params, components)) === "{}"
        ? "EmptyPayload"
        : rustType(params, `${tag}Payload`);

  // Every RPC has its own payload name, even where two share a type.
  const payload =
    payloadType === "()" || payloadType === `${tag}Payload` ? payloadType : `${tag}Payload`;

  const alias = payload === payloadType ? [] : [`pub type ${tag}Payload = ${payloadType};`, ""];
  const success = rustType(method.result.schema, `${tag}Success`);
  const stream = method["x-effect-stream"];

  const lines = [
    ...alias,
    docLine(`The \`${tag}\` RPC.`),
    `pub struct ${tag};`,
    "",
    `impl Rpc for ${tag} {`,
    `    const TAG: &'static str = "${tag}";`,
    `    type Payload = ${payload};`,
    `    type Success = ${success};`,
    "}",
  ];

  if (stream === undefined) return lines.join("\n");

  const item = rustType(stream.itemSchema, `${tag}Item`);

  return [...lines, "", `impl StreamRpc for ${tag} {`, `    type Item = ${item};`, "}"].join("\n");
});

const failureType = rustType(
  { anyOf: Object.keys(components).map((name) => ({ $ref: `#/components/schemas/${name}` })) },
  "ApiError",
);

const contractRs = [
  "// @generated by scripts/native-gen.ts from packages/contract (Effect Schema, via OpenRPC).",
  "// Do not edit. Run `bun scripts/native-gen.ts` after changing the contract; CI checks it.",
  "#![allow(dead_code, clippy::all)]",
  "",
  "use serde::{Deserialize, Serialize};",
  "",
  "pub use super::num::Num;",
  "",
  docLine("One RPC of the Api group: its wire tag, payload and success value."),
  "pub trait Rpc {",
  "    const TAG: &'static str;",
  "    type Payload: Serialize;",
  "    type Success: serde::de::DeserializeOwned;",
  "}",
  "",
  docLine("A streaming RPC: the server sends `Item`s as `Chunk` messages before the `Exit`."),
  "pub trait StreamRpc: Rpc {",
  "    type Item: serde::de::DeserializeOwned;",
  "}",
  "",
  docLine("The payload of an RPC that takes an empty object."),
  "#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]",
  "pub struct EmptyPayload {}",
  "",
  docLine("Every typed failure an RPC can return."),
  `pub type ApiFailure = ${failureType};`,
  "",
  ...items.flatMap((item) => [item, ""]),
  ...methodItems.flatMap((item) => [item, ""]),
].join("\n");

/* ---------- Tokens ---------- */

const rgba = (value: string) => {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);

  if (hex !== null) return `Rgba::hex(0x${(hex[1] ?? "").toUpperCase()}, 1.0)`;

  const parts = /^rgba\(([^)]+)\)$/.exec(value);

  if (parts === null) return null;

  const [r = 0, g = 0, b = 0, a = 1] = (parts[1] ?? "")
    .split(",")
    .map((part) => Number(part.trim()));

  const packed = ((r << 16) | (g << 8) | b).toString(16).toUpperCase().padStart(6, "0");

  return `Rgba::hex(0x${packed}, ${a.toFixed(3)})`;
};

/** A CSS box-shadow list as `Shadow` values: x, y, blur, spread, color, inset. */
const shadows = (value: string) =>
  value.split(/,(?![^(]*\))/).map((part) => {
    const inset = part.includes("inset");
    const color = /(rgba\([^)]+\)|#[0-9a-fA-F]{6})/.exec(part)?.[0] ?? "#000000";

    const [x = 0, y = 0, blur = 0, spread = 0] = part
      .replace(color, "")
      .replace("inset", "")
      .trim()
      .split(/\s+/)
      .map((length) => Number(length.replace("px", "")));

    const fill = rgba(color) ?? "Rgba::hex(0x000000, 0.0)";

    return `Shadow { x: ${x.toFixed(1)}, y: ${y.toFixed(1)}, blur: ${blur.toFixed(1)}, spread: ${spread.toFixed(1)}, color: ${fill}, inset: ${inset} }`;
  });

const palette = (colors: { readonly [token: string]: string }) =>
  Object.entries(colors).map(([token, value]) => {
    const color = rgba(value);

    return color === null
      ? `    ${snake(token)}: &[\n        ${shadows(value).join(",\n        ")},\n    ],`
      : `    ${snake(token)}: ${color},`;
  });

const px = (value: string) => Number(value.replace(/px|ms/, "")).toFixed(1);

const tokensRs = [
  "// @generated by scripts/native-gen.ts from packages/design/src/Tokens.ts.",
  "// Do not edit. Change the token there and run `bun scripts/native-gen.ts`; CI checks it.",
  "#![allow(dead_code)]",
  "",
  "use super::color::{Rgba, Shadow};",
  "",
  docLine("One mode's colors and elevations."),
  "#[derive(Debug, Clone, Copy)]",
  "pub struct Palette {",
  ...Object.entries(Tokens.color.light).map(
    ([token, value]) =>
      `    pub ${snake(token)}: ${rgba(value) === null ? "&'static [Shadow]" : "Rgba"},`,
  ),
  "}",
  "",
  "pub const LIGHT: Palette = Palette {",
  ...palette(Tokens.color.light),
  "};",
  "",
  "pub const DARK: Palette = Palette {",
  ...palette(Tokens.color.dark),
  "};",
  "",
  `pub const FONT_SANS: &str = "Figtree";`,
  `pub const FONT_MONO: &str = "Geist Mono";`,
  "",
  ...Object.entries(Tokens.type).map(([token, value]) =>
    token.endsWith("Leading")
      ? `pub const TYPE_${snake(token).toUpperCase()}: f32 = ${Number(value).toFixed(2)};`
      : `pub const TYPE_${snake(token).toUpperCase()}: f32 = ${px(value)};`,
  ),
  "",
  ...Object.entries(Tokens.corners).map(
    ([token, value]) => `pub const RADIUS_${snake(token).toUpperCase()}: f32 = ${px(value)};`,
  ),
  "",
  `pub const MOTION_MS: f32 = ${px(Tokens.motion.duration)};`,
  "",
  ...Object.entries(Tokens.layout).map(
    ([token, value]) => `pub const ${snake(token).toUpperCase()}: f32 = ${px(value)};`,
  ),
  "",
  docLine("The skies of a weather card, top then bottom, the same in light and dark."),
  ...Object.entries(Tokens.sky).map(
    ([name, [top, bottom]]) =>
      `pub const SKY_${name.toUpperCase()}: [Rgba; 2] = [${rgba(top) ?? ""}, ${rgba(bottom) ?? ""}];`,
  ),
  `pub const ON_SKY: Rgba = ${rgba(Tokens.onSky) ?? ""};`,
  "",
].join("\n");

/* ---------- Icons ---------- */

/** The stroke widths the web app draws icons at (`icon(h, name, size, strokeWidth)`). */
const strokeWidths: ReadonlyArray<[string, number]> = [
  ["", 1.8],
  ["_W2", 2],
  ["_W22", 2.2],
  ["_W24", 2.4],
];

const svgOf = (name: string, d: ReadonlyArray<string>, width: number) => {
  const body =
    name === "more"
      ? [
          "M4.2 12a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0-1.6 0",
          "M11.2 12a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0-1.6 0",
          "M18.2 12a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0-1.6 0",
        ]
          .map(
            (path) =>
              `<path d="${path}" fill="currentColor" stroke="currentColor" stroke-width="1.6"/>`,
          )
          .join("")
      : d.map((path) => `<path d="${path}"/>`).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
};

const iconsRs = [
  "// @generated by scripts/native-gen.ts from packages/web/src/ui/Icons.ts.",
  "// Do not edit. Change the icon there and run `bun scripts/native-gen.ts`; CI checks it.",
  "#![allow(dead_code)]",
  "",
  "use rune::Icon;",
  "",
  ...Object.entries(markPaths).map(
    ([part, d]) =>
      `pub const MARK_${part.toUpperCase()}: Icon = Icon::svg("mark-${part}", ${JSON.stringify(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="${d}"/></svg>`)});`,
  ),
  ...Object.entries(iconPaths).flatMap(([name, d]) =>
    strokeWidths.map(
      ([suffix, width]) =>
        `pub const ${snake(name).toUpperCase()}${suffix}: Icon = Icon::svg(${JSON.stringify(`${name}${suffix}`)}, ${JSON.stringify(svgOf(name, d, width))});`,
    ),
  ),
  "",
].join("\n");

/* ---------- Network ---------- */

const networkRs = [
  "// @generated by scripts/native-gen.ts from packages/contract/src/Network.ts and Cloudflare.ts.",
  "// Do not edit. Change them there and run `bun scripts/native-gen.ts`; CI checks it.",
  "",
  '/// The "Allow package managers" hosts, by group: (group name, hosts).',
  "pub const PACKAGE_MANAGER_HOSTS: &[(&str, &[&str])] = &[",
  ...PACKAGE_MANAGER_HOSTS.map(
    (group) =>
      `    (${JSON.stringify(group.name)}, &[${group.hosts.map((host) => JSON.stringify(host)).join(", ")}]),`,
  ),
  "];",
  "",
  "/// Cloudflare's form for a new token, with the name and the permissions filled in.",
  `pub const CLOUDFLARE_TOKEN_URL: &str = ${JSON.stringify(CLOUDFLARE_TOKEN_URL)};`,
  "",
  "/// The same for a token that can only read the usage numbers.",
  `pub const CLOUDFLARE_USAGE_TOKEN_URL: &str = ${JSON.stringify(CLOUDFLARE_USAGE_TOKEN_URL)};`,
  "",
].join("\n");

/** A Rust raw string: scripts keep their lines and quotes. */
const rustText = (text: string) => `r####"${text}"####`;

/* ---------- MCP Apps sandbox ---------- */

const sandboxRs = [
  "// @generated by scripts/native-gen.ts from packages/contract/src/McpSandbox.ts.",
  "// Do not edit. Change the page there and run `bun scripts/native-gen.ts`; CI checks it.",
  "",
  "/// The MCP Apps sandbox proxy page, the same one the Api serves to the web app.",
  `pub const MCP_SANDBOX_HTML: &str = ${JSON.stringify(MCP_SANDBOX_HTML)};`,
  "",
].join("\n");

/* ---------- The page around an artifact ---------- */

const hostBuild = await Bun.build({
  entrypoints: [join(root, "scripts/native/artifact-host.ts")],
  target: "browser",
  format: "iife",
});

const [hostScript] = hostBuild.outputs;

if (hostScript === undefined) throw new Error("The artifact host page did not build.");

const artifactRs = [
  "// @generated by scripts/native-gen.ts from scripts/native/artifact-host.ts.",
  "// Do not edit. Change the script there and run `bun scripts/native-gen.ts`; CI checks it.",
  "",
  "/// The script of the page around an artifact, with the web app's own sandbox code.",
  `pub const ARTIFACT_HOST_JS: &str = ${rustText(await hostScript.text())};`,
  "",
].join("\n");

/* ---------- Write or check ---------- */

/** Formats Rust with the app's pinned rustfmt, so `cargo fmt --check` passes on generated files. */
const rustfmt = (source: string) => {
  const result = Bun.spawnSync(["rustfmt", "--edition", "2024", "--emit", "stdout"], {
    cwd: out,
    stdin: new TextEncoder().encode(source),
  });

  if (result.exitCode !== 0) {
    console.error(result.stderr.toString());
    process.exit(1);
  }

  return result.stdout.toString();
};

const files: ReadonlyArray<[string, string]> = [
  [join(out, "contract/openrpc.json"), `${JSON.stringify(spec, null, 2)}\n`],
  [join(out, "src/generated/contract.rs"), rustfmt(contractRs)],
  [join(out, "src/generated/tokens.rs"), rustfmt(tokensRs)],
  [join(out, "src/generated/icons.rs"), rustfmt(iconsRs)],
  [join(out, "src/generated/network.rs"), rustfmt(networkRs)],
  [join(out, "src/generated/sandbox.rs"), rustfmt(sandboxRs)],
  [join(out, "src/generated/artifact.rs"), rustfmt(artifactRs)],
];

const stale = files.filter(
  ([path, content]) => !existsSync(path) || readFileSync(path, "utf8") !== content,
);

if (check) {
  for (const [path] of stale) console.error(`out of date: ${path.replace(`${root}/`, "")}`);

  if (stale.length > 0) {
    console.error("Run `bun scripts/native-gen.ts` and commit the result.");
    process.exit(1);
  }
} else {
  for (const [path, content] of stale) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}
