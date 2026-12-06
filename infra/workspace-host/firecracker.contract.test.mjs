// The shared Backend contract (backend-contract.mjs), run against the Firecracker backend on a fake host.
import { runBackendContract } from "./backend-contract.mjs";
import { createFirecrackerBackend } from "./firecracker.mjs";
import { backendOptions, createWorld } from "./firecracker-world.mjs";

runBackendContract("firecracker", () => ({ backend: createFirecrackerBackend(backendOptions(createWorld())) }));
