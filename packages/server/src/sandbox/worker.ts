/**
 * The Worker that runs the agents' programs (code mode). It holds only Pi's QuickJS sandbox:
 * no secret, no binding, no route. Each tool call of a program goes back to the thread that
 * started it, so permissions and tokens stay there.
 */
export { CodemodeSandboxDurableObject as ProgramSandbox } from "@earendil-works/pi-codemode/cloudflare";

export default {
  fetch: () => new Response("Not found", { status: 404 }),
};
