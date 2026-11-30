// Entry point: `node dist/main.js --stdio` for desktop hosts, or Streamable HTTP on PORT (default 3001) at /mcp.
import { randomUUID } from "node:crypto";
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

/** Open HTTP sessions at most; a client ends its session with DELETE /mcp, and the least recently used one ends at the cap. */
const MAX_SESSIONS = 256;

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
  const sessions = new Map<string, NodeStreamableHTTPServerTransport>();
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
    // Sessions: the tool result depends on the client's declared MCP Apps support, which only
    // the server that answered `initialize` knows.
    const sessionId = req.headers["mcp-session-id"];
    let transport = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (typeof sessionId === "string" && !transport) return refuse(res, 404, "Unknown session.");
    if (typeof sessionId === "string" && transport) {
      sessions.delete(sessionId);
      sessions.set(sessionId, transport);
    }
    try {
      if (!transport) {
        // At the cap, the least recently used session ends (the map keeps use order).
        if (sessions.size >= MAX_SESSIONS) void sessions.values().next().value?.close();
        const created = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => void sessions.set(id, created),
        });
        created.onclose = () => {
          if (created.sessionId) sessions.delete(created.sessionId);
        };
        await createLittlePressServer({ viewHtml }).connect(created);
        transport = created;
      }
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
