import { afterEach, describe, expect, it, vi } from "vitest";
import { UnconfiguredWorkspaceRuntime } from "../workspace-runtime";
import {
	FreestyleWorkspaceRuntime,
	workspaceRuntimeFromEnv,
} from "./workspace-runtime";

const saved = vi.hoisted(() => ({ size: null as unknown }));
vi.mock("./template-resources", () => ({
	savedTemplateResources: async () => saved.size,
}));

describe("workspaceRuntimeFromEnv", () => {
	it("stays unconfigured until a Freestyle API key is present", () => {
		expect(workspaceRuntimeFromEnv({})).toBeInstanceOf(
			UnconfiguredWorkspaceRuntime,
		);
		expect(workspaceRuntimeFromEnv({ FREESTYLE_API_KEY: "  " })).toBeInstanceOf(
			UnconfiguredWorkspaceRuntime,
		);
		expect(
			workspaceRuntimeFromEnv({ FREESTYLE_API_KEY: "fs_test" }),
		).toBeInstanceOf(FreestyleWorkspaceRuntime);
	});
});

describe("FreestyleWorkspaceRuntime.pause", () => {
	it("takes down the VM's desktop and tool routes before pausing it", async () => {
		const calls: string[] = [];
		const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const method = init?.method ?? "GET";
			calls.push(`${method} ${url.pathname}`);
			if (url.pathname === "/v5/tls")
				return Response.json({
					totalCount: 2,
					rules: [
						{
							id: "desk",
							domain: "ytimesy-desk-abc.style.dev",
							source: { public: true },
							destination: { vmId: "vm-1", port: 6080 },
						},
						{
							id: "preview",
							domain: "ytimesy-pv-abc-3000.style.dev",
							source: { public: true },
							destination: { vmId: "vm-1", port: 3000 },
						},
					],
				});
			if (method === "DELETE") return new Response(null, { status: 204 });
			return Response.json({ id: "vm-1", state: "running" });
		};
		await new FreestyleWorkspaceRuntime("fs_test", {
			fetch: fetch as typeof globalThis.fetch,
		}).pause("vm-1");
		expect(calls).toEqual([
			"GET /v5/tls",
			"DELETE /v5/tls/desk",
			"GET /v5/vms/vm-1",
			"POST /v5/vms/vm-1/pause",
		]);
	});
});

describe("FreestyleWorkspaceRuntime admission reuse", () => {
	const fetch = (async () =>
		Response.json({
			statusCode: 0,
			stdout: "",
			stderr: "",
		})) as unknown as typeof globalThis.fetch;
	async function recoveries(
		options: { admissionReuseMs?: number },
		timeouts: number[],
	) {
		const previous = process.env.YTIMESY_INFRASTRUCTURE_ADMISSION;
		process.env.YTIMESY_INFRASTRUCTURE_ADMISSION = "true";
		try {
			const runtime = new FreestyleWorkspaceRuntime("fs_test", {
				fetch,
				...options,
			});
			const recovered: number[] = [];
			runtime.recover = async (ref: string, seconds = 60) => {
				recovered.push(seconds);
				return ref;
			};
			for (const timeout of timeouts)
				await runtime.exec("vm-1", ["true"], {}, timeout);
			return recovered;
		} finally {
			if (previous === undefined)
				delete process.env.YTIMESY_INFRASTRUCTURE_ADMISSION;
			else process.env.YTIMESY_INFRASTRUCTURE_ADMISSION = previous;
		}
	}

	it("admits every command by default", async () => {
		expect(await recoveries({}, [15_000, 15_000, 15_000])).toEqual([
			15, 15, 15,
		]);
	});

	it("lets a build's short commands reuse a recent admission, not a long one", async () => {
		expect(
			await recoveries({ admissionReuseMs: 30_000 }, [15_000, 15_000, 25_000]),
		).toEqual([15]);
		// A command needing more than the admission is sure to cover is admitted again.
		expect(
			await recoveries({ admissionReuseMs: 30_000 }, [15_000, 200_000]),
		).toEqual([15, 200]);
	});
	it("counts provisioning the machine as its first commands' admission", async () => {
		const previous = process.env.YTIMESY_INFRASTRUCTURE_ADMISSION;
		process.env.YTIMESY_INFRASTRUCTURE_ADMISSION = "true";
		try {
			const runtime = new FreestyleWorkspaceRuntime("fs_test", {
				fetch,
				admissionReuseMs: 30_000,
			});
			const recovered: number[] = [];
			runtime.findBySlug = async () => "vm-1";
			runtime.recover = async (ref: string, seconds = 60) => {
				recovered.push(seconds);
				return ref;
			};
			await runtime.provision("ytimesy-ws-x");
			await runtime.exec("vm-1", ["true"], {}, 15_000);
			await runtime.exec("vm-1", ["true"], {}, 15_000);
			// The provision's own start, and no other.
			expect(recovered).toEqual([60]);
		} finally {
			if (previous === undefined)
				delete process.env.YTIMESY_INFRASTRUCTURE_ADMISSION;
			else process.env.YTIMESY_INFRASTRUCTURE_ADMISSION = previous;
		}
	});
});

describe("FreestyleWorkspaceRuntime.snapshotExists", () => {
	const runtime = (answers: { sourceVmId: string | null; vmStatus: number }) =>
		new FreestyleWorkspaceRuntime("fs_test", {
			fetch: (async (input: RequestInfo | URL) => {
				const { pathname } = new URL(String(input));
				if (pathname.includes("/snapshots/"))
					return Response.json({
						id: "sh-1",
						public: false,
						sourceVmId: answers.sourceVmId,
					});
				return answers.vmStatus === 200
					? Response.json({ id: "vm-1", state: "paused" })
					: Response.json(
							{ code: "NOT_FOUND", message: "not found: vm vm-1" },
							{ status: answers.vmStatus },
						);
			}) as typeof globalThis.fetch,
		});
	afterEach(() => vi.unstubAllEnvs());

	it("counts a snapshot whose build VM is there", async () => {
		vi.stubEnv("YTIMESY_INFRASTRUCTURE_ADMISSION", "true");
		await expect(
			runtime({ sourceVmId: "vm-1", vmStatus: 200 }).snapshotExists("sh-1"),
		).resolves.toBe(true);
	});

	// Production 2026-12-24: the start asked for a rebuild, which found the
	// snapshot and built nothing, so the chat waited for good.
	it("does not count one that cannot be booted because its build VM is gone", async () => {
		vi.stubEnv("YTIMESY_INFRASTRUCTURE_ADMISSION", "true");
		await expect(
			runtime({ sourceVmId: "vm-1", vmStatus: 404 }).snapshotExists("sh-1"),
		).resolves.toBe(false);
		await expect(
			runtime({ sourceVmId: null, vmStatus: 404 }).snapshotExists("sh-1"),
		).resolves.toBe(false);
	});

	it("counts one whose size is saved with the project, build VM or not", async () => {
		vi.stubEnv("YTIMESY_INFRASTRUCTURE_ADMISSION", "true");
		saved.size = { cpu: 4, memory: 8192, storage: 16384 };
		try {
			await expect(
				runtime({ sourceVmId: "vm-1", vmStatus: 404 }).snapshotExists("sh-1"),
			).resolves.toBe(true);
		} finally {
			saved.size = null;
		}
	});

	it("needs no build VM where spending is not checked", async () => {
		vi.stubEnv("YTIMESY_INFRASTRUCTURE_ADMISSION", "false");
		await expect(
			runtime({ sourceVmId: "vm-1", vmStatus: 404 }).snapshotExists("sh-1"),
		).resolves.toBe(true);
	});
});
