import { rendererCatalogId, rendererCatalogVersion } from "@littlepress/renderer-web";
import type { A2uiComponent } from "@littlepress/renderer-web";
import { CONTRACT_VERSION, type GenerateRequest, type GenerationEvent, type SurfaceArtifact } from "@littlepress/ui-foundation-contracts";

/** Canonical API fixtures, with no authoring or compiler dependency. */
export function artifactFor(
  requestId = "request.call_widget_001",
  components: A2uiComponent[] = [{ id: "root", component: "lp.text", text: { path: "/data/title" } }],
  data: unknown = { title: "Overview" },
): SurfaceArtifact {
  return {
    contract_version: CONTRACT_VERSION,
    artifact_id: "artifact.widget",
    request_id: requestId,
    run_id: "run.widget",
    surface_id: "surface.widget",
    revision: 0,
    protocol: {
      version: "v1.0",
      schema: "agent_to_renderer",
      schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
      media_type: "application/a2ui+json",
    },
    catalog: { id: rendererCatalogId, version: rendererCatalogVersion },
    messages: [{
      version: "v1.0",
      createSurface: {
        surfaceId: "surface.widget",
        catalogId: rendererCatalogId,
        sendDataModel: true,
        components,
        dataModel: { data },
      },
    }],
    source: { id: "widget-api", version: "1" },
  };
}

/** Small text + semantic image fixture for lifecycle and historical Client tests. */
export function imageArtifactFor(
  imageUrl = "https://images.example.com/picture.png",
  requestId = "request.call_widget_001",
): SurfaceArtifact {
  return artifactFor(requestId, [
    { id: "root", component: "lp.stack", children: ["title", "image"] },
    { id: "title", component: "lp.text", text: { path: "/data/title" } },
    { id: "image", component: "EditorialImage_FeatureImage", media: { path: "/data/image" } },
  ], { title: "Overview", image: { url: imageUrl, alt: "Overview image" } });
}

export function eventFor(request: GenerateRequest, event: GenerationEvent["event"], sequence = 0): GenerationEvent {
  return {
    contract_version: CONTRACT_VERSION,
    request_id: request.request_id,
    run_id: "run.widget",
    sequence,
    stage: event === "completed" ? "complete" : "generate",
    event,
    ...(event === "surface" || event === "completed" ? { artifact: artifactFor(request.request_id) } : {}),
    ...(event === "failed" ? { error: { code: "provider", message: "private API payload", retryable: false } as const } : {}),
  };
}
