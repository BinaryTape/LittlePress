import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  UNLOCK_PATH, isTokenRefusal, requireStudioToken, studioTokenRequired, subscribeStudioToken,
  unlockStudio, watchStudioToken,
} from "../src/shared/studioToken.ts";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const refusal = (status, code) => json(status, { error: { code, message: code, retryable: false, details: [] } });

test("only the service's token refusals count, and the body stays unread for the page", async () => {
  assert.equal(await isTokenRefusal(refusal(401, "token_required")), true);
  assert.equal(await isTokenRefusal(refusal(403, "token_not_configured")), true);
  assert.equal(await isTokenRefusal(refusal(401, "invalid_credential")), false);
  assert.equal(await isTokenRefusal(refusal(500, "token_required")), false);
  assert.equal(await isTokenRefusal(new Response("nope", { status: 401 })), false);
  const response = refusal(401, "token_required");
  await isTokenRefusal(response);
  assert.equal((await response.json()).error.code, "token_required");
});

test("the page's fetch is watched for /api refusals on its own origin only", async () => {
  const answers = new Map([
    ["/api/service/models", refusal(401, "token_required")],
    ["https://elsewhere.test/api/x", refusal(401, "token_required")],
    ["/api/ok", json(200, {})],
    ["/atlas-lab/api", refusal(401, "token_required")],
  ]);
  const target = { location: { origin: "http://127.0.0.1:5173" }, fetch: async (input) => answers.get(String(input)).clone() };
  let refused = 0;
  const restore = watchStudioToken(target, () => { refused += 1; });
  for (const path of answers.keys()) await target.fetch(path);
  assert.equal(refused, 1);
  restore();
  await target.fetch("/api/service/models");
  assert.equal(refused, 1);
});

test("requiring the token tells the prompt once", () => {
  let told = 0;
  const stop = subscribeStudioToken(() => { told += 1; });
  requireStudioToken();
  requireStudioToken();
  stop();
  assert.equal(studioTokenRequired(), true);
  assert.equal(told, 1);
});

test("unlocking posts the trimmed token and reads the service's answer", async () => {
  const calls = [];
  const answer = (status) => async (input, init) => { calls.push({ input, init }); return new Response(null, { status }); };
  assert.equal(await unlockStudio(answer(204), "  secret  "), "unlocked");
  assert.equal(calls[0].input, UNLOCK_PATH);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.deepEqual(JSON.parse(calls[0].init.body), { token: "secret" });
  assert.equal(await unlockStudio(answer(401), "x"), "wrong");
  assert.equal(await unlockStudio(answer(403), "x"), "not_configured");
  assert.equal(await unlockStudio(answer(502), "x"), "failed");
  assert.equal(await unlockStudio(async () => { throw new TypeError("offline"); }, "x"), "failed");
});

/** Starts the dev server on `host` in front of a stand-in Playground service; returns what it saw. */
async function throughTheDevServer(host, visit) {
  const seen = [];
  const service = createHttpServer((request, response) => {
    seen.push({ path: request.url, authorization: request.headers.authorization, cookie: request.headers.cookie });
    response.end("ok");
  });
  await new Promise((resolve) => service.listen(0, "127.0.0.1", resolve));
  const previous = { token: process.env.LITTLEPRESS_TOKEN, url: process.env.VITE_LITTLEPRESS_PLAYGROUND_URL };
  // Set as the launcher used to set it: the dev server must ignore it.
  process.env.LITTLEPRESS_TOKEN = "dev-token-0123456789";
  process.env.VITE_LITTLEPRESS_PLAYGROUND_URL = `http://127.0.0.1:${service.address().port}`;
  let server;
  try {
    server = await createServer({
      configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
      root: fileURLToPath(new URL("..", import.meta.url)),
      server: { host, port: 0, hmr: false },
      logLevel: "silent",
    });
    await server.listen();
    await visit(`http://127.0.0.1:${server.httpServer.address().port}`);
    return seen;
  } finally {
    await server?.close();
    await new Promise((resolve) => service.close(resolve));
    for (const [name, value] of [["LITTLEPRESS_TOKEN", previous.token], ["VITE_LITTLEPRESS_PLAYGROUND_URL", previous.url]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

// What the page sent, and only that. A local HTTPS proxy in front of the dev server (Portless)
// answers the whole network, so a token added here would be handed to anyone on the Wi-Fi.
const sent = [{}, { Authorization: "Bearer from-the-page" }, { Cookie: "lp_studio_token=from-the-cookie" }];
const passedThrough = [
  { path: "/api/aegis/live/profiles", authorization: undefined, cookie: undefined },
  { path: "/api/aegis/live/profiles", authorization: "Bearer from-the-page", cookie: undefined },
  { path: "/api/aegis/live/profiles", authorization: undefined, cookie: "lp_studio_token=from-the-cookie" },
];

for (const host of ["127.0.0.1", "0.0.0.0"]) {
  test(`listening on ${host}, the dev server never adds the token to what it forwards to the Playground service`, async () => {
    const seen = await throughTheDevServer(host, async (base) => {
      for (const headers of sent) {
        const response = await fetch(`${base}/api/aegis/live/profiles`, { headers, signal: AbortSignal.timeout(10_000) });
        assert.equal(await response.text(), "ok");
      }
      if (host !== "127.0.0.1") return;
      // The removed Console routes are not forwarded anywhere.
      const console = await fetch(`${base}/console/v1/auth/session`, { signal: AbortSignal.timeout(10_000) });
      assert.notEqual(await console.text(), "ok");
    });
    assert.deepEqual(seen, passedThrough);
  });
}

test("a stopped Playground service answers 502 with its name", async () => {
  const previous = process.env.VITE_LITTLEPRESS_PLAYGROUND_URL;
  const closed = createHttpServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  process.env.VITE_LITTLEPRESS_PLAYGROUND_URL = `http://127.0.0.1:${port}`;
  let server;
  try {
    server = await createServer({
      configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
      root: fileURLToPath(new URL("..", import.meta.url)),
      server: { host: "127.0.0.1", port: 0, hmr: false },
      logLevel: "silent",
    });
    await server.listen();
    const response = await fetch(`http://127.0.0.1:${server.httpServer.address().port}/api/service/models`, { signal: AbortSignal.timeout(10_000) });
    assert.equal(response.status, 502);
    assert.match(await response.text(), /The Playground service at .* is not running\./);
  } finally {
    await server?.close();
    if (previous === undefined) delete process.env.VITE_LITTLEPRESS_PLAYGROUND_URL;
    else process.env.VITE_LITTLEPRESS_PLAYGROUND_URL = previous;
  }
});
