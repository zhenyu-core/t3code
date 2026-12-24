import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type { OmpSettings } from "../settings.ts";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import {
  applyOmpModelSelection,
  applyOmpThinking,
  isOmpTaskTool,
  makeOmpAcpRuntime,
  ompCurrentModel,
  ompPermissionDisposition,
  ompSubagentContext,
  OMP_SESSION_META,
} from "./acpSupport.ts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import {
  makeAcpAdapter,
  type AcpAdapterFlavor,
  type AcpAdapterRuntimeInput,
  type AcpAdapterSubagentUpdate,
} from "@t3tools/provider-acp/server/adapter";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";

import { OMP_DRIVER_KIND, OmpProviderCapabilities } from "./constants.ts";
export { OMP_DRIVER_KIND } from "./constants.ts";

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

/** OMP advertises steering in its `initialize` `_meta`; a marked second prompt joins the running turn. */
const ompSteersWithPrompt = (initializeResult: EffectAcpSchema.InitializeResponse) =>
  Option.isSome(
    Schema.decodeUnknownOption(
      Schema.Struct({ steering: Schema.Struct({ supported: Schema.Literal(true) }) }),
    )(initializeResult.agentCapabilities?._meta),
  );

/** OMP's `task` call runs a subagent in-session, so the call itself is the lifecycle. */
export function extractOmpSubagentUpdate(
  tool: AcpToolCallState,
): AcpAdapterSubagentUpdate | undefined {
  if (!isOmpTaskTool(tool)) return undefined;
  const prompt = ompSubagentContext(tool) ?? (tool.title ?? "OMP sub-agent");
  const status =
    tool.status === "failed" ? "failed" : tool.status === "completed" ? "completed" : "running";
  return {
    nativeTaskId: tool.toolCallId,
    childSessionId: null,
    prompt,
    title: null,
    model: null,
    status,
    result: null,
  };
}

export interface OmpAdapterOptions {
  readonly instanceId: Parameters<typeof makeAcpAdapter>[0]["instanceId"];
  readonly settings: OmpSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: SelfInvocation;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapter>[0]["nativeLogging"];
  readonly testHooks?: Parameters<typeof makeAcpAdapter>[0]["testHooks"];
  /** Replaces the `omp --mode acp` launch (replay tests). OMP's session setup still applies. */
  readonly makeRuntime?: (
    input: AcpAdapterRuntimeInput,
  ) => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
  >;
  readonly assertComplete?: Effect.Effect<void, EffectAcpErrors.AcpError>;
}

function makeOmpAcpAdapterFlavor(options: OmpAdapterOptions): AcpAdapterFlavor {
  const makeRuntime =
    options.makeRuntime ??
    (({ runtimePolicy: _runtimePolicy, processEnvironment, ...input }: AcpAdapterRuntimeInput) =>
      makeOmpAcpRuntime({
        ...input,
        ompSettings: options.settings,
        environment: { ...options.environment, ...processEnvironment },
      }));
  return {
    driver: OMP_DRIVER_KIND,
    runtimeHarness: "omp",
    capabilities: OmpProviderCapabilities,
    deferMcpTools: "proxy",
    makeRuntime: (input) =>
      makeRuntime({ ...input, sessionMeta: () => OMP_SESSION_META }),
    applyModelSelection: ({ runtime, modelSelection }) =>
      applyOmpModelSelection(runtime, modelSelection).pipe(
        Effect.flatMap(() => applyOmpThinking(runtime, modelSelection)),
        Effect.flatMap(() => runtime.getConfigOptions),
        Effect.map((options) => ompCurrentModel(options)),
      ),
    ownedModelOptionIds: ["model", "thinking"],
    permissionDisposition: ompPermissionDisposition,
    promptFailure: (cause) =>
      isAcpRequestError(cause) && cause.code === -32602
        ? makeProviderFailure({
            class: "provider_error",
            message: cause.errorMessage,
            code: String(cause.code),
          })
        : undefined,
    extractSubagentUpdate: extractOmpSubagentUpdate,
    steersWithPrompt: ompSteersWithPrompt,
    steerPromptMeta: { omp: { steer: true } },
    // OMP ends a prompt only once its subagents are quiet, so a child still
    // shown running at turn completion sends no report.
    subagentsIdleOnTurnCompletion: true,
    ...(options.assertComplete === undefined ? {} : { assertComplete: options.assertComplete }),
  };
}

export const makeOmpAdapter = Effect.fn("makeOmpAdapter")(function* (options: OmpAdapterOptions) {
  return yield* makeAcpAdapter({
    instanceId: options.instanceId,
    flavor: makeOmpAcpAdapterFlavor(options),
    selfInvocation: options.selfInvocation,
    environment: options.environment,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    ...(options.testHooks === undefined ? {} : { testHooks: options.testHooks }),
  });
});

export type OmpAdapterDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const makeOmpAdapterDriver = (): ProviderAdapterDriver<OmpSettings, OmpAdapterDriverEnv> => ({
  create: Effect.fn("OmpAdapterDriver.create")(
    function* (input: ProviderAdapterDriverCreateInput<OmpSettings>) {
      const hostEnvironment = yield* HostProcess.Environment;
      const selfInvocation = yield* resolveSelfInvocation();
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      return yield* makeOmpAdapter({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
        selfInvocation,
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: OMP_DRIVER_KIND,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: OMP_DRIVER_KIND,
              instanceId: input.instanceId,
              detail: "Failed to create the OMP ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
});
