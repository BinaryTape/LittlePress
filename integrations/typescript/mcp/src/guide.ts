// The LP-MDX authoring guide as an MCP host serves it: the shared guide without the parts v1 cuts
// (programs and the examples that name Host actions or programs), then this host's own section.
import { authoringGuide } from "@littlepress/generation-answer";

/** Sections of the shared guide that do not apply to the MCP server. */
const CUT_SECTIONS = new Set(["Programs", "Examples (fenced only here)", "The Host's section"]);

const EXAMPLES = `## Examples

Example 1. A chart: the tool call passes \`data\` = \`{"sales": [{"month": "Jan", "revenue": 120}, …]}\`.

\`\`\`lp-mdx
Revenue grew **42%** this quarter.

<chart type="bar" data="/data/sales" xAxis="month" series="revenue" title="Revenue by month" unit="k$"/>
\`\`\`

Example 2. A list with follow-up questions, no data.

\`\`\`lp-mdx
<card padding="md">
<title size="sm">Three ways to cut your build time</title>
<list ordered>
<list-item>Turn on the configuration cache.</list-item>
<list-item>Split the app module.</list-item>
<list-item>Cache remote builds in CI.</list-item>
</list>
</card>

<follow-up query="How do I turn on the configuration cache?">Configuration cache</follow-up>
<follow-up query="How should I split the app module?">Split the module</follow-up>
\`\`\`

Example 3. Controls that only change what the card shows; nothing is sent anywhere.

\`\`\`lp-mdx
<segmented-control bind="/data/plan" label="Plan">
<option value="monthly">Monthly</option>
<option value="yearly">Yearly</option>
</segmented-control>

<box visible="/data/showTips" padding="sm" background="muted" radius="md">
<text size="sm">Yearly saves two months.</text>
</box>

<checkbox bind="/data/showTips">Show tips</checkbox>
\`\`\``;

const HOST_SECTION = `## From the Host (MCP)

You write this card through the \`show_littlepress_card\` tool: \`mdx\` is the card in LP-MDX and \`data\` is an optional JSON object. \`/data/<key>\` reads \`data.<key>\`; charts and maps read their rows only from there, so put every number you chart into \`data\`, never into the tags.

- Use a card when structure helps: a chart, a comparison table, a short list with next steps, a few controls. For a short or conversational answer, reply in plain text and do not call the tool.
- Keep the card focused and short; put explanations in your own reply, not in the card. The user sees the card; do not repeat its content afterwards.
- Actions: none. Write no \`action\`, \`form\`, or \`payload\`; a \`<button>\` may only use \`href\`, \`toggle\`, \`set\` or \`copy\`. Links open through the host.
- \`<follow-up query="…">Label</follow-up>\` (up to 3, at the end) sends \`query\` as the user's next message when tapped.
- No sources, citations or entities (\`<cite>\`, \`<entity>\`), no \`<download>\`, no \`<script-block>\` and no \`<svg>\`.
- No images, image groups, carousels of media, video or maps: the card cannot load anything from the network. Links (\`[text](https://…)\`, \`href\`) are fine; the host opens them.
`;

let cached: string | undefined;

/** The guide with the MCP host's section, the same text on every call. */
export function mcpAuthoringGuide(): string {
  if (cached !== undefined) return cached;
  const [head, ...sections] = authoringGuide().split(/\n(?=## )/u);
  const kept = sections.filter((section) => !CUT_SECTIONS.has(section.slice(3, section.indexOf("\n")).trim()));
  cached = `${[head, ...kept, EXAMPLES, HOST_SECTION].map((part) => part.trimEnd()).join("\n\n")}\n`;
  return cached;
}
