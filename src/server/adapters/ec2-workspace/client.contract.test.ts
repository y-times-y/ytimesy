import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { runnerRequestHeaders } from "../claude-runner-box";
import { createEc2WorkspaceMachines } from "./client";
import {
	type FakeWorkspaceHost,
	startFakeWorkspaceHost,
} from "./fake-workspace-host";

const pair = generateKeyPairSync("ed25519");
const signingKey = pair.privateKey
	.export({ format: "der", type: "pkcs8" })
	.toString("base64");
const publicKey = pair.publicKey
	.export({ format: "der", type: "spki" })
	.toString("base64");

describe("EC2 workspace client against a workspace host v1", () => {
	let host: FakeWorkspaceHost;
	beforeAll(async () => {
		host = await startFakeWorkspaceHost({ publicKey });
	});
	afterAll(() => host.close());

	it("runs a workspace's life: create, files, exec, pause, fork, destroy", async () => {
		const client = createEc2WorkspaceMachines({
			hosts: [host.url],
			signingKey,
		});
		const vm = await client.provisionSession(
			"ytimesy-ag-00112233aabbccdd",
			"freestyle-snap",
			"medium",
		);
		expect(host.workspaces.get(vm)).toMatchObject({
			cpu: 4,
			memoryMiB: 8192,
			state: "running",
		});
		// Idempotent for the same id.
		await client.createWorkspace({
			id: vm,
			cpu: 4,
			memoryMiB: 8192,
			diskMiB: 1,
		});
		expect(host.workspaces.size).toBe(1);

		await client.writeTextFile(vm, "/workspace/a.txt", "héllo ✓");
		expect(await client.readTextFile(vm, "/workspace/a.txt")).toBe("héllo ✓");
		expect(await client.readTextFile(vm, "/workspace/missing")).toBeNull();
		expect(await client.exec(vm, "printf %s ok")).toEqual({
			exitCode: 0,
			stdout: "ok",
			stderr: "",
		});
		expect((await client.exec(vm, "exit 3")).exitCode).toBe(3);

		await client.pause?.(vm);
		expect(await client.isRunning(vm)).toBe(false);
		expect(await client.describe(vm)).toMatchObject({ state: "paused" });
		// Exec resumes a paused workspace on the host.
		await client.exec(vm, "true");
		expect(await client.isRunning(vm)).toBe(true);
		await client.pause?.(vm);
		expect(await client.ensureRunning(vm)).toBe(vm);
		expect(await client.isRunning(vm)).toBe(true);

		const forked = await client.forkWorkspace?.(
			vm,
			"ytimesy-ag-00112233aabbccdd-r2",
		);
		expect(forked?.vm).toBe("ytimesy-ag-00112233aabbccdd-r2");
		expect(
			await client.readTextFile(
				WorkspaceId(forked?.vm ?? ""),
				"/workspace/a.txt",
			),
		).toBe("héllo ✓");

		await client.destroy(vm);
		await client.destroy(vm);
		expect(host.workspaces.has(vm)).toBe(false);
		expect(await client.isRunning(vm)).toBe(false);
		// A second client (another isolate) finds the fork by asking the host.
		const other = createEc2WorkspaceMachines({ hosts: [host.url], signingKey });
		expect(
			await other.isRunning(WorkspaceId("ytimesy-ag-00112233aabbccdd-r2")),
		).toBe(true);
		expect(host.refused).toEqual([]);
	});

	it("is refused with a replayed nonce or another key", async () => {
		const body = JSON.stringify({
			id: "ws-replay01",
			cpu: 1,
			memoryMiB: 1,
			diskMiB: 1,
		});
		const headers = await runnerRequestHeaders(
			{ signingKey },
			"/v1/workspaces",
			body,
			Date.now(),
			{
				method: "POST",
				ttlMs: 5 * 60_000,
			},
		);
		const send = () =>
			fetch(`${host.url}/v1/workspaces`, {
				method: "POST",
				body,
				headers: { ...headers, "content-type": "application/json" },
			});
		expect((await send()).status).toBe(201);
		expect((await send()).status).toBe(401);
		const stranger = generateKeyPairSync("ed25519")
			.privateKey.export({ format: "der", type: "pkcs8" })
			.toString("base64");
		const client = createEc2WorkspaceMachines({
			hosts: [host.url],
			signingKey: stranger,
		});
		await expect(
			client.createWorkspace({
				id: "ws-stranger",
				cpu: 1,
				memoryMiB: 1,
				diskMiB: 1,
			}),
		).rejects.toMatchObject({
			status: 503,
		});
	});
});
