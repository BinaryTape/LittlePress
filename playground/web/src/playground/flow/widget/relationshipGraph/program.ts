import { relationshipGraphRuntime, type RelationshipGraphProgram } from "@littlepress/renderer-web/internal/relationship-graph";

/** Local hand-authored acceptance asset, not a service generation or authenticated Cloud delivery. */
export function exampleGraphProgram(locale: "en" | "zh" = "en"): RelationshipGraphProgram {
  const fallbackText = locale === "zh" ? "关系图程序暂不可用。" : "The relationship graph program is unavailable.";
  return {
    artifact: {
      schema_version: "1.0", artifact_id: "relationship-graph-example", artifact_revision: 1,
      runtime: relationshipGraphRuntime, bridge_version: 1,
      source: { asset_key: "relationship-graph.js", media_type: "text/javascript", size_bytes: 615, sha256: "e995cf0adb6bfd214ca6459b0af5c1062642d356b3d6fe0f64e85e09f5376006" },
      dependencies: [], inputs: { graph: { type: "json", nullable: false }, selectedDeviceId: { type: "string", nullable: true } },
      outputs: { selectedDeviceId: { type: "string", nullable: false } }, required_actions: [], client_effects: [], fallback: { text: fallbackText },
    },
    policy: { enabled: true, runtimes: [relationshipGraphRuntime], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText },
    async readSource(assetKey, { signal, maxBytes }) {
      if (assetKey !== "relationship-graph.js") throw new Error("Unknown example asset");
      const response = await fetch("/programs/relationship-graph.js", { signal, credentials: "omit" });
      if (!response.ok || !response.body) throw new Error("Example asset unavailable");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > maxBytes) { await reader.cancel(); throw new Error("Example asset exceeds byte limit"); }
          chunks.push(next.value);
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      return bytes;
    },
  };
}
