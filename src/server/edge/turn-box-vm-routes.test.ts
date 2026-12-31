import { describe, expect, it, vi } from "vitest";
import {
	DISK_FULL_MESSAGE,
	DISK_FULL_REFUSAL,
	WorkspaceDiskFull,
} from "#/domain/workspace-disk";
import {
	generateTurnBoxKeyPair,
	issueTurnBoxGrant,
	TurnBoxReplayGuard,
} from "../../domain/turn-box-grant";
import { TURN_BOX_PATHS } from "../../domain/turn-box-protocol";
import { TURN_BOX_VM_PATHS } from "../../domain/turn-box-vm-protocol";
import type { ApiTurn } from "../adapters/api-turns";
import { turnSpan } from "../services/turn-timing";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { routeTurnBoxEdge, type TurnBoxEdgeOps } from "./turn-box-routes";
import type { TurnBoxVmOps } from "./turn-box-vm-routes";

const TURN = {
	id: "22222222-2222-4222-8222-222222222222",
	session_id: "11111111-1111-4111-8111-111111111111",
	user_id: "user-1",
	lease_id: "33333333-3333-4333-8333-333333333333",
	state: "running",
	items_from: "item-start",
} as unknown as ApiTurn;
/** The Freestyle account key: held by the edge's machines only. */
const ACCOUNT_KEY = "fsk-ACCOUNT-KEY-never-on-a-box";
const NOW = 1_000_000;

async function vmEdge(
	options: {
		users?: string;
		secrets?: boolean;
		admit?: Awaited<ReturnType<TurnBoxVmOps["admit"]>>;
		vm?: string;
		/** The edge can hand a turn back to its chat's object. */
		handOff?: boolean;
		/** Writing the project's secrets file fails. */
		secretsFail?: boolean;
		/** The VM cannot redact secrets itself (its probe finds no filter). */
		noRedaction?: boolean;
		/** The provider grants no identities (an EC2 machine): mint answers nothing. */
		noGrant?: boolean;
		/** Replaces the preparation: told when the VM runs, before its checkout. */
		prepare?: (
			hooks: Parameters<TurnBoxVmOps["prepare"]>[1],
			events: string[],
		) => Promise<string>;
		/** Each turn check takes this long (ms) and is logged as it starts and ends. */
		checkMs?: number;
		/** What `vm.plan` answers (default: nothing known). */
		plan?: Awaited<ReturnType<TurnBoxVmOps["plan"]>>;
	} = {},
) {
	const keys = await generateTurnBoxKeyPair();
	const state = {
		running: true,
		cancel: false,
		vm: options.vm ?? "vm-1",
		identity: null as string | null,
		minted: [] as string[],
		revoked: [] as string[],
		ops: [] as string[],
		paused: 0,
		requests: [] as string[],
		responses: [] as string[],
		prepared: 0,
		handedOff: [] as string[],
		loads: [] as string[],
		events: [] as string[],
		secretsWritten: [] as string[],
		pinnedBases: [] as (string | null)[],
	};
	const check = async <T>(name: string, value: () => T): Promise<T> => {
		if (!options.checkMs) return value();
		state.events.push(`start ${name}`);
		await new Promise((resolve) => setTimeout(resolve, options.checkMs));
		state.events.push(`end ${name}`);
		return value();
	};
	const machines = {
		// The account key is in scope here, as in the real machines.
		accountKey: ACCOUNT_KEY,
		ensureRunning: async (vm: string) => vm,
		exec: async (_vm: string, command: string) =>
			command === "id -un"
				? { exitCode: 0, stdout: "ubuntu\n", stderr: "" }
				: // The redaction probe: a marker the filter prints on stderr.
					{
						exitCode: 0,
						stdout: "",
						stderr: options.noRedaction ? "" : "\nytimesy-vm-redaction:0\n",
					},
		keepAwakeForBackground: async () => {
			state.ops.push("keepAwake");
		},
		settleIdleTimeout: async () => {
			state.ops.push("settle");
		},
		applyNetworkPolicy: async () => {
			state.ops.push("policy");
		},
		snapshotEnvironment: async () => {
			state.ops.push("snapshot");
			return "snap-1";
		},
		boxToolIdentities: {
			mint: async (
				_vm: string,
				_user: string,
				record: (id: string) => Promise<boolean>,
			) => {
				if (options.noGrant) return null;
				const id = `identity-${state.minted.length + 1}`;
				state.events.push(`mint ${_vm}`);
				if (!(await record(id))) return null;
				state.minted.push(id);
				return { identityId: id, token: `scoped-token-${id}` };
			},
			revoke: async (id: string) => {
				state.revoked.push(id);
			},
		},
	} as unknown as WorkspaceMachines;
	const vm: TurnBoxVmOps = {
		machines,
		prepare: async (_turn, hooks) => {
			state.prepared += 1;
			state.pinnedBases.push(hooks?.pinnedBase ?? null);
			if (options.prepare) return options.prepare(hooks, state.events);
			return state.vm;
		},
		plan: async () => {
			state.events.push("plan");
			return (
				options.plan ?? {
					pinnedBase: null,
					plannedDirectory: null,
					hooksFile: null,
				}
			);
		},
		currentVm: async () => state.vm,
		admit: async () => options.admit ?? { ok: true },
		hasRuntimeSecrets: async () => options.secrets === true,
		writeSecrets: async (_turn, vmId) => {
			state.events.push(`secrets ${vmId}`);
			state.secretsWritten.push(vmId);
			if (options.secretsFail) throw new Error("the VM refused the file");
		},
		identityStore: () => ({
			current: async () => state.identity,
			record: async (id) => {
				if (state.identity) return false;
				state.identity = id;
				return true;
			},
			clear: async (id) => {
				if (state.identity === id) state.identity = null;
			},
		}),
		pause: async () => {
			state.paused += 1;
			return "paused";
		},
	};
	const holds = (grant: {
		turnId: string;
		leaseId: string;
		userId: string;
		sessionId: string;
	}) =>
		state.running &&
		grant.turnId === TURN.id &&
		grant.leaseId === TURN.lease_id &&
		grant.userId === TURN.user_id &&
		grant.sessionId === TURN.session_id;
	const ops = {
		boxActive: () => check("boxActive", () => true),
		loadOwned: async (grant: Parameters<typeof holds>[0]) => {
			state.loads.push("full");
			return holds(grant) ? TURN : null;
		},
		loadOwnedIdentity: (grant: Parameters<typeof holds>[0]) =>
			check("identity", () => {
				state.loads.push("identity");
				return holds(grant) ? TURN : null;
			}),
		cancelRequested: () => check("cancel", () => state.cancel),
		finalize: async () => "completed" as const,
		...(options.handOff
			? {
					handToObject: async (turn: { id: string }) => {
						state.handedOff.push(turn.id);
					},
				}
			: {}),
	} as unknown as TurnBoxEdgeOps;
	const replay = new TurnBoxReplayGuard();
	const fetchEdge = async (
		path: string,
		token: string | null,
		body: unknown = {},
	) => {
		const response = await routeTurnBoxEdge(
			new Request(`https://edge.test${path}`, {
				method: "POST",
				headers: {
					...(token ? { authorization: `Bearer ${token}` } : {}),
					"content-type": "application/json",
				},
				body: JSON.stringify(body),
			}),
			{
				publicKey: keys.publicKey,
				privateKey: keys.privateKey,
				boxUsers: new Set((options.users ?? "user-1").split(",")),
				ops,
				vm,
				replay,
				forwardSocket: async () => new Response(null, { status: 500 }),
				now: () => NOW,
				log: () => {},
			},
		);
		state.requests.push(path);
		const text = await response.text();
		state.responses.push(text);
		return { status: response.status, body: text ? JSON.parse(text) : null };
	};
	const grant = (
		over: Partial<
			Record<"userId" | "sessionId" | "turnId" | "leaseId", string>
		> = {},
	) =>
		issueTurnBoxGrant(
			keys.privateKey,
			{
				userId: TURN.user_id,
				sessionId: TURN.session_id,
				turnId: TURN.id,
				leaseId: TURN.lease_id as string,
				boxId: "box-a",
				...over,
			},
			NOW,
		);
	return { state, fetchEdge, grant };
}

describe("vm/* endpoints", () => {
	it("needs a grant, and refuses another user, chat, turn or lease", async () => {
		const edge = await vmEdge({ users: "*" });
		expect((await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, null)).status).toBe(
			401,
		);
		expect(
			(await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, "ytbg1.x.y")).status,
		).toBe(401);
		for (const over of [
			{ userId: "user-2" },
			{ sessionId: "99999999-9999-4999-8999-999999999999" },
			{ turnId: "99999999-9999-4999-8999-999999999999" },
			{ leaseId: "99999999-9999-4999-8999-999999999999" },
		]) {
			const response = await edge.fetchEdge(
				TURN_BOX_VM_PATHS.ensure,
				await edge.grant(over),
			);
			expect(response.status).toBe(409);
			expect(response.body).toEqual({ error: "lease-lost" });
		}
		expect(edge.state.minted).toEqual([]);
		expect(edge.state.prepared).toBe(0);
	});

	it("is off (404) for a user outside YTIMESY_BOX_TURN_USERS", async () => {
		const edge = await vmEdge({ users: "someone-else" });
		const response = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(response.status).toBe(404);
		expect(edge.state.minted).toEqual([]);
	});

	/** A turn whose machine takes `wakeMs` to run and `readyMs` more to be usable. */
	async function slowMachine(wakeMs: number, readyMs: number | "fails") {
		const said: string[] = [];
		let preparing = () => {};
		const started = new Promise<void>((resolve) => {
			preparing = resolve;
		});
		const edge = await vmEdge({
			prepare: async (hooks) => {
				hooks?.onExistingMachine?.({
					begin: async () => void said.push("begin"),
					end: async () => void said.push("end"),
				});
				const awake = new Promise((resolve) => setTimeout(resolve, wakeMs));
				preparing();
				await awake;
				if (readyMs === "fails") throw new Error("no machine");
				hooks?.onRunning?.("vm-1");
				await new Promise((resolve) => setTimeout(resolve, readyMs));
				return "vm-1";
			},
		});
		const token = await edge.grant();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const response = edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token);
		await started;
		return { said, response };
	}

	it("says that a chat's machine is waking from the wake itself until the machine is usable", async () => {
		// Production 2026-12-29: a wake of 40 s and 65 s more until the first
		// command answered, with nothing on the screen.
		try {
			const { said, response } = await slowMachine(40_000, 34_000);
			await vi.advanceTimersByTimeAsync(1_000);
			expect(said).toEqual([]);
			await vi.advanceTimersByTimeAsync(2_000);
			expect(said).toEqual(["begin"]);
			await vi.advanceTimersByTimeAsync(60_000);
			expect(said).toEqual(["begin"]);
			await vi.advanceTimersByTimeAsync(20_000);
			expect((await response).status).toBe(200);
			expect(said).toEqual(["begin", "end"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("clears the waking message when the machine cannot start", async () => {
		try {
			const { said, response } = await slowMachine(3_000, "fails");
			await vi.advanceTimersByTimeAsync(4_000);
			expect((await response).status).toBe(503);
			expect(said).toEqual(["begin", "end"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("reads the turn's identity alone, never its messages and items (Postgres egress)", async () => {
		const edge = await vmEdge();
		const token = await edge.grant();
		await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token);
		await edge.fetchEdge(TURN_BOX_VM_PATHS.release, token);
		expect(edge.state.loads).toEqual(["identity", "identity"]);
	});

	it("mints the scoped identity once, and again only on remint or a replaced VM", async () => {
		const edge = await vmEdge();
		const token = await edge.grant();
		const first = await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token);
		expect(first.status).toBe(200);
		expect(first.body).toEqual({
			vm: "vm-1",
			grant: {
				token: "scoped-token-identity-1",
				linuxUser: "ubuntu",
				redactOnVm: false,
			},
		});
		const again = await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token, {
			knownVm: "vm-1",
		});
		expect(again.body).toEqual({ vm: "vm-1", grant: null });
		expect(edge.state.minted).toEqual(["identity-1"]);
		// The box lost its token: the old identity goes, a new one is minted.
		const reminted = await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token, {
			knownVm: "vm-1",
			remint: true,
		});
		expect(reminted.body.grant.token).toBe("scoped-token-identity-2");
		expect(edge.state.revoked).toEqual(["identity-1"]);
		// The chat's VM was replaced: the identity naming the lost VM goes.
		edge.state.vm = "vm-2";
		const replaced = await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token, {
			knownVm: "vm-1",
		});
		expect(replaced.body.vm).toBe("vm-2");
		expect(replaced.body.grant.token).toBe("scoped-token-identity-3");
		expect(edge.state.revoked).toEqual(["identity-1", "identity-2"]);
	});

	it("revokes the identity at finalize, on Stop, and via release", async () => {
		for (const end of ["finalize", "cancel", "release"] as const) {
			const edge = await vmEdge();
			const token = await edge.grant();
			await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token);
			expect(edge.state.revoked).toEqual([]);
			if (end === "finalize")
				await edge.fetchEdge(TURN_BOX_PATHS.finalize, token, {
					state: "completed",
					from: "item-start",
					items: [{ id: "item-start" }],
				});
			else if (end === "cancel") {
				edge.state.cancel = true;
				const stopped = await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token);
				expect(stopped.status).toBe(409);
				expect(stopped.body.error).toBe("cancelled");
			} else await edge.fetchEdge(TURN_BOX_VM_PATHS.release, token);
			expect(edge.state.revoked).toEqual(["identity-1"]);
			expect(edge.state.identity).toBeNull();
		}
	});

	it("refuses with lease loss (no new identity) once the lease moved", async () => {
		const edge = await vmEdge();
		const token = await edge.grant();
		await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token);
		edge.state.running = false;
		const lost = await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token, {
			remint: true,
		});
		expect(lost.status).toBe(409);
		expect(edge.state.minted).toEqual(["identity-1"]);
		// The old lease never revokes a successor's identity; the cron sweep
		// (staleTurnBoxToolIdentities) deletes the stale one.
		expect(edge.state.revoked).toEqual([]);
	});

	it("serves a project with runtime secrets: the edge writes the secrets file, then the VM redacts its own output", async () => {
		const edge = await vmEdge({ secrets: true });
		const granted = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(granted.status).toBe(200);
		expect(granted.body.grant.redactOnVm).toBe(true);
		expect(edge.state.secretsWritten).toEqual(["vm-1"]);
		expect(edge.state.handedOff).toEqual([]);
		// The file is on the VM before the identity is minted (the redaction
		// probe reads it), whatever the order the VM's start reported.
		expect(edge.state.events.indexOf("secrets vm-1")).toBeLessThan(
			edge.state.events.indexOf("mint vm-1"),
		);
		expect(JSON.stringify(edge.state.responses)).not.toContain("API_KEY");
	});

	it("a chat's first turn on a fresh VM mints its identity after the secrets file, never on the running VM alone", async () => {
		const edge = await vmEdge({
			secrets: true,
			prepare: async (hooks, events) => {
				hooks?.onRunning?.("vm-fresh");
				events.push("checkout");
				return "vm-fresh";
			},
		});
		const granted = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(granted.status).toBe(200);
		expect(edge.state.events).toEqual([
			"checkout",
			"secrets vm-fresh",
			"mint vm-fresh",
		]);
	});

	it("without runtime secrets the identity is still minted as soon as the VM runs, and no secrets file is written", async () => {
		const edge = await vmEdge({
			prepare: async (hooks, events) => {
				hooks?.onRunning?.("vm-fresh");
				events.push("checkout");
				return "vm-fresh";
			},
		});
		await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, await edge.grant());
		expect(edge.state.secretsWritten).toEqual([]);
		expect(edge.state.events).toContain("mint vm-fresh");
	});

	it("a secrets file that cannot be written fails the ensure and mints nothing", async () => {
		const edge = await vmEdge({ secrets: true, secretsFail: true });
		const failed = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(failed.status).toBe(503);
		expect(edge.state.minted).toEqual([]);
	});

	it("hands a turn whose VM cannot redact its output (no filter) to its chat's object: the one case that stays in an object", async () => {
		const blind = await vmEdge({
			secrets: true,
			noRedaction: true,
			handOff: true,
		});
		const refused = await blind.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await blind.grant(),
		);
		expect(refused.status).toBe(409);
		expect(refused.body).toEqual({ error: "lease-lost" });
		expect(blind.state.handedOff).toEqual([TURN.id]);
		expect(blind.state.minted).toEqual([]);
	});

	it("hands a turn whose machine Freestyle refused for capacity to its chat's object, which can place it on EC2; any other failure is still a 503", async () => {
		// 2026-12-05 (stage Z): 55 box turns waited the whole 90 second start ladder against Freestyle's account limit
		// and failed with "unavailable", although the chat's object falls back to EC2 or queues calmly.
		const refusal = Object.assign(
			new Error("Could not provision a workspace."),
			{
				name: "WorkspaceProvisionError",
				detail:
					"FreestyleApiError 429 LIMIT_EXCEEDED /v5/vms: Account resource limit exceeded",
			},
		);
		const full = await vmEdge({
			handOff: true,
			prepare: async () => {
				throw refusal;
			},
		});
		const handed = await full.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await full.grant(),
		);
		expect(handed.status).toBe(409);
		expect(handed.body).toEqual({ error: "lease-lost" });
		expect(full.state.handedOff).toEqual([TURN.id]);
		const broken = await vmEdge({
			handOff: true,
			prepare: async () => {
				throw new Error("something else broke");
			},
		});
		const failed = await broken.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await broken.grant(),
		);
		expect(failed.status).toBe(503);
		expect(broken.state.handedOff).toEqual([]);
	});

	// Production 2026-12-24: the box repeated such a start for 15 minutes.
	it("says when a start is refused for a reason that waiting does not change, and only then", async () => {
		const ensure = async (detail: string, message = "Could not provision.") => {
			const edge = await vmEdge({
				prepare: async () => {
					throw Object.assign(new Error(message), {
						name: "WorkspaceProvisionError",
						detail,
					});
				},
			});
			return edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, await edge.grant());
		};
		const refused = await ensure(
			"Owned snapshot resources cannot be verified before spending",
		);
		expect(refused.status).toBe(503);
		expect(refused.body).toMatchObject({ reason: "start-refused" });
		for (const passing of [
			await ensure("502 bad gateway"),
			await ensure(
				"snapshot not found",
				"This project's workspace environment is being rebuilt",
			),
		]) {
			expect(passing.status).toBe(503);
			expect(passing.body).not.toMatchObject({ reason: "start-refused" });
		}
	});

	it("says that the machine's disk is full, however the preparation wrapped it", async () => {
		const edge = await vmEdge({
			prepare: async () => {
				throw new Error("An error occurred", {
					cause: new WorkspaceDiskFull(),
				});
			},
		});
		const refused = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(refused.status).toBe(503);
		expect(refused.body).toEqual({
			error: "unavailable",
			reason: DISK_FULL_REFUSAL,
			message: DISK_FULL_MESSAGE,
		});
	});

	it("hands a turn on a machine that grants no identity (EC2) to its chat's object, which serves the tools; without a handoff it is a 503", async () => {
		const ec2 = await vmEdge({ noGrant: true, handOff: true });
		const handed = await ec2.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await ec2.grant(),
		);
		expect(handed.status).toBe(409);
		expect(handed.body).toEqual({ error: "lease-lost" });
		expect(ec2.state.handedOff).toEqual([TURN.id]);
		const alone = await vmEdge({ noGrant: true });
		const refused = await alone.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await alone.grant(),
		);
		expect(refused.status).toBe(503);
	});

	it("is refused by admission before the VM starts or an identity is minted", async () => {
		const edge = await vmEdge({
			admit: { ok: false, reason: "usage-window", message: "Window used up." },
		});
		const response = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(response.status).toBe(429);
		expect(response.body).toEqual({
			error: "admission",
			reason: "usage-window",
			message: "Window used up.",
		});
		expect(edge.state.prepared).toBe(0);
		expect(edge.state.minted).toEqual([]);
	});

	it("serves pause and account-key operations for the chat's own VM only", async () => {
		const edge = await vmEdge();
		const token = await edge.grant();
		const pause = await edge.fetchEdge(TURN_BOX_VM_PATHS.pause, token, {
			vm: "vm-1",
			toolsRunning: 0,
			quietSince: 5,
		});
		expect(pause.body).toEqual({ result: "paused" });
		const wrong = await edge.fetchEdge(TURN_BOX_VM_PATHS.op, token, {
			op: "keepAwakeForBackground",
			vm: "someone-elses-vm",
		});
		expect(wrong.status).toBe(409);
		expect(wrong.body).toEqual({ error: "wrong-vm" });
		for (const op of ["keepAwakeForBackground", "settleIdleTimeout"])
			expect(
				(await edge.fetchEdge(TURN_BOX_VM_PATHS.op, token, { op, vm: "vm-1" }))
					.status,
			).toBe(200);
		const snapshot = await edge.fetchEdge(TURN_BOX_VM_PATHS.op, token, {
			op: "snapshotEnvironment",
			vm: "vm-1",
			slug: "env",
		});
		expect(snapshot.body).toEqual({ ok: true, snapshotId: "snap-1" });
		// An operation outside the allowlist is a bad request, never run.
		const destroy = await edge.fetchEdge(TURN_BOX_VM_PATHS.op, token, {
			op: "destroy",
			vm: "vm-1",
		});
		expect(destroy.status).toBe(400);
		expect(edge.state.ops).toEqual(["keepAwake", "settle", "snapshot"]);
	});

	it("checks the lease, the box and Stop together, in one round trip's time", async () => {
		const edge = await vmEdge({ checkMs: 20 });
		const response = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(response.status).toBe(200);
		const firstEnd = edge.state.events.findIndex((e) => e.startsWith("end "));
		const starts = edge.state.events.slice(0, firstEnd);
		expect(starts).toEqual(
			expect.arrayContaining([
				"start identity",
				"start boxActive",
				"start cancel",
			]),
		);
	});

	it("still refuses in order: lease lost first, then a revoked box, then Stop", async () => {
		const edge = await vmEdge({ checkMs: 1 });
		edge.state.cancel = true;
		const lost = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant({ leaseId: "99999999-9999-4999-8999-999999999999" }),
		);
		expect(lost.body).toEqual({ error: "lease-lost" });
		const stopped = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(stopped.body).toEqual({ error: "cancelled" });
		expect(edge.state.prepared).toBe(0);
	});

	it("mints the identity as soon as the VM runs, while its checkout is still being prepared", async () => {
		let finishCheckout = () => {};
		const edge = await vmEdge({
			prepare: async (hooks, events) => {
				hooks?.onRunning?.("vm-1");
				await new Promise<void>((resolve) => {
					finishCheckout = resolve;
				});
				events.push("checkout done");
				return "vm-1";
			},
		});
		const answering = edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		await vi.waitFor(() => expect(edge.state.events).toContain("mint vm-1"));
		finishCheckout();
		const answered = await answering;
		expect(answered.status).toBe(200);
		expect(answered.body.grant.token).toBe("scoped-token-identity-1");
		expect(edge.state.events.indexOf("mint vm-1")).toBeLessThan(
			edge.state.events.indexOf("checkout done"),
		);
		expect(edge.state.minted).toEqual(["identity-1"]);
	});

	it("mints again for the VM the preparation ended on when it was replaced after it ran", async () => {
		const edge = await vmEdge({
			prepare: async (hooks) => {
				hooks?.onRunning?.("vm-old");
				return "vm-new";
			},
		});
		const answered = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(answered.status).toBe(200);
		expect(answered.body.vm).toBe("vm-new");
		expect(edge.state.events.filter((e) => e.startsWith("mint "))).toEqual([
			"mint vm-old",
			"mint vm-new",
		]);
		// The early identity was deleted before the new one was minted.
		expect(edge.state.revoked).toEqual(["identity-1"]);
		expect(edge.state.identity).toBe("identity-2");
	});

	it("logs the parts inside the preparation, and that it failed when it did", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const edge = await vmEdge({
			prepare: async () => {
				await turnSpan("ws:checkout", async () => {});
				throw new Error("no machine");
			},
		});
		const answered = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.ensure,
			await edge.grant(),
		);
		expect(answered.status).toBe(503);
		const lines = info.mock.calls.filter(([tag]) => tag === "box-vm-ensure");
		expect(lines).toHaveLength(1);
		const line = JSON.parse(lines[0][1] as string);
		expect(line.outcome).toBe("failed");
		expect(line.phases.end).toEqual(expect.any(Number));
		expect(line.spans["ws:checkout"]).toEqual([
			expect.any(Number),
			expect.any(Number),
		]);
	});

	it("logs where a vm/ensure spent its time: phase names and milliseconds only", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const edge = await vmEdge({
			prepare: async (hooks) => {
				hooks?.onPhase?.("workspaceBound");
				hooks?.onRunning?.("vm-1");
				hooks?.onPhase?.("checkoutPrepared");
				hooks?.onPhase?.("baselinesSet");
				return "vm-1";
			},
		});
		await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, await edge.grant());
		const lines = info.mock.calls.filter(([tag]) => tag === "box-vm-ensure");
		expect(lines).toHaveLength(1);
		const line = JSON.parse(lines[0][1] as string);
		expect(line.turn).toBe(TURN.id);
		expect(Object.keys(line.phases)).toEqual([
			"checked",
			"admitted",
			"workspaceBound",
			"running",
			"checkoutPrepared",
			"baselinesSet",
			"prepared",
			"granted",
		]);
		for (const value of Object.values(line.phases))
			expect(typeof value).toBe("number");
		expect(JSON.stringify(line)).not.toContain("scoped-token");
		info.mockRestore();
	});

	it("never sends the Freestyle account key to the box", async () => {
		const edge = await vmEdge({ secrets: true });
		const token = await edge.grant();
		await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token);
		await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, token, { knownVm: "vm-1" });
		await edge.fetchEdge(TURN_BOX_VM_PATHS.pause, token, {
			vm: "vm-1",
			toolsRunning: 0,
			quietSince: 5,
		});
		await edge.fetchEdge(TURN_BOX_VM_PATHS.op, token, {
			op: "snapshotEnvironment",
			vm: "vm-1",
			slug: "env",
		});
		await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, null);
		await edge.fetchEdge(TURN_BOX_VM_PATHS.release, token);
		expect(edge.state.responses.length).toBeGreaterThan(5);
		for (const body of edge.state.responses) {
			expect(body).not.toContain(ACCOUNT_KEY);
			expect(body).not.toMatch(/fsk-/i);
		}
	});
});

describe("vm/plan", () => {
	const PLAN = {
		pinnedBase: "d".repeat(40),
		plannedDirectory: "/home/ubuntu/repo",
		hooksFile: { present: true as const, text: "{}" },
	};

	it("answers a new chat's plan without starting a VM or minting anything", async () => {
		const edge = await vmEdge({ plan: PLAN });
		const response = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.plan,
			await edge.grant(),
		);
		expect(response.status).toBe(200);
		expect(response.body).toEqual(PLAN);
		expect(edge.state.prepared).toBe(0);
		expect(edge.state.minted).toEqual([]);
	});

	it("needs the turn's grant like every vm route", async () => {
		const edge = await vmEdge({ plan: PLAN });
		expect((await edge.fetchEdge(TURN_BOX_VM_PATHS.plan, null)).status).toBe(
			401,
		);
		const refused = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.plan,
			await edge.grant({ leaseId: "99999999-9999-4999-8999-999999999999" }),
		);
		expect(refused.status).toBe(409);
	});

	it("refuses a body with extra fields", async () => {
		const edge = await vmEdge({ plan: PLAN });
		const response = await edge.fetchEdge(
			TURN_BOX_VM_PATHS.plan,
			await edge.grant(),
			{ extra: 1 },
		);
		expect(response.status).toBe(400);
	});

	it("hands the planned commit on to the preparation, so the checkout lands on it", async () => {
		const edge = await vmEdge();
		await edge.fetchEdge(TURN_BOX_VM_PATHS.ensure, await edge.grant(), {
			pinnedBase: PLAN.pinnedBase,
		});
		expect(edge.state.pinnedBases).toEqual([PLAN.pinnedBase]);
		const without = await vmEdge();
		await without.fetchEdge(TURN_BOX_VM_PATHS.ensure, await without.grant());
		expect(without.state.pinnedBases).toEqual([null]);
	});
});
