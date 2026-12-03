# LittlePress MCP App server (`@littlepress/mcp`)

`@littlepress/mcp` is a spike (`private: true`). It serves one tool, `show_littlepress_card` (`{ mdx, data? }`), the LP-MDX guide (tool `get_littlepress_guide` and resource `littlepress://guide/lp-mdx`), and the view `ui://littlepress/card.html`. A host that supports the MCP Apps extension draws the card; a host without it shows the tool's short text.

## Build

From the repository root, on a clean checkout:

```bash
./integrations/scripts/build-mcp-server.sh
```

It installs and builds the prerequisites in the order `integrations/scripts/check.sh` uses (`@littlepress/contracts`, `@littlepress/aegis` and `@littlepress/web` in `ui-foundation/surface/typescript`, then `generation/aegis-check`, `generation/typeset` and `generation/answer`), then the server. After the first run, `corepack pnpm --dir integrations/typescript --filter @littlepress/mcp build` rebuilds only the server.

The output in `integrations/typescript/mcp/dist/` is `main.js` (the server, with the LP-MDX compiler bundled), `view.html` (the view), `LICENSE`, `NOTICE` and `licenses/` (the licence of every bundled third-party package, derived from the bundles). Copy the directory as a whole; nothing else is needed at run time except Node 24.

- stdio: `node /absolute/path/to/dist/main.js --stdio`
- Streamable HTTP: `PORT=3001 node dist/main.js` serves `http://127.0.0.1:3001/mcp`. It binds `127.0.0.1` unless `HOST` says otherwise. Each client gets a session (`mcp-session-id`), so the server knows whether it declared MCP Apps support; at most 256 sessions stay open, and the least recently used one ends first.

### Hosts without MCP Apps

A client that does not declare the `io.modelcontextprotocol/ui` extension (with `text/html;profile=mcp-app`) gets the card as text in the tool result: the Markdown without tags, each chart's rows from `data`, table cells separated by `|` and follow-ups as suggested questions, with an instruction to give it to the user. A client that declares the extension gets only a short note that the card is shown.

### HTTP request checks

- `Host` must be `localhost`, `127.0.0.1` or `[::1]` (any port), or a name listed in `LITTLEPRESS_MCP_ALLOWED_HOSTS` (comma-separated host names). Anything else gets `403`, which blocks DNS rebinding.
- A request with an `Origin` header (a browser) passes only from a local origin or one listed in `LITTLEPRESS_MCP_ALLOWED_ORIGINS` (comma-separated exact origins such as `https://claude.ai`); that origin, and only that one, is reflected in `Access-Control-Allow-Origin`. Requests without `Origin` (desktop hosts, server-side connectors) pass.
- A request body over 512 KiB gets `413`.

### Limits

`mdx` is at most 20,000 characters and `data` at most 200 KiB of JSON. A card over either limit, or one the compiler refuses, returns an error text with a fixed reason (the details go to the server's stderr) and no artifact.

## Claude Desktop (stdio)

Add an entry to `claude_desktop_config.json` (Settings → Developer → Edit Config), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "littlepress": {
      "command": "node",
      "args": ["/absolute/path/to/integrations/typescript/mcp/dist/main.js", "--stdio"]
    }
  }
}
```

`command` must resolve to Node 24; use its absolute path if Claude Desktop does not see your shell's `PATH`. Ask for something that benefits from a card ("chart my monthly expenses: …"). The model should call `get_littlepress_guide`, then `show_littlepress_card`.

## VS Code (GitHub Copilot agent mode)

Add the server to `.vscode/mcp.json` in a workspace (or to the user-level MCP configuration):

```json
{
  "servers": {
    "littlepress": {
      "type": "stdio",
      "command": "node",
      "args": ["${workspaceFolder}/integrations/typescript/mcp/dist/main.js", "--stdio"]
    }
  }
}
```

Start the server from the `mcp.json` code lens, then use Copilot Chat in agent mode. MCP Apps rendering needs a VS Code build that supports the extension; older builds show only the text result.

## A remote host through a temporary HTTPS tunnel

Web hosts (for example claude.ai custom connectors or ChatGPT developer mode) need an HTTPS URL:

1. Expose port 3001 with a temporary tunnel, for example `cloudflared tunnel --url http://127.0.0.1:3001` or `ngrok http 3001`, and note the `https://<tunnel-host>` URL it prints.
2. Run the server and allow the tunnel's host name (and the web host's origin, if it calls from the browser): `LITTLEPRESS_MCP_ALLOWED_HOSTS=<tunnel-host> LITTLEPRESS_MCP_ALLOWED_ORIGINS=https://<web-host> PORT=3001 node dist/main.js`.
3. Add `https://<tunnel-host>/mcp` as a remote MCP server (connector) in the host.
4. Stop the tunnel when done. The server has no authentication, so anyone with the URL can call it while the tunnel is up.

## The ext-apps reference host

The `examples/basic-host` app in [modelcontextprotocol/ext-apps](https://github.com/modelcontextprotocol/ext-apps) connects to `http://localhost:3001/mcp` by default (`SERVERS='["http://127.0.0.1:3001/mcp"]'` to change it), lets you pick `show_littlepress_card`, paste JSON input such as `test/fixtures/chart.json`, and shows the view, `ui/message` requests and size changes in its log.

## What the card can do

- Charts read rows only from `data` (`/data/<key>`).
- The view's CSP allows no network access, so the guide tells the model to use no images, video or maps.
- `<follow-up query="…">` sends `query` as a `ui/message` user message (repeat taps are ignored while it is sent); links ask the host to open them (`ui/open-link`). The card shows no success text, because the host shows the message or the link.
- No Host business actions, citations, downloads, script blocks or math typesetting (formulas keep their TeX). Such tags are drawn as plain text, and the tool result tells the model which.
- A request the compiler refuses returns an error text result and no artifact; the view then shows the card's text without tags.
