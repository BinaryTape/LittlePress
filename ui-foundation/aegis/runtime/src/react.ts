import { createElement, useEffect, useRef, useState } from "react";
import { mountAegis } from "./web/mount.js";
import type { MountAegisOptions, AegisPolicy } from "./web/types.js";

/** The props supplied by the Web renderer's inline program hook. */
export interface AnswerAegisBlockProps {
  componentId: string;
  artifact: unknown;
  fallbackText: string;
  maxHeight?: number;
}

export interface AnswerAegisHostOptions extends Pick<
  MountAegisOptions,
  "readSource" | "readRuntimeAsset" | "environment" | "readImage" | "allowedImageKeys" | "saveImage" | "sceneScripts"
> {
  /** Installed runtime identities, including their manifest hashes. */
  runtimes: AegisPolicy["runtimes"];
  /** The Host has accepted the final Answer and indexed its program sources. */
  ready: boolean;
}

/** Mount a read-only-to-the-Host Answer program through Surface's existing renderer hook. */
export function createAnswerAegisRenderer(options: AnswerAegisHostOptions) {
  return (block: AnswerAegisBlockProps) => createElement(AnswerAegisProgram, {
    key: block.componentId, block, options,
  });
}

function AnswerAegisProgram({ block, options }: { block: AnswerAegisBlockProps; options: AnswerAegisHostOptions }) {
  const mount = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const { artifact, fallbackText, maxHeight } = block;

  useEffect(() => {
    if (!options.ready || !mount.current) return;
    setFailed(false);
    try {
      const handle = mountAegis(mount.current, {
        artifact,
        policy: {
          enabled: true,
          runtimes: options.runtimes,
          surfaceActions: [],
          registeredActions: [],
          clientEffects: [],
          fallbackText,
        },
        readSource: options.readSource,
        readRuntimeAsset: options.readRuntimeAsset,
        readImage: options.readImage,
        allowedImageKeys: options.allowedImageKeys,
        saveImage: options.saveImage,
        sceneScripts: options.sceneScripts,
        environment: options.environment,
        stateBinding: {
          getSnapshot: () => ({ revision: 0, inputs: {} }),
          subscribe: () => () => {},
          commitOutput: () => { throw new Error("output_not_declared"); },
        },
        actions: {},
        maxHeight,
        onStatus(status) {
          if (status.status === "failed" || status.status === "fallback") setFailed(true);
        },
      });
      return () => handle.dispose();
    } catch {
      setFailed(true);
    }
  }, [artifact, fallbackText, maxHeight, options]);

  return createElement("div", {
    "data-aegis-block": block.componentId,
    style: maxHeight ? { maxHeight, overflow: "auto" } : undefined,
  },
  (!options.ready || failed) && createElement("p", {
    className: "lp-body a2ui-fallback-text",
    "data-aegis-state": "fallback",
  }, fallbackText),
  options.ready && createElement("div", { ref: mount, hidden: failed }));
}
