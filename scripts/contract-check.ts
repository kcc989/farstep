/**
 * Fails when a change of the contract breaks an app or a deployment that has another version.
 *
 *   bun scripts/contract-check.ts [base]    # compares with origin/main, or with `base`
 *
 * The Mac app and each deployment get new versions at different times, in either order. So an older
 * app must still talk to a newer deployment, and a newer app to an older one:
 *
 * - an RPC stays, and does not start to ask for something more
 * - an answer keeps what it always had, and what it starts to have is optional or can be null
 *
 * New kinds (an enum value, a member of a union) are fine: the app leaves out what it does not
 * know (native/mac/src/rpc.rs).
 */
const FILE = "native/mac/contract/openrpc.json";

/**
 * Calls that may go: an app that made them hides their part when the call fails. For any other
 * call, look first with `git log -S<name> -- native/mac/src packages/web/src`.
 * The last two come only from the card of a goal, and `GetGoal` gives no goal any more.
 */
const NOT_MISSED = new Set([
  "ListTrials",
  "SetTrial",
  "JudgeTrial",
  "SetFastDecision",
  "SaveGoal",
  "ActOnGoal",
]);

export interface Node {
  readonly type?: string;
  readonly enum?: ReadonlyArray<unknown>;
  readonly anyOf?: ReadonlyArray<Node>;
  readonly properties?: { readonly [field: string]: Node };
  readonly required?: ReadonlyArray<string>;
  readonly items?: Node | ReadonlyArray<Node>;
  readonly $ref?: string;
}

interface Param {
  readonly name: string;
  readonly schema: Node;
  readonly required?: boolean;
}

interface Method {
  readonly name: string;
  readonly params: ReadonlyArray<Param>;
  readonly result: { readonly schema: Node };
  /** The items of a stream, which sends these in place of the result. */
  readonly "x-effect-stream"?: { readonly itemSchema?: Node };
}

interface Contract {
  readonly methods: ReadonlyArray<Method>;
  readonly components: { readonly schemas: { readonly [name: string]: Node } };
}

type Look = (node: Node) => Node;

const lookIn =
  (contract: Contract): Look =>
  (node) =>
    (node.$ref === undefined
      ? undefined
      : contract.components.schemas[node.$ref.replace("#/components/schemas/", "")]) ?? node;

const canBeNull = (node: Node, look: Look): boolean => {
  const at = look(node);

  return at.type === "null" || (at.anyOf ?? []).some((member) => canBeNull(member, look));
};

/** What tells a member of a union from the others: its fields with one fixed value. */
const kindOf = (node: Node) =>
  Object.entries(node.properties ?? {})
    .filter(([, field]) => field.enum?.length === 1)
    .map(([name, field]) => `${name}=${String(field.enum?.[0])}`)
    .toSorted()
    .join(",");

const membersOf = (node: Node, look: Look): ReadonlyArray<Node> => {
  const at = look(node);

  return at.anyOf === undefined ? [at] : at.anyOf.flatMap((member) => membersOf(member, look));
};

/** What an app or a deployment of the other version cannot do after the change. */
export const breaks = (before: Contract, after: Contract): ReadonlyArray<string> => {
  const [lookBefore, lookAfter] = [lookIn(before), lookIn(after)];
  const found = new Set<string>();

  const answer = (path: string, was: Node, is: Node): void => {
    const members = membersOf(is, lookAfter);

    for (const old of membersOf(was, lookBefore)) {
      const now =
        members.find((one) => one.type === old.type && kindOf(one) === kindOf(old)) ??
        (kindOf(old) === "" ? members.find((one) => one.type === old.type) : undefined);

      // A kind that no longer comes is nothing to an older app.
      if (now === undefined) continue;

      if (old.items !== undefined && now.items !== undefined) {
        if ("length" in old.items || "length" in now.items) continue;

        answer(`${path}[]`, old.items, now.items);
      }

      for (const [name, field] of Object.entries(old.properties ?? {})) {
        const next = now.properties?.[name];

        if (next !== undefined) answer(`${path}.${name}`, field, next);

        const needed = old.required?.includes(name) === true && !canBeNull(field, lookBefore);

        if (needed && now.required?.includes(name) !== true)
          found.add(`${path}.${name} is not always there now. An older app needs it.`);
      }

      for (const [name, field] of Object.entries(now.properties ?? {}))
        if (
          now.required?.includes(name) === true &&
          old.required?.includes(name) !== true &&
          !canBeNull(field, lookAfter)
        )
          found.add(
            `${path}.${name} is always there now. An older deployment does not send it: make it optional.`,
          );
    }
  };

  /** What the client sends, inside one parameter. */
  const request = (path: string, was: Node, is: Node): void => {
    const members = membersOf(is, lookAfter);

    for (const old of membersOf(was, lookBefore)) {
      const now = members.find((one) => one.type === old.type && kindOf(one) === kindOf(old));

      if (now === undefined) {
        if (members.some((one) => one.type === old.type) && kindOf(old) === "") continue;

        found.add(
          `${path} does not take ${kindOf(old) || (old.type ?? "a value")} any more. An older app can send it.`,
        );

        continue;
      }

      for (const value of old.enum ?? [])
        if (now.enum !== undefined && !now.enum.includes(value))
          found.add(`${path} does not take ${String(value)} any more. An older app can send it.`);

      for (const name of now.required ?? [])
        if (old.required?.includes(name) !== true)
          found.add(`${path}.${name} is needed now. An older app does not send it.`);

      for (const [name, field] of Object.entries(old.properties ?? {})) {
        const next = now.properties?.[name];

        if (next !== undefined) request(`${path}.${name}`, field, next);
      }
    }
  };

  for (const old of before.methods) {
    const now = after.methods.find((method) => method.name === old.name);

    if (now === undefined) {
      if (!NOT_MISSED.has(old.name)) found.add(`${old.name} is gone. An older app still calls it.`);

      continue;
    }

    for (const param of now.params) {
      const was = old.params.find((one) => one.name === param.name);

      if (was !== undefined) request(`${old.name}(${param.name})`, was.schema, param.schema);

      if (param.required === true && was?.required !== true)
        found.add(`${old.name}(${param.name}) is needed now. An older app does not send it.`);
    }

    answer(old.name, old.result.schema, now.result.schema);

    const [items, next] = [old["x-effect-stream"]?.itemSchema, now["x-effect-stream"]?.itemSchema];

    if (items !== undefined && next !== undefined) answer(old.name, items, next);
  }

  return [...found];
};

if (import.meta.main) {
  const base = process.argv[2] ?? "origin/main";
  const { stdout, exitCode } = Bun.spawnSync(["git", "show", `${base}:${FILE}`]);

  if (exitCode !== 0) throw new Error(`git has no ${base}. Fetch it first.`);

  const [before, after] = [stdout.toString(), await Bun.file(FILE).text()].map(
    // SAFETY: native-gen.ts wrote both, from Effect's OpenRpc.
    (text) => JSON.parse(text) as Contract,
  );

  const problems = before === undefined || after === undefined ? [] : breaks(before, after);

  for (const problem of problems) console.error(problem);

  if (problems.length > 0) {
    console.error(
      "\nAn app and a deployment with other versions would fail. See docs/versions.md.",
    );
    process.exit(1);
  }
}
