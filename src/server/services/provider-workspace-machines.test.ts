import { describe, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import {
	MachineOperationUnavailable,
	type MachineProviderKind,
} from "#/domain/machine-provider";
import { providerDispatchingWorkspaceMachines } from "./provider-workspace-machines";
import type { WorkspaceMachines } from "./workspace-machines";

function fakeMachines(name: string, options: { full?: boolean } = {}) {
	const calls: string[] = [];
	const note =
		(method: string, value: unknown = undefined) =>
		async (...args: unknown[]) => {
			calls.push(
				`${method}:${args.filter((arg) => typeof arg === "string").join(",")}`,
			);
			return value;
		};
	const machines: WorkspaceMachines = {
		createProofWorkspace: note("createProofWorkspace") as never,
		destroySnapshot: note("destroySnapshot") as never,
		exec: note("exec", { exitCode: 0, stdout: name, stderr: "" }) as never,
		writeTextFile: note("writeTextFile") as never,
		readTextFile: note("readTextFile", name) as never,
		destroy: note("destroy") as never,
		ensureRunning: (async (id: WorkspaceId) => {
			calls.push(`ensureRunning:${id}`);
			return id;
		}) as never,
		isRunning: note("isRunning", true) as never,
		exposeHttp: note("exposeHttp", `https://${name}`) as never,
		destroyOrphans: note("destroyOrphans", []) as never,
		snapshotEnvironment: note("snapshotEnvironment", `${name}-snap`) as never,
		provisionSession: (async (slug: string) => {
			calls.push(`provisionSession:${slug}`);
			return WorkspaceId(slug);
		}) as never,
		...(options.full
			? {
					pause: note("pause") as never,
					readFile: note("readFile", new Uint8Array([1])) as never,
					forkWorkspace: (async (source: WorkspaceId, slug: string) => {
						calls.push(`forkWorkspace:${source},${slug}`);
						return { vm: WorkspaceId(slug), forkMs: 1 };
					}) as never,
					keepAwakeForBackground: note("keepAwakeForBackground") as never,
					settleIdleTimeout: note("settleIdleTimeout") as never,
					runCapability: note("runCapability") as never,
					applyNetworkPolicy: note("applyNetworkPolicy") as never,
					restoreRetainedSession: note(
						"restoreRetainedSession",
						"restored",
					) as never,
					rebindRetainedSession: note("rebindRetainedSession") as never,
					replacementSessionSlug: note(
						"replacementSessionSlug",
						"slug-r9",
					) as never,
					publishHttpRoute: note("publishHttpRoute") as never,
					listHttpRoutes: note("listHttpRoutes", []) as never,
					withdrawHttpRoutes: note("withdrawHttpRoutes", 0) as never,
					ensureEdgeAuthorizer: note("ensureEdgeAuthorizer", "auth") as never,
					boxToolIdentities: {
						mint: note("mint", { identityId: "i", token: "t" }) as never,
						revoke: note("revoke") as never,
					},
				}
			: {}),
	};
	return { machines, calls };
}

const EC2_VM = WorkspaceId("ytimesy-ag-ec2ec2ec2ec2ec2e");
const FREESTYLE_VM = WorkspaceId("vm-freestyle-1");

function setup(newMachines: MachineProviderKind = "freestyle") {
	const freestyle = fakeMachines("freestyle", { full: true });
	const ec2 = fakeMachines("ec2", { full: true });
	const lookup = {
		ofMachine: vi.fn(async (id: WorkspaceId) =>
			id === EC2_VM ? ("ec2" as const) : ("freestyle" as const),
		),
		ofNewMachine: vi.fn(async () => newMachines),
	};
	const machines = providerDispatchingWorkspaceMachines({
		freestyle: freestyle.machines,
		ec2: ec2.machines,
		lookup,
	});
	return { machines, freestyle, ec2, lookup };
}

describe("providerDispatchingWorkspaceMachines", () => {
	it("gives a Freestyle machine exactly the Freestyle calls, with the same arguments", async () => {
		const { machines, freestyle, ec2 } = setup();
		const signal = new AbortController().signal;
		await machines.exec(FREESTYLE_VM, "ls", 5);
		await machines.writeTextFile(FREESTYLE_VM, "/a", "b");
		await machines.readTextFile(FREESTYLE_VM, "/a");
		await machines.readFile?.(FREESTYLE_VM, "/a");
		await machines.ensureRunning(FREESTYLE_VM);
		await machines.pause?.(FREESTYLE_VM);
		await machines.forkWorkspace?.(FREESTYLE_VM, "fork-slug");
		await machines.destroy(FREESTYLE_VM);
		await machines.exposeHttp(FREESTYLE_VM, 3000, "host");
		await machines.applyNetworkPolicy?.(FREESTYLE_VM, {
			mode: "allowlist",
			domains: [],
		});
		await machines.runCapability?.(
			FREESTYLE_VM,
			{ capability: "browser", source: "s", arguments: null },
			signal,
		);
		expect(
			await machines.restoreRetainedSession?.("u", "s", FREESTYLE_VM),
		).toBe("restored");
		expect(await machines.replacementSessionSlug?.("s", FREESTYLE_VM)).toBe(
			"slug-r9",
		);
		expect(
			await machines.provisionSession("ytimesy-ag-0000000000000000", "snap"),
		).toBe("ytimesy-ag-0000000000000000");
		expect(ec2.calls).toEqual([]);
		expect(freestyle.calls).toEqual([
			"exec:vm-freestyle-1,ls",
			"writeTextFile:vm-freestyle-1,/a,b",
			"readTextFile:vm-freestyle-1,/a",
			"readFile:vm-freestyle-1,/a",
			"ensureRunning:vm-freestyle-1",
			"pause:vm-freestyle-1",
			"forkWorkspace:vm-freestyle-1,fork-slug",
			"destroy:vm-freestyle-1",
			"exposeHttp:vm-freestyle-1,host",
			"applyNetworkPolicy:vm-freestyle-1",
			"runCapability:vm-freestyle-1",
			"restoreRetainedSession:u,s,vm-freestyle-1",
			"replacementSessionSlug:s,vm-freestyle-1",
			"provisionSession:ytimesy-ag-0000000000000000",
		]);
	});

	it("offers only the optional members Freestyle offers", () => {
		const bare = fakeMachines("freestyle");
		const machines = providerDispatchingWorkspaceMachines({
			freestyle: bare.machines,
			ec2: fakeMachines("ec2", { full: true }).machines,
			lookup: {
				ofMachine: async () => "freestyle",
				ofNewMachine: async () => "freestyle",
			},
		});
		expect(machines.pause).toBeUndefined();
		expect(machines.applyNetworkPolicy).toBeUndefined();
		expect(machines.boxToolIdentities).toBeUndefined();
		expect(Object.keys(machines).sort()).toEqual(
			Object.keys(bare.machines).sort(),
		);
	});

	it("routes an EC2 machine's hot path to EC2", async () => {
		const { machines, freestyle, ec2 } = setup();
		expect((await machines.exec(EC2_VM, "ls")).stdout).toBe("ec2");
		await machines.writeTextFile(EC2_VM, "/a", "b");
		expect(await machines.readTextFile(EC2_VM, "/a")).toBe("ec2");
		await machines.readFile?.(EC2_VM, "/a");
		await machines.ensureRunning(EC2_VM);
		await machines.isRunning(EC2_VM);
		await machines.pause?.(EC2_VM);
		await machines.destroy(EC2_VM);
		expect(freestyle.calls).toEqual([]);
		expect(ec2.calls).toEqual([
			`exec:${EC2_VM},ls`,
			`writeTextFile:${EC2_VM},/a,b`,
			`readTextFile:${EC2_VM},/a`,
			`readFile:${EC2_VM},/a`,
			`ensureRunning:${EC2_VM}`,
			`isRunning:${EC2_VM}`,
			`pause:${EC2_VM}`,
			`destroy:${EC2_VM}`,
		]);
	});

	it("routes an EC2 machine's preview routes to EC2 and answers its desktop route without a call", async () => {
		const { machines, freestyle, ec2 } = setup();
		const preview = "ytimesy-pv-0123456789abcdef01234567-3000.style.dev";
		await machines.publishHttpRoute?.(EC2_VM, {
			hostname: preview,
			port: 3000,
			forwardAuthId: "auth",
		});
		await machines.listHttpRoutes?.(EC2_VM);
		await machines.withdrawHttpRoutes?.(EC2_VM, ["pv"]);
		// The desktop relay reaches an EC2 viewer through the host, not this route.
		const desk = "ytimesy-desk-0123456789abcdef01234567.style.dev";
		expect(await machines.exposeHttp(EC2_VM, 6080, desk)).toBe(
			`https://${desk}`,
		);
		expect(freestyle.calls).toEqual([]);
		expect(ec2.calls).toEqual([
			`publishHttpRoute:${EC2_VM}`,
			`listHttpRoutes:${EC2_VM}`,
			`withdrawHttpRoutes:${EC2_VM}`,
		]);
	});

	it("provisions a chat placed on EC2 there and keeps its new machines there before any row names them", async () => {
		const { machines, freestyle, ec2, lookup } = setup("ec2");
		const vm = await machines.provisionSession(
			"ytimesy-ag-1111111111111111",
			"snap",
			"large",
		);
		await machines.exec(vm, "true");
		const fork = await machines.forkWorkspace?.(
			vm,
			"ytimesy-ag-2222222222222222",
		);
		await machines.exec(WorkspaceId(fork?.vm ?? ""), "true");
		expect(lookup.ofMachine).not.toHaveBeenCalled();
		expect(freestyle.calls).toEqual([]);
		expect(ec2.calls).toEqual([
			"provisionSession:ytimesy-ag-1111111111111111",
			"exec:ytimesy-ag-1111111111111111,true",
			"forkWorkspace:ytimesy-ag-1111111111111111,ytimesy-ag-2222222222222222",
			"exec:ytimesy-ag-2222222222222222,true",
		]);
	});

	it("answers what EC2 has not got with MachineOperationUnavailable, never a crash", async () => {
		const { machines, freestyle } = setup();
		const signal = new AbortController().signal;
		for (const call of [
			() => machines.exposeHttp(EC2_VM, 3000, "h"),
			() =>
				machines.runCapability?.(
					EC2_VM,
					{ capability: "browser", source: "", arguments: null },
					signal,
				),
			() =>
				machines.applyNetworkPolicy?.(EC2_VM, {
					mode: "allowlist",
					domains: ["a.com"],
				}),
		])
			await expect(call()).rejects.toBeInstanceOf(MachineOperationUnavailable);
		await expect(machines.exposeHttp(EC2_VM, 1, "h")).rejects.toThrow(
			"Preview is not available on this machine yet.",
		);
		// Nothing retained, nothing to narrow, nothing to keep awake: the chat still starts.
		await machines.applyNetworkPolicy?.(EC2_VM, { mode: "full", domains: [] });
		expect(
			await machines.restoreRetainedSession?.("u", "s", EC2_VM),
		).toBeNull();
		await machines.rebindRetainedSession?.("s", EC2_VM, "next");
		await machines.keepAwakeForBackground?.(EC2_VM);
		await machines.settleIdleTimeout?.(EC2_VM);
		expect(
			await machines.boxToolIdentities?.mint(EC2_VM, "agent", async () => true),
		).toBeNull();
		expect(
			await machines.replacementSessionSlug?.(
				"0123abcd-0000-0000-0000-000000000000",
				EC2_VM,
			),
		).toBe("ytimesy-ag-0123abcd00000000-r2");
		expect(freestyle.calls).toEqual([]);
	});

	it("keeps account-wide calls on Freestyle", async () => {
		const { machines, freestyle, ec2 } = setup("ec2");
		await machines.destroyOrphans("ytimesy-");
		await machines.ensureEdgeAuthorizer?.({
			url: "u",
			headers: {},
			protectedCookies: [],
		});
		expect(ec2.calls).toEqual([]);
		expect(freestyle.calls).toEqual([
			"destroyOrphans:ytimesy-",
			"ensureEdgeAuthorizer:",
		]);
	});
});

describe("whether a machine no longer exists", () => {
	const dispatching = (provider: MachineProviderKind) => {
		const freestyle = {
			...fakeMachines("freestyle").machines,
			confirmedGone: async () => true,
		};
		return providerDispatchingWorkspaceMachines({
			freestyle,
			ec2: fakeMachines("ec2").machines,
			lookup: {
				ofMachine: async () => provider,
				ofNewMachine: async () => provider,
			},
		});
	};
	it("is Freestyle's to answer for its own machines", async () => {
		expect(
			await dispatching("freestyle").confirmedGone?.(WorkspaceId("vm-1")),
		).toBe(true);
	});
	it("is never yes for an EC2 machine: a host that is down looks the same", async () => {
		expect(
			await dispatching("ec2").confirmedGone?.(
				WorkspaceId("ytimesy-ag-0123456789abcdef"),
			),
		).toBe(false);
	});
});
