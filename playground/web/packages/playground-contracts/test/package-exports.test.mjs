import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, extname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test("package exports resolve to existing files", async () => {
  const packageJson = JSON.parse(await readFile(resolve(packageRoot, "package.json"), "utf8"));
  const exportsMap = packageJson.exports ?? {};
  assert.ok(Object.keys(exportsMap).length > 0, "package exports should not be empty");

  for (const [exportKey, exportPath] of Object.entries(exportsMap)) {
    assert.equal(typeof exportPath, "string", `${exportKey} should map to a string path`);
    const absolutePath = resolve(packageRoot, exportPath);
    const fileContents = await readFile(absolutePath, "utf8");
    assert.ok(fileContents.length > 0, `${exportKey} target should not be empty`);
  }
});

test("package exports stay scoped to web helper source files", async () => {
  const packageJson = JSON.parse(await readFile(resolve(packageRoot, "package.json"), "utf8"));
  const exportsMap = packageJson.exports ?? {};
  const exportedFiles = Object.values(exportsMap)
    .filter((value) => typeof value === "string")
    .map((value) => relative(packageRoot, resolve(packageRoot, value)))
    .sort();

  assert.ok(exportedFiles.length > 0, "expected web helper exports");
  assert.ok(
    exportedFiles.every((value) => value.startsWith("src/") && extname(value) === ".ts"),
    "web package should not export shared schema/examples JSON assets",
  );
});
