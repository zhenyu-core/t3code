import * as Schema from "effect/Schema";

import {
  createPiDriver,
  type PiDriverEnv,
} from "@t3tools/provider-pi/server/driver";
import { OMP_FLAVOR } from "@t3tools/provider-pi/server/flavor";

import { OmpSettings } from "./settings.ts";

export { OMP_FLAVOR } from "@t3tools/provider-pi/server/flavor";

const decodeOmpSettings = Schema.decodeSync(OmpSettings);

export type OmpDriverEnv = PiDriverEnv;

export const OmpDriver = createPiDriver({
  flavor: OMP_FLAVOR,
  configSchema: OmpSettings,
  defaultConfig: () => decodeOmpSettings({}),
});
