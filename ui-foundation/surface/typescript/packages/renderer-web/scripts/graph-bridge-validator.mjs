import { readFile, writeFile, mkdir } from "node:fs/promises";
import { Ajv2020 } from "ajv/dist/2020.js";
import standaloneCode from "ajv/dist/standalone/index.js";
const schema = JSON.parse(await readFile(new URL("../../../../contracts/schema/program-graph-bridge.json", import.meta.url), "utf8"));
const ajv = new Ajv2020({ strict: true, code: { source: true }, ownProperties: true });
const outputs = {
  "bridgeValidator.cjs": "/* Generated from program-graph-bridge.json. Do not edit. */\n" + standaloneCode(ajv, ajv.compile(schema)) + "\n",
  "bridgeValidator.d.cts": '/* Generated. Do not edit. */\nimport type { GraphBridgeMessage } from "./bridge.generated.js";\ndeclare function validate(value: unknown): value is GraphBridgeMessage;\nexport = validate;\n',
};
for (const [name, content] of Object.entries(outputs)) {
  const path = new URL(`../src/graph/program/${name}`, import.meta.url);
  await mkdir(new URL("../src/graph/program/", import.meta.url), { recursive: true });
  if (process.argv.includes("--check")) {
    if (await readFile(path, "utf8").catch(() => "") !== content) throw new Error(`Stale graph bridge validator: ${name}`);
  } else await writeFile(path, content);
  if (process.argv.includes("--copy")) {
    await mkdir(new URL("../dist/graph/program/", import.meta.url), { recursive: true });
    await writeFile(new URL(`../dist/graph/program/${name}`, import.meta.url), content);
  }
}
