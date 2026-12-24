/**
 * OMP internals the server's replay tests and fixture recorder drive directly.
 *
 * @module provider-omp/testing
 */
export { OMP_DRIVER_KIND, makeOmpAdapter } from "./server/adapter.ts";
export { OMP_ACP_CANCEL_BEHAVIOR, makeOmpAcpRuntime } from "./server/acpSupport.ts";
