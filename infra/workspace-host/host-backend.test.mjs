// Which Backend a host runs workspaces on (WORKSPACE_HOST_RUNTIME), chosen at start-up.
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createHostBackend } from "./server.mjs";

const directory = dirname(fileURLToPath(import.meta.url));
const result = (stdout = "", exitCode = 0) => ({ stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), exitCode });

describe("createHostBackend", () => {
	it("builds the Firecracker backend, after its preflight, when asked", async () => {
		const steps = [];
		const fake = { kind: "firecracker", runtime: "firecracker", preflight: async () => steps.push("preflight") };
		const backend = await createHostBackend({ env: { WORKSPACE_HOST_RUNTIME: "firecracker" }, directory, firecracker: (env) => (steps.push(`built ${env.WORKSPACE_HOST_RUNTIME}`), fake) });
		assert.equal(backend, fake);
		assert.deepEqual(steps, ["built firecracker", "preflight"]);
	});

	it("does not start a host that fails the Firecracker preflight, and says why", async () => {
		await assert.rejects(
			createHostBackend({ env: { WORKSPACE_HOST_RUNTIME: "firecracker" }, directory, firecracker: () => ({ preflight: async () => Promise.reject(new Error("/dev/kvm is missing")) }) }),
			/\/dev\/kvm is missing/,
		);
	});

	it("builds the Docker backend by default, reporting the runtime Docker has", async () => {
		const calls = [];
		const docker = async (args) => {
			calls.push(args[0]);
			if (args[0] === "info") return result('{"runsc":{}}');
			if (args[0] === "image") return result("", 1);
			return result();
		};
		const backend = await createHostBackend({ env: {}, directory, docker });
		assert.equal(backend.kind, "docker");
		assert.equal(backend.runtime, "runsc");
		assert.deepEqual(calls, ["info", "image", "build"]);
	});

	it("refuses a runtime it does not know", async () => {
		await assert.rejects(createHostBackend({ env: { WORKSPACE_HOST_RUNTIME: "kata" }, directory }), /WORKSPACE_HOST_RUNTIME must be one of docker, firecracker/);
	});
});
