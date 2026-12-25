// Partners copy the code samples, so each one is run against a mock Report/Widget API for the
// outcomes a copied sample must not get wrong:
// - two calls of the same tool both reach `data`;
// - the quickstart follows a 202 to the end, and stops with the reason on a failed run or a 401;
// - the streaming sample reports a rejected request and a cancelled run, and when the connection
//   breaks (the stream ends early, the socket is dropped mid-stream, or no response comes back at
//   all) it hands over where to resume, or the request to send again when no run was started;
// - the PDF script prints the whole saved report.
// TypeScript samples run with Node's type stripping; Python samples run through uv with httpx.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const content = fileURLToPath(new URL("../content/docs", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "littlepress-docs-samples-"));
const HTTPX = "httpx==0.28.1";

function sample(language, page, tab, section = "report") {
  const text = readFileSync(join(content, language, section, `${page}.mdx`), "utf8");
  const block = [...text.matchAll(/^```(\S+)([^\n]*)\n([\s\S]*?)^```$/gm)].find((match) => match[2].includes(`tab="${tab}"`));
  assert.ok(block, `${language}/${section}/${page}.mdx has a ${tab} sample`);
  return block[3];
}

function blockByTitle(language, relativePage, title) {
  const text = readFileSync(join(content, language, relativePage), "utf8");
  const block = [...text.matchAll(/^```(\S+)([^\n]*)\n([\s\S]*?)^```$/gm)].find((match) => match[2].includes(`title="${title}"`));
  assert.ok(block, `${language}/${relativePage} has a title="${title}" block`);
  return block[3];
}

// --- mock Report & Widget API ----------------------------------------------------------
let mode = "";
let polls = 0;
const runBody = (extra) => ({ run_id: "run.1", request_id: "r", status_url: "/v1/report-generations/run.1", event_url: "/v1/report-generations/run.1/events", report: null, answer: null, error: null, ...extra });
const widgetRunBody = (extra) => ({ run_id: "run.w1", request_id: "req-case-2041", status_url: "/v1/widget-generations/run.w1", event_url: "/v1/widget-generations/run.w1/events", artifact: null, error: null, ...extra });
const sse = (events) => events.map(([id, name, data]) => `id: ${id}\nevent: ${name}\ndata: ${JSON.stringify({ event: name, ...data })}\n\n`).join("");
const server = createServer((request, response) => {
  const json = (status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (mode === "unauthorized") return json(401, { error: { code: "auth", message: "Invalid credential." } });
  if (request.url.startsWith("/v1/widget-generations/") && request.url.endsWith("/data-updates")) {
    return json(200, {
      run_id: "run.3b8a01",
      surface_id: "widget.surface.e152e9dbb5",
      revision: 1,
      messages: [
        {
          version: "v1.0",
          updateDataModel: {
            surfaceId: "widget.surface.e152e9dbb5",
            path: "/",
            value: { case: { id: "esc_2041", waiting_minutes: 24 } },
          },
        },
      ],
    });
  }
  if (request.url.startsWith("/v1/widget-generations")) {
    if (request.method === "POST") {
      if (mode === "async") return json(202, widgetRunBody({ status: "accepted" }));
      if (mode === "failed") return json(200, widgetRunBody({ status: "failed", error: { code: "provider", message: "Model service error." } }));
      if (mode === "cancelled") return json(200, widgetRunBody({ status: "cancelled", error: null }));
      return json(200, widgetRunBody({ status: "completed", artifact: { surface_id: "surface.req-case-2041" } }));
    }
    polls += 1;
    return json(
      200,
      polls < 2
        ? widgetRunBody({ status: "running" })
        : widgetRunBody({ status: "completed", artifact: { surface_id: "surface.req-case-2041" } }),
    );
  }
  if (request.url.startsWith("/v1/report-generations?partial_ui")) {
    // No response at all: the client sees a network error before it has a run_id.
    if (mode === "refused") return request.socket.destroy();
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const started = [1, "started", { run_id: "run.1" }];
    const progress = [2, "progress", { report: { title: "draft" } }];
    // The socket is dropped mid-stream, so reading the body throws instead of ending.
    if (mode === "dropped") {
      response.write(sse([started, progress]));
      return setTimeout(() => response.destroy(), 50);
    }
    if (mode === "cancelled") return response.end(sse([started, progress, [3, "cancelled", { error: { code: "cancelled", message: "Cancelled." } }]]));
    if (mode === "cut") return response.end(sse([started, progress]));
    if (mode === "completed-only") return response.end(sse([[4, "completed", { report: { title: "final" }, answer: "done" }]]));
    return response.end(sse([started, progress, [3, "surface", { report: { title: "final" }, answer: "done" }], [4, "completed", {}]]));
  }
  if (request.method === "POST") {
    if (mode === "async") return json(202, runBody({ status: "running" }));
    if (mode === "failed") return json(200, runBody({ status: "failed", error: { code: "provider", message: "Model service error." } }));
    return json(200, runBody({ status: "completed", answer: "done" }));
  }
  polls += 1;
  return json(200, polls < 2 ? runBody({ status: "running" }) : runBody({ status: "completed", answer: "done" }));
});

let env;
before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  env = { ...process.env, LITTLEPRESS_BASE_URL: `http://127.0.0.1:${server.address().port}`, LITTLEPRESS_API_KEY: "lp_test_sample" };
  writeFileSync(join(work, "request.json"), JSON.stringify({ request_id: "r", question: "q" }));
});
after(() => server.close());

function run(command, args, file, code) {
  writeFileSync(join(work, file), code);
  return new Promise((resolve) => {
    const child = spawn(command, [...args, file], { cwd: work, env });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (status) => resolve({ status, output }));
  });
}
const runTs = (file, code) => run(process.execPath, [], `${file}.ts`, code);
const runPy = (file, code) => run("uv", ["run", "--no-project", "--quiet", "--with", HTTPX, "python"], `${file}.py`, code);

// Samples wait 5 seconds between status checks; the tests don't.
const fastTs = "globalThis.setTimeout = ((original) => (fn, _ms, ...args) => original(fn, 0, ...args))(globalThis.setTimeout);\n";
const fastPy = "import time\ntime.sleep = lambda seconds: None\n";

for (const language of ["en"]) {
  test(`${language}: the PDF script prints the whole saved report`, async () => {
    // Everything but the browser is what a partner installs. The stand-in browser writes the page
    // it was given where the PDF would go.
    const job = mkdtempSync(join(work, "pdf-"));
    const modules = join(job, "node_modules");
    mkdirSync(join(modules, "@littlepress"), { recursive: true });
    mkdirSync(join(modules, "playwright"));
    for (const name of ["react", "react-dom", "@littlepress/web"]) {
      symlinkSync(fileURLToPath(new URL(`../node_modules/${name}`, import.meta.url)), join(modules, name));
    }
    writeFileSync(join(modules, "playwright", "package.json"), '{ "name": "playwright", "type": "module", "exports": "./index.js" }');
    writeFileSync(join(modules, "playwright", "index.js"), `import { writeFile } from "node:fs/promises";
      const newPage = async (html) => ({ setContent: async (content) => { html = content; }, pdf: ({ path }) => writeFile(path, html) });
      export const chromium = { launch: async () => ({ newPage, close: async () => {} }) };`);
    const presets = JSON.parse(readFileSync(new URL("../public/presets/report/catalog.json", import.meta.url), "utf8"));
    const report = presets.entries[0].result.document;
    writeFileSync(join(job, "report.json"), JSON.stringify(report));
    writeFileSync(join(job, "report-to-pdf.mjs"), blockByTitle(language, "report/display.mdx", "report-to-pdf.mjs"));
    const child = spawn(process.execPath, ["report-to-pdf.mjs", "report.json", "report.pdf"], { cwd: job });
    let output = "";
    child.stderr.on("data", (chunk) => (output += chunk));
    const status = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(status, 0, output);
    const page = readFileSync(join(job, "report.pdf"), "utf8");
    assert.match(page, /^<!doctype html><html><head><meta charSet="utf-8"\/><title>/i);
    assert.match(page, /@media print/);
    const body = page.slice(page.indexOf("<body>"));
    const text = body.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    assert.ok(report.sections.length > 1 && report.issues.length > 0);
    for (const line of [report.title, ...report.issues.map((issue) => issue.message)]) assert.ok(text.includes(line), line);
    // Once in the contents and once as the heading.
    for (const { title } of report.sections) assert.ok(text.split(title).length > 2, title);
  });

  test(`${language}: the input samples keep both calls of the same tool`, async () => {
    const calls = '[{ name: "get_store_sales", arguments: { week: "W38" }, result: { sales: 1 } }, { name: "get_store_sales", arguments: { week: "W39" }, result: { sales: 2 } }]';
    const ts = await runTs(`input-${language}`, `const finishedToolCalls = ${calls};\nconst runId = "r", userQuestion = "q", agentReply = "a";\n${sample(language, "input", "TypeScript")}\nconsole.log(JSON.stringify(body.data));`);
    assert.match(ts.output, /"W38"[\s\S]*"W39"/);
    const py = await runPy(`input-${language}`, `from types import SimpleNamespace as Call\nimport json\nfinished_tool_calls = [Call(name="get_store_sales", arguments={"week": "W38"}, result={"sales": 1}), Call(name="get_store_sales", arguments={"week": "W39"}, result={"sales": 2})]\nrun_id, user_question, agent_reply = "r", "q", "a"\n${sample(language, "input", "Python")}\nprint(json.dumps(body["data"]))`);
    assert.match(py.output, /"W38"[\s\S]*"W39"/);
  });

  for (const [tab, runner, prefix] of [["TypeScript", runTs, fastTs], ["Python", runPy, fastPy]]) {
    test(`${language}: the ${tab} report quickstart waits, and stops with the reason on failure`, async () => {
      writeFileSync(join(work, "request.json"), blockByTitle(language, "report/quickstart.mdx", "request.json"));
      const code = prefix + sample(language, "quickstart", tab, "report");
      mode = "async";
      polls = 0;
      let result = await runner(`quickstart-async-${language}`, code);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output.trim(), /done$/);
      mode = "failed";
      result = await runner(`quickstart-failed-${language}`, code);
      assert.notEqual(result.status, 0, "a failed run must not end as success");
      assert.match(result.output, /failed: Model service error/);
      mode = "unauthorized";
      result = await runner(`quickstart-401-${language}`, code);
      assert.notEqual(result.status, 0, "a rejected request must not end as success");
      assert.match(result.output, /401: Invalid credential/);
    });

    test(`${language}: the ${tab} widget quickstart waits, and stops with the reason on failure or cancellation`, async () => {
      writeFileSync(join(work, "request.json"), blockByTitle(language, "widget/quickstart.mdx", "request.json"));
      const code = prefix + sample(language, "quickstart", tab, "widget");
      mode = "async";
      polls = 0;
      let result = await runner(`widget-quickstart-async-${language}`, code);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output.trim(), /surface\.req-case-2041$/);
      mode = "failed";
      result = await runner(`widget-quickstart-failed-${language}`, code);
      assert.notEqual(result.status, 0, "a failed run must not end as success");
      assert.match(result.output, /failed: Model service error/);
      mode = "cancelled";
      result = await runner(`widget-quickstart-cancelled-${language}`, code);
      assert.notEqual(result.status, 0, "a cancelled run with error:null must not crash with TypeError");
      assert.match(result.output, /cancelled: run was cancelled/);
      mode = "unauthorized";
      result = await runner(`widget-quickstart-401-${language}`, code);
      assert.notEqual(result.status, 0, "a rejected request must not end as success");
      assert.match(result.output, /401: Invalid credential/);
    });

    test(`${language}: the ${tab} data-updates sample executes against the mock endpoint`, async () => {
      mode = "ok";
      const snippet = sample(language, "data-updates", tab, "widget");
      const code =
        tab === "Python"
          ? `import os, httpx\nbase_url = os.environ["LITTLEPRESS_BASE_URL"]\nrun_id = "run.3b8a01"\nheaders = {"Authorization": f"Bearer {os.environ['LITTLEPRESS_API_KEY']}"}\nupdated_data = {"case": {"id": "esc_2041", "waiting_minutes": 24}}\n${snippet}\nprint(f"{update['revision']}:{len(update['messages'])}")`
          : `const baseUrl = process.env.LITTLEPRESS_BASE_URL!;\nconst runId = "run.3b8a01";\nconst headers = { Authorization: \`Bearer \${process.env.LITTLEPRESS_API_KEY}\` };\nconst updatedData = { case: { id: "esc_2041", waiting_minutes: 24 } };\n${snippet}\nconsole.log(\`\${update.revision}:\${update.messages.length}\`);`;
      const result = await runner(`widget-data-updates-${tab}-${language}`, code);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output.trim(), /1:1$/);
    });
  }

  test(`${language}: the LangGraph answer_node sample runs as written and LittlePress draws the answer`, async () => {
    // The sample runs as written, with a scripted chat model and an in-process compiler in place
    // of the service: the integration package's own fake, through its LangChain extra.
    const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
    const snippet = blockByTitle(language, "answer/index.mdx", "answer_graph.py");
    const prelude = `
import asyncio, sys
sys.path.insert(0, ${JSON.stringify(join(repoRoot, "integrations/python/tests"))})
import littlepress_integrations
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage, SystemMessage
from test_answers import answer

class Compiler:
    def __init__(self, *, base_url, api_token):
        self.sent = []
    async def get_authoring_guide(self):
        return "# Writing the answer in LP-MDX"
    async def compile(self, request):
        self.sent.append(request)
        return answer(request.revision, request.answer, "done" if request.done else "streaming", surface=request.surface_id)

littlepress_integrations.CloudAnswerCompiler = Compiler
BASE_URL, API_KEY = "https://littlepress.internal", "lp_test_sample"
model = GenericFakeChatModel(messages=iter([AIMessage(content="Sales grew **8%** in January.")]))
ACTIONS = []
state_sales = lambda state: [{"month": "Jan", "revenue": 108}]
frames = []
async def deliver(frame):
    frames.append(frame)

async def main():
`;
    const check = `
    assert [frame["event"] for frame in frames][:1] == ["snapshot"], frames
    sent = compiler.sent[-1]
    assert sent.done and sent.format == "lp-mdx" and sent.data == {"sales": [{"month": "Jan", "revenue": 108}]}
    assert mode == "values"  # the stream ends on the final state
    turn = chunk["answer"]
    assert turn["enabled"] and turn["rendered_by"] == "littlepress", turn
    print("langgraph-ok")

asyncio.run(main())
`;
    const code = prelude + snippet.split("\n").map((line) => `    ${line}`).join("\n") + check;
    const file = join(work, `langgraph-answer-${language}.py`);
    writeFileSync(file, code);
    // `--directory` moves into the package, so the sample is passed by its absolute path.
    const result = await new Promise((resolve) => {
      const child = spawn("uv", ["run", "--quiet", "--directory", join(repoRoot, "integrations/python"), "--extra", "langchain", "python", file], { cwd: work, env });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("close", (status) => resolve({ status, output }));
    });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /langgraph-ok/);
  });

  test(`${language}: the Google ADK sample runs as written and LittlePress draws the answer`, async () => {
    // The sample runs as written, with a scripted ADK model and an in-process compiler in place
    // of the service, through the integration package's ADK extra.
    const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
    const snippet = blockByTitle(language, "answer/index.mdx", "support_agent.py");
    const prelude = `
import asyncio, sys
sys.path.insert(0, ${JSON.stringify(join(repoRoot, "integrations/python/tests"))})
import littlepress_integrations
from google.adk.models.base_llm import BaseLlm
from google.adk.models.llm_response import LlmResponse
from google.adk.sessions import InMemorySessionService
from google.genai import types
from test_answers import answer

class Compiler:
    def __init__(self, *, base_url, api_token):
        self.sent = []
    async def get_authoring_guide(self):
        return "# Writing the answer in LP-MDX {not a placeholder}"
    async def compile(self, request):
        self.sent.append(request)
        return answer(request.revision, request.answer, "done" if request.done else "streaming", surface=request.surface_id)

class Model(BaseLlm):
    model: str = "scripted"
    instructions: list = []
    async def generate_content_async(self, llm_request, stream=False):
        self.instructions.append(str(llm_request.config.system_instruction))
        for piece in ["Your plan ", "is **B**."]:
            yield LlmResponse(content=types.Content(role="model", parts=[types.Part(text=piece)]), partial=True)
        yield LlmResponse(content=types.Content(role="model", parts=[types.Part(text="Your plan is **B**.")]))

littlepress_integrations.CloudAnswerCompiler = Compiler
BASE_URL, API_KEY = "https://littlepress.internal", "lp_test_sample"
MODEL = Model()
def get_plan() -> dict:
    """The user's plan."""
    return {"plan": "B"}
ACTIONS, plan, lpmdx = [], {"name": "B", "price": 45}, True
user_id, session_id = "u1", "s1"
message = types.Content(role="user", parts=[types.Part(text="Which plan am I on?")])
session_service = InMemorySessionService()
frames, events, turns = [], [], []
async def deliver(frame):
    frames.append(frame)
show_tool_progress = events.append
save_turn = turns.append

async def main():
    await session_service.create_session(app_name="support", user_id=user_id, session_id=session_id, state={"user_name": "Ada"})
`;
    const check = `
    assert [frame["event"] for frame in frames][:1] == ["snapshot"], frames
    assert events and not any(isinstance(event, dict) for event in events)
    sent = compiler.sent[-1]
    assert sent.done and sent.format == "lp-mdx" and sent.answer == "Your plan is **B**." and sent.data == {"plan": plan}
    prompt = MODEL.instructions[0]
    assert prompt.startswith("You help Ada with their plan.") and "{not a placeholder}" in prompt, prompt
    assert turns[0]["enabled"] and turns[0]["rendered_by"] == "littlepress", turns
    print("adk-ok")

asyncio.run(main())
`;
    const code = prelude + snippet.split("\n").map((line) => `    ${line}`).join("\n") + check;
    const file = join(work, `adk-answer-${language}.py`);
    writeFileSync(file, code);
    const result = await new Promise((resolve) => {
      const child = spawn("uv", ["run", "--quiet", "--directory", join(repoRoot, "integrations/python"), "--extra", "adk", "python", file], { cwd: work, env });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("close", (status) => resolve({ status, output }));
    });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /adk-ok/);
  });

  test(`${language}: the streaming sample reports rejection, cancellation and a broken stream`, async () => {
    const stubs = 'const calls: string[] = [];\nconst showDraft = (report: unknown) => calls.push("draft");\nconst showReport = (report: unknown, answer: unknown) => calls.push("report");\nconst showError = (error: { code: string }) => calls.push(`error:${error.code}`);\nconst showInterrupted = (state: { runId: string | null; lastEventId: string | null; idempotencyKey: string }) => calls.push(`interrupted:${state.runId ?? "none"}:${state.lastEventId ?? "none"}:${state.idempotencyKey}`);\n';
    const code = sample(language, "display", "TypeScript");
    for (const [scenario, expected] of [
      ["unauthorized", "error:auth"],
      ["cancelled", "draft error:cancelled"],
      ["cut", "draft interrupted:run.1:2:r-stream"],
      ["dropped", "draft interrupted:run.1:2:r-stream"],
      ["refused", "interrupted:none:none:r-stream"],
      ["ok", "draft report"],
      ["completed-only", "report"],
    ]) {
      mode = scenario;
      const result = await runTs(`stream-${scenario}-${language}`, `${stubs}${code}\nawait streamReport({ request_id: "r" });\nconsole.log(calls.join(" "));`);
      assert.equal(result.status, 0, `${scenario} must not crash: ${result.output}`);
      assert.equal(result.output.trim(), expected, `${scenario}: ${result.output}`);
    }
  });

  test(`${language}: documented GenerateRequest, DataUpdateResponse, and ReportGenerationRequest JSON payloads pass Pydantic contract validation`, async () => {
    const widgetReq = blockByTitle(language, "widget/quickstart.mdx", "request.json");
    const reportReq = blockByTitle(language, "report/quickstart.mdx", "request.json");
    const actionsBlock = blockByTitle(
      language,
      "widget/input-and-actions.mdx",
      language === "en" ? "actions example" : "actions 示例",
    );
    const dataBlock = blockByTitle(
      language,
      "widget/input-and-actions.mdx",
      language === "en" ? "data (recommended: named object)" : "data（推荐：具名对象）",
    );
    const quickstartRunResponse = blockByTitle(
      language,
      "widget/quickstart.mdx",
      "200 OK",
    );
    const dataUpdatesResponse = blockByTitle(
      language,
      "widget/data-updates.mdx",
      "200 OK",
    );
    const quickstartHostBridgePy = blockByTitle(
      language,
      "widget/quickstart.mdx",
      "Backend (Python)",
    );
    const handlingHostBridgePy = sample(language, "handling-actions", "Python", "widget");
    const lpmdxAnswer = blockByTitle(language, "answer/index.mdx", "LP-MDX answer");
    const lpmdxFields = blockByTitle(language, "answer/index.mdx", "LP-MDX request fields");
    const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
    const pyCheck = `
import asyncio, json, sys
sys.path.insert(0, ${JSON.stringify(join(repoRoot, "integrations/python/src"))})
from littlepress_api.widget.models import DataUpdateResponse
from littlepress_contracts.contracts import GenerateRequest, HostActions, SurfaceArtifact
from littlepress_generation import ReportGenerationRequest, offline_surface_generator

widget_req = GenerateRequest.model_validate_json(${JSON.stringify(widgetReq)})
assert widget_req.request_id == "req-case-2041"
assert widget_req.render_target.catalog.id == "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"

report_req = ReportGenerationRequest.model_validate_json(${JSON.stringify(reportReq)})
assert report_req.request_id == "weekly-2026-09-27"

policy = HostActions.model_validate_json(${JSON.stringify(actionsBlock)})
assert len(policy.allowed) == 1
assert policy.allowed[0].name == "assign_team"

combined = json.loads(${JSON.stringify(widgetReq)})
combined["data"] = json.loads(${JSON.stringify(dataBlock)})
combined["actions"] = json.loads(${JSON.stringify(actionsBlock)})
combined_req = GenerateRequest.model_validate(combined)

# Verify the 200 OK example block in quickstart.mdx has the exact SurfaceArtifact top-level keys
# a Widget artifact carries; \`diagnostics\` and \`scripts\` belong to LP-MDX answers and are omitted otherwise.
run_example = json.loads(${JSON.stringify(quickstartRunResponse)})
assert set(run_example["artifact"].keys()) == set(SurfaceArtifact.model_fields.keys()) - {"diagnostics", "scripts"}

# Verify the 200 OK example block in data-updates.mdx validates against DataUpdateResponse
update_example = DataUpdateResponse.model_validate_json(${JSON.stringify(dataUpdatesResponse)})
assert update_example.revision == 1
assert update_example.surface_id == "widget.surface.e152e9dbb5"

async def _generate_artifact(req: GenerateRequest, run_id: str) -> dict:
    async for ev in offline_surface_generator().generate(req, run_id=run_id):
        if ev.event == "completed" and ev.artifact is not None:
            return ev.artifact.model_dump(mode="json")
        if ev.event == "failed":
            raise RuntimeError(f"failed: {ev.error}")
    raise RuntimeError("did not complete")

# Execute the quickstart HostBridge Python snippet against the documented request & generated artifact
request_dict = json.loads(${JSON.stringify(widgetReq)})
run = {"artifact": asyncio.run(_generate_artifact(widget_req, "run.3b8a01"))}
body = {
    "action_name": "escalate_case",
    "payload": {"case_id": "esc_2041"},
    "item_id": None,
    "invocation_id": "invoke_test_001",
}
async def _run_quickstart_bridge():
${quickstartHostBridgePy.split("\n").map((line) => "    " + line).join("\n")}
    assert result == {"escalated": "esc_2041"}

# Execute the handling-actions HostBridge Python snippet against combined request & generated artifact
saved_request = combined
saved_artifact = asyncio.run(_generate_artifact(combined_req, "run.3b8a02"))
incoming_body = {
    "action_name": "assign_team",
    "payload": {"ticket_id": "esc_2041", "team_id": "team_eu_payments", "note": "Urgent"},
    "item_id": "team_eu_payments",
    "invocation_id": "invoke_test_002",
}
async def _run_handling_bridge():
${handlingHostBridgePy.split("\n").map((line) => "    " + line).join("\n")}
    assert result == {"assigned_ticket": "esc_2041", "team_id": "team_eu_payments"}

asyncio.run(_run_quickstart_bridge())
asyncio.run(_run_handling_bridge())

# The LP-MDX example on the Answer page compiles with every tag drawn: no fallback diagnostics.
from littlepress_contracts.contracts import AnswerCompileRequest
from littlepress_generation import compile_answer_artifact
lpmdx = compile_answer_artifact(AnswerCompileRequest.model_validate({
    "contract_version": "1.0", "request_id": "docs", "surface_id": "docs", "revision": 1, "done": True,
    "locale": "en", "answer": ${JSON.stringify(lpmdxAnswer)}, **json.loads(${JSON.stringify(lpmdxFields)})}))
assert "diagnostics" not in lpmdx, lpmdx.get("diagnostics")

import inspect
from littlepress_integrations import CloudGenerator
sig = inspect.signature(CloudGenerator.update_data)
assert list(sig.parameters.keys()) == ["self", "request", "run_id", "data"]

print("contracts-ok")
`;
    const pyFile = join(work, `validate-contracts-${language}.py`);
    writeFileSync(pyFile, pyCheck);
    const result = await new Promise((resolve) => {
      const child = spawn(
        "uv",
        ["run", "--directory", join(repoRoot, "server/api"), "python", pyFile],
        { cwd: work, env },
      );
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (chunk && (output += chunk)));
      child.on("close", (status) => resolve({ status, output }));
    });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /contracts-ok/);
  });

  test(`${language}: Widget React TSX and HostBridge TS snippets pass TypeScript typecheck`, async () => {
    const webRoot = fileURLToPath(new URL("..", import.meta.url));
    const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
    const quickstartTsx = blockByTitle(language, "widget/quickstart.mdx", "React");
    const handlingTsx = blockByTitle(language, "widget/handling-actions.mdx", "React");
    const fullstackTsx = blockByTitle(language, "fullstack-example.mdx", language === "en" ? "frontend/src/App.tsx (excerpt)" : "frontend/src/App.tsx (节选)");
    const refreshTsx = blockByTitle(
      language,
      "widget/data-updates.mdx",
      language === "en" ? "React: applying incremental messages" : "React：应用增量消息",
    );
    const handlingHostBridgeTs = sample(language, "handling-actions", "TypeScript", "widget");
    // Verify that every symbol imported from @littlepress/integrations or @littlepress/contracts
    // in the handling-actions TS snippet is actually exported by those packages' source files, and that updateData has the 3-arg signature.
    const harnessSource = readFileSync(join(repoRoot, "integrations/typescript/src/host.ts"), "utf8");
    const cloudSource = readFileSync(join(repoRoot, "integrations/typescript/src/cloud.ts"), "utf8");
    const contractsSource = readFileSync(join(repoRoot, "ui-foundation/surface/typescript/packages/contracts/src/contracts.ts"), "utf8");
    for (const symbol of ["HostActionError", "HostBridge", "IdempotencyConflictError"]) {
      assert.match(harnessSource, new RegExp(`\\b${symbol}\\b`), `@littlepress/integrations exports ${symbol}`);
    }
    assert.match(
      cloudSource,
      /async updateData\(\s*request:\s*GenerateRequest,\s*runId:\s*string,\s*data:\s*GenerateRequest\["data"\],\s*signal\?:\s*AbortSignal\s*\):\s*Promise<SurfaceArtifact>/,
      "CloudGenerator.updateData takes (request, runId, data, signal?) and returns Promise<SurfaceArtifact>",
    );
    for (const symbol of ["ActionEvent", "GenerateRequest", "SurfaceArtifact"]) {
      assert.match(contractsSource, new RegExp(`\\b${symbol}\\b`), `@littlepress/contracts exports ${symbol}`);
    }
    const localCheckDir = mkdtempSync(join(webRoot, "node_modules/.cache-docs-tsx-"));
    try {
      const qPath = join(localCheckDir, `q-${language}.tsx`);
      const hPath = join(localCheckDir, `h-${language}.tsx`);
      const fPath = join(localCheckDir, `f-${language}.tsx`);
      const rPath = join(localCheckDir, `r-${language}.tsx`);
      const hbPath = join(localCheckDir, `hb-${language}.ts`);
      const dtsPath = join(localCheckDir, `ambient-${language}.d.ts`);
      writeFileSync(qPath, quickstartTsx);
      writeFileSync(hPath, handlingTsx);
      writeFileSync(fPath, `declare const shown: { kind: string; saved_id: string; result: { report?: { body: unknown } } };\n${fullstackTsx}`);
      writeFileSync(rPath, refreshTsx);
      writeFileSync(
        hbPath,
        `declare const savedRequest: unknown;\ndeclare const savedArtifact: unknown;\ndeclare const incomingBody: { action_name: string; payload: Record<string, unknown>; item_id?: string | null; invocation_id?: string };\n${handlingHostBridgeTs}\n`,
      );
      writeFileSync(
        dtsPath,
        `declare module "@littlepress/contracts" {\n  export interface ActionEvent {\n    action_name: string;\n    payload: Record<string, unknown>;\n    item_id: string | null;\n    surface_id: string;\n    revision: number;\n  }\n  export interface GenerateRequest { request_id: string; }\n  export interface SurfaceArtifact { surface_id: string; revision: number; }\n}\ndeclare module "@littlepress/integrations" {\n  import type { ActionEvent, GenerateRequest, SurfaceArtifact } from "@littlepress/contracts";\n  export class HostActionError extends Error {}\n  export class IdempotencyConflictError extends HostActionError {}\n  export interface ActionInvocation {\n    actionName: string;\n    payload?: Record<string, unknown>;\n    itemId?: string | null;\n    invocationId?: string | null;\n  }\n  export interface AttachedSurfaceHost {\n    dispatch(invocation: ActionInvocation): Promise<unknown>;\n  }\n  export class HostBridge {\n    register(actionName: string, handler: (event: ActionEvent) => unknown | Promise<unknown>): void;\n    attach(request: GenerateRequest, artifact: SurfaceArtifact): AttachedSurfaceHost;\n  }\n}\n`,
      );
      const rTestPath = join(localCheckDir, `r-test-${language}.tsx`);
      const outDir = join(localCheckDir, "dist");
      writeFileSync(
        rTestPath,
        `import { RefreshableCard } from "./r-${language}.js";

const initialArtifact = {
  surface_id: "widget.surface.e152e9dbb5",
  revision: 0,
  messages: [
    {
      version: "v1.0" as const,
      createSurface: {
        surfaceId: "widget.surface.e152e9dbb5",
        catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
      },
    },
    {
      version: "v1.0" as const,
      updateComponents: {
        surfaceId: "widget.surface.e152e9dbb5",
        components: [
          {
            id: "root",
            component: "Column",
            children: ["customer_text"],
          },
          {
            id: "customer_text",
            component: "Text",
            text: { path: "/case/customer" },
          },
        ],
      },
    },
    {
      version: "v1.0" as const,
      updateDataModel: {
        surfaceId: "widget.surface.e152e9dbb5",
        path: "/",
        value: { case: { customer: "Northwind" } },
      },
    },
  ],
};

// Verify that RefreshableCard accepts latestUpdate & latestArtifact, applies revision 1 via applyMessages,
// and ignores stale revision <= current.revision.
const refreshMessages = [
  {
    version: "v1.0" as const,
    updateDataModel: {
      surfaceId: "widget.surface.e152e9dbb5",
      path: "/",
      value: { case: { customer: "Northwind refreshed" } },
    },
  },
];

// Check type-checked props and functional update behavior
export const validWithUpdate = <RefreshableCard initialArtifact={initialArtifact} latestUpdate={{ revision: 1, messages: refreshMessages }} />;
export const validWithArtifact = <RefreshableCard initialArtifact={initialArtifact} latestArtifact={{ revision: 1, messages: refreshMessages }} />;
`,
      );
      const tsconfig = {
        compilerOptions: {
          target: "ES2022",
          lib: ["ES2022", "DOM", "DOM.Iterable"],
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "react-jsx",
          strict: true,
          skipLibCheck: true,
          noEmit: false,
          outDir,
        },
        files: [dtsPath, qPath, hPath, fPath, rPath, rTestPath, hbPath],
      };
      const tsconfigPath = join(localCheckDir, `tsconfig-${language}.json`);
      writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2));
      const tscBin = join(webRoot, "node_modules/.bin/tsc");
      const result = await new Promise((resolve) => {
        const child = spawn(tscBin, ["-p", tsconfigPath], { cwd: webRoot, env });
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("close", (status) => resolve({ status, output }));
      });
      assert.equal(result.status, 0, result.output);
      // Also execute the RefreshableCard logic with a lightweight React hook harness to prove
      // revision 0 -> revision 1 updates customer to "Northwind refreshed" and stale revision 1 is ignored.
      const compiledR = readFileSync(join(outDir, `r-${language}.js`), "utf8")
        .replace(/from\s+["']react["']/g, 'from "./mock-react.mjs"')
        .replace(/from\s+["']@littlepress\/web\/react["']/g, 'from "./mock-renderer-react.mjs"');
      writeFileSync(join(outDir, `r-run-${language}.mjs`), compiledR);
      writeFileSync(
        join(outDir, "mock-renderer-react.mjs"),
        `export function A2uiSurface(props) { return props; }\n`,
      );
      writeFileSync(
        join(outDir, "mock-react.mjs"),
        `export let currentHookState;\nexport let lastEffect;\nexport function useState(init) {\n  if (currentHookState === undefined) currentHookState = typeof init === "function" ? init() : init;\n  const setState = (updater) => {\n    currentHookState = typeof updater === "function" ? updater(currentHookState) : updater;\n  };\n  return [currentHookState, setState];\n}\nexport function useEffect(fn) { lastEffect = fn; }\nexport function resetHooks() { currentHookState = undefined; lastEffect = undefined; }\n`,
      );
      writeFileSync(
        join(outDir, `run-check-${language}.mjs`),
        `import assert from "node:assert/strict";
import { RefreshableCard } from "./r-run-${language}.mjs";
import { lastEffect, resetHooks } from "./mock-react.mjs";

resetHooks();
const initialArtifact = {
  surface_id: "widget.surface.e152e9dbb5",
  revision: 0,
  messages: [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "widget.surface.e152e9dbb5",
        catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
      },
    },
    {
      version: "v1.0",
      updateComponents: {
        surfaceId: "widget.surface.e152e9dbb5",
        components: [
          { id: "root", component: "Column", children: ["customer_text"] },
          { id: "customer_text", component: "Text", text: { path: "/case/customer" } },
        ],
      },
    },
    {
      version: "v1.0",
      updateDataModel: {
        surfaceId: "widget.surface.e152e9dbb5",
        path: "/",
        value: { case: { customer: "Northwind" } },
      },
    },
  ],
};

// Render 0: initialArtifact -> Northwind
let rendered = RefreshableCard({ initialArtifact });
lastEffect();
rendered = RefreshableCard({ initialArtifact });
assert.equal(rendered.props.state.dataModel.case.customer, "Northwind");

// Render 1: latestUpdate revision 1 -> Northwind refreshed
const updateRev1 = {
  revision: 1,
  messages: [
    {
      version: "v1.0",
      updateDataModel: {
        surfaceId: "widget.surface.e152e9dbb5",
        path: "/",
        value: { case: { customer: "Northwind refreshed" } },
      },
    },
  ],
};
rendered = RefreshableCard({ initialArtifact, latestUpdate: updateRev1 });
lastEffect();
rendered = RefreshableCard({ initialArtifact, latestUpdate: updateRev1 });
assert.equal(rendered.props.state.dataModel.case.customer, "Northwind refreshed");

// Render 2: stale revision 1 -> ignored, keeps Northwind refreshed
const staleRev1 = {
  revision: 1,
  messages: [
    {
      version: "v1.0",
      updateDataModel: {
        surfaceId: "widget.surface.e152e9dbb5",
        path: "/",
        value: { case: { customer: "Stale overwrite" } },
      },
    },
  ],
};
rendered = RefreshableCard({ initialArtifact, latestUpdate: staleRev1 });
lastEffect();
rendered = RefreshableCard({ initialArtifact, latestUpdate: staleRev1 });
assert.equal(rendered.props.state.dataModel.case.customer, "Northwind refreshed");

// Render 3: latestArtifact (full SurfaceArtifact from SDK updateData/getArtifact, starting with createSurface) revision 2 -> Northwind via full artifact
const fullArtifactRev2 = {
  ...initialArtifact,
  revision: 2,
  messages: [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "widget.surface.e152e9dbb5",
        catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        components: [{ id: "root", component: "BasicText", text: { path: "/data/case/customer" } }],
        dataModel: { data: { case: { customer: "Northwind via full artifact" } } },
      },
    },
  ],
};
rendered = RefreshableCard({ initialArtifact, latestArtifact: fullArtifactRev2 });
lastEffect();
rendered = RefreshableCard({ initialArtifact, latestArtifact: fullArtifactRev2 });
assert.equal(rendered.props.state.dataModel.data.case.customer, "Northwind via full artifact");
assert.equal(rendered.props.state.issues.some((i) => i.kind === "duplicate_surface"), false);

// Render 4: stale full latestArtifact (revision 2 <= 2) does not overwrite new data
const staleFullArtifactRev2 = {
  ...fullArtifactRev2,
  messages: [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "widget.surface.e152e9dbb5",
        catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        components: [{ id: "root", component: "BasicText", text: { path: "/data/case/customer" } }],
        dataModel: { data: { case: { customer: "Stale full artifact overwrite" } } },
      },
    },
  ],
};
rendered = RefreshableCard({ initialArtifact, latestArtifact: staleFullArtifactRev2 });
lastEffect();
rendered = RefreshableCard({ initialArtifact, latestArtifact: staleFullArtifactRev2 });
assert.equal(rendered.props.state.dataModel.data.case.customer, "Northwind via full artifact");
console.log("refresh-exec-ok");
`,
      );
      const execRes = await new Promise((resolve) => {
        const child = spawn(process.execPath, [join(outDir, `run-check-${language}.mjs`)], { cwd: webRoot, env });
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("close", (status) => resolve({ status, output }));
      });
      assert.equal(execRes.status, 0, execRes.output);
      assert.match(execRes.output, /refresh-exec-ok/);
    } finally {
      await import("node:fs/promises").then((fs) => fs.rm(localCheckDir, { recursive: true, force: true }));
    }
  });
}
