/**
 * The MCP Apps sandbox proxy. A web host must render an App through a proxy
 * page on another origin: the Api serves this page, the web client frames it.
 * The proxy loads the App's HTML into an inner iframe with no same-origin
 * access and the App's declared Content Security Policy, and passes JSON-RPC
 * messages between the App and the host, except `ui/notifications/sandbox-*`.
 */

export const MCP_SANDBOX_PATH = "/mcp/sandbox";

export const MCP_SANDBOX_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;width:100%;height:100%;display:block}</style>
</head><body><script>
(() => {
  const hostOrigin = new URLSearchParams(location.search).get("host") || "";
  const host = window.parent;
  let inner = null;
  const safe = (list) => (Array.isArray(list) ? list : []).filter((item) => typeof item === "string" && /^[A-Za-z0-9.:/*-]+$/.test(item));
  const policy = (csp) => {
    const res = safe(csp && csp.resourceDomains).join(" ");
    const connect = safe(csp && csp.connectDomains).join(" ");
    const frame = safe(csp && csp.frameDomains).join(" ");
    const base = safe(csp && csp.baseUriDomains).join(" ");
    return [
      "default-src 'none'",
      "script-src 'self' 'unsafe-inline' " + res,
      "style-src 'self' 'unsafe-inline' " + res,
      "img-src 'self' data: blob: " + res,
      "font-src 'self' data: " + res,
      "media-src 'self' data: blob: " + res,
      "connect-src " + (connect || "'none'"),
      "frame-src " + (frame || "'none'"),
      "base-uri " + (base || "'self'"),
      "object-src 'none'",
      "form-action 'none'",
    ].join("; ");
  };
  const withPolicy = (html, csp) => {
    const meta = '<meta http-equiv="Content-Security-Policy" content="' + policy(csp).replace(/"/g, "&quot;") + '">';
    const head = /<head[^>]*>/i.exec(html);
    if (head) return html.slice(0, head.index + head[0].length) + meta + html.slice(head.index + head[0].length);
    return meta + html;
  };
  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return;
    if (event.source === host && event.origin === hostOrigin) {
      if (msg.method === "ui/notifications/sandbox-resource-ready") {
        const params = msg.params || {};
        if (inner) inner.remove();
        inner = document.createElement("iframe");
        inner.setAttribute("sandbox", "allow-scripts allow-forms");
        inner.setAttribute("title", "App");
        inner.srcdoc = withPolicy(String(params.html || ""), params.csp);
        document.body.append(inner);
        return;
      }
      if (typeof msg.method === "string" && msg.method.startsWith("ui/notifications/sandbox-")) return;
      if (inner && inner.contentWindow) inner.contentWindow.postMessage(msg, "*");
      return;
    }
    if (inner && event.source === inner.contentWindow && hostOrigin !== "") host.postMessage(msg, hostOrigin);
  });
  if (hostOrigin !== "") host.postMessage({ jsonrpc: "2.0", method: "ui/notifications/sandbox-proxy-ready", params: {} }, hostOrigin);
})();
</script></body></html>`;
