import type { z as ZodNS } from "zod";
import { createTypertRemoteInfo } from "@deepseek-ai/dsh-typert-protocol";
import type { ActionOutcome, SurfaceArtifact, SurfaceUpdate } from "@littlepress/contracts";

export const PLUGIN_PKG = "@littlepress/dsh" as const;
export const REMOTE_NS = "littlepressAnswer" as const;
export const PLUGIN_RECORD_TYPE = "plugin:littlepress/answer" as const;
export const AEGIS_UI_RUNTIME_ID = "aegis-quickjs-ui" as const;
export const SUPPORTED_AEGIS_UI_VERSIONS = ["2.0.0", "2.1.0", "2.2.0", "2.3.0"] as const;
export type SupportedAegisUiVersion = (typeof SUPPORTED_AEGIS_UI_VERSIONS)[number];

export type AnswerRenderStatus = "streaming" | "done" | "interrupted";

export interface PersistedAnswerRecord {
  version: 1;
  turn: number;
  step: number;
  surfaceId: string;
  status: "done" | "interrupted";
  artifact: SurfaceArtifact;
  /** Compiled Aegis scripts keyed by asset_key (base64). */
  scripts?: Record<string, string>;
}

export type AnswerStreamFrame =
  | {
    kind: "snapshot";
    sessionId: string;
    turn: number;
    step: number;
    surfaceId: string;
    revision: number;
    status: AnswerRenderStatus;
    artifact: SurfaceArtifact;
    scripts?: Record<string, string>;
  }
  | {
    kind: "update";
    sessionId: string;
    turn: number;
    step: number;
    surfaceId: string;
    revision: number;
    status: AnswerRenderStatus;
    update: SurfaceUpdate;
  }
  | {
    kind: "complete";
    sessionId: string;
    turn: number;
    step: number;
    surfaceId: string;
    revision: number;
    status: "done" | "interrupted";
    artifact: SurfaceArtifact;
    scripts?: Record<string, string>;
  }
  | {
    kind: "fallback";
    sessionId: string;
    turn: number;
    step: number;
    surfaceId: string;
    reason: string;
  };

export interface HostActionDispatchRequest {
  actionName: string;
  payload: Record<string, unknown>;
  sessionId?: string;
  turn?: number;
  step?: number;
  surfaceId?: string;
}

export interface RuntimeAssetResponse {
  runtimeVersion: SupportedAegisUiVersion;
  assetKey: string;
  base64: string;
}

export interface AnswerRemoteMethods {
  streamAnswer(sessionId: string, signal?: AbortSignal): AsyncIterable<AnswerStreamFrame>;
  resyncAnswer(sessionId: string, turn: number, step: number): Promise<{ ok: boolean }>;
  dispatchAction(request: HostActionDispatchRequest): Promise<ActionOutcome>;
  readRuntimeAsset(runtimeVersion: string, assetKey: string): Promise<RuntimeAssetResponse>;
}

export function createAnswerRemoteInfo(z: typeof ZodNS) {
  const anyJson = () => z.any();
  const strCodec = (symbol: string) => ({
    mode: "strict" as const,
    typeSymbol: symbol,
    create: () => z.string(),
    jsonSchema: { type: "string" },
  });
  const numCodec = (symbol: string) => ({
    mode: "strict" as const,
    typeSymbol: symbol,
    create: () => z.number(),
    jsonSchema: { type: "number" },
  });
  const anyObjCodec = (symbol: string) => ({
    mode: "strict" as const,
    typeSymbol: symbol,
    create: () => z.record(z.string(), z.unknown()),
    jsonSchema: { type: "object", additionalProperties: true },
  });
  const anyResult = (symbol: string, description: string) => ({
    mode: "strict" as const,
    typeSymbol: symbol,
    create: anyJson,
    description,
    jsonSchema: {},
  });

  return createTypertRemoteInfo(
    {
      package: PLUGIN_PKG,
      methods: {
        "littlepressAnswer/streamAnswer": {
          service: REMOTE_NS,
          description: "Stream live LittlePress LP-MDX snapshots and SurfaceUpdates for one DSH session.",
          mode: "stream" as const,
          invocation: { kind: "direct" as const },
          parameters: [
            {
              name: "sessionId",
              description: "DSH session id.",
              source: "json" as const,
              codec: strCodec(`${PLUGIN_PKG}#sessionId`),
              strictCodec: strCodec(`${PLUGIN_PKG}#sessionId`),
            },
          ],
          cancellation: { parameter: "signal" },
          result: anyResult(`${PLUGIN_PKG}#AnswerStreamFrame`, "Live Answer stream frame."),
          sourceLocation: { file: "answer-host.ts", line: 1, column: 1 },
        },
        "littlepressAnswer/resyncAnswer": {
          service: REMOTE_NS,
          description: "Request a fresh snapshot for a live LittlePress answer step.",
          invocation: { kind: "direct" as const },
          parameters: [
            {
              name: "sessionId",
              description: "DSH session id.",
              source: "json" as const,
              codec: strCodec(`${PLUGIN_PKG}#sessionId`),
              strictCodec: strCodec(`${PLUGIN_PKG}#sessionId`),
            },
            {
              name: "turn",
              description: "Turn number.",
              source: "json" as const,
              codec: numCodec(`${PLUGIN_PKG}#turn`),
              strictCodec: numCodec(`${PLUGIN_PKG}#turn`),
            },
            {
              name: "step",
              description: "Step number.",
              source: "json" as const,
              codec: numCodec(`${PLUGIN_PKG}#step`),
              strictCodec: numCodec(`${PLUGIN_PKG}#step`),
            },
          ],
          result: anyResult(`${PLUGIN_PKG}#ResyncResult`, "Whether a snapshot was emitted."),
          sourceLocation: { file: "answer-host.ts", line: 2, column: 1 },
        },
        "littlepressAnswer/dispatchAction": {
          service: REMOTE_NS,
          description: "Validate and execute a declared LittlePress Host action without invoking a model.",
          invocation: { kind: "direct" as const },
          parameters: [
            {
              name: "request",
              description: "Action invocation request.",
              source: "json" as const,
              codec: anyObjCodec(`${PLUGIN_PKG}#ActionRequest`),
              strictCodec: anyObjCodec(`${PLUGIN_PKG}#ActionRequest`),
            },
          ],
          result: anyResult(`${PLUGIN_PKG}#ActionOutcome`, "Host ActionOutcome receipt."),
          sourceLocation: { file: "answer-host.ts", line: 3, column: 1 },
        },
        "littlepressAnswer/readRuntimeAsset": {
          service: REMOTE_NS,
          description: "Read one bundled aegis-quickjs-ui runtime asset (2.0.0, 2.1.0, 2.2.0 or 2.3.0) encoded as base64.",
          invocation: { kind: "direct" as const },
          parameters: [
            {
              name: "runtimeVersion",
              description: "Bundled aegis-quickjs-ui runtime version.",
              source: "json" as const,
              codec: strCodec(`${PLUGIN_PKG}#runtimeVersion`),
              strictCodec: strCodec(`${PLUGIN_PKG}#runtimeVersion`),
            },
            {
              name: "assetKey",
              description: "Runtime asset filename.",
              source: "json" as const,
              codec: strCodec(`${PLUGIN_PKG}#assetKey`),
              strictCodec: strCodec(`${PLUGIN_PKG}#assetKey`),
            },
          ],
          result: anyResult(`${PLUGIN_PKG}#RuntimeAssetResponse`, "Base64 asset payload."),
          sourceLocation: { file: "answer-host.ts", line: 4, column: 1 },
        },
      },
    },
    z,
  );
}
