import { generateKeyPairSync } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { createEc2WorkspaceMachines, Ec2WorkspaceHostError } from "./client";

/**
 * The client against the real workspace host server (infra/workspace-host:
 * its routes, signature check, nonce cache and request validation), with
 * only its Docker layer replaced by an in-memory double.
 */
type HostModule = {
	createWorkspaceHostServer: (input: {
		publicKey: string;
		workspaces: unknown;
		log?: unknown;
	}) => Server;
};

const pair = generateKeyPairSync("ed25519");
const signingKey = pair.privateKey
	.export({ format: "der", type: "pkcs8" })
	.toString("base64");
const publicKey = pair.publicKey
	.export({ format: "der", type: "spki" })
	.toString("base64");

function memoryWorkspaces() {
	const all = new Map<
		string,
		{
			paused: boolean;
			cpu: number;
			memoryMiB: number;
			files: Map<string, Buffer>;
		}
	>();
	const get = (id: string) => {
		const found = all.get(id);
		if (!found) throw Object.assign(new Error("gone"), { status: 404 });
		found.paused = false;
		return found;
	};
	return {
		all,
		health: async () => ({
			workspaces: all.size,
			capacity: 4,
			freeSlots: 4 - all.size,
			runtime: "runc",
		}),
		create: async (spec: { id: string; cpu: number; memoryMiB: number }) => {
			if (!all.has(spec.id))
				all.set(spec.id, {
					paused: false,
					cpu: spec.cpu,
					memoryMiB: spec.memoryMiB,
					files: new Map(),
				});
			return { id: spec.id, state: "running" };
		},
		describe: async (id: string) => {
			const found = all.get(id);
			return found
				? {
						id,
						state: found.paused ? "paused" : "running",
						cpu: found.cpu,
						memoryMiB: found.memoryMiB,
					}
				: { id, state: "missing" };
		},
		remove: async (id: string) => {
			all.delete(id);
			return { ok: true };
		},
		exec: async (
			id: string,
			request: { command: string; timeoutMs: number },
		) => {
			get(id);
			return {
				stdout: request.command,
				stderr: "",
				exitCode: 0,
				timedOut: false,
				truncated: false,
			};
		},
		read: async (id: string, request: { path: string }) => {
			const bytes = get(id).files.get(request.path);
			return { base64: bytes ? bytes.toString("base64") : null };
		},
		write: async (id: string, request: { path: string; bytes: Buffer }) => {
			get(id).files.set(request.path, request.bytes);
			return { ok: true };
		},
		pause: async (id: string) => {
			get(id).paused = true;
			return { state: "paused" };
		},
		resume: async (id: string) => {
			get(id);
			return { state: "running" };
		},
		fork: async (id: string, newId: string) => {
			const source = get(id);
			all.set(newId, { ...source, files: new Map(source.files) });
			return { id: newId, state: "running" };
		},
		checkpoint: async () => ({ commit: null, pushed: false }),
		checkpointAll: async () => [],
	};
}

describe("EC2 workspace client against infra/workspace-host/server.mjs", () => {
	let server: Server;
	let url: string;
	const workspaces = memoryWorkspaces();
	beforeAll(async () => {
		const modulePath = new URL(
			"../../../../infra/workspace-host/server.mjs",
			import.meta.url,
		).href;
		const host = (await import(/* @vite-ignore */ modulePath)) as HostModule;
		server = host.createWorkspaceHostServer({
			publicKey,
			workspaces,
			log: { error: () => undefined },
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

	it("is accepted by the host for every operation", async () => {
		const client = createEc2WorkspaceMachines({ hosts: [url], signingKey });
		const [seen] = await client.health();
		expect(seen?.health).toMatchObject({
			ok: true,
			freeSlots: 4,
			runtime: "runc",
		});
		const vm = await client.provisionSession(
			"ytimesy-ag-a1b2c3d4e5f60718",
			"snap",
			"small",
		);
		await client.writeTextFile(vm, "/workspace/notes.md", "ok ✓");
		expect(await client.readTextFile(vm, "/workspace/notes.md")).toBe("ok ✓");
		expect(await client.readTextFile(vm, "/workspace/none")).toBeNull();
		expect((await client.exec(vm, "git status", 30_000)).stdout).toBe(
			"git status",
		);
		await client.pause(vm);
		expect(await client.isRunning(vm)).toBe(false);
		expect(await client.ensureRunning(vm)).toBe(vm);
		const fork = await client.forkWorkspace(
			vm,
			"ytimesy-ag-a1b2c3d4e5f60718-r2",
		);
		expect(await client.readTextFile(fork.vm, "/workspace/notes.md")).toBe(
			"ok ✓",
		);
		expect(
			await client.checkpoint(vm, {
				remote: "https://github.com/o/r.git",
				ref: "refs/ytimesy/wip/x",
			}),
		).toEqual({ commit: null, pushed: false });
		await client.destroy(vm);
		await client.destroy(fork.vm);
		expect(workspaces.all.size).toBe(0);
	});

	it("surfaces the host's own refusals as typed errors", async () => {
		const client = createEc2WorkspaceMachines({ hosts: [url], signingKey });
		const vm = await client.provisionSession(
			"ytimesy-ag-b1b2c3d4e5f60718",
			"snap",
		);
		// The edge's per-session files in /tmp are allowed; anything outside
		// /workspace, /tmp and the agent's home is refused.
		await client.writeTextFile(vm, "/tmp/ytimesy-sessions/x", "y");
		await expect(client.writeTextFile(vm, "/etc/x", "y")).rejects.toMatchObject(
			{
				status: 400,
				message: expect.stringContaining("inside /workspace"),
			},
		);
		const stranger = generateKeyPairSync("ed25519")
			.privateKey.export({ format: "der", type: "pkcs8" })
			.toString("base64");
		const refused = await createEc2WorkspaceMachines({
			hosts: [url],
			signingKey: stranger,
		})
			.exec(WorkspaceId(vm), "true")
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(Ec2WorkspaceHostError);
		await client.destroy(vm);
	});
});
