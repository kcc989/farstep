/**
 * The temporary builder that scripts/cloud-build.ts uploads: one Durable Object
 * with one container on Cloudflare's own Debian image, so nothing has to be
 * built before it can start. Only a caller with the run's key gets an answer.
 */
import { DurableObject } from "cloudflare:workers";
import type { BuildRequest, BuildStatus } from "../cloud-build.ts";

interface Env {
  readonly KEY: string;
  readonly BUILDER: DurableObjectNamespace<Builder>;
}

const UNPACK = `
const fs = require("node:fs"), path = require("node:path");
for (const file of JSON.parse(fs.readFileSync(0, "utf8"))) {
  fs.mkdirSync(path.dirname(file.path), { recursive: true });
  fs.writeFileSync(file.path, Buffer.from(file.content, "base64"), { mode: file.mode });
}`;

const STATUS = `
const fs = require("node:fs");
const read = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };
const log = read("/build/log"), code = read("/build/exit").trim();
console.log(JSON.stringify({
  started: fs.existsSync("/build/started"),
  exitCode: code === "" ? null : Number(code),
  steps: log.split("\\n").filter((line) => line.startsWith("STEP ")).map((line) => line.slice(5)),
  tail: log.slice(-3000),
}));`;

/** `mkdir` lets only the first of two equal requests start a build. */
const LAUNCH = `mkdir /build/started 2>/dev/null || exit 0
setsid nohup sh -c 'bash /build/build.sh; echo $? > /build/exit' > /build/log 2>&1 < /dev/null &`;

export class Builder extends DurableObject<Env> {
  private get box() {
    const box = this.ctx.container;

    if (box === undefined) throw new Error("This Durable Object has no container.");

    return box;
  }

  private async run(
    command: Array<string>,
    options: { stdin?: string; env?: Record<string, string> } = {},
  ) {
    const settings: ContainerExecOptions = { env: { HOME: "/root", ...options.env } };
    const stdin = options.stdin === undefined ? null : new Response(options.stdin).body;

    if (stdin !== null) settings.stdin = stdin;

    const process = await this.box.exec(command, settings);
    const output = await process.output();

    if (output.exitCode !== 0)
      throw new Error(`${command[0]} failed: ${new TextDecoder().decode(output.stderr)}`);

    return new TextDecoder().decode(output.stdout);
  }

  async begin(request: BuildRequest) {
    if (!this.box.running) {
      this.box.start({
        image: "cloudflare/debian-trixie",
        instance: { vcpu: 4, memoryMib: 12288, diskMb: 20000 },
        entrypoint: ["sleep", "infinity"],
        enableInternet: true,
      });
      // The setup asks for the status every few seconds. When it is gone, so is the container.
      await this.box.setInactivityTimeout(3 * 60 * 1000);
    }

    await this.run(["node", "-e", UNPACK], { stdin: JSON.stringify(request.files) });
    await this.run(["sh", "-c", LAUNCH], { env: request.env });
  }

  async status(): Promise<BuildStatus> {
    if (!this.box.running) return { started: false, exitCode: null, steps: [], tail: "" };

    // SAFETY: STATUS prints exactly this shape.
    return JSON.parse(await this.run(["node", "-e", STATUS])) as BuildStatus;
  }

  async stop() {
    if (this.box.running) await this.box.destroy();
  }
}

export default {
  async fetch(request, env) {
    if (request.headers.get("x-build-key") !== env.KEY) return new Response(null, { status: 404 });

    const builder = env.BUILDER.getByName("builder");

    try {
      switch (new URL(request.url).pathname) {
        case "/start":
          await builder.begin(await request.json<BuildRequest>());

          return Response.json({});
        case "/status":
          return Response.json(await builder.status());
        case "/stop":
          await builder.stop();

          return Response.json({});
        default:
          return new Response(null, { status: 404 });
      }
    } catch (error) {
      return new Response(String(error), { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
