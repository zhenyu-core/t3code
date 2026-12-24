import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { UsageProviderKind } from "@t3tools/contracts/usage";

/** One Pi-protocol agent (Pi, Oh My Pi) as T3 sees it: identity, binary, and where it stores sessions. */
export interface PiFlavor {
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly binaryName: string;
  readonly npmPackageName: string;
  /** The mise registry tool that installs this provider; unset keeps mise installs manual-only. */
  readonly miseTool?: string;
  readonly probeDirName: string;
  readonly defaultAgentDirSegments: readonly [string, ...string[]];
  readonly usageProvider: UsageProviderKind;
  /** Update args for a native (non-package-manager) install. Pi: `update --self`; OMP: `update`. */
  readonly nativeUpdateArgs: ReadonlyArray<string>;
}

export const PI_FLAVOR: PiFlavor = {
  driverKind: ProviderDriverKind.make("pi"),
  displayName: "Pi",
  binaryName: "pi",
  npmPackageName: "@earendil-works/pi-coding-agent",
  miseTool: "pi",
  probeDirName: "pi-status-probe",
  defaultAgentDirSegments: [".pi", "agent"],
  usageProvider: "pi",
  nativeUpdateArgs: ["update", "--self"],
};

export const OMP_FLAVOR: PiFlavor = {
  driverKind: ProviderDriverKind.make("omp"),
  displayName: "OMP",
  binaryName: "omp",
  npmPackageName: "@oh-my-pi/pi-coding-agent",
  probeDirName: "omp-status-probe",
  defaultAgentDirSegments: [".omp", "agent"],
  usageProvider: "omp",
  nativeUpdateArgs: ["update"],
};
