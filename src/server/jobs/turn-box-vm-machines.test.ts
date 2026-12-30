import { describe, expect, it } from "vitest";
import { WorkspaceId } from "../../domain/ids";
import type { VmEnsureResponse } from "../../domain/turn-box-vm-protocol";
import type { GuestExec } from "../claude-box-tools/identity-machines";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { type BoxVmEdge, boxWorkspaceMachines } from "./turn-box-vm-machines";
import { boxTurnWorkspace } from "./turn-box-workspace";

function fakeWorld() {
	const world = {
		vm: "vm-1",
		paused: false,
		minted: 0,
		edgeCalls: [] as string[],
		guestCalls: [] as { token: string; command: string }[],
		now: 1_000,
		note: "hello",
		pinnedBase: "a".repeat(40) as string | null,
		ensureRequests: [] as unknown[],
	};
	const edge: BoxVmEdge = {
		ensure: async (request): Promise<VmEnsureResponse> => {
			world.edgeCalls.push("ensure");
			world.ensureRequests.push(request);
			world.paused = false; // the account key resumes it
			if (request.knownVm === world.vm && !request.remint)
				return { vm: world.vm, grant: null };
			world.minted += 1;
			return {
				vm: world.vm,
				grant: {
					token: `scoped-${world.vm}-${world.minted}`,
					linuxUser: "ubuntu",
					redactOnVm: false,
				},
			};
		},
		pause: async () => {
			world.edgeCalls.push("pause");
			world.paused = true;
			return "paused";
		},
		op: async (request) => {
			world.edgeCalls.push(request.op);
			return request.op === "snapshotEnvironment" ? { snapshotId: "snap" } : {};
		},
		release: async () => {
			world.edgeCalls.push("release");
		},
		plan: async () => {
			world.edgeCalls.push("plan");
			return {
				pinnedBase: world.pinnedBase,
				plannedDirectory: "/home/ubuntu/repo",
				hooksFile: { present: false as const },
			};
		},
	};
	const guest =
		(grant: { token: string }): GuestExec =>
		async (options) => {
			world.guestCalls.push({ token: grant.token, command: options.command });
			// A paused VM refuses before running anything (a 4xx), as the provider does.
			if (world.paused)
				throw Object.assign(new Error("paused"), { status: 409 });
			return { stdout: world.note, stderr: "", statusCode: 0 };
		};
	const machines = boxWorkspaceMachines({
		edge,
		guest,
		now: () => world.now,
	});
	return { world, machines };
}

describe("boxWorkspaceMachines", () => {
	it("satisfies the WorkspaceMachines interface", () => {
		const { machines } = fakeWorld();
		const asInterface: WorkspaceMachines = machines;
		expect(typeof asInterface.exec).toBe("function");
		// No account-key surface: identities are minted by the edge only.
		expect("boxToolIdentities" in machines).toBe(false);
	});

	it("costs one Worker request per turn, then none per tool call", async () => {
		const { world, machines } = fakeWorld();
		const vm = WorkspaceId("vm-1");
		expect((await machines.exec(vm, "ls")).stdout).toBe("hello");
		for (let call = 0; call < 20; call += 1) {
			await machines.exec(vm, `echo ${call}`);
			expect(await machines.readTextFile(vm, "/a")).toBe("hello");
			await machines.writeTextFile(vm, "/b", "text");
		}
		expect(world.edgeCalls).toEqual(["ensure"]);
		expect(world.guestCalls.length).toBeGreaterThan(60);
		// Every guest call used the one scoped token.
		expect(new Set(world.guestCalls.map((c) => c.token))).toEqual(
			new Set(["scoped-vm-1-1"]),
		);
	});

	it("asks for the machine once, not again at every step of a turn", async () => {
		const { world, machines } = fakeWorld();
		const vm = WorkspaceId("vm-1");
		for (let step = 0; step < 6; step += 1) {
			expect(await machines.ensureRunning(vm)).toBe("vm-1");
			await machines.exec(vm, "ls");
			world.now += 20_000;
		}
		expect(world.edgeCalls).toEqual(["ensure"]);
		// A long turn is still checked (its budget, its machine) now and then.
		world.now += 5 * 60_000;
		await machines.ensureRunning(vm);
		expect(world.edgeCalls).toEqual(["ensure", "ensure"]);
		// A machine we paused is always asked for.
		await machines.pause?.(vm);
		await machines.ensureRunning(vm);
		expect(world.edgeCalls).toEqual(["ensure", "ensure", "pause", "ensure"]);
	});

	it("gives a machine lost between two steps its replacement", async () => {
		const { world, machines } = fakeWorld();
		const step = () =>
			boxTurnWorkspace(machines).workspace(
				machines,
				{ id: "chat", providerRef: "vm-1" } as never,
				new AbortController().signal,
			)();
		world.note = "/home/ubuntu/repo";
		expect((await step()).vm).toBe("vm-1");
		world.vm = "vm-2";
		world.paused = true; // the old one answers nothing any more
		const next = await step();
		expect(next.vm).toBe("vm-2");
		expect(next.replacedFrom).toBe("vm-1");
	});

	it("shares one ensure between concurrent first calls", async () => {
		const { world, machines } = fakeWorld();
		const vm = WorkspaceId("vm-1");
		await Promise.all([
			machines.exec(vm, "a"),
			machines.exec(vm, "b"),
			machines.readTextFile(vm, "/c"),
		]);
		expect(world.edgeCalls).toEqual(["ensure"]);
	});

	it("resumes through the edge before the tool call after its own pause", async () => {
		const { world, machines } = fakeWorld();
		const vm = WorkspaceId("vm-1");
		await machines.exec(vm, "first");
		await machines.pause?.(vm);
		expect(world.paused).toBe(true);
		expect(await machines.isRunning(vm)).toBe(false);
		// Not a single guest command reaches the paused VM.
		const before = world.guestCalls.length;
		expect((await machines.exec(vm, "second")).exitCode).toBe(0);
		expect(world.guestCalls.length).toBe(before + 1);
		// One pause plus one resume: two edge requests for the whole cycle.
		expect(world.edgeCalls).toEqual(["ensure", "pause", "ensure"]);
		expect(world.minted).toBe(1);
	});

	it("asks the edge to resume once when the idle timeout paused it, then retries", async () => {
		const { world, machines } = fakeWorld();
		const vm = WorkspaceId("vm-1");
		await machines.exec(vm, "first");
		world.paused = true; // the provider's own idle timeout
		expect((await machines.exec(vm, "after")).stdout).toBe("hello");
		expect(world.edgeCalls).toEqual(["ensure", "ensure"]);
		expect(world.minted).toBe(1);
	});

	it("does not retry forever: a revoked token fails the call", async () => {
		const machines = boxWorkspaceMachines({
			edge: {
				ensure: async () => ({
					vm: "vm-1",
					grant: { token: "t", linuxUser: "u", redactOnVm: false },
				}),
				pause: async () => "skipped",
				op: async () => ({}),
				release: async () => {},
				plan: async () => ({
					pinnedBase: null,
					plannedDirectory: null,
					hooksFile: null,
				}),
			},
			guest: () => async () => {
				throw Object.assign(new Error("revoked"), { status: 401 });
			},
		});
		await expect(machines.exec(WorkspaceId("vm-1"), "x")).rejects.toThrow(
			/refused/,
		);
	});

	it("routes account-key operations through the edge and refuses account-wide ones", async () => {
		const { world, machines } = fakeWorld();
		const vm = WorkspaceId("vm-1");
		await machines.exec(vm, "first");
		await machines.keepAwakeForBackground?.(vm);
		await machines.settleIdleTimeout?.(vm);
		expect(await machines.snapshotEnvironment(vm, "env")).toBe("snap");
		expect(world.edgeCalls).toEqual([
			"ensure",
			"keepAwakeForBackground",
			"settleIdleTimeout",
			"snapshotEnvironment",
		]);
		await expect(machines.destroy(vm)).rejects.toThrow(/not available/);
		await expect(machines.provisionSession("s", "snap")).rejects.toThrow(
			/not available/,
		);
		await expect(machines.exposeHttp(vm, 80, "x")).rejects.toThrow(
			/not available/,
		);
	});

	it("follows a replaced VM, with a new token, and refuses the lost VM's id", async () => {
		const { world, machines } = fakeWorld();
		await machines.exec(WorkspaceId("vm-1"), "first");
		world.vm = "vm-2";
		world.now += 5 * 60_000;
		const replaced = await machines.ensureRunning(WorkspaceId("vm-1"));
		expect(replaced).toBe("vm-2");
		await machines.exec(WorkspaceId("vm-2"), "on the new one");
		expect(world.guestCalls.at(-1)?.token).toBe("scoped-vm-2-2");
		await expect(machines.exec(WorkspaceId("vm-1"), "old")).rejects.toThrow(
			/only the chat's own machine/,
		);
	});

	it("releases the identity through the edge", async () => {
		const { world, machines } = fakeWorld();
		await machines.release();
		expect(world.edgeCalls).toEqual(["release"]);
	});
});

describe("a new chat's plan", () => {
	it("asks the edge once however many callers want it", async () => {
		const { world, machines } = fakeWorld();
		const [a, b] = await Promise.all([machines.plan(), machines.plan()]);
		await machines.plan();
		expect(a).toEqual(b);
		expect(world.edgeCalls.filter((call) => call === "plan")).toHaveLength(1);
	});

	it("sends the planned commit with the first ensure, so the checkout lands on it", async () => {
		const { world, machines } = fakeWorld();
		await machines.plan();
		await machines.ensureRunning(WorkspaceId("pending"));
		expect(world.ensureRequests[0]).toMatchObject({
			pinnedBase: "a".repeat(40),
		});
	});

	it("sends no commit when there is no plan, or once the machine is known", async () => {
		const { world, machines } = fakeWorld();
		await machines.ensureRunning(WorkspaceId("pending"));
		world.now += 5 * 60_000;
		await machines.ensureRunning(WorkspaceId("vm-1"));
		expect(world.ensureRequests).toHaveLength(2);
		for (const request of world.ensureRequests)
			expect(request).not.toHaveProperty("pinnedBase");
		const second = fakeWorld();
		await second.machines.plan();
		await second.machines.ensureRunning(WorkspaceId("pending"));
		second.world.now += 5 * 60_000;
		await second.machines.ensureRunning(WorkspaceId("vm-1"));
		expect(second.world.ensureRequests[1]).not.toHaveProperty("pinnedBase");
	});
});
