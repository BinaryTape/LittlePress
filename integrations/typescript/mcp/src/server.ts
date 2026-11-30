// The LittlePress MCP Apps server: one card tool, the authoring guide, and the ui:// view.
import { getUiCapability, registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { cardToolResult, compileCard, MAX_MDX_LENGTH, type CardOptions } from "./card.js";
import { mcpAuthoringGuide } from "./guide.js";

/** The package version, set by the build; `dev` when running from source. */
declare const __LITTLEPRESS_MCP_VERSION__: string | undefined;
const VERSION = typeof __LITTLEPRESS_MCP_VERSION__ === "string" ? __LITTLEPRESS_MCP_VERSION__ : "dev";

export const CARD_TOOL = "show_littlepress_card";
export const GUIDE_TOOL = "get_littlepress_guide";
export const GUIDE_URI = "littlepress://guide/lp-mdx";
export const VIEW_URI = "ui://littlepress/card.html";

const CARD_DESCRIPTION = "Show a card (chart, table, list, follow-up buttons, simple controls; no images or maps) to the user, written in LP-MDX. "
  + `Read the LP-MDX guide first (${GUIDE_TOOL}, or resource ${GUIDE_URI}). Use it only when structure helps; otherwise answer in plain text.`;

export interface LittlePressServerOptions extends CardOptions {
  /** The self-contained view HTML served as the `ui://` resource. */
  viewHtml: () => string | Promise<string>;
}

export function createLittlePressServer(options: LittlePressServerOptions): McpServer {
  const server = new McpServer({ name: "littlepress", version: VERSION });

  registerAppTool(server, CARD_TOOL, {
    title: "Show LittlePress card",
    description: CARD_DESCRIPTION,
    inputSchema: z.object({
      mdx: z.string().min(1).max(MAX_MDX_LENGTH).describe("The card in LP-MDX."),
      data: z.record(z.string(), z.unknown()).optional().describe("JSON the card reads at /data/<key>; chart rows go here (at most 200 KiB)."),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: VIEW_URI } },
  }, async ({ mdx, data }) => {
    const input = { mdx, data };
    const ui = getUiCapability(server.server.getClientCapabilities())?.mimeTypes?.includes(RESOURCE_MIME_TYPE) ?? false;
    return cardToolResult(await compileCard(input, options), { ui, input });
  });

  server.registerTool(GUIDE_TOOL, {
    title: "LittlePress LP-MDX guide",
    description: `The LP-MDX authoring guide for ${CARD_TOOL}. Read it once before writing a card.`,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => ({ content: [{ type: "text", text: mcpAuthoringGuide() }] }));

  server.registerResource("littlepress-guide", GUIDE_URI, {
    title: "LittlePress LP-MDX guide",
    description: `How to write the mdx argument of ${CARD_TOOL}.`,
    mimeType: "text/markdown",
  }, async () => ({ contents: [{ uri: GUIDE_URI, mimeType: "text/markdown", text: mcpAuthoringGuide() }] }));

  registerAppResource(server, "LittlePress card", VIEW_URI, {
    description: "Renders a compiled LittlePress card with the LittlePress Web renderer.",
    mimeType: RESOURCE_MIME_TYPE,
  }, async () => ({
    contents: [{
      uri: VIEW_URI,
      mimeType: RESOURCE_MIME_TYPE,
      text: await options.viewHtml(),
      // No network access: the view is one self-contained file and the artifact arrives over postMessage.
      _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } },
    }],
  }));

  return server;
}
