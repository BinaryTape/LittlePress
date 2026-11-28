import type { Context } from "@deepseek-ai/cordis";
import { z } from "zod";
import type { AnswerHostController } from "./answer-host.js";
import { PLUGIN_RECORD_TYPE, type AnswerStreamFrame } from "./answer-remote-spec.js";

const Step = z.object({
  sessionId: z.string().min(1),
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
});
const Action = Step.extend({
  surfaceId: z.string().min(1),
  actionName: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

type SdkContext = {
  emit(event: "sdk-extensions/notify", method: "answer.presentation", frame: AnswerStreamFrame & { recordType: string }): void;
  on(event: "sdk-extensions/resolve", resolve: (method: string) => ((params: unknown) => unknown) | undefined): void;
};

/** DSH Android adds SDK extension events to the embedded engine's stdio transport. */
export function androidAnswerTransport(ctx: Context) {
  if (!process.env.DSH_ANDROID_ENV_CJS) return undefined;
  const sdk = ctx as unknown as SdkContext;
  return {
    locale() {
      return process.env.DSH_ANDROID_LOCALE?.trim() || "en";
    },
    notify(frame: AnswerStreamFrame) {
      sdk.emit("sdk-extensions/notify", "answer.presentation", { ...frame, recordType: PLUGIN_RECORD_TYPE });
    },
    register(controller: Pick<AnswerHostController, "resync" | "dispatchAction">) {
      sdk.on("sdk-extensions/resolve", (method) => {
        if (method === "littlepress/answer/resync") {
          return (params) => {
            const { sessionId, turn, step } = Step.parse(params);
            return controller.resync(sessionId, turn, step);
          };
        }
        if (method === "littlepress/answer/dispatch") {
          return (params) => controller.dispatchAction(Action.parse(params));
        }
        return undefined;
      });
    },
  };
}
