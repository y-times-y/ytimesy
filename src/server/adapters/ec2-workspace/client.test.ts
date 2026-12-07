import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { workspaceLooksGone } from "#/domain/failure-message";
import { WorkspaceId } from "#/domain/ids";
import { MachineOperationUnavailable } from "#/domain/machine-provider";
import {
	runnerPublicKey,
	runnerSignedMaterial,
} from "../../../../infra/claude-runner-box/server.mjs";
import {
	createEc2WorkspaceMachines,
	Ec2WorkspaceHostError,
	roomiestHost,
} from "./client";

const pair = generateKeyPairSync("ed25519");
const signingKey = pair.privateKey
	.export({ format: "der", type: "pkcs8" })
	.toString("base64");
const publicKey = pair.publicKey
	.export({ format: "der", type: "spki" })
	.toString("base64");

type Seen = {
	method: string;
	url: URL;
	headers: Record<string, string>;
	body: string;
};

function health(
	freeSlots: number,
	templates?: string[],
	runtime: "runsc" | "runc" | "firecracker" = "runsc",
) {
	return {
		ok: true,
		version: "1",
		workspaces: 0,
		capacity: 8,
		freeSlots,
		runtime,
		...(templates ? { templates } : {}),
	};
}

/** A fetch answering by "METHOD host path" with a JSON value and status. */
function fakeFetch(
	routes: Record<string, unknown | ((seen: Seen) => [number, unknown])>,
	seen: Seen[] = [],
) {
	const fetcher = (async (input: URL, init: RequestInit) => {
		const request: Seen = {
			method: String(init.method),
			url: input,
			headers: init.headers as Record<string, string>,
			body: typeof init.body === "string" ? init.body : "",
		};
		seen.push(request);
		const route = routes[`${request.method} ${input.host}${input.pathname}`];
		if (route === undefined)
			return new Response(JSON.stringify({ error: "no such workspace" }), {
				status: 404,
			});
		const [status, value] =
			typeof route === "function" ? route(request) : [200, route];
		return new Response(JSON.stringify(value), { status });
	}) as typeof fetch;
	return { fetcher, seen };
}

describe("EC2 workspace client: tunnel 502s", () => {
	// 2026-12-06: a bare "HTTP 502" (the Cloudflare tunnel answering for a host agent it could not reach) failed a turn's
	// exec once in the realistic run and a read twice in stage Z.
	const execOk = {
		stdout: "ok",
		stderr: "",
		exitCode: 0,
		timedOut: false,
		truncated: false,
	};
	function setup(
		answers: ((seen: Seen) => [number, unknown])[],
		clock = { t: 0 },
	) {
		const queue = [...answers];
		const { fetcher, seen } = fakeFetch({
			"GET a.test/health": health(2),
			"POST a.test/v1/workspaces": () => [
				201,
				{ id: "ws-00000009", state: "running" },
			],
			"POST a.test/v1/workspaces/ws-00000009/exec": (request: Seen) =>
				(queue.shift() ?? ((): [number, unknown] => [200, execOk]))(request),
		});
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test"],
			signingKey,
			fetch: fetcher,
			now: () => clock.t,
		});
		const execCalls = () =>
			seen.filter((request) => request.url.pathname.endsWith("/exec")).length;
		return { client, execCalls, clock };
	}

	it("retries once when the tunnel answers a quick bare 502, and succeeds", async () => {
		const { client, execCalls } = setup([() => [502, null]]);
		const id = await client.provisionSession("ws-00000009", "snap");
		expect(await client.exec(id, "true")).toMatchObject({ exitCode: 0 });
		expect(execCalls()).toBe(2);
	});

	it("does not retry the host's own refusal, a slow 502 (the command may have run), or a second 502", async () => {
		const own = setup([() => [502, { error: "host busy" }]]);
		const id1 = await own.client.provisionSession("ws-00000009", "snap");
		await expect(own.client.exec(id1, "true")).rejects.toThrow(/host busy/);
		expect(own.execCalls()).toBe(1);

		const clock = { t: 0 };
		const slow = setup(
			[
				() => {
					clock.t += 5_000;
					return [502, null];
				},
			],
			clock,
		);
		const id2 = await slow.client.provisionSession("ws-00000009", "snap");
		await expect(slow.client.exec(id2, "true")).rejects.toThrow(/HTTP 502/);
		expect(slow.execCalls()).toBe(1);

		const twice = setup([() => [502, null], () => [502, null]]);
		const id3 = await twice.client.provisionSession("ws-00000009", "snap");
		await expect(twice.client.exec(id3, "true")).rejects.toThrow(/HTTP 502/);
		expect(twice.execCalls()).toBe(2);
	});
});

describe("EC2 workspace client", () => {
	it("signs every request so the host verifies it with only the public key", async () => {
		const { fetcher, seen } = fakeFetch({
			"GET a.test/health": health(2),
			"POST a.test/v1/workspaces": () => [
				201,
				{ id: "ytimesy-ag-0123456789abcdef", state: "running" },
			],
			"GET a.test/v1/workspaces/ytimesy-ag-0123456789abcdef": {
				state: "running",
			},
		});
		const now = 1_800_000_000_000;
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test"],
			signingKey,
			fetch: fetcher,
			now: () => now,
		});
		await client.provisionSession(
			"ytimesy-ag-0123456789abcdef",
			"snap",
			"small",
		);
		await client.isRunning(WorkspaceId("ytimesy-ag-0123456789abcdef"));
		const key = runnerPublicKey(publicKey);
		const nonces = new Set<string>();
		for (const request of seen) {
			const expires = request.headers["x-ytimesy-delivery-expires"] ?? "";
			const nonce = request.headers["x-ytimesy-runner-nonce"] ?? "";
			expect(Number(expires)).toBe(now + 5 * 60_000);
			expect(nonces.has(nonce)).toBe(false);
			nonces.add(nonce);
			const material = runnerSignedMaterial(
				request.method,
				`${request.url.pathname}${request.url.search}`,
				expires,
				nonce,
				request.body,
			);
			const signature =
				request.headers["x-ytimesy-runner-signature-ed25519"] ?? "";
			expect(
				verify(
					null,
					Buffer.from(material),
					key,
					Buffer.from(signature, "base64"),
				),
			).toBe(true);
			// Signed for this method and path only.
			expect(
				verify(
					null,
					Buffer.from(material.replace(request.method, "PUT")),
					key,
					Buffer.from(signature, "base64"),
				),
			).toBe(false);
		}
		expect(seen.map((request) => request.method)).toEqual([
			"GET",
			"POST",
			"GET",
		]);
		expect(JSON.parse(seen[1]?.body ?? "")).toEqual({
			id: "ytimesy-ag-0123456789abcdef",
			cpu: 2,
			memoryMiB: 4096,
			diskMiB: 16384,
		});
		expect(seen[2]?.body).toBe("");
	});

	it("creates on the host with the most free slots and keeps using it", async () => {
		const { fetcher, seen } = fakeFetch({
			"GET a.test/health": health(1),
			"GET b.test/health": health(5),
			"GET c.test/health": () => [500, { error: "down" }],
			"POST b.test/v1/workspaces": () => [
				201,
				{ id: "ws-00000001", state: "running" },
			],
			"POST b.test/v1/workspaces/ws-00000001/exec": {
				stdout: "hi",
				stderr: "",
				exitCode: 0,
				timedOut: false,
				truncated: false,
			},
		});
		let now = 0;
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test", "https://b.test", "https://c.test"],
			signingKey,
			fetch: fetcher,
			now: () => now,
		});
		const id = await client.provisionSession("ws-00000001", "snap");
		expect(await client.exec(id, "echo hi")).toEqual({
			exitCode: 0,
			stdout: "hi",
			stderr: "",
		});
		expect(
			seen.filter((request) => request.url.pathname.endsWith("/exec"))[0]?.url
				.host,
		).toBe("b.test");
		// Health is cached for 10 s.
		const cached = client.health();
		expect(client.health()).toBe(cached);
		await cached;
		now = 10_001;
		const before = seen.length;
		await client.health();
		expect(seen.length - before).toBe(3);
	});

	it("picks no host when none has a free slot", () => {
		expect(
			roomiestHost([
				{ host: "a", health: null },
				{ host: "b", health: health(0) as never },
			]),
		).toBeNull();
	});

	it("maps host answers to typed errors", async () => {
		const { fetcher } = fakeFetch({
			"GET a.test/health": health(0),
			"GET a.test/v1/workspaces/ws-00000002": { state: "running" },
			"POST a.test/v1/workspaces/ws-00000002/write": () => [
				507,
				{ error: "disk full" },
			],
			"POST a.test/v1/workspaces/ws-00000002/resume": () => [
				404,
				{ error: "gone" },
			],
		});
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test"],
			signingKey,
			fetch: fetcher,
		});
		const id = WorkspaceId("ws-00000002");
		const full = await client
			.writeTextFile(id, "/a", "b")
			.catch((error: unknown) => error);
		expect(full).toBeInstanceOf(Ec2WorkspaceHostError);
		expect(full).toMatchObject({
			operation: "write",
			status: 507,
			message: expect.stringContaining("disk full"),
		});
		const gone = await client
			.ensureRunning(id)
			.catch((error: unknown) => error);
		expect(gone).toMatchObject({ status: 404 });
		// The chat's recovery path treats it as a lost machine.
		expect(workspaceLooksGone((gone as Error).message)).toBe(true);
		const missing = await client
			.exec(WorkspaceId("ws-unknown1"), "true")
			.catch((error: unknown) => error);
		expect(workspaceLooksGone((missing as Error).message)).toBe(true);
		await expect(
			client.provisionSession("ws-00000003", "snap"),
		).rejects.toMatchObject({
			status: 503,
			message: "No EC2 workspace host has a free slot.",
		});
		await expect(
			client.provisionSession("Not Valid", "snap"),
		).rejects.toBeInstanceOf(Ec2WorkspaceHostError);
	});

	it("reports a host that cannot be reached as a transport error", async () => {
		const fetcher = (async () => {
			throw new TypeError("fetch failed");
		}) as typeof fetch;
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test"],
			signingKey,
			fetch: fetcher,
		});
		await expect(
			client.createWorkspace({
				id: "ws-00000004",
				cpu: 1,
				memoryMiB: 1,
				diskMiB: 1,
			}),
		).rejects.toMatchObject({
			status: 503,
		});
	});

	it("turns a timed-out command into exit 124 and notes truncated output", async () => {
		const { fetcher } = fakeFetch({
			"GET a.test/v1/workspaces/ws-00000005": { state: "running" },
			"POST a.test/v1/workspaces/ws-00000005/exec": {
				stdout: "",
				stderr: "x",
				exitCode: null,
				timedOut: true,
				truncated: true,
			},
		});
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test"],
			signingKey,
			fetch: fetcher,
		});
		const output = await client.exec(
			WorkspaceId("ws-00000005"),
			"sleep 9999",
			5_000_000,
		);
		expect(output.exitCode).toBe(124);
		expect(output.stderr).toContain("truncated");
	});

	it("says what to do when a command hits the 900 s EC2 limit", async () => {
		const { fetcher } = fakeFetch({
			"GET a.test/v1/workspaces/ws-00000007": { state: "running" },
			"POST a.test/v1/workspaces/ws-00000007/exec": {
				stdout: "",
				stderr: "installing",
				exitCode: null,
				timedOut: true,
			},
		});
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test"],
			signingKey,
			fetch: fetcher,
		});
		const output = await client.exec(
			WorkspaceId("ws-00000007"),
			"pnpm install",
			2_000_000,
		);
		expect(output.exitCode).toBe(124);
		expect(output.stderr).toContain("installing");
		expect(output.stderr).toContain("900 s");
		expect(output.stderr).toMatch(/split|background/i);
	});

	it("refuses what it does not have with MachineOperationUnavailable", async () => {
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test"],
			signingKey,
			fetch: fakeFetch({}).fetcher,
		});
		await expect(
			client.exposeHttp(WorkspaceId("ws-00000006"), 3000, "x"),
		).rejects.toBeInstanceOf(MachineOperationUnavailable);
		await expect(
			client.snapshotEnvironment(WorkspaceId("ws-00000006"), "s"),
		).rejects.toThrow(
			"Environment snapshots is not available on this machine yet.",
		);
	});

	it("asks listHosts for the current hosts (enrolled hosts), not only the fixed list", async () => {
		const { fetcher, seen } = fakeFetch({
			"GET b.test/health": health(3),
			"GET b.test/v1/workspaces/ytimesy-ag-0123456789abcdef": {
				state: "running",
			},
		});
		let listed = 0;
		const client = createEc2WorkspaceMachines({
			hosts: ["https://a.test"],
			listHosts: async () => {
				listed++;
				return ["https://b.test"];
			},
			signingKey,
			fetch: fetcher,
		});
		expect(await client.health()).toEqual([
			{ host: "https://b.test", health: health(3) },
		]);
		expect(
			await client.isRunning(WorkspaceId("ytimesy-ag-0123456789abcdef")),
		).toBe(true);
		expect(listed).toBeGreaterThanOrEqual(2);
		expect(seen.every((request) => request.url.host === "b.test")).toBe(true);
	});

	describe("a Firecracker host is preferred for new workspaces", () => {
		const seen = [
			{ host: "docker-big", health: health(30, [], "runsc") as never },
			{ host: "fc-small", health: health(3, [], "firecracker") as never },
			{ host: "fc-big", health: health(7, [], "firecracker") as never },
		];
		it("takes the roomiest Firecracker host while one has room, even if a Docker host has more", () => {
			expect(roomiestHost(seen, undefined, "firecracker")).toBe("fc-big");
			expect(roomiestHost(seen)).toBe("docker-big");
		});
		it("never picks a draining host, even one that still reports free slots", () => {
			const draining = [
				{ host: "reclaimed", health: { ...health(50, [], "firecracker"), draining: true } as never },
				{ host: "fc-small", health: health(2, [], "firecracker") as never },
			];
			expect(roomiestHost(draining, undefined, "firecracker")).toBe("fc-small");
			expect(roomiestHost([draining[0] as never])).toBeNull();
		});
		it("falls back to any host when no Firecracker host has a free slot or none exists", () => {
			const full = [
				{ host: "docker-big", health: health(30, [], "runsc") as never },
				{ host: "fc", health: health(0, [], "firecracker") as never },
			];
			expect(roomiestHost(full, undefined, "firecracker")).toBe("docker-big");
			expect(
				roomiestHost(
					[{ host: "d", health: health(4, [], "runc") as never }],
					undefined,
					"firecracker",
				),
			).toBe("d");
		});
		it("still requires the template when one is asked for", () => {
			const withTemplate = [
				{ host: "fc", health: health(5, [], "firecracker") as never },
				{ host: "d", health: health(2, ["tpl-aaaaaaaa"], "runsc") as never },
			];
			expect(roomiestHost(withTemplate, "tpl-aaaaaaaa", "firecracker")).toBe("d");
		});
		it("the client places a new workspace on the Firecracker host, and on the roomiest without the preference", async () => {
			const place = async (preferRuntime?: "firecracker") => {
				const { fetcher, seen: requests } = fakeFetch({
					"GET docker.test/health": health(30, [], "runsc"),
					"GET fc.test/health": health(2, [], "firecracker"),
					"POST docker.test/v1/workspaces": () => [
						201,
						{ id: "ws-00000001", state: "running" },
					],
					"POST fc.test/v1/workspaces": () => [
						201,
						{ id: "ws-00000001", state: "running" },
					],
				});
				const client = createEc2WorkspaceMachines({
					hosts: ["https://docker.test", "https://fc.test"],
					signingKey,
					fetch: fetcher,
					now: () => 0,
					...(preferRuntime ? { preferRuntime } : {}),
				});
				await client.createWorkspace({
					id: "ws-00000001",
					cpu: 2,
					memoryMiB: 2048,
					diskMiB: 4096,
				});
				return requests
					.filter(
						(request) =>
							request.method === "POST" &&
							request.url.pathname === "/v1/workspaces",
					)
					.map((request) => request.url.host);
			};
			expect(await place("firecracker")).toEqual(["fc.test"]);
			expect(await place()).toEqual(["docker.test"]);
		});
	});

	describe("templates (a built workspace kept as an image on a host)", () => {
		it("prefers the roomiest host that holds the template, and any roomiest host without one", () => {
			const seen = [
				{ host: "a", health: health(2, ["tpl-aaaaaaaa"]) as never },
				{ host: "b", health: health(9, []) as never },
				{ host: "c", health: health(5, ["tpl-aaaaaaaa"]) as never },
			];
			expect(roomiestHost(seen, "tpl-aaaaaaaa")).toBe("c");
			expect(roomiestHost(seen)).toBe("b");
			// Nobody holds it, or the holders are full: no host for that template.
			expect(roomiestHost(seen, "tpl-zzzzzzzz")).toBeNull();
			expect(
				roomiestHost(
					[{ host: "a", health: health(0, ["tpl-aaaaaaaa"]) as never }],
					"tpl-aaaaaaaa",
				),
			).toBeNull();
		});

		it("creates from the template image on a host that holds it, and from the base image when none does", async () => {
			const { fetcher, seen } = fakeFetch({
				"GET a.test/health": health(9, []),
				"GET b.test/health": health(3, ["tpl-aaaaaaaa"]),
				"POST a.test/v1/workspaces": () => [
					201,
					{ id: "ws-00000001", state: "running" },
				],
				"POST b.test/v1/workspaces": () => [
					201,
					{ id: "ws-00000002", state: "running" },
				],
			});
			const client = createEc2WorkspaceMachines({
				hosts: ["https://a.test", "https://b.test"],
				signingKey,
				fetch: fetcher,
				now: () => 0,
			});
			const base = { cpu: 2, memoryMiB: 2048, diskMiB: 4096 };
			await client.createWorkspace({
				id: "ws-00000001",
				...base,
				template: "tpl-zzzzzzzz",
			});
			await client.createWorkspace({
				id: "ws-00000002",
				...base,
				template: "tpl-aaaaaaaa",
			});
			const creates = seen.filter(
				(request) =>
					request.method === "POST" &&
					request.url.pathname === "/v1/workspaces",
			);
			const first = JSON.parse(creates[0]?.body ?? "{}");
			const second = JSON.parse(creates[1]?.body ?? "{}");
			// No host has tpl-zzzzzzzz: the roomiest host builds it from the base image, with no image named.
			expect(creates[0]?.url.host).toBe("a.test");
			expect(first.image).toBeUndefined();
			expect(first.template).toBeUndefined();
			// b holds tpl-aaaaaaaa: it starts from that image.
			expect(creates[1]?.url.host).toBe("b.test");
			expect(second.image).toBe("ytimesy-template:tpl-aaaaaaaa");
			expect(second.template).toBeUndefined();
		});

		it("snapshots a workspace on its own host and removes a template from every host", async () => {
			const { fetcher, seen } = fakeFetch({
				"GET a.test/health": health(9, []),
				"POST a.test/v1/workspaces": () => [
					201,
					{ id: "ws-00000001", state: "running" },
				],
				"POST a.test/v1/workspaces/ws-00000001/snapshot": () => [
					201,
					{ name: "tpl-bbbbbbbb", image: "ytimesy-template:tpl-bbbbbbbb" },
				],
				"DELETE a.test/v1/templates/tpl-bbbbbbbb": { removed: true },
				"DELETE b.test/v1/templates/tpl-bbbbbbbb": { removed: false },
			});
			const client = createEc2WorkspaceMachines({
				hosts: ["https://a.test", "https://b.test"],
				signingKey,
				fetch: fetcher,
				now: () => 0,
			});
			const id = await client.createWorkspace({
				id: "ws-00000001",
				cpu: 2,
				memoryMiB: 2048,
				diskMiB: 4096,
			});
			expect(await client.snapshotTemplate(id, "tpl-bbbbbbbb")).toEqual({
				name: "tpl-bbbbbbbb",
				host: "a.test",
			});
			const snapshot = seen.find((request) =>
				request.url.pathname.endsWith("/snapshot"),
			);
			expect(JSON.parse(snapshot?.body ?? "{}")).toEqual({
				name: "tpl-bbbbbbbb",
			});
			expect(await client.removeTemplate("tpl-bbbbbbbb")).toEqual({
				removedOn: ["a.test"],
			});
		});
	});
});
