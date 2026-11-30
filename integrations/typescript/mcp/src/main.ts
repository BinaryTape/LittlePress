// Entry point: `node dist/main.js --stdio` for desktop hosts, or Streamable HTTP on PORT (default 3001) at /mcp.
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createLittlePressServer } from "./server.js";

const VIEW_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "view.html");
let view: Promise<string> | undefined;
const viewHtml = () => (view ??= readFile(VIEW_FILE, "utf8"));

async function serveStdio(): Promise<void> {
  await createLittlePressServer({ viewHtml }).connect(new StdioServerTransport());
}

async function serveHttp(): Promise<void> {
  const port = Number.parseInt(process.env.PORT ?? "3001", 10);
  const host = process.env.HOST ?? "127.0.0.1";
  const http = createHttpServer(async (req, res) => {
    // Browser-based hosts (the ext-apps basic-host, inspectors) call from another origin.
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader("Access-Control-Expose-Headers", "mcp-session-id, mcp-protocol-version");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    if (new URL(req.url ?? "/", "http://localhost").pathname !== "/mcp") return void res.writeHead(404).end();
    // Stateless: one server and transport per request, as the ext-apps examples do.
    const server = createLittlePressServer({ viewHtml });
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      console.error("LittlePress MCP request failed:", error);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({
        jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null,
      }));
    }
  });
  http.listen(port, host, () => console.error(`LittlePress MCP server on http://${host}:${port}/mcp`));
}

await (process.argv.includes("--stdio") ? serveStdio() : serveHttp());
