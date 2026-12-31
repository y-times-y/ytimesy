import { describe, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import {
	MACHINE_START_ABANDON_WINDOW_MS,
	MACHINE_START_OVERLOAD_ABANDON_WINDOW_MS,
	machineStartAbandoned,
} from "#/domain/machine-replacement";
import {
	machineStartOverloaded,
	machineStartUnstartable,
} from "../adapters/freestyle/machine-failure.ts";
import { executeSessionMachinePlan } from "./agent-session-machine.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
const STUCK = new Error("Workspace VM did not become running");
const START = 60_000;
const WINDOW = MACHINE_START_ABANDON_WINDOW_MS;

/** A provider whose VM `stuck-vm` never starts, and whose slug-keyed copies are adopted like Freestyle's. */
function fleet(options: { unstartable?: (cause: unknown) => boolean } = {}) {
	const bySlug = new Map<string, string>([
		["ytimesy-ag-1111111122223333", "stuck-vm"],
	]);
	const calls = {
		destroyed: [] as string[],
		provisioned: [] as string[],
		saved: [] as string[],
		rebound: [] as string[],
	};
	const streakStartedAt: number | null = START;
	const failures = 3;
	const api = {
		snapshotEnvironment: async () => "snap-1",
		provisionSession: async (slug: string) => {
			calls.provisioned.push(slug);
			const adopted = bySlug.get(slug);
			if (adopted) return WorkspaceId(adopted);
			const id = `vm-for-${slug}`;
			bySlug.set(slug, id);
			return WorkspaceId(id);
		},
		ensureRunning: async (id: string) => {
			if (id === "stuck-vm") throw STUCK;
			return WorkspaceId(id);
		},
		exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
		writeTextFile: async () => {},
		rebindRetainedSession: async (_s: string, from: string, to: string) => {
			calls.rebound.push(`${from}>${to}`);
		},
		replacementSessionSlug: async (_s: string, oldVm: string) =>
			oldVm === "stuck-vm"
				? "ytimesy-ag-1111111122223333-r2"
				: "ytimesy-ag-1111111122223333-r3",
		destroy: async (id: string) => {
			calls.destroyed.push(id);
		},
	};
	const input = (now: number, extra: Record<string, unknown> = {}) => ({
		machines: api,
		sessionId: SESSION,
		sessionProviderRef: "stuck-vm",
		replaceMissingReadOnly: true,
		replaceUnstartable: async (_vm: string, cause: unknown) =>
			(options.unstartable ?? machineStartUnstartable)(cause) &&
			machineStartAbandoned({
				firstFailureAt:
					streakStartedAt === null ? null : new Date(streakStartedAt),
				failures,
				now: new Date(now),
			}),
		workspaceId: "ws-1",
		templateSnapshotId: "snap-1",
		templateProviderRef: "repo-vm",
		saveTemplateSnapshot: async () => undefined,
		saveSessionProviderRef: async (ref: string) => {
			calls.saved.push(ref);
		},
		...extra,
	});
	return { api, calls, input };
}

describe("machineStartAbandoned", () => {
	const first = new Date(0);
	it("is false before the window, with no record, and after one failure", () => {
		expect(
			machineStartAbandoned({
				firstFailureAt: first,
				now: new Date(WINDOW - 1),
			}),
		).toBe(false);
		expect(
			machineStartAbandoned({
				firstFailureAt: null,
				now: new Date(WINDOW * 9),
			}),
		).toBe(false);
		expect(
			machineStartAbandoned({
				firstFailureAt: first,
				failures: 1,
				now: new Date(WINDOW * 9),
			}),
		).toBe(false);
	});
	it("is true from the window on, and the window is injectable", () => {
		expect(
			machineStartAbandoned({
				firstFailureAt: first,
				failures: 2,
				now: new Date(WINDOW),
			}),
		).toBe(true);
		expect(
			machineStartAbandoned({
				firstFailureAt: first,
				now: new Date(1000),
				windowMs: 1000,
			}),
		).toBe(true);
	});
});

describe("replacing a VM that cannot start", () => {
	it("keeps failing the start before the window has passed", async () => {
		const f = fleet();
		await expect(
			executeSessionMachinePlan(f.input(START + WINDOW - 1)),
		).rejects.toBe(STUCK);
		expect(f.calls.provisioned).toEqual([]);
		expect(f.calls.saved).toEqual([]);
	});

	it("gives the chat a new generation's VM after the window, never destroying the old one", async () => {
		const f = fleet();
		const result = await executeSessionMachinePlan(f.input(START + WINDOW));
		expect(result).toEqual({
			providerRef: "vm-for-ytimesy-ag-1111111122223333-r2",
			planKind: "replace-unstartable",
			replacedProviderRef: "stuck-vm",
		});
		expect(f.calls.provisioned).toEqual(["ytimesy-ag-1111111122223333-r2"]);
		expect(f.calls.rebound).toEqual([
			"stuck-vm>vm-for-ytimesy-ag-1111111122223333-r2",
		]);
		expect(f.calls.destroyed).toEqual([]);
	});

	it("finds the replacement a crashed attempt made instead of making a third", async () => {
		const f = fleet();
		const first = await executeSessionMachinePlan(f.input(START + WINDOW));
		// The crash came before the chat saved it: the chat still names stuck-vm.
		const second = await executeSessionMachinePlan(
			f.input(START + WINDOW + 5_000),
		);
		expect(second.providerRef).toBe(first.providerRef);
		expect(f.calls.provisioned).toEqual([
			"ytimesy-ag-1111111122223333-r2",
			"ytimesy-ag-1111111122223333-r2",
		]);
		expect(f.calls.destroyed).toEqual([]);
	});

	it("never replaces a subagent's machine", async () => {
		const f = fleet();
		await expect(
			executeSessionMachinePlan(
				f.input(START + WINDOW, { replaceMissingReadOnly: false }),
			),
		).rejects.toBe(STUCK);
		expect(f.calls.provisioned).toEqual([]);
	});

	it("never replaces for capacity or allowance refusals", async () => {
		for (const message of [
			"LIMIT_EXCEEDED: account is at its VM limit",
			"allowance for vcpu_time has been used",
		]) {
			const f = fleet();
			const cause = new Error(message);
			f.api.ensureRunning = async () => {
				throw cause;
			};
			await expect(
				executeSessionMachinePlan(f.input(START + WINDOW * 3)),
			).rejects.toBe(cause);
			expect(f.calls.provisioned).toEqual([]);
		}
	});

	it("leaves the not-found path as it was", async () => {
		const f = fleet();
		f.api.ensureRunning = async () => {
			throw new Error("VM not found");
		};
		const result = await executeSessionMachinePlan(f.input(START));
		expect(result.planKind).toBe("recover-read-only");
		expect(f.calls.provisioned).toEqual(["ytimesy-ag-1111111122223333"]);
	});
});

describe("a deleted VM with no checkpoint", () => {
	it("is replaced from the snapshot instead of failing the turn", async () => {
		const gone = new Error("404 not found: vm gone-vm");
		const saved: string[] = [];
		const result = await executeSessionMachinePlan({
			machines: {
				snapshotEnvironment: async () => "snap-1",
				provisionSession: async (slug: string) => WorkspaceId(`vm-for-${slug}`),
				ensureRunning: async (id: string) => {
					if (id === "gone-vm") throw gone;
					return WorkspaceId(id);
				},
				exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
				writeTextFile: async () => {},
				rebindRetainedSession: async () => {},
			},
			sessionId: SESSION,
			sessionProviderRef: "gone-vm",
			replaceMissingReadOnly: true,
			restoreMissingWorkspace: async () => {
				throw new Error(
					"No checkpoint exists for the lost workspace; recovery stopped without discarding edits.",
				);
			},
			workspaceId: "ws-1",
			templateSnapshotId: "snap-1",
			templateProviderRef: "repo-vm",
			saveTemplateSnapshot: async () => undefined,
			saveSessionProviderRef: async (ref: string) => {
				saved.push(ref);
			},
		} as never);
		expect(result.planKind).toBe("recover-read-only");
		expect(result.missingWork).toEqual({ saved: "nothing" });
		expect(saved).toEqual([result.providerRef]);
	});
});

describe("provider start-queue overload", () => {
	const OVERLOADED = Object.assign(new Error("Workspace VM did not start."), {
		detail:
			"FreestyleApiError 429 INFRASTRUCTURE_OVERLOADED /v5/vms/vm-x/start: infrastructure overloaded: VM start capacity queue wait expired",
	});

	it("counts as a VM that cannot start, and is recognised as an overload", () => {
		expect(machineStartUnstartable(OVERLOADED)).toBe(true);
		expect(machineStartOverloaded(OVERLOADED)).toBe(true);
		expect(machineStartOverloaded(STUCK)).toBe(false);
	});

	it("is abandoned after one exhausted ladder over 45 s, not a two-minute streak", () => {
		const input = {
			firstFailureAt: new Date(0),
			failures: 1,
			windowMs: MACHINE_START_OVERLOAD_ABANDON_WINDOW_MS,
			minFailures: 1,
		};
		expect(machineStartAbandoned({ ...input, now: new Date(44_999) })).toBe(
			false,
		);
		expect(machineStartAbandoned({ ...input, now: new Date(45_000) })).toBe(
			true,
		);
	});

	it("makes no replacement while every shared slot is busy: the old VM keeps retrying", async () => {
		const f = fleet();
		await expect(
			executeSessionMachinePlan(
				f.input(START + WINDOW, {
					replacementSlot: { acquire: async () => null },
				}),
			),
		).rejects.toBe(STUCK);
		expect(f.calls.provisioned).toEqual([]);
		expect(f.calls.saved).toEqual([]);
	});

	it("releases its slot whether the copy succeeds or fails", async () => {
		const f = fleet();
		let released = 0;
		await executeSessionMachinePlan(
			f.input(START + WINDOW, {
				replacementSlot: {
					acquire: async () => async () => {
						released += 1;
					},
				},
			}),
		);
		expect(released).toBe(1);
	});

	it("swaps the chat's machine atomically: a turn that lost the race saves nothing", async () => {
		const f = fleet();
		const swaps: string[] = [];
		await expect(
			executeSessionMachinePlan(
				f.input(START + WINDOW, {
					swapSessionProviderRef: async (from: string, to: string) => {
						swaps.push(`${from}>${to}`);
						return false;
					},
				}),
			),
		).rejects.toThrow(/just replaced by another turn/);
		expect(swaps).toEqual(["stuck-vm>vm-for-ytimesy-ag-1111111122223333-r2"]);
		expect(f.calls.saved).toEqual([]);
		expect(f.calls.destroyed).toEqual([]);
	});
});

describe("the old VM keeps retrying while the copy is made", () => {
	it("the copy wins: the chat is swapped once, the old VM is neither destroyed nor left owning the chat", async () => {
		const f = fleet();
		const swaps: string[] = [];
		const result = await executeSessionMachinePlan(
			f.input(START + WINDOW, {
				swapSessionProviderRef: async (from: string, to: string) => {
					swaps.push(`${from}>${to}`);
					return true;
				},
			}),
		);
		expect(result.planKind).toBe("replace-unstartable");
		expect(swaps).toEqual(["stuck-vm>vm-for-ytimesy-ag-1111111122223333-r2"]);
		expect(f.calls.destroyed).toEqual([]);
	});

	it("the old VM wins: the chat keeps it, nothing is swapped, and the unbound copy is dropped", async () => {
		const f = fleet();
		let starts = 0;
		let copyStarted = false;
		let finishCopy: (id: string) => void = () => undefined;
		const slowMachines = {
			...f.api,
			// The copy is still being made when the old VM answers.
			provisionSession: async () =>
				new Promise<ReturnType<typeof WorkspaceId>>((resolve) => {
					copyStarted = true;
					finishCopy = (id) => resolve(WorkspaceId(id));
				}),
			// The first start fails (that is why a replacement is made); the retry made
			// alongside the copy succeeds.
			ensureRunning: async (id: string) => {
				starts += 1;
				if (starts === 1) throw STUCK;
				return WorkspaceId(id);
			},
		};
		let released = 0;
		let swapped = false;
		const result = await executeSessionMachinePlan(
			f.input(START + WINDOW, {
				machines: slowMachines,
				swapSessionProviderRef: async () => {
					swapped = true;
					return true;
				},
				replacementSlot: {
					acquire: async () => async () => {
						released += 1;
					},
				},
			}),
		);
		expect(result).toEqual({
			providerRef: "stuck-vm",
			planKind: "resume",
		});
		expect(swapped).toBe(false);
		expect(f.calls.saved).toEqual([]);
		await vi.waitFor(() => expect(copyStarted).toBe(true));
		finishCopy("vm-late-copy");
		await vi.waitFor(() => expect(f.calls.destroyed).toEqual(["vm-late-copy"]));
		expect(f.calls.destroyed).toEqual(["vm-late-copy"]);
		expect(released).toBe(1);
	});

	it("a failing old-VM retry does not win: the copy is used", async () => {
		const f = fleet();
		const result = await executeSessionMachinePlan(f.input(START + WINDOW));
		expect(result.planKind).toBe("replace-unstartable");
	});
});

describe("a machine that is slow to wake", () => {
	it("gives the chat a fresh one with its saved work, bound before it is used", async () => {
		const f = fleet();
		f.api.ensureRunning = async () => new Promise<never>(() => {});
		const put = vi.fn(async () => true);
		const swapped: string[] = [];
		const result = await executeSessionMachinePlan(
			f.input(START, {
				backup: { afterMs: 5, savedWork: async () => put },
				swapSessionProviderRef: async (from: string, to: string) => {
					swapped.push(`${from}>${to}`);
					return true;
				},
			}),
		);
		const fresh = "vm-for-ytimesy-ag-1111111122223333-r2";
		expect(result).toEqual({
			providerRef: fresh,
			planKind: "replace-unstartable",
			replacedProviderRef: "stuck-vm",
		});
		expect(put).toHaveBeenCalledWith(fresh);
		expect(f.calls.rebound).toEqual([`stuck-vm>${fresh}`]);
		expect(swapped).toEqual([`stuck-vm>${fresh}`]);
		// The old machine is never deleted.
		expect(f.calls.destroyed).toEqual([]);
	});
});
