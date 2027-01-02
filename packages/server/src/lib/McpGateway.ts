import {
  type McpConnection,
  type McpGateway,
  type McpGatewayServer,
  mayOpen,
  mcpServerName,
  type ProjectSharing,
} from "@farstep/contract/Project";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * What a project may use of the MCP connections of its people. A connection and its sign-in
 * belong to a person (lib/McpConnections.ts). A project uses all of its owner's, or has a
 * gateway: a list of connections and, for each, of tools. The Api asks it for every request to
 * a server, so a tool that is off is refused in whatever way an agent calls it.
 */

/** A connection as a project knows it. */
export interface Reach {
  /** The space-free name used by agents, controls and artifacts. */
  readonly server: string;
  /** With the name that the project uses, and only the tools that it may use. */
  readonly connection: McpConnection;
  /** Null: every tool. */
  readonly tools: ReadonlyArray<string> | null;
  /** The person whose it is, in a shared project. */
  readonly userId: string | null;
}

/** All connections of the owner. */
export const inherit = (connections: ReadonlyArray<McpConnection>): ReadonlyArray<Reach> =>
  connections.map((connection) => ({
    server: mcpServerName(connection.name),
    connection,
    tools: null,
    userId: null,
  }));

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

    const server = mcpServerName(name);
    const key = server.toLowerCase();

    if (taken.has(key)) return [];

    taken.add(key);

    const { tools } = entry;

    return [
      {
        server,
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
    ...next.flatMap((entry) =>
      entry.userId === undefined || entry.userId === userId ? [{ ...entry, userId }] : [],
    ),
  ],
});

/**
 * Where a request goes: the saved address, with the rest of the request's path. The parameters are
 * those that the person saved, because they can hold limits. A request adds none and changes none.
 */
export const upstreamOf = (saved: string, rest: ReadonlyArray<string>) => {
  const upstream = new URL(saved);

  if (rest.length > 0)
    upstream.pathname = `${upstream.pathname.replace(/\/$/, "")}/${rest.join("/")}`;

  return upstream;
};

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

  const parsed = Option.getOrNull(decodeBody(body));
  const messages = Array.isArray(parsed) ? parsed : [parsed];

  for (const message of messages) {
    const name = Option.getOrNull(decodeCall(message))?.params.name;

    if (name !== undefined && !tools.includes(name)) return name;
  }

  return null;
};
