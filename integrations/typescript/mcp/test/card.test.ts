import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { ARTIFACT_META_KEY, cardToolResult, compileCard } from "../src/card.ts";
import { mcpAuthoringGuide } from "../src/guide.ts";
import { CARD_TOOL, createLittlePressServer, GUIDE_TOOL, GUIDE_URI, VIEW_URI } from "../src/server.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

async function connect() {
  const server = createLittlePressServer({ viewHtml: () => "<!doctype html><html><body>view</body></html>" });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

test("valid LP-MDX compiles to an artifact the view gets in _meta, with a short text for the model", async () => {
  for (const name of ["chart", "followups", "controls"]) {
    const result = await compileCard(fixture(name));
    assert.ok(result.ok, name);
    assert.deepEqual(result.notes, [], name);
    const call = cardToolResult(result);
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
  const text = cardToolResult(result).content[0].text;
  assert.match(text, /2 compiler notes/u);
});

test("a request the compiler refuses becomes a plain-text error result with no artifact", async () => {
  const empty = cardToolResult(await compileCard({ mdx: "   " }));
  assert.equal(empty.isError, true);
  assert.equal("_meta" in empty, false);
  assert.match(empty.content[0].text, /Answer in plain text/u);
  const badData = await compileCard({ mdx: "Hi", data: [] as unknown as Record<string, unknown> });
  assert.equal(badData.ok, false);
  assert.equal(cardToolResult(badData).isError, true);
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
