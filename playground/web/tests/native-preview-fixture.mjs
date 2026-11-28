export const artifact = {
  contract_version: "1.0",
  artifact_id: "artifact_preview",
  request_id: "request_preview",
  run_id: "run_preview",
  surface_id: "surface_preview",
  revision: 0,
  protocol: {
    version: "v1.0",
    schema: "agent_to_renderer",
    schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
    media_type: "application/a2ui+json",
  },
  catalog: { id: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", version: "1.0.0" },
  messages: [{
    version: "v1.0",
    createSurface: {
      surfaceId: "surface_preview",
      catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
      components: [{ id: "root", component: "LPText_Default", text: "Preview" }],
    },
  }],
  source: { id: "littlepress.generation-core", version: "test" },
  authoring: { id: "littlepress.widget-lpml", version: "0.1" },
};

export const surface = artifact;
