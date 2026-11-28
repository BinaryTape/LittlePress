// The dev server's answer to a request address (site/address.ts), matching Caddy on the hosted site.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerFor } from "../site/address.ts";

const pages = ["/en", "/zh-Hans"];

test("/ forwards to /en and keeps the whole query, second question mark included", () => {
  assert.deepEqual(answerFor("/", pages), { redirect: "/en" });
  assert.deepEqual(answerFor("/?source=review", pages), { redirect: "/en?source=review" });
  assert.deepEqual(answerFor("/?next=https://example.test/path?x=1&y=2", pages), { redirect: "/en?next=https://example.test/path?x=1&y=2" });
});

test("a page is drawn with or without a trailing slash; anything else is not a page", () => {
  assert.deepEqual(answerFor("/zh-Hans/", pages), { page: "/zh-Hans" });
  assert.equal(answerFor("/en/demo", pages), null);
  assert.deepEqual(answerFor("/en?lang=x", pages), { page: "/en" });
  assert.equal(answerFor("/does-not-exist", pages), null);
  assert.equal(answerFor("/brand/favicon.svg", pages), null);
});
