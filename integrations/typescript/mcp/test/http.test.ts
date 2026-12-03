import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import type { IncomingMessage } from "node:http";
import { allowedOrigin, BodyTooLarge, hostAllowed, httpPolicy, readJsonBody } from "../src/http.ts";

const local = httpPolicy({});
const tunnel = httpPolicy({ LITTLEPRESS_MCP_ALLOWED_HOSTS: "abc.trycloudflare.com", LITTLEPRESS_MCP_ALLOWED_ORIGINS: "https://claude.ai/" });

test("the Host header must name this server: local names by default, listed names when configured", () => {
  for (const host of ["localhost:3001", "127.0.0.1:3001", "[::1]:3001", "LOCALHOST"]) assert.ok(hostAllowed(host, local), host);
  for (const host of [undefined, "", "evil.example:3001", "127.0.0.1.evil.example", "abc.trycloudflare.com"]) assert.equal(hostAllowed(host, local), false, String(host));
  assert.ok(hostAllowed("abc.trycloudflare.com", tunnel));
});

test("only local or listed origins are reflected; other browser origins are refused", () => {
  assert.equal(allowedOrigin(undefined, local), undefined);
  assert.equal(allowedOrigin("http://localhost:8080", local), "http://localhost:8080");
  assert.equal(allowedOrigin("http://127.0.0.1:8081", local), "http://127.0.0.1:8081");
  assert.equal(allowedOrigin("https://evil.example", local), null);
  assert.equal(allowedOrigin("null", local), null);
  assert.equal(allowedOrigin("file:///x", local), null);
  assert.equal(allowedOrigin("https://claude.ai", local), null);
  assert.equal(allowedOrigin("https://claude.ai", tunnel), "https://claude.ai");
});

const request = (body: string, headers: Record<string, string> = {}) =>
  Object.assign(Readable.from([Buffer.from(body)]), { headers }) as unknown as IncomingMessage;

test("the body is capped by its declared and its actual size", async () => {
  assert.deepEqual(await readJsonBody(request('{"a":1}')), { a: 1 });
  assert.equal(await readJsonBody(request("")), undefined);
  await assert.rejects(readJsonBody(request("x".repeat(20), { "content-length": "20" }), 10), BodyTooLarge);
  await assert.rejects(readJsonBody(request("x".repeat(20)), 10), BodyTooLarge);
});
