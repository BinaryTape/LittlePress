// Entry point: `node dist/main.js --stdio` for desktop hosts, or Streamable HTTP on PORT (default 3001) at /mcp.
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { allowedOrigin, BodyTooLarge, hostAllowed, httpPolicy, readJsonBody } from "./http.js";
import { createLittlePressServer } from "./server.js";

const VIEW_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "view.html");
let view: Promise<string> | undefined;
const viewHtml = () => (view ??= readFile(VIEW_FILE, "utf8"));

async function serveStdio(): Promise<void> {
  await createLittlePressServer({ viewHtml }).connect(new StdioServerTransport());
}

function refuse(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({
    jsonrpc: "2.0", error: { code: -32600, message }, id: null,
  }));
}

function serveHttp(): void {
  const rawPort = process.env.PORT ?? "3001";
  const port = Number(rawPort);
  if (!/^\d+$/u.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`LittlePress MCP: PORT must be a number from 1 to 65535, not "${rawPort}".`);
    process.exit(2);
  }
  const host = process.env.HOST ?? "127.0.0.1";
  const policy = httpPolicy();
  const http = createHttpServer(async (req, res) => {
    // DNS-rebinding protection: only requests addressed to this server by a known name.
    if (!hostAllowed(req.headers.host, policy)) return refuse(res, 403, "Host not allowed.");
    const origin = allowedOrigin(req.headers.origin, policy);
    if (origin === null) return refuse(res, 403, "Origin not allowed.");
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "content-type, accept, authorization, mcp-session-id, mcp-protocol-version, last-event-id");
      res.setHeader("Access-Control-Expose-Headers", "mcp-session-id, mcp-protocol-version");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    if (new URL(req.url ?? "/", "http://localhost").pathname !== "/mcp") return void res.writeHead(404).end();
    let body: unknown;
    try {
      body = req.method === "POST" ? await readJsonBody(req) : undefined;
    } catch (error) {
      return error instanceof BodyTooLarge ? refuse(res, 413, "Request body too large.") : refuse(res, 400, "Request body is not JSON.");
    }
    // Stateless: one server and transport per request, as the ext-apps examples do.
    const server = createLittlePressServer({ viewHtml });
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      console.error("LittlePress MCP request failed:", error);
      if (!res.headersSent) refuse(res, 500, "Internal server error.");
    }
  });
  http.on("error", (error: NodeJS.ErrnoException) => {
    const reason = error.code === "EADDRINUSE" ? `port ${port} on ${host} is already in use; set PORT to a free port`
      : error.code === "EACCES" ? `no permission to listen on ${host}:${port}`
      : error.message;
    console.error(`LittlePress MCP: cannot start the HTTP server: ${reason}.`);
    process.exit(1);
  });
  http.listen(port, host, () => console.error(`LittlePress MCP server on http://${host}:${port}/mcp`));
}

if (process.argv.includes("--stdio")) await serveStdio();
else serveHttp();
