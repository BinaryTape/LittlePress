import assert from "node:assert/strict";
import test from "node:test";

import { version } from "react";

// `test:react19` loads scripts/use-react-19.mjs, which sets LITTLEPRESS_TEST_REACT_MAJOR; the
// test runner starts each file in its own process, so this fails if that process missed the hook.
test("the suite runs against the React major its script asked for", () => {
  assert.equal(version.split(".")[0], process.env.LITTLEPRESS_TEST_REACT_MAJOR ?? "18");
});
