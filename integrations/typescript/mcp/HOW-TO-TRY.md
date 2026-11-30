# Trying the LittlePress MCP App server

`@littlepress/mcp` is a spike (`private: true`). It serves one tool, `show_littlepress_card` (`{ mdx, data? }`), the LP-MDX guide (tool `get_littlepress_guide` and resource `littlepress://guide/lp-mdx`), and the view `ui://littlepress/card.html`. A host that supports the MCP Apps extension draws the card; a host without it shows the tool's short text.

## Build

From the repository root, build the dependencies once (as `integrations/scripts/check.sh` does), then the server:

```bash
corepack pnpm --dir integrations/typescript install --frozen-lockfile
corepack pnpm --dir integrations/typescript --filter @littlepress/mcp build
```

The output is `integrations/typescript/mcp/dist/main.js` (the server, with the LP-MDX compiler bundled) and `dist/view.html` (the view). Copy both files together; nothing else is needed at run time except Node 24.

- stdio: `node /absolute/path/to/dist/main.js --stdio`
- Streamable HTTP: `PORT=3001 node dist/main.js` serves `http://127.0.0.1:3001/mcp` (set `HOST=0.0.0.0` to listen on all interfaces).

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

1. Run the server over HTTP: `PORT=3001 node dist/main.js`.
2. Expose it with a temporary tunnel, for example `cloudflared tunnel --url http://127.0.0.1:3001` or `ngrok http 3001`, and note the `https://…` URL it prints.
3. Add `https://<tunnel-host>/mcp` as a remote MCP server (connector) in the host.
4. Stop the tunnel when done. The server has no authentication, so anyone with the URL can call it while the tunnel is up.

## The ext-apps reference host

The `examples/basic-host` app in [modelcontextprotocol/ext-apps](https://github.com/modelcontextprotocol/ext-apps) connects to `http://localhost:3001/mcp` by default (`SERVERS='["http://127.0.0.1:3001/mcp"]'` to change it), lets you pick `show_littlepress_card`, paste JSON input such as `test/fixtures/chart.json`, and shows the view, `ui/message` requests and size changes in its log.

## What the card can do

- Charts and maps read rows only from `data` (`/data/<key>`).
- `<follow-up query="…">` sends `query` as a `ui/message` user message; links ask the host to open them (`ui/open-link`).
- No Host business actions, citations, downloads, script blocks or math typesetting (formulas keep their TeX). Such tags are drawn as plain text, and the tool result tells the model which.
- A request the compiler refuses returns an error text result and no artifact; the view then shows the card's text without tags.
