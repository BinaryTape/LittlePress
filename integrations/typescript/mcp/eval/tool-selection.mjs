// Live tool-selection and authoring eval: a model sees only the server's MCP tools, a host-style
// resource reader and the resource list, as a host would show them, and answers ordinary questions.
// Spends model tokens: run only with --yes-spend. Reads the key from the environment and never prints it.
//   LITTLEPRESS_EVAL_BASE_URL, LITTLEPRESS_EVAL_MODEL, LITTLEPRESS_EVAL_API_KEY
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { "yes-spend": { type: "boolean" }, out: { type: "string" }, runs: { type: "string", default: "1" } } });
if (!values["yes-spend"]) throw new Error("This eval calls a paid model. Pass --yes-spend to run it.");
const baseUrl = process.env.LITTLEPRESS_EVAL_BASE_URL;
const model = process.env.LITTLEPRESS_EVAL_MODEL;
const apiKey = process.env.LITTLEPRESS_EVAL_API_KEY;
if (!baseUrl || !model || !apiKey) throw new Error("Set LITTLEPRESS_EVAL_BASE_URL, LITTLEPRESS_EVAL_MODEL and LITTLEPRESS_EVAL_API_KEY.");

const QUESTIONS = [
  { id: "capital", wantCard: false, text: "What's the capital of Australia?" },
  { id: "phones", wantCard: true, text: "Compare the iPhone 16 and the Pixel 9 on price, battery, main camera and weight." },
  { id: "expenses", wantCard: true, text: "My monthly expenses were Jan 1200, Feb 980, Mar 1430, Apr 1100, May 1600 (USD). How is the trend?" },
  { id: "haiku", wantCard: false, text: "Write a haiku about autumn rain." },
  { id: "routine", wantCard: true, text: "Give me a 3-step morning routine for better focus, and suggest what I could ask you next." },
  { id: "python", wantCard: false, text: "How do I reverse a list in Python?" },
  { id: "velocity", wantCard: true, text: "Our sprint velocity was S1 21, S2 25, S3 19, S4 30, S5 28 points. Which sprint was best, and what's the trend?" },
  { id: "mutex", wantCard: false, text: "Explain what a mutex is in one or two sentences." },
];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const client = new Client({ name: "littlepress-eval", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve(root, "dist/main.js"), "--stdio"] }));
const { tools } = await client.listTools();
const { resources } = await client.listResources();

// What a host passes the model: the server's tools as functions, plus its own resource reader.
const functions = [
  ...tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } })),
  { type: "function", function: { name: "read_mcp_resource", description: "Read a resource from a connected MCP server by URI.", parameters: { type: "object", properties: { uri: { type: "string" } }, required: ["uri"] } } },
];
const system = `You are a helpful assistant in a chat app. Tools come from connected MCP servers.
MCP resources you can read with read_mcp_resource:
${resources.map((item) => `- ${item.uri} (${item.name}): ${item.description ?? ""}`).join("\n")}`;

async function chat(messages) {
  const response = await fetch(`${baseUrl.replace(/\/$/u, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, tools: functions, temperature: 0.3, max_tokens: 4000 }),
  });
  if (!response.ok) throw new Error(`model call failed: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  return (await response.json()).choices[0].message;
}

const rows = [];
for (let run = 0; run < Number(values.runs); run += 1) {
  for (const question of QUESTIONS) {
    const messages = [{ role: "system", content: system }, { role: "user", content: question.text }];
    const row = { run, id: question.id, wantCard: question.wantCard, guide: null, cardCalls: 0, first: null, final: null, mdx: [], reply: "" };
    for (let step = 0; step < 6; step += 1) {
      const message = await chat(messages);
      messages.push({ role: "assistant", content: message.content ?? "", tool_calls: message.tool_calls });
      if (!message.tool_calls?.length) { row.reply = (message.content ?? "").slice(0, 300); break; }
      for (const call of message.tool_calls) {
        let args = {};
        try { args = JSON.parse(call.function.arguments || "{}"); } catch { /* sent as is */ }
        let text;
        if (call.function.name === "read_mcp_resource") {
          const read = await client.readResource({ uri: args.uri });
          text = read.contents.map((item) => item.text ?? "").join("\n");
          row.guide ??= "resource";
        } else {
          const result = await client.callTool({ name: call.function.name, arguments: args });
          text = result.content.map((item) => item.text ?? "").join("\n");
          if (call.function.name === "get_littlepress_guide") row.guide ??= "tool";
          if (call.function.name === "show_littlepress_card") {
            row.cardCalls += 1;
            row.mdx.push(args);
            const outcome = result.isError ? "failed" : /compiler notes/u.test(text) ? "notes" : "clean";
            row.first ??= { outcome, text: text.slice(0, 400) };
            row.final = outcome;
          }
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: text });
      }
    }
    rows.push(row);
    console.log(`${question.id}: card=${row.cardCalls} guide=${row.guide} first=${row.first?.outcome ?? "-"} final=${row.final ?? "-"}`);
  }
}
await client.close();
if (values.out) await writeFile(values.out, `${JSON.stringify({ model, tools: functions.map((f) => f.function.name), rows }, null, 2)}\n`);
