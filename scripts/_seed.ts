import { Api } from "@farstep/contract/Api";
import { ThreadId } from "@farstep/contract/Ids";
import { ThreadEvent } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
const api = "http://localhost:1340";
const [cmd = "", a = "", b = "", c = ""] = process.argv.slice(2);
const program = Effect.gen(function* () {
  const client: any = yield* RpcClient.make(Api);
  const add = (threadId: string, from: number, n: number) =>
    Effect.gen(function* () {
      let i = from, at = Date.now();
      const next = Effect.suspend(() => {
        i += 1;
        const long = i % 5 === 0 ? ` ${"Some more words to make this answer long. ".repeat(12)}` : "";
        return client.SendMessage({ threadId, text: `Reply with this exact text and nothing else: Answer ${i}.${long}`, requestId: crypto.randomUUID() });
      });
      yield* next;
      yield* client.WatchThread({ threadId, beats: true, part: {} }).pipe(
        Stream.filter((e: any) => e._tag === "Appended" && e.entry._tag === "Assistant" && e.entry.at >= at),
        Stream.mapEffect(() => (i < from + n ? Effect.as(next, false) : Effect.succeed(true))),
        Stream.filter((d) => d as boolean), Stream.take(1), Stream.runDrain, Effect.timeout("55 seconds"));
      console.log("sent", n, Date.now() - at, "ms");
    });
  if (cmd === "new") {
    const p = yield* client.CreateProject({ name: a, instructions: "x", repositories: [] });
    console.log(p.id, p.orchestratorId);
    yield* add(p.orchestratorId, 0, Number(b));
  }
  if (cmd === "add") yield* add(a, Number(b), Number(c));
  if (cmd === "read") yield* client.WarmThread({ threadId: ThreadId.make(a), read: 0, readTo: b });
  if (cmd === "probe") {
    const part = b === "" ? undefined : JSON.parse(b);
    const t = Date.now();
    const all: any[] = Array.from(yield* client.WatchThread({ threadId: a, beats: true, ...(part && { part }) }).pipe(
      Stream.takeUntil((e: any) => e._tag === "Beat" && e.replay === "ended"), Stream.runCollect));
    const es = all.filter(ThreadEvent.guards.Appended).map((e: any) => e.entry);
    console.log(b || "all", Date.now() - t, "ms", es.length, "entries", es[0]?.id, "-", es.at(-1)?.id, JSON.stringify(all).length, "bytes", JSON.stringify(all[0]).slice(0, 700));
  }
}).pipe(Effect.scoped, Effect.provide(RpcClient.layerProtocolHttp({ url: `${api}/rpc`, transformClient: HttpClient.mapRequest(HttpClientRequest.setHeaders({ authorization: "Bearer farstep-local-owner-0123456789abcdef" })) }).pipe(Layer.provide([RpcSerialization.layerNdjson, FetchHttpClient.layer])))) as any;
await Effect.runPromise(program);
process.exit(0);
