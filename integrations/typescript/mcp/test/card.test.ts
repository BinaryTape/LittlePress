import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { ARTIFACT_META_KEY, cardToolResult, compileCard, MAX_DATA_BYTES, MAX_MDX_LENGTH, textVersion } from "../src/card.ts";
import { mcpAuthoringGuide } from "../src/guide.ts";
import { CARD_TOOL, createLittlePressServer, GUIDE_TOOL, GUIDE_URI, VIEW_URI } from "../src/server.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

/** A client that declares MCP Apps support, as a host that draws `ui://` views does. */
const UI_CAPABILITIES = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };

async function connect(capabilities: Record<string, unknown> = UI_CAPABILITIES) {
  const server = createLittlePressServer({ viewHtml: () => "<!doctype html><html><body>view</body></html>" });
  const client = new Client({ name: "test", version: "0.0.0" }, { capabilities });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

test("valid LP-MDX compiles to an artifact the view gets in _meta, with a short text for the model", async () => {
  for (const name of ["chart", "followups", "controls"]) {
    const result = await compileCard(fixture(name));
    assert.ok(result.ok, name);
    assert.deepEqual(result.notes, [], name);
    const call = cardToolResult(result, { ui: true, input: fixture(name) });
    assert.equal(call.isError, undefined);
    const artifact = call._meta?.[ARTIFACT_META_KEY] as { contract_version: string; messages: unknown[] };
    assert.equal(artifact.contract_version, "1.0");
    assert.ok(artifact.messages.length > 0);
    assert.ok(call.content[0].text.length < 200, "the model reads only a short text");
    assert.ok(!call.content[0].text.includes("createSurface"));
  }
});

test("a chart reads its rows from data", async () => {
  const result = await compileCard({ mdx: '<chart type="bar" data="/data/rows" xAxis="m" series="v"/>', data: { rows: [{ m: "Jan", v: 1 }] } });
  assert.ok(result.ok);
  assert.deepEqual(result.notes, []);
  const missing = await compileCard({ mdx: '<chart type="bar" data="/data/rows" xAxis="m" series="v"/>' });
  assert.ok(missing.ok);
  assert.match(missing.notes[0], /^undeclared_path/u);
});

test("cut features degrade inside the card and the notes reach the model", async () => {
  const result = await compileCard({
    mdx: '<button action="buy">Buy</button>\n\n<script-block fallback="A calculator.">\nfunction App() { return <Text>hi</Text>; }\n</script-block>',
  });
  assert.ok(result.ok);
  assert.deepEqual(result.notes.map((note) => note.split(":")[0]).sort(), ["script_unavailable", "undeclared_action"]);
  const text = cardToolResult(result, { ui: true, input: { mdx: "" } }).content[0].text;
  assert.match(text, /2 notes: undeclared_action/u);
});

test("a request the compiler refuses becomes a plain-text error result with no artifact", async (t) => {
  const empty = cardToolResult(await compileCard({ mdx: "   " }), { ui: true, input: { mdx: "   " } });
  assert.equal(empty.isError, true);
  assert.equal("_meta" in empty, false);
  assert.match(empty.content[0].text, /Answer in plain text/u);
  t.mock.method(console, "error", () => {});
  const badData = await compileCard({ mdx: "Hi", data: [] as unknown as Record<string, unknown> });
  assert.equal(badData.ok, false);
  assert.equal(cardToolResult(badData, { ui: true, input: { mdx: "" } }).isError, true);
});

test("the server lists one card tool linked to the ui:// view, the guide tool and resources", async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [GUIDE_TOOL, CARD_TOOL].sort());
  const card = tools.find((tool) => tool.name === CARD_TOOL)!;
  assert.equal((card._meta as { ui?: { resourceUri?: string } }).ui?.resourceUri, VIEW_URI);
  assert.ok(card.description!.length < 400);
  const view = await client.readResource({ uri: VIEW_URI });
  assert.equal(view.contents[0].mimeType, "text/html;profile=mcp-app");
  const guide = await client.readResource({ uri: GUIDE_URI });
  assert.equal((guide.contents[0] as { text: string }).text, mcpAuthoringGuide());

  const ok = await client.callTool({ name: CARD_TOOL, arguments: fixture("followups") });
  assert.equal(ok.isError, undefined);
  assert.ok((ok._meta as Record<string, unknown>)[ARTIFACT_META_KEY]);
  const failed = await client.callTool({ name: CARD_TOOL, arguments: { mdx: " " } });
  assert.equal(failed.isError, true);
});

test("the MCP guide drops programs and Host actions and adds the MCP host section", async () => {
  const guide = mcpAuthoringGuide();
  assert.ok(!guide.includes("## Programs"));
  assert.ok(!guide.includes("<script-block fallback"));
  assert.ok(!guide.includes('action="choose_plan"'));
  assert.match(guide, /## From the Host \(MCP\)/u);
  assert.match(guide, /No images, image groups/u);
  assert.ok(!guide.includes("absolute HTTPS URLs"));
  // The inherited rules and tag table teach nothing this host cuts.
  for (const cut of ["An image `src`", "- image:", "- image-group", "- video:", "- carousel-media-item", "- map:", "Maps:", "Media:",
    "Programs:", "- script-block", "- cite:", "- entity:", "- form:", "- download:", 'action="declared_action"', "payload='", "maps read", "`action` (on"]) {
    assert.ok(!guide.includes(cut), cut);
  }
  assert.match(guide, /- Charts read rows only from a `\/data\/` path/u);
  assert.match(guide, /- button: label=/u);
  // Every example in the guide compiles without notes.
  const examples = [...guide.matchAll(/```lp-mdx\n([\s\S]*?)```/gu)].map((match) => match[1]);
  assert.equal(examples.length, 3);
  const data = { sales: [{ month: "Jan", revenue: 120 }] };
  for (const mdx of examples) {
    const result = await compileCard({ mdx, data });
    assert.ok(result.ok);
    assert.deepEqual(result.notes, [], mdx);
  }
});

test("oversized input is refused with a fixed reason before compiling", async (t) => {
  const tooLong = await compileCard({ mdx: "a".repeat(MAX_MDX_LENGTH + 1) });
  assert.equal(tooLong.ok, false);
  const tooBig = await compileCard({ mdx: "Hi", data: { rows: "x".repeat(MAX_DATA_BYTES) } });
  assert.equal(tooBig.ok, false);
  assert.match(cardToolResult(tooBig, { ui: true, input: { mdx: "" } }).content[0].text, /larger than 200 KiB/u);
  // A refusal shows the model a fixed reason, not the compiler's message.
  t.mock.method(console, "error", () => {});
  const refused = await compileCard({ mdx: "Hi", data: [] as unknown as Record<string, unknown> });
  assert.ok(!refused.ok);
  assert.equal(refused.reason, "the card does not match the request contract; `data` must be a JSON object");
  const client = await connect();
  const viaTool = await client.callTool({ name: CARD_TOOL, arguments: { mdx: "a".repeat(MAX_MDX_LENGTH + 1) } });
  assert.equal(viaTool.isError, true);
});

test("a client without MCP Apps gets the card as text to pass on; a UI client gets a short note", async () => {
  const input = fixture("chart");
  const textOnly = await connect({});
  const plain = await textOnly.callTool({ name: CARD_TOOL, arguments: input });
  const text = (plain.content as { text: string }[])[0].text;
  assert.match(text, /did not declare MCP Apps support/u);
  assert.match(text, /Weekly active users \(k\):\n- week: W1, web: 41, mobile: 52/u);
  assert.match(text, /Mobile rose 27%/u);
  assert.ok(!text.includes("<"), "no tags in the text version");
  assert.ok(!text.includes("Do not repeat"));

  const ui = await connect();
  const drawn = await ui.callTool({ name: CARD_TOOL, arguments: input });
  assert.match((drawn.content as { text: string }[])[0].text, /^Card shown to the user .*Do not repeat/u);
});

test("the text version keeps tables, lists and follow-ups readable", () => {
  const table = textVersion(fixture("controls"));
  assert.match(table, /Starter \| \$8 \| \$80 \|/u);
  const list = textVersion(fixture("followups"));
  assert.match(list, /- \*\*Fushimi Inari\*\*/u);
  assert.match(list, /Suggested question: What should I eat in Pontocho\?/u);
});

test("the text version reads chart rows at nested and escaped data paths", async () => {
  const input = {
    mdx: '<chart type="bar" data="/data/sales/months" xAxis="m" series="v" title="Sales"/>\n\n<chart type="bar" data="/data/a~1b/0/rows" xAxis="m" series="v" title="Escaped"/>',
    data: { sales: { months: [{ m: "Jan", v: 3 }, { m: "Feb", v: 5 }] }, "a/b": [{ rows: [{ m: "Mar", v: 7 }] }] },
  };
  const result = await compileCard(input);
  assert.ok(result.ok);
  assert.deepEqual(result.notes, []);
  const text = textVersion(input);
  assert.match(text, /Sales:\n- m: Jan, v: 3\n- m: Feb, v: 5/u);
  assert.match(text, /Escaped:\n- m: Mar, v: 7/u);
  assert.equal(textVersion({ mdx: '<chart type="bar" data="/data/sales/missing" xAxis="m" series="v" title="None"/>', data: input.data }), "None:");
});
