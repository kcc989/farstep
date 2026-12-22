import {
  type McpConnection,
  type McpGateway,
  type McpGatewayServer,
  mayOpen,
  type ProjectSharing,
} from "@farstep/contract/Project";
import * as Schema from "effect/Schema";

/**
 * What a project may use of the MCP connections of its people. A connection and its sign-in
 * belong to a person (lib/McpConnections.ts). A project uses all of its owner's, or has a
 * gateway: a list of connections and, for each, of tools. The Api asks it for every request to
 * a server, so a tool that is off is refused in whatever way an agent calls it.
 */

/** A connection as a project knows it. */
export interface Reach {
  /** With the name that the project uses, and only the tools that it may use. */
  readonly connection: McpConnection;
  /** Null: every tool. */
  readonly tools: ReadonlyArray<string> | null;
  /** The person whose it is, in a shared project. */
  readonly userId: string | null;
}

/** All connections of the owner. */
export const inherit = (connections: ReadonlyArray<McpConnection>): ReadonlyArray<Reach> =>
  connections.map((connection) => ({ connection, tools: null, userId: null }));

/** The entries that still count: in a shared project, those of the people who are in it. */
export const entriesOf = (gateway: McpGateway, sharing: ProjectSharing | null) =>
  sharing === null
    ? gateway.servers
    : gateway.servers.filter(
        (entry) => entry.userId !== undefined && mayOpen(sharing, entry.userId),
      );

/** The connections that the entries let through. The first of two with one name wins. */
export const reach = (
  entries: ReadonlyArray<McpGatewayServer>,
  connections: ReadonlyArray<McpConnection>,
): ReadonlyArray<Reach> => {
  const taken = new Set<string>();

  return entries.flatMap((entry) => {
    const found = connections.find((connection) => connection.id === entry.connectionId);

    if (found === undefined) return [];

    const name = entry.name ?? found.name;

    if (taken.has(name)) return [];

    taken.add(name);

    const { tools } = entry;

    return [
      {
        connection: {
          ...found,
          name,
          tools: tools === null ? found.tools : found.tools?.filter((tool) => tools.includes(tool)),
        },
        tools,
        userId: entry.userId ?? null,
      },
    ];
  });
};

/**
 * The gateway to save for a shared project: what others put there stays as it is, and the
 * caller's part is replaced.
 */
export const withOwn = (
  current: McpGateway,
  next: ReadonlyArray<McpGatewayServer>,
  userId: string,
): McpGateway => ({
  servers: [
    ...current.servers.filter((entry) => entry.userId !== userId),
    ...next
      .filter((entry) => entry.userId === undefined || entry.userId === userId)
      .map((entry) => ({ ...entry, userId })),
  ],
});

const Call = Schema.Struct({
  method: Schema.Literal("tools/call"),
  params: Schema.Struct({ name: Schema.String }),
});

const Calls = Schema.fromJsonString(Schema.Union([Schema.Array(Schema.Json), Schema.Json]));
const decodeBody = Schema.decodeUnknownOption(Calls);
const decodeCall = Schema.decodeUnknownOption(Call);

/** The first tool that a request body calls and the project may not use, or null. */
export const refusedTool = (tools: ReadonlyArray<string> | null, body: string) => {
  if (tools === null) return null;

  const parsed = decodeBody(body);

  if (parsed._tag === "None") return null;

  const messages = Array.isArray(parsed.value) ? parsed.value : [parsed.value];

  for (const message of messages) {
    const call = decodeCall(message);

    if (call._tag === "Some" && !tools.includes(call.value.params.name))
      return call.value.params.name;
  }

  return null;
};
