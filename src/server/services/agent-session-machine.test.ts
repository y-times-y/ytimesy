import { describe, expect, it } from "vitest";
import { copiedSessionScratchResetCommand } from "#/domain/agent-session";
import { WorkspaceId } from "#/domain/ids";
import { executeSessionMachinePlan } from "./agent-session-machine.ts";

function machines(overrides: {
	snapshot?: string;
	copied?: string;
	failProvision?: boolean;
	failFirstProvision?: boolean;
	failMessage?: string;
	execExitCode?: number;
}) {
	const provisioned: Array<{ slug: string; snapshotId: string }> = [];
	const snapshots: string[] = [];
	const commands: string[] = [];
	const writes: Array<{ path: string; contents: string }> = [];
	let provisionAttempts = 0;
	return {
		provisioned,
		snapshots,
		commands,
		writes,
		api: {
			snapshotEnvironment: async () => {
				snapshots.push(overrides.snapshot ?? "snap-late");
				return overrides.snapshot ?? "snap-late";
			},
			provisionSession: async (slug: string, snapshotId: string) => {
				provisionAttempts += 1;
				if (overrides.failProvision) {
					throw new Error(overrides.failMessage ?? "provision must not run");
				}
				if (overrides.failFirstProvision && provisionAttempts === 1) {
					throw new Error(overrides.failMessage ?? "Snapshot not found");
				}
				provisioned.push({ slug, snapshotId });
				return WorkspaceId(overrides.copied ?? "agent-vm");
			},
			ensureRunning: async (id: string) => WorkspaceId(id),
			exec: async (_id: string, command: string) => {
				commands.push(command);
				return {
					exitCode: overrides.execExitCode ?? 0,
					stdout: "",
					stderr: "",
				};
			},
			writeTextFile: async (_id: string, path: string, contents: string) => {
				writes.push({ path, contents });
			},
		},
	};
}

describe("executeSessionMachinePlan", () => {
	it("copies the sealed project snapshot onto a new agent VM", async () => {
		const runtime = machines({ copied: "agent-vm" });
		const saved: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => {
				throw new Error("snapshot already sealed");
			},
			saveSessionProviderRef: async (providerRef) => {
				saved.push(providerRef);
			},
		});
		expect(result).toEqual({
			providerRef: "agent-vm",
			planKind: "copy-snapshot",
		});
		expect(runtime.provisioned).toEqual([
			{ slug: "ytimesy-ag-1111111122223333", snapshotId: "snap-1" },
		]);
		expect(saved).toEqual(["agent-vm"]);
	});

	it("names the new copy on the chat while its scratch files are cleared", async () => {
		const runtime = machines({ copied: "agent-vm" });
		const events: string[] = [];
		let saved = () => {};
		const exec = runtime.api.exec;
		runtime.api.exec = async (id: string, command: string) => {
			events.push("reset");
			return exec(id, command);
		};
		const result = executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => {},
			saveSessionProviderRef: () =>
				new Promise<void>((resolve) => {
					events.push("save");
					saved = resolve;
				}),
		});
		// The reset ran before the row was saved.
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(events).toEqual(["save", "reset"]);
		saved();
		expect((await result).providerRef).toBe("agent-vm");
	});

	it("copies from the snapshot when the unused template VM is gone", async () => {
		const runtime = machines({ copied: "agent-vm" });
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "snap-1",
			templateProviderRef: null,
			saveTemplateSnapshot: async () => {
				throw new Error("snapshot already sealed");
			},
			saveSessionProviderRef: async () => undefined,
		});
		expect(result).toEqual({
			providerRef: "agent-vm",
			planKind: "copy-snapshot",
		});
		expect(runtime.provisioned).toEqual([
			{ slug: "ytimesy-ag-1111111122223333", snapshotId: "snap-1" },
		]);
	});

	it("clears copied harness scratch so the new agent does not inherit the template transcript", async () => {
		const runtime = machines({ copied: "agent-vm" });
		await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => undefined,
			saveSessionProviderRef: async () => undefined,
		});
		expect(runtime.commands[0]).toBe(copiedSessionScratchResetCommand());
		expect(runtime.commands).toHaveLength(1);
		expect(runtime.commands[0]?.startsWith("rm -rf ")).toBe(true);
		expect(runtime.commands[0]).toContain("opencode.db");
		expect(runtime.commands.some((command) => command.includes("bash"))).toBe(
			false,
		);
		expect(runtime.writes).toEqual([]);
	});

	it("still binds the copy when guest rm cannot delete sticky /tmp files", async () => {
		const runtime = machines({ copied: "agent-vm", execExitCode: 1 });
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => undefined,
			saveSessionProviderRef: async () => undefined,
		});
		expect(result.providerRef).toBe("agent-vm");
	});

	it("resumes the same agent VM for later turns", async () => {
		const runtime = machines({ failProvision: true });
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "sess-1",
			sessionProviderRef: "agent-vm",
			workspaceId: "ws-1",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => undefined,
			saveSessionProviderRef: async () => {
				throw new Error("resume must not mint another VM");
			},
		});
		expect(result).toEqual({
			providerRef: "agent-vm",
			planKind: "resume",
		});
	});

	it("replaces a missing read-only VM from the clean snapshot", async () => {
		const runtime = machines({ copied: "replacement-vm" });
		const saved: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: {
				...runtime.api,
				ensureRunning: async () => {
					throw new Error("VM not found");
				},
				rebindRetainedSession: async (session, from, to) => {
					saved.push(`rebind:${session}:${from}:${to}`);
				},
			},
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: "missing-vm",
			replaceMissingReadOnly: true,
			workspaceId: "ws-1",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => undefined,
			saveSessionProviderRef: async (ref) => {
				saved.push(ref);
			},
		});
		expect(result).toEqual({
			providerRef: "replacement-vm",
			planKind: "recover-read-only",
			missingWork: { saved: "nothing" },
		});
		// Retention follows the chat to its copy before the copy is first used.
		expect(saved).toEqual([
			"rebind:11111111-2222-3333-4444-555555555555:missing-vm:replacement-vm",
			"replacement-vm",
		]);
		expect(runtime.provisioned).toHaveLength(1);
	});

	it("binds a replacement writer only after its saved checkpoint is restored", async () => {
		const runtime = machines({ copied: "replacement-vm" });
		const events: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: {
				...runtime.api,
				ensureRunning: async () => {
					throw new Error("VM not found");
				},
				exec: async (id, command) => {
					events.push(`exec:${id}`);
					return runtime.api.exec(id, command);
				},
				rebindRetainedSession: async (_session, from, to) => {
					events.push(`retention:${from}->${to}`);
				},
			},
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: "missing-vm",
			workspaceId: "ws-1",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => undefined,
			restoreMissingWorkspace: async (ref) => {
				events.push(`restore:${ref}`);
			},
			saveSessionProviderRef: async (ref) => {
				events.push(`bind:${ref}`);
			},
		});
		expect(result.planKind).toBe("recover-checkpoint");
		// Retention moves before the copy's first admitted use (scratch reset).
		expect(events).toEqual([
			"retention:missing-vm->replacement-vm",
			"exec:replacement-vm",
			"restore:replacement-vm",
			"bind:replacement-vm",
		]);
	});

	it("says what a partial copy could not hold, unless the EC2 work tree was saved whole", async () => {
		const missing = {
			saved: "all-but-named-files" as const,
			files: [{ name: "model.bin", bytes: 3e9 }],
			more: 0,
		};
		const recover = (ec2: object) =>
			executeSessionMachinePlan({
				machines: {
					...machines({ copied: "replacement-vm" }).api,
					ensureRunning: async () => {
						throw new Error("VM not found");
					},
				},
				sessionId: "11111111-2222-3333-4444-555555555555",
				sessionProviderRef: "missing-vm",
				workspaceId: "ws-1",
				templateSnapshotId: "snap-1",
				templateProviderRef: "repo-vm",
				saveTemplateSnapshot: async () => undefined,
				restoreMissingWorkspace: async () => missing,
				saveSessionProviderRef: async () => undefined,
				...ec2,
			});
		expect((await recover({})).missingWork).toEqual(missing);
		const leaveEc2 = async () => undefined;
		const wholeTree = await recover({
			leaveEc2,
			restoreEc2WorkInProgress: async () => true,
		});
		expect(wholeTree.missingWork).toBeUndefined();
		const noTree = await recover({
			leaveEc2,
			restoreEc2WorkInProgress: async () => false,
		});
		expect(noTree.missingWork).toEqual(missing);
	});

	it("moves a chat whose EC2 workspace is gone to Freestyle before its copy is made, then restores its work", async () => {
		const runtime = machines({ copied: "replacement-vm" });
		const events: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: {
				...runtime.api,
				ensureRunning: async () => {
					throw new Error("EC2 workspace not found (resume): ytimesy-ag-1111");
				},
				provisionSession: async (slug: string, snapshotId: string) => {
					events.push(`provision:${slug}:${snapshotId}`);
					return runtime.api.provisionSession(slug, snapshotId);
				},
			},
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: "ytimesy-ag-1111",
			workspaceId: "ws-1",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => undefined,
			leaveEc2: async () => {
				events.push("leave-ec2");
			},
			restoreMissingWorkspace: async (ref) => {
				events.push(`restore:${ref}`);
			},
			saveSessionProviderRef: async (ref) => {
				events.push(`bind:${ref}`);
			},
		});
		expect(result).toEqual({
			providerRef: "replacement-vm",
			planKind: "recover-checkpoint",
			movedToFreestyle: true,
		});
		// Placement reads the chat's provider: it must be Freestyle before the copy.
		expect(events[0]).toBe("leave-ec2");
		expect(events[1]).toMatch(/^provision:.*:snap-1$/);
		expect(events.slice(-2)).toEqual([
			"restore:replacement-vm",
			"bind:replacement-vm",
		]);
	});

	it("makes a lost EC2 workspace again on EC2 first, and moves to Freestyle only when that fails", async () => {
		const base = {
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: "ytimesy-ag-1111",
			workspaceId: "ws-1",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => undefined,
			restoreMissingWorkspace: async () => undefined,
		};
		const gone = async () => {
			throw new Error("EC2 workspace not found (resume): ytimesy-ag-1111");
		};
		const runtime = machines({ copied: "freestyle-vm" });
		const events: string[] = [];
		const again = await executeSessionMachinePlan({
			...base,
			machines: { ...runtime.api, ensureRunning: gone },
			recreateEc2: async () => ({
				providerRef: "ytimesy-ag-1111",
				restoredWork: true,
			}),
			leaveEc2: async () => {
				events.push("leave-ec2");
			},
			saveSessionProviderRef: async (ref) => {
				events.push(`bind:${ref}`);
			},
		});
		expect(again).toEqual({
			providerRef: "ytimesy-ag-1111",
			planKind: "recover-checkpoint",
		});
		expect(events).toEqual(["bind:ytimesy-ag-1111"]);
		expect(runtime.provisioned).toHaveLength(0);
		const fallback = await executeSessionMachinePlan({
			...base,
			machines: { ...runtime.api, ensureRunning: gone },
			recreateEc2: async () => {
				throw new Error("no host has room");
			},
			leaveEc2: async () => {
				events.push("leave-ec2");
			},
			saveSessionProviderRef: async () => undefined,
		});
		expect(fallback).toMatchObject({
			providerRef: "freestyle-vm",
			movedToFreestyle: true,
		});
		expect(events.at(-1)).toBe("leave-ec2");
		// No checkpoint (a repository too large for one): the saved
		// work-in-progress files still come back on the Freestyle copy.
		const restoredOn: string[] = [];
		const noCheckpoint = await executeSessionMachinePlan({
			...base,
			replaceMissingReadOnly: true,
			machines: { ...runtime.api, ensureRunning: gone },
			recreateEc2: async () => {
				throw new Error("There is no Spot capacity available");
			},
			leaveEc2: async () => undefined,
			restoreMissingWorkspace: async () => {
				throw new Error("No checkpoint exists for the lost workspace");
			},
			restoreEc2WorkInProgress: async (ref) => {
				restoredOn.push(ref);
				return true;
			},
			saveSessionProviderRef: async () => undefined,
		});
		expect(noCheckpoint).toMatchObject({
			planKind: "recover-checkpoint",
			movedToFreestyle: true,
		});
		expect(restoredOn).toEqual(["freestyle-vm"]);
	});

	it("does not bind a replacement when restoring saved work fails", async () => {
		const runtime = machines({ copied: "replacement-vm" });
		let bound = false;
		await expect(
			executeSessionMachinePlan({
				machines: {
					...runtime.api,
					ensureRunning: async () => {
						throw new Error("VM not found");
					},
				},
				sessionId: "11111111-2222-3333-4444-555555555555",
				sessionProviderRef: "missing-vm",
				workspaceId: "ws-1",
				templateSnapshotId: "snap-1",
				templateProviderRef: "repo-vm",
				saveTemplateSnapshot: async () => undefined,
				restoreMissingWorkspace: async () => {
					throw new Error("Invalid checkpoint");
				},
				saveSessionProviderRef: async () => {
					bound = true;
				},
			}),
		).rejects.toThrow("Invalid checkpoint");
		expect(bound).toBe(false);
	});

	it("seals the template and copies a new agent VM instead of attaching it", async () => {
		const runtime = machines({ snapshot: "snap-first", copied: "agent-1" });
		const saved: string[] = [];
		const snapshots: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: null,
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async (snapshotId) => {
				snapshots.push(snapshotId);
			},
			saveSessionProviderRef: async (providerRef) => {
				saved.push(providerRef);
			},
		});
		expect(snapshots).toEqual(["snap-first"]);
		expect(saved).toEqual(["agent-1"]);
		expect(result).toEqual({
			providerRef: "agent-1",
			planKind: "copy-snapshot",
		});
		expect(runtime.provisioned).toEqual([
			{
				slug: "ytimesy-ag-1111111122223333",
				snapshotId: "snap-first",
			},
		]);
	});

	it("boots a chat from the tools image when the project has no template yet, recording it before naming the machine", async () => {
		const runtime = machines({ copied: "fresh-vm" });
		const events: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: null,
			templateProviderRef: null,
			saveTemplateSnapshot: async () => {
				throw new Error("there is no template to seal");
			},
			saveSessionProviderRef: async (providerRef) => {
				events.push(`save:${providerRef}`);
			},
			freshBoot: {
				snapshotId: async () => "sh-tools",
				record: async () => {
					events.push("record");
				},
			},
		});
		expect(result).toEqual({ providerRef: "fresh-vm", planKind: "boot-fresh" });
		expect(runtime.provisioned).toEqual([
			{ slug: "ytimesy-ag-1111111122223333", snapshotId: "sh-tools" },
		]);
		expect(runtime.snapshots).toEqual([]);
		expect(events).toEqual(["record", "save:fresh-vm"]);
	});

	it("copies the template, never boots fresh, once the project has one", async () => {
		const runtime = machines({ copied: "agent-vm" });
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "snap-ready",
			templateProviderRef: null,
			saveTemplateSnapshot: async () => {},
			saveSessionProviderRef: async () => {},
			freshBoot: {
				snapshotId: async () => {
					throw new Error("must not boot fresh");
				},
				record: async () => {
					throw new Error("must not record a fresh boot");
				},
			},
		});
		expect(result.planKind).toBe("copy-snapshot");
		expect(runtime.provisioned[0]?.snapshotId).toBe("snap-ready");
	});

	it("refuses a chat with no template when the caller cannot boot one fresh", async () => {
		const runtime = machines({});
		await expect(
			executeSessionMachinePlan({
				machines: runtime.api,
				sessionId: "11111111-2222-3333-4444-555555555555",
				sessionProviderRef: null,
				workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
				templateSnapshotId: null,
				templateProviderRef: null,
				saveTemplateSnapshot: async () => {},
				saveSessionProviderRef: async () => {},
			}),
		).rejects.toThrow(/Prepare a project environment/);
		expect(runtime.provisioned).toEqual([]);
	});

	it("snapshots the prepared VM before copying a second agent", async () => {
		const runtime = machines({ snapshot: "snap-late", copied: "agent-2" });
		const snapshots: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "22222222-3333-4444-5555-666666666666",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: null,
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async (snapshotId) => {
				snapshots.push(snapshotId);
			},
			saveSessionProviderRef: async () => undefined,
		});
		expect(snapshots).toEqual(["snap-late"]);
		expect(result).toEqual({
			providerRef: "agent-2",
			planKind: "copy-snapshot",
		});
		expect(runtime.provisioned[0]?.snapshotId).toBe("snap-late");
	});

	it("reseals the template when the stored snapshot is gone, then copies", async () => {
		const runtime = machines({
			failFirstProvision: true,
			failMessage: "Snapshot sh-old not found",
			snapshot: "snap-resealed",
			copied: "agent-recovered",
		});
		const snapshots: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "sh-old",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async (snapshotId) => {
				snapshots.push(snapshotId);
			},
			saveSessionProviderRef: async () => undefined,
		});
		expect(snapshots).toEqual(["snap-resealed"]);
		expect(runtime.provisioned).toEqual([
			{
				slug: "ytimesy-ag-1111111122223333",
				snapshotId: "snap-resealed",
			},
		]);
		expect(result).toEqual({
			providerRef: "agent-recovered",
			planKind: "copy-snapshot",
		});
	});

	it("does not reseal the template when Freestyle is at the VM cap", async () => {
		const runtime = machines({
			failProvision: true,
			failMessage: "LIMIT_EXCEEDED: limit of 5 VMs",
		});
		const snapshots: string[] = [];
		const waits: number[] = [];
		await expect(
			executeSessionMachinePlan({
				machines: runtime.api,
				sessionId: "11111111-2222-3333-4444-555555555555",
				sessionProviderRef: null,
				workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
				templateSnapshotId: "snap-1",
				templateProviderRef: "repo-vm",
				saveTemplateSnapshot: async (snapshotId) => {
					snapshots.push(snapshotId);
				},
				saveSessionProviderRef: async () => undefined,
				wait: async (ms) => {
					waits.push(ms);
				},
			}),
		).rejects.toThrow(/LIMIT_EXCEEDED/);
		expect(snapshots).toEqual([]);
		expect(runtime.provisioned).toEqual([]);
		expect(waits).toEqual([4_000, 8_000, 16_000]);
	});

	it("retries a copy when Freestyle still reports the cap after a delete", async () => {
		const runtime = machines({
			failFirstProvision: true,
			failMessage: "LIMIT_EXCEEDED: limit of 5 VMs",
			copied: "agent-after-lag",
		});
		const waits: number[] = [];
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => {
				throw new Error("snapshot already sealed");
			},
			saveSessionProviderRef: async () => undefined,
			wait: async (ms) => {
				waits.push(ms);
			},
		});
		expect(result).toEqual({
			providerRef: "agent-after-lag",
			planKind: "copy-snapshot",
		});
		expect(runtime.provisioned).toEqual([
			{ slug: "ytimesy-ag-1111111122223333", snapshotId: "snap-1" },
		]);
		expect(waits).toEqual([4_000]);
	});

	it("retries a copy when the adapter already rewrote the VM cap error", async () => {
		const runtime = machines({
			failFirstProvision: true,
			failMessage:
				"This Freestyle plan is at its VM limit. Delete an unused agent session or raise the quota before starting another. Pausing a VM does not free a slot.",
			copied: "agent-after-rewrite",
		});
		const waits: number[] = [];
		const result = await executeSessionMachinePlan({
			machines: runtime.api,
			sessionId: "11111111-2222-3333-4444-555555555555",
			sessionProviderRef: null,
			workspaceId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => {
				throw new Error("snapshot already sealed");
			},
			saveSessionProviderRef: async () => undefined,
			wait: async (ms) => {
				waits.push(ms);
			},
		});
		expect(result).toEqual({
			providerRef: "agent-after-rewrite",
			planKind: "copy-snapshot",
		});
		expect(waits).toEqual([4_000]);
	});
});
