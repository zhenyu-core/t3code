import type * as EffectAcpSchema from "effect-acp/compat";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OmpSettings } from "../settings.ts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  collectSessionConfigOptionValues,
  type AcpToolCallState,
} from "@t3tools/provider-acp/server/runtimeModel";
import {
  acpPermissionDisposition,
  type AcpPermissionDisposition,
} from "@t3tools/provider-acp/server/clientPolicy";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import {
  OMP_DEFAULT_MODEL_SLUG,
  OMP_DRIVER_KIND,
  OMP_MODEL_CONFIG_ID,
  OMP_THINKING_CONFIG_ID,
} from "./constants.ts";

export { OMP_DRIVER_KIND };

export const OMP_ACP_CANCEL_BEHAVIOR = "wait-for-prompt" as const;
export const OMP_SESSION_META = { omp: { profileMcpServers: true } };

const selectOption = (
  options: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
  id: string,
): Extract<EffectAcpSchema.SessionConfigOption, { type: "select" }> | undefined => {
  const option = options.find((entry) => entry.id === id);
  return option?.type === "select" ? option : undefined;
};

/** OMP's permission model is T3's: the shared ACP policy answers every request. */
export function ompPermissionDisposition(
  policy: ProviderAdapter.ProviderAdapterRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  return acpPermissionDisposition(policy, request);
}


/** The `model` config option's current value, or undefined before OMP advertises it. */
export function ompCurrentModel(
  options: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
): string | undefined {
  return selectOption(options, OMP_MODEL_CONFIG_ID)?.currentValue;
}

/**
 * Writes the thread's model through OMP's `model` config option. "Default"
 * leaves OMP's current model alone; an unlisted id is refused by OMP, so the
 * write is validated against the live catalog first.
 */
export const applyOmpModelSelection = Effect.fn("applyOmpModelSelection")(function* (
  runtime: Pick<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    "getConfigOptions" | "setConfigOption"
  >,
  modelSelection: ModelSelection,
): Effect.fn.Return<string | undefined, EffectAcpErrors.AcpError> {
  const requested = modelSelection.model.trim();
  if (requested.length === 0 || requested === OMP_DEFAULT_MODEL_SLUG) {
    return ompCurrentModel(yield* runtime.getConfigOptions);
  }
  const modelOption = selectOption(yield* runtime.getConfigOptions, OMP_MODEL_CONFIG_ID);
  if (modelOption === undefined) return undefined;
  if (modelOption.currentValue === requested) return requested;
  const advertised = collectSessionConfigOptionValues(modelOption);
  if (!advertised.includes(requested)) {
    return yield* new EffectAcpErrors.AcpRequestError({
      code: -32602,
      errorMessage: `OMP does not list model "${requested}".`,
      data: { configId: OMP_MODEL_CONFIG_ID, allowedValues: advertised, receivedValue: requested },
    });
  }
  yield* runtime.setConfigOption(OMP_MODEL_CONFIG_ID, requested);
  return requested;
});

/** Writes the thread's thinking level through OMP's `thinking` config option, when advertised. */
export const applyOmpThinking = Effect.fn("applyOmpThinking")(function* (
  runtime: Pick<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    "getConfigOptions" | "setConfigOption"
  >,
  modelSelection: ModelSelection,
): Effect.fn.Return<void, EffectAcpErrors.AcpError> {
  const requested = getModelSelectionStringOptionValue(modelSelection, OMP_THINKING_CONFIG_ID);
  if (requested === undefined) return;
  const option = selectOption(yield* runtime.getConfigOptions, OMP_THINKING_CONFIG_ID);
  if (option === undefined || option.currentValue === requested) return;
  const values = collectSessionConfigOptionValues(option);
  if (!values.includes(requested)) return;
  yield* runtime.setConfigOption(OMP_THINKING_CONFIG_ID, requested);
});

interface OmpAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  "authMethodId" | "spawn" | "cancelBehavior"
> {
  readonly ompSettings: Pick<OmpSettings, "binaryPath">;
  readonly environment?: NodeJS.ProcessEnv;
}

export const makeOmpAcpRuntime = Effect.fn("makeOmpAcpRuntime")(function* (
  input: OmpAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> {
  // AcpSessionRuntime.layer needs a Scope; Effect.fn supplies it via the generator.
  const { ompSettings, environment, ...runtimeOptions } = input;
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...runtimeOptions,
      spawn: {
        command: ompSettings.binaryPath || "omp",
        args: ["--mode", "acp"],
        cwd: input.cwd,
        env: { ...environment },
      },
      cancelBehavior: OMP_ACP_CANCEL_BEHAVIOR,
    }),
  );
  return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(Effect.provide(context));
});
/**
 * OMP's `task` tool runs a subagent inside the same session, so the call is
 * the subagent's lifecycle: pending/in-progress is running, completed is done.
 * Its `rawInput.context` carries the task prompt.
 */
export function ompSubagentContext(tool: AcpToolCallState): string | undefined {
  const raw = tool.data.rawInput;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const context = (raw as Record<string, unknown>).context;
  return typeof context === "string" && context.trim().length > 0 ? context : undefined;
}

export function isOmpTaskTool(tool: AcpToolCallState): boolean {
  return tool.data.name === "task";
}

