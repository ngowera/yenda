import http from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const envText = await readFile(resolve(root, ".env"), "utf8");
const env = Object.fromEntries(envText.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#")).map((line) => {
  const separator = line.indexOf("=");
  return separator < 0 ? ["", ""] : [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
}));

const projectUrl = env.SUPABASE_URL;
const publishableKey = env.SUPABASE_PUBLISHABLE_KEY;
if (!projectUrl || !publishableKey || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(projectUrl) || !publishableKey.startsWith("sb_publishable_")) {
  throw new Error("Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in .env before starting the app.");
}

const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";
const files = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/app.js", "app.js"],
  ["/public-checkout.js", "public-checkout.js"],
  ["/startup.js", "startup.js"],
  ["/styles.css", "styles.css"],
  ["/assets/auth-payment.jpeg", "assets/auth-payment.jpeg"],
]);
const contentTypes = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".jpeg": "image/jpeg" };

const server = http.createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": "default-src 'self'; script-src 'self' https://esm.sh; style-src 'self' https://fonts.googleapis.com 'unsafe-inline'; font-src https://fonts.gstatic.com; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://esm.sh; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://*.supabase.co",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { ...headers, Allow: "GET, HEAD" }).end();
    return;
  }
  if (path === "/env.js") {
    response.writeHead(200, { ...headers, "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
    response.end(`window.__FLOWPAY_SUPABASE__ = Object.freeze(${JSON.stringify({ url: projectUrl, publishableKey })});`);
    return;
  }
  const filename = files.get(path) || (/^\/[a-z0-9][a-z0-9-]{2,29}(?:\/[a-z0-9]{8,32})?$/.test(path) ? "index.html" : null);
  if (!filename) {
    response.writeHead(404, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
    return;
  }
  const filePath = resolve(root, filename);
  if (!filePath.startsWith(root + sep)) {
    response.writeHead(404, headers).end();
    return;
  }
  try {
    const content = await readFile(filePath);
    response.writeHead(200, { ...headers, "Content-Type": contentTypes[extname(filePath)], "Cache-Control": "no-cache" });
    response.end(request.method === "HEAD" ? undefined : content);
  } catch {
    response.writeHead(500, headers).end("Unable to load the app");
  }
});

server.listen(port, host, () => console.log(`Yenda Pay running at http://${host}:${port}`));
