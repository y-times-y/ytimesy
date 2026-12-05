import { describe, expect, it } from "vitest";
import {
	ec2TemplateFromSnapshotId,
	isEc2TemplateOfProject,
} from "#/domain/ec2-template";
import { WorkspaceId } from "#/domain/ids";
import {
	BUILD_WORKSPACE_PREFIX,
	type Ec2BuildMachines,
	ec2BuildRuntime,
} from "./environment-runtime";

const SLUG = `${BUILD_WORKSPACE_PREFIX}11111111-2222-3333-4444-555555555555`;
const checkout = {
	url: "https://github.com/acme/app.git",
	ref: "main",
	token: "ghs_x",
};

function fake() {
	const calls: unknown[][] = [];
	const alive = new Set<string>();
	const machines: Ec2BuildMachines = {
		createWorkspace: async (request) => {
			calls.push(["create", request]);
			alive.add(request.id);
			return WorkspaceId(request.id);
		},
		describe: async (id) => ({
			id,
			state: alive.has(id) ? "running" : "missing",
			cpu: 2,
			memoryMiB: 4096,
		}),
		exec: async (id, command, timeoutMs) => {
			calls.push(["exec", id, command, timeoutMs]);
			return { exitCode: 0, stdout: "out", stderr: "" };
		},
		execWithEnv: async (id, command, timeoutMs, env) => {
			calls.push(["execWithEnv", id, command, timeoutMs, Object.keys(env)]);
			return { exitCode: 0, stdout: "", stderr: "" };
		},
		writeTextFile: async (id, path) => {
			calls.push(["write", id, path]);
		},
		readTextFile: async () => "text",
		snapshotTemplate: async (id, name) => {
			calls.push(["snapshot", id, name]);
			return { name, host: "host-a" };
		},
		destroy: async (id) => {
			calls.push(["destroy", id]);
			alive.delete(id);
		},
		pause: async (id) => {
			calls.push(["pause", id]);
		},
	};
	return { machines, calls, alive };
}

describe("ec2BuildRuntime", () => {
	const options = {
		projectId: "project-a",
		checkout,
		now: () => new Date("2026-12-03T10:00:00Z"),
	};

	it("provisions a clean dedicated workspace that clones the project", async () => {
		const { machines, calls } = fake();
		const runtime = ec2BuildRuntime(machines, options);
		expect(await runtime.findBySlug(SLUG)).toBeNull();
		expect(
			await runtime.provision(SLUG, { snapshotId: "freestyle-snap" }),
		).toBe(SLUG);
		expect(calls[0]).toMatchObject([
			"create",
			{ id: SLUG, checkout, cpu: expect.any(Number) },
		]);
		// A Freestyle snapshot id means nothing here: no template either.
		expect(calls[0]?.[1]).not.toHaveProperty("template");
		expect(await runtime.findBySlug(SLUG)).toBe(SLUG);
	});

	it("refuses a slug that is not a build workspace, so a chat's workspace is never touched", async () => {
		const { machines, calls } = fake();
		const runtime = ec2BuildRuntime(machines, options);
		await expect(runtime.provision("ytimesy-ag-abcdef123456")).rejects.toThrow(
			/build/i,
		);
		const calls_: Array<() => Promise<unknown> | undefined> = [
			() => runtime.exec("ytimesy-ag-abcdef123456", ["true"], {}, 1000),
			() => runtime.snapshot("ytimesy-ag-abcdef123456", "x"),
			() => runtime.delete?.("ytimesy-ag-abcdef123456"),
			() => runtime.writeTextFile("ytimesy-ag-abcdef123456", "/tmp/a", ""),
		];
		for (const call of calls_)
			await expect(Promise.resolve().then(call)).rejects.toThrow(/build/i);
		expect(calls).toEqual([]);
	});

	it("runs bash -lc commands as the command string, with env handed separately", async () => {
		const { machines, calls } = fake();
		const runtime = ec2BuildRuntime(machines, options);
		await runtime.provision(SLUG);
		calls.length = 0;
		expect(
			await runtime.exec(SLUG, ["bash", "-lc", "npm ci"], {}, 5000),
		).toEqual({
			exitCode: 0,
			stdout: "out",
			stderr: "",
		});
		await runtime.exec(SLUG, ["bash", "-lc", "npm run x"], { A: "1" }, 5000);
		await runtime.exec(SLUG, ["rm", "-rf", "/tmp/a b"], {}, 5000);
		expect(calls).toEqual([
			["exec", SLUG, "npm ci", 5000],
			["execWithEnv", SLUG, "npm run x", 5000, ["A"]],
			["exec", SLUG, "'rm' '-rf' '/tmp/a b'", 5000],
		]);
	});

	it("snapshots into a template named for the project and returns its snapshot id", async () => {
		const { machines, calls } = fake();
		const runtime = ec2BuildRuntime(machines, options);
		await runtime.provision(SLUG);
		const snapshotId = await runtime.snapshot(SLUG, "ytimesy-env-x");
		const name = ec2TemplateFromSnapshotId(snapshotId);
		expect(name && isEc2TemplateOfProject(name, "project-a")).toBe(true);
		expect(calls.at(-1)).toEqual(["snapshot", SLUG, name]);
	});

	it("deletes the build workspace, and succeeds when it is already gone", async () => {
		const { machines, alive } = fake();
		const runtime = ec2BuildRuntime(machines, options);
		await runtime.provision(SLUG);
		await runtime.delete?.(SLUG);
		expect(alive.size).toBe(0);
		await runtime.delete?.(SLUG);
	});
});
