// The workspace manager's admission and reaper with Docker faked.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWorkspaces } from "./workspaces.mjs";

const ok = (stdout = "") => ({ exitCode: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), killed: false });

/** A Docker with `running` and `stopped` workspace ids, and per-container CPU for `stats`. */
function world({ running = [], stopped = [], cpu = {} } = {}) {
	const state = { running: new Set(running), stopped: new Set(stopped), calls: [] };
	const docker = async (args) => {
		state.calls.push(args.join(" "));
		const verb = args[0];
		if (verb === "ps") {
			const all = args.includes("--all");
			const ids = [...state.running, ...(all ? state.stopped : [])];
			return ok(ids.join("\n"));
		}
		if (verb === "stats")
			return ok([...state.running].map((id) => `ytimesy-ws-${id} ${(cpu[id] ?? 0).toFixed(2)}%`).join("\n"));
		if (verb === "unpause") return ok();
		if (verb === "stop") {
			const id = args.at(-1).replace("ytimesy-ws-", "");
			state.running.delete(id);
			state.stopped.add(id);
			return ok();
		}
		if (verb === "container" && args[1] === "inspect") return { exitCode: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("no such container"), killed: false };
		return ok();
	};
	return { state, docker };
}
const ids = (n, prefix = "workspace") => Array.from({ length: n }, (_, i) => `${prefix}-${String(i).padStart(4, "0")}`);

describe("admission by real memory", () => {
	it("reports far more free slots than the old 8 GiB rule on a 32 GiB host", async () => {
		const { docker } = world();
		const workspaces = createWorkspaces({ docker, runtime: "runc", memoryAvailableMiB: () => 29 * 1024, diskFreeMiB: () => 400_000 });
		const health = await workspaces.health();
		assert.equal(health.freeSlots, 33);
		assert.equal(health.workspaces, 0);
	});

	it("counts stopped workspaces as disk, not memory", async () => {
		const { docker } = world({ running: ids(5), stopped: ids(20, "resting") });
		const workspaces = createWorkspaces({ docker, runtime: "runc", memoryAvailableMiB: () => 20_000, diskFreeMiB: () => 400_000 });
		const health = await workspaces.health();
		assert.equal(health.workspaces, 5);
		assert.equal(health.stopped, 20);
		assert.equal(health.freeSlots, Math.floor((20_000 - 4096) / 768));
	});

	it("refuses a create when memory is short", async () => {
		const { docker } = world({ running: ids(3) });
		const workspaces = createWorkspaces({ docker, runtime: "runc", memoryAvailableMiB: () => 3000, diskFreeMiB: () => 400_000 });
		await assert.rejects(
			workspaces.create({ id: "new-workspace-1", cpu: 2, memoryMiB: 8192, diskMiB: 16384 }),
			(error) => error.status === 503 && /host full/.test(error.message),
		);
	});
});

describe("the idle reaper", () => {
	it("stops workspaces nobody touched for the idle age and spares busy and fresh ones", async () => {
		const { state, docker } = world({ running: ["idle-workspace", "busy-workspace", "fresh-workspace"], cpu: { "busy-workspace": 55 } });
		let time = 1_000_000;
		const workspaces = createWorkspaces({ docker, runtime: "runc", now: () => time, memoryAvailableMiB: () => 30_000, diskFreeMiB: () => 400_000 });
		await workspaces.reapIdle(); // first sight: everything counts as just touched
		assert.equal(state.stopped.size, 0);
		time += 11 * 60_000;
		await workspaces.exec("fresh-workspace", { command: "true", timeoutMs: 1000 }).catch(() => {});
		const result = await workspaces.reapIdle();
		assert.deepEqual(result.stopped, ["idle-workspace"]);
		assert.ok(state.stopped.has("idle-workspace"));
		assert.ok(state.running.has("busy-workspace"));
		assert.ok(state.running.has("fresh-workspace"));
	});

	it("stops idle workspaces sooner when memory is short, idlest first", async () => {
		const { state, docker } = world({ running: ids(8) });
		let time = 5_000_000;
		const workspaces = createWorkspaces({ docker, runtime: "runc", now: () => time, memoryAvailableMiB: () => 2000, diskFreeMiB: () => 400_000 });
		await workspaces.reapIdle();
		time += 2 * 60_000;
		const result = await workspaces.reapIdle();
		assert.equal(result.stopped.length, 6);
		assert.equal(state.running.size, 2);
	});

	it("never touches a workspace being created", async () => {
		const { docker } = world({ running: [] });
		const workspaces = createWorkspaces({ docker, runtime: "runc", memoryAvailableMiB: () => 30_000, diskFreeMiB: () => 400_000 });
		assert.deepEqual((await workspaces.reapIdle()).stopped, []);
	});
});
