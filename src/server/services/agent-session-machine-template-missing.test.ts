import { describe, expect, it } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { isTemplateRebuilding } from "#/domain/template-rebuild";
import { isMachineRefusalThatPasses } from "#/domain/turn-interruption";
import { executeSessionMachinePlan } from "./agent-session-machine.ts";

function runtime(options: { provisionError: string; ensureError?: string }) {
	let provisions = 0;
	return {
		provisions: () => provisions,
		api: {
			snapshotEnvironment: async () => "snap-new",
			provisionSession: async () => {
				provisions += 1;
				throw new Error(options.provisionError);
			},
			ensureRunning: async (id: string) => {
				if (options.ensureError) throw new Error(options.ensureError);
				return WorkspaceId(id);
			},
			exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			writeTextFile: async () => undefined,
		},
	};
}

const base = {
	sessionId: "11111111-2222-3333-4444-555555555555",
	sessionProviderRef: null,
	workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
	templateSnapshotId: "sh-old",
	saveTemplateSnapshot: async () => undefined,
	saveSessionProviderRef: async () => undefined,
};

describe("a project whose template is gone", () => {
	it("rebuilds once and fails the start as a retryable wait when snapshot and build VM are both 404", async () => {
		const machines = runtime({
			provisionError: "Snapshot sh-old not found (404 NOT_FOUND)",
			ensureError: "VM repo-vm not found (404 NOT_FOUND)",
		});
		let rebuilds = 0;
		const failure = await executeSessionMachinePlan({
			...base,
			machines: machines.api,
			templateProviderRef: "repo-vm",
			rebuildMissingTemplate: async () => {
				rebuilds += 1;
			},
		}).catch((cause) => cause);
		expect(rebuilds).toBe(1);
		expect(isTemplateRebuilding(failure)).toBe(true);
		// The turn's executor resumes the step instead of failing it.
		expect(isMachineRefusalThatPasses(failure)).toBe(true);
		expect(String(failure.message)).not.toMatch(/404|NOT_FOUND/);
	});

	it("rebuilds when the snapshot is 404 and the project has no build VM left", async () => {
		const machines = runtime({ provisionError: "Snapshot not found (404)" });
		let rebuilds = 0;
		const failure = await executeSessionMachinePlan({
			...base,
			machines: machines.api,
			templateProviderRef: null,
			rebuildMissingTemplate: async () => {
				rebuilds += 1;
			},
		}).catch((cause) => cause);
		expect(rebuilds).toBe(1);
		expect(isTemplateRebuilding(failure)).toBe(true);
	});

	// Production 2026-12-24: the snapshot was there, its build VM was not, so the
	// spending check could not read its size. The chat retried for good.
	it.each(["repo-vm", null])(
		"rebuilds when the snapshot exists but cannot be booted because its build VM is gone (template VM %s)",
		async (templateProviderRef) => {
			const machines = runtime({
				provisionError:
					"Owned snapshot resources cannot be verified before spending.",
				ensureError: "not found: vm repo-vm (404 NOT_FOUND)",
			});
			let rebuilds = 0;
			const failure = await executeSessionMachinePlan({
				...base,
				machines: machines.api,
				templateProviderRef,
				rebuildMissingTemplate: async () => {
					rebuilds += 1;
				},
			}).catch((cause) => cause);
			expect(rebuilds).toBe(1);
			expect(isTemplateRebuilding(failure)).toBe(true);
			expect(isMachineRefusalThatPasses(failure)).toBe(true);
		},
	);

	// Production 2026-12-29: every rebuild of the project failed, and its new
	// chat waited 25 minutes for one before it failed without a word.
	it.each([
		["Snapshot sh-old not found (404 NOT_FOUND)", "repo-vm"],
		["Snapshot sh-old not found (404 NOT_FOUND)", null],
		["Owned snapshot resources cannot be verified before spending.", "repo-vm"],
		["Owned snapshot resources cannot be verified before spending.", null],
	])(
		"starts the chat on a plain machine at once and rebuilds behind it (%s, template VM %s)",
		async (provisionError, templateProviderRef) => {
			const provisioned: string[] = [];
			const steps: string[] = [];
			const machines = {
				...runtime({ provisionError, ensureError: "VM not found (404)" }).api,
				provisionSession: async (_slug: string, snapshotId: string) => {
					provisioned.push(snapshotId);
					if (snapshotId === "sh-old") throw new Error(provisionError);
					return WorkspaceId("plain-vm");
				},
			};
			const result = await executeSessionMachinePlan({
				...base,
				machines,
				templateProviderRef,
				rebuildMissingTemplate: async () => {
					steps.push("rebuild");
				},
				saveSessionProviderRef: async (id) => {
					steps.push(`save ${id}`);
				},
				freshBoot: {
					snapshotId: async () => "tools-image",
					record: async () => {
						steps.push("record");
					},
				},
			});
			// "boot-fresh": the project's saved services are not on this machine.
			expect(result).toMatchObject({
				providerRef: "plain-vm",
				planKind: "boot-fresh",
			});
			expect(provisioned).toEqual(["sh-old", "tools-image"]);
			// Recorded before the chat names its machine, so a retry finds it.
			expect(steps).toEqual(["rebuild", "record", "save plain-vm"]);
		},
	);

	it("starts plain even when the rebuild cannot be requested", async () => {
		const result = await executeSessionMachinePlan({
			...base,
			machines: {
				...runtime({ provisionError: "" }).api,
				provisionSession: async (_slug: string, snapshotId: string) => {
					if (snapshotId === "sh-old") throw new Error("not found (404)");
					return WorkspaceId("plain-vm");
				},
			},
			templateProviderRef: null,
			rebuildMissingTemplate: async () => {
				throw new Error("the queue is down");
			},
			freshBoot: {
				snapshotId: async () => "tools-image",
				record: async () => undefined,
			},
		});
		expect(result.providerRef).toBe("plain-vm");
	});

	it("still reseals from the build VM when it exists (no rebuild)", async () => {
		const sealed: string[] = [];
		let first = true;
		const machines = {
			snapshotEnvironment: async () => "snap-resealed",
			provisionSession: async () => {
				if (first) {
					first = false;
					throw new Error("Snapshot not found (404)");
				}
				return WorkspaceId("agent-vm");
			},
			ensureRunning: async (id: string) => WorkspaceId(id),
			exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			writeTextFile: async () => undefined,
		};
		let rebuilds = 0;
		const result = await executeSessionMachinePlan({
			...base,
			machines,
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async (id) => {
				sealed.push(id);
			},
			rebuildMissingTemplate: async () => {
				rebuilds += 1;
			},
		});
		expect(rebuilds).toBe(0);
		expect(sealed).toEqual(["snap-resealed"]);
		expect(result.providerRef).toBe("agent-vm");
	});

	it("never rebuilds for capacity, quota or other non-404 failures", async () => {
		const machines = runtime({
			provisionError: "Account resource limit exceeded (LIMIT_EXCEEDED)",
		});
		let rebuilds = 0;
		await executeSessionMachinePlan({
			...base,
			machines: machines.api,
			templateProviderRef: null,
			wait: async () => undefined,
			rebuildMissingTemplate: async () => {
				rebuilds += 1;
			},
		}).catch(() => undefined);
		expect(rebuilds).toBe(0);
	});
});

describe("a project whose only template is on EC2", () => {
	const ec2Only = "ec2-template:pabcdef0123456789abcd-abc123";

	function freestyle() {
		const provisioned: string[] = [];
		const ensured: string[] = [];
		return {
			provisioned,
			ensured,
			api: {
				snapshotEnvironment: async () => "snap-new",
				provisionSession: async (_slug: string, snapshotId: string) => {
					provisioned.push(snapshotId);
					return WorkspaceId("agent-vm");
				},
				ensureRunning: async (id: string) => {
					ensured.push(id);
					return WorkspaceId(id);
				},
				exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
				writeTextFile: async () => undefined,
			},
		};
	}

	it("boots a fresh machine and never hands the EC2 ref to Freestyle", async () => {
		const machines = freestyle();
		const saved: string[] = [];
		let fresh = 0;
		const result = await executeSessionMachinePlan({
			...base,
			machines: machines.api,
			templateSnapshotId: ec2Only,
			// The EC2 build workspace id; it is not a Freestyle VM.
			templateProviderRef: "ytimesy-build-0123456789",
			saveTemplateSnapshot: async (id) => {
				saved.push(id);
			},
			freshBoot: {
				snapshotId: async () => "tools-image",
				record: async () => {
					fresh += 1;
				},
			},
		});
		expect(result.planKind).toBe("boot-fresh");
		expect(machines.provisioned).toEqual(["tools-image"]);
		expect(machines.ensured).toEqual([]);
		expect(saved).toEqual([]);
		expect(fresh).toBe(1);
	});

	it("also boots fresh when the chat's lost machine is replaced", async () => {
		const machines = freestyle();
		const result = await executeSessionMachinePlan({
			...base,
			sessionProviderRef: "gone-vm",
			machines: {
				...machines.api,
				ensureRunning: async () => {
					throw new Error("VM gone-vm not found (404 NOT_FOUND)");
				},
			},
			templateSnapshotId: ec2Only,
			templateProviderRef: "ytimesy-build-0123456789",
			replaceMissingReadOnly: true,
			restoreMissingWorkspace: async () => {
				throw new Error("No checkpoint exists for the lost workspace.");
			},
			freshBoot: {
				snapshotId: async () => "tools-image",
				record: async () => {},
			},
		}).catch((cause) => cause);
		expect(machines.provisioned).not.toContain(ec2Only);
		expect(result).not.toBeInstanceOf(Error);
	});
});
