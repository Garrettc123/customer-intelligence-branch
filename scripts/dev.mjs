// Local server mirroring Vercel: static files from public/, Web-standard
// handlers from api/*.js. Usage: PORT=3000 node scripts/dev.mjs
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".csv": "text/csv" };
const vercel = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"));
const headers = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value]));

export function start(port = Number(process.env.PORT ?? 3000)) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (url.pathname.startsWith("/api/") && !url.pathname.includes("_")) {
        const name = url.pathname.slice(5).replace(/[^a-z]/g, "");
        const mod = await import(pathToFileURL(join(root, "api", `${name}.js`)).href);
        const handler = mod[req.method];
        if (!handler) { res.writeHead(405).end(); return; }
        const chunks = []; for await (const c of req) chunks.push(c);
        const request = new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
        const response = await handler(request);
        res.writeHead(response.status, { ...headers, ...Object.fromEntries(response.headers) });
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      let path = normalize(url.pathname === "/" ? "/index.html" : url.pathname);
      if (path.includes("..")) throw new Error("bad path");
      const body = await readFile(join(root, "public", path));
      res.writeHead(200, { ...headers, "Content-Type": types[extname(path)] ?? "application/octet-stream" });
      res.end(body);
    } catch (e) {
      res.writeHead(e.code === "ENOENT" ? 404 : 500, headers).end(e.code === "ENOENT" ? "Not found" : "Error");
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await start();
  console.log(`Callback Clock on http://127.0.0.1:${server.address().port}`);
}
