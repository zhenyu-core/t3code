import type { OrchestrationV2ProviderCapabilities } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/capabilities";

export const OMP_DRIVER_KIND = ProviderDriverKind.make("omp");
/** The model `omp models` reports as current, never an omp model id. */
export const OMP_DEFAULT_MODEL_SLUG = "default";
export const OMP_MODEL_CONFIG_ID = "model";
export const OMP_THINKING_CONFIG_ID = "thinking";

export const OmpProviderCapabilities = {
  ...AcpProviderCapabilities,
  sessions: {
    ...AcpProviderCapabilities.sessions,
    supportsModelSwitchInSession: true,
  },
  threads: {
    ...AcpProviderCapabilities.threads,
    canReadThreadSnapshot: true,
  },
  turns: {
    ...AcpProviderCapabilities.turns,
    // OMP steers with a marked second prompt (`_meta.omp.steer`); attachments ride along.
    supportsActiveSteering: true,
  },
  tools: {
    ...AcpProviderCapabilities.tools,
    supportsMcpTools: true,
  },
  subagents: {
    ...AcpProviderCapabilities.subagents,
    supportsSubagents: true,
    emitsSubagentLifecycle: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;
