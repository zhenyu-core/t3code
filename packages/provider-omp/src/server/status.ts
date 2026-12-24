import type { ModelCapabilities } from "@t3tools/contracts/model";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import type { OmpSettings } from "../settings.ts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { OMP_DRIVER_KIND, OMP_DEFAULT_MODEL_SLUG, OMP_THINKING_CONFIG_ID } from "./constants.ts";
import {
  AUTH_PROBE_TIMEOUT_MS,
  buildServerProvider,
  type CommandResult,
  isCommandMissingCause,
  nonEmptyTrimmed,
  parseCliVersionResult,
  type ProviderProbeResult,
  providerModelsFromSettings,
  type ServerProviderDraft,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";

const VERSION_PROBE_TIMEOUT_MS = 10_000;

const OMP_PRESENTATION = {
  displayName: "OMP",
  showInteractionModeToggle: false,
  supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
} as const;

const EMPTY_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });

interface OmpListedModel {
  readonly id: string;
  readonly name: string;
  readonly thinkingLevels: ReadonlyArray<string>;
}

const OmpModels = Schema.fromJsonString(
  Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        provider: Schema.String,
        kind: Schema.optional(Schema.String),
        id: Schema.String,
        selector: Schema.optional(Schema.String),
        name: Schema.optional(Schema.String),
        thinking: Schema.optional(Schema.Array(Schema.String)),
      }),
    ),
  }),
);
const decodeOmpModels = Schema.decodeUnknownOption(OmpModels);

function ompModelCapabilities(model: OmpListedModel): ModelCapabilities {
  if (model.thinkingLevels.length === 0) return EMPTY_CAPABILITIES;
  return createModelCapabilities({
    optionDescriptors: [
      {
        id: OMP_THINKING_CONFIG_ID,
        label: "Thinking",
        type: "select",
        options: model.thinkingLevels.map((level) => ({
          id: level,
          label:
            level === "auto"
              ? "Auto"
              : (level.charAt(0).toUpperCase() + level.slice(1)),
        })),
      },
    ],
  });
}

function parseOmpListedModels(decoded: typeof OmpModels.Type): ReadonlyArray<OmpListedModel> {
  const seen = new Set<string>();
  return decoded.models.flatMap((entry) => {
    const selector = nonEmptyTrimmed(entry.selector ?? undefined) ?? entry.id;
    const slug = `${entry.provider}/${selector}`;
    if (seen.has(slug)) return [];
    seen.add(slug);
    return [
      {
        id: slug,
        name: nonEmptyTrimmed(entry.name ?? undefined) ?? slug,
        thinkingLevels: (entry.thinking ?? []).filter(
          (level) => level !== "auto" && level.length > 0,
        ),
      },
    ];
  });
}

function ompModels(
  settings: OmpSettings,
  listed: ReadonlyArray<OmpListedModel> = [],
): ReadonlyArray<ServerProviderModel> {
  const defaultModel: ServerProviderModel = {
    slug: OMP_DEFAULT_MODEL_SLUG,
    name: "OMP default",
    isCustom: false,
    isDefault: true,
    capabilities: EMPTY_CAPABILITIES,
  };
  return providerModelsFromSettings(
    [
      defaultModel,
      ...listed.map((model) => ({
        slug: model.id,
        name: model.name,
        isCustom: false,
        capabilities: ompModelCapabilities(model),
      })),
    ],
    settings.customModels,
    EMPTY_CAPABILITIES,
  );
}

const snapshot = (
  settings: OmpSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  listed: ReadonlyArray<OmpListedModel> = [],
): ServerProviderDraft => ({
  ...buildServerProvider({
    driver: OMP_DRIVER_KIND,
    presentation: OMP_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: ompModels(settings, listed),
    probe,
  }),
  // Every `omp --mode acp` session is saved under ~/.omp and ACP has no
  // session delete, so a throwaway text-generation session would stay on disk.
  supportsTextGeneration: false,
});

export const buildInitialOmpProviderSnapshot = (
  settings: OmpSettings,
): Effect.Effect<ServerProviderDraft> =>
  Effect.map(DateTime.now, (now) =>
    snapshot(settings, DateTime.formatIso(now), {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: settings.enabled
        ? "Checking OMP CLI availability..."
        : "OMP is disabled in T3 Code settings.",
    }),
  );

const runOmpCli = Effect.fn("runOmpCli")(function* (
  settings: OmpSettings,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) {
  const command = settings.binaryPath || "omp";
  const spawnCommand = yield* resolveSpawnCommand(command, args, { env: environment });
  return yield* spawnAndCollect(
    command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: environment,
      shell: spawnCommand.shell,
    }),
  );
});

/** Never opens an ACP session, which OMP would save. */
const runOmpProbe = (
  settings: OmpSettings,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) =>
  runOmpCli(settings, args, environment).pipe(
    Effect.timeoutOption(resolveProviderProbeTimeoutMs("omp", AUTH_PROBE_TIMEOUT_MS, environment)),
    Effect.orElseSucceed(() => Option.none<CommandResult>()),
  );

/** Stdout of a successful run, or none. */
const readOmpCli = (
  settings: OmpSettings,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) =>
  runOmpProbe(settings, args, environment).pipe(
    Effect.map(Option.filter((output) => output.code === 0)),
    Effect.map(Option.map((output) => output.stdout)),
  );

export const checkOmpProviderStatus = Effect.fn("checkOmpProviderStatus")(function* (
  settings: OmpSettings,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled) {
    return snapshot(settings, checkedAt, {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "OMP is disabled in T3 Code settings.",
    });
  }

  const probeEnvironment = providerProbeEnvironment(environment);
  const versionResult = yield* runOmpCli(settings, ["--version"], probeEnvironment).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("omp", VERSION_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );
  if (Result.isFailure(versionResult) || Option.isNone(versionResult.success)) {
    const missing = Result.isFailure(versionResult) && isCommandMissingCause(versionResult.failure);
    return snapshot(settings, checkedAt, {
      installed: !missing,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message: missing ? "OMP is not installed or not on PATH." : "Failed to run `omp --version`.",
    });
  }
  const versionOutput = versionResult.success.value;
  const version = parseCliVersionResult(versionOutput);
  if (versionOutput.code !== 0) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version,
      status: "error",
      auth: { status: "unknown" },
      message: "OMP is installed but failed to run.",
    });
  }

  // `omp models --json` only lists models OMP holds credentials for, so a
  // non-empty catalog means the agent is authenticated; an empty one means
  // OMP has no usable models yet.
  const listed = Option.getOrUndefined(
    Option.flatMap(yield* readOmpCli(settings, ["models", "--json"], probeEnvironment), (stdout) =>
      Option.map(decodeOmpModels(stdout), parseOmpListedModels),
    ),
  );
  const authenticated = listed !== undefined && listed.length > 0;
  return snapshot(
    settings,
    checkedAt,
    {
      installed: true,
      version,
      auth: authenticated ? { status: "authenticated", type: "omp" } : { status: "unknown" },
      ...(authenticated
        ? { status: "ready" as const }
        : {
            status: "warning" as const,
            message:
              "OMP has no usable models. Run `omp login` in a terminal, or configure an API key in ~/.omp.",
          }),
    },
    listed ?? [],
  );
});
