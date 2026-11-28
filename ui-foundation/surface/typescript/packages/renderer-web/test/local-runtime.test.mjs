import test from "node:test";
import assert from "node:assert/strict";

import {
  A2UI_SCHEMA_COMMIT,
  applyMessages,
  createEmptyA2uiState,
  foundationCatalogId,
  readA2uiSurfaceState,
  readA2uiSurfaceStateFromMessages,
  readLocalA2uiArtifact,
  readPointer,
} from "../src/index.ts";

const messages = [{
  version: "v1.0",
  createSurface: {
    surfaceId: "surface_local_001",
    catalogId: "https://littlepress.ai/catalogs/base",
    components: [
      { id: "root", component: "lp.stack", children: ["title"] },
      { id: "title", component: "lp.text", text: { path: "/data/title" } },
    ],
    dataModel: { data: { title: "Local artifact" } },
  },
}];

const protocol = {
  version: "v1.0",
  schema: "agent_to_renderer",
  schema_commit: A2UI_SCHEMA_COMMIT,
  media_type: "application/a2ui+json",
};

test("raw local messages fold without a Cloud release manifest", () => {
  const state = readA2uiSurfaceStateFromMessages(messages);
  assert.equal(state.surfaceId, "surface_local_001");
  assert.equal(state.releaseManifest, null);
  assert.deepEqual(state.issues, []);
  assert.equal(readPointer(state.dataModel, "/data/title"), "Local artifact");
});

test("messages without a catalog use the public Foundation catalog", () => {
  const state = readA2uiSurfaceStateFromMessages([{
    version: "v1.0",
    createSurface: {
      surfaceId: "surface_default_catalog",
      components: [{ id: "root", component: "lp.text", text: "Default catalog" }],
    },
  }]);
  assert.equal(state.catalogId, foundationCatalogId);
});

test("a public SurfaceArtifact folds without a Cloud release manifest", () => {
  const state = readA2uiSurfaceState({
    contract_version: "1.0",
    artifact_id: "artifact_local_001",
    request_id: "request_local_001",
    run_id: "run_local_001",
    surface_id: "surface_local_001",
    revision: 0,
    protocol,
    catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
    messages,
    source: { id: "test", version: "0.1" },
  });
  assert.equal(state.surfaceId, "surface_local_001");
  assert.equal(state.releaseManifest, null);
});

test("SurfaceArtifact parsing keeps the exact protocol pin and identity mandatory", () => {
  const artifact = {
    contract_version: "1.0",
    artifact_id: "artifact_local_001",
    request_id: "request_local_001",
    run_id: "run_local_001",
    surface_id: "surface_local_001",
    revision: 0,
    protocol,
    catalog: { id: "https://littlepress.ai/catalogs/base", version: "1.0.0" },
    messages,
    source: { id: "test", version: "1.0.0" },
  };
  assert.equal(readLocalA2uiArtifact(artifact).catalogId, "https://littlepress.ai/catalogs/base");
  assert.equal(readLocalA2uiArtifact({ ...artifact, protocol: { ...protocol, schema_commit: "stale" } }), null);
  assert.equal(readLocalA2uiArtifact({ ...artifact, surface_id: "wrong" }), null);
  assert.equal(readA2uiSurfaceState({ a2ui: { protocol, messages, release_manifest: { publication: { state: "released" } } } }), null);
});

test("state updates remain immutable and unknown components are reported", () => {
  const created = applyMessages(createEmptyA2uiState(), messages);
  const updated = applyMessages(created, [{
    version: "v1.0",
    updateDataModel: { surfaceId: "surface_local_001", path: "/data/title", value: "Updated" },
  }]);
  assert.equal(readPointer(created.dataModel, "/data/title"), "Local artifact");
  assert.equal(readPointer(updated.dataModel, "/data/title"), "Updated");

  const unknown = applyMessages(createEmptyA2uiState(), [{
    version: "v1.0",
    createSurface: {
      surfaceId: "surface_unknown",
      components: [{ id: "root", component: "private.component" }],
    },
  }]);
  assert.equal(unknown.issues[0].kind, "unsupported_component");
});
