"use client";

import { useMemo } from "react";
import type { A2uiSurfaceState } from "@littlepress/web";
import { A2uiSurface, type A2uiActionHandler } from "@littlepress/web/react";

export interface DispatchedAgentAction {
  id: string;
  name: string;
  context: Record<string, unknown>;
  source: string;
}

interface LiveSurfaceProps {
  state: A2uiSurfaceState;
  sourceLabel: string;
  onAgentAction: (action: DispatchedAgentAction) => void;
}

export function LiveSurface({ state, sourceLabel, onAgentAction }: LiveSurfaceProps) {
  const handler = useMemo<A2uiActionHandler>(
    () => ({
      canHandle: () => true,
      execute: ({ id, action }) => {
        onAgentAction({
          id,
          name: action.name,
          context: (action.payload ?? {}) as Record<string, unknown>,
          source: sourceLabel,
        });
        return {
          status: "succeeded",
          message: `Dispatched ${action.name}`,
        };
      },
    }),
    [onAgentAction, sourceLabel],
  );

  return (
    <div className="lp-surface-host">
      <A2uiSurface
        state={state}
        pack="neutral"
        mode="light"
        frame="none"
        layout="flow"
        actionHandler={handler}
      />
    </div>
  );
}
