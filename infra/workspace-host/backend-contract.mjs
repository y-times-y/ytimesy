// The behaviour every Backend (backend.mjs) must share, as a test suite any backend's test file can run:
//
//   runBackendContract("firecracker", () => ({ backend }));
//
// It checks what createWorkspaces (workspaces.mjs) relies on, through the Backend API alone: the state a
// machine reports after each lifecycle call, that the calls the idle reaper makes on any machine are safe,
// and that forks and templates round-trip. Backend-specific behaviour (what a command runs as, how a disk is
// copied) is the backend's own test.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertBackend } from "./backend.mjs";

const ID = "ws-contract01";
const FORK = "ws-contract02";
const TEMPLATE = "project-contract01";

/**
 * @param {string} label  shown in the test names
 * @param {() => {backend: import("./backend.mjs").Backend}} make  a fresh, empty backend for each test
 */
export function runBackendContract(label, make) {
	const spec = (backend, id = ID, extra = {}) => ({ id, cpu: 2, memoryMiB: 4096, diskMiB: 16384, image: backend.defaultImage, ...extra });

	describe(`the Backend contract: ${label}`, () => {
		it("is a complete Backend", () => {
			assertBackend(make().backend);
		});

		it("knows no machine it was not given", async () => {
			const { backend } = make();
			assert.equal(await backend.inspect(ID), null);
			assert.deepEqual(await backend.listIds(), []);
			assert.deepEqual(await backend.residentIds(), []);
			await backend.remove(ID);
		});

		it("reports a created machine as running, with the size it was given", async () => {
			const { backend } = make();
			await backend.create(spec(backend, ID, { cpu: 2, memoryMiB: 4096, diskMiB: 16384 }));
			const machine = await backend.inspect(ID);
			assert.equal(machine.id, ID);
			assert.equal(machine.running, true);
			assert.equal(machine.paused, false);
			assert.equal(machine.cpu, 2);
			assert.equal(machine.memoryMiB, 4096);
			assert.equal(machine.diskMiB, 16384);
			assert.equal(machine.forkImage, null);
			assert.deepEqual(await backend.listIds(), [ID]);
			assert.deepEqual(await backend.residentIds(), [ID]);
		});

		it("freezes and thaws: a paused machine is still running and still resident, as `docker pause` leaves it", async () => {
			const { backend } = make();
			await backend.create(spec(backend));
			await backend.pause(ID);
			const frozen = await backend.inspect(ID);
			assert.equal(frozen.paused, true);
			assert.equal(frozen.running, true, "workspaces.mjs starts a machine only when it is not running");
			assert.deepEqual(await backend.residentIds(), [ID]);
			await backend.unpause(ID);
			assert.equal((await backend.inspect(ID)).paused, false);
		});

		it("lets the idle reaper unpause any machine, running, paused or stopped, then stop it", async () => {
			const { backend } = make();
			await backend.create(spec(backend));
			await backend.unpause(ID);
			await backend.pause(ID);
			await backend.unpause(ID);
			await backend.stop(ID);
			await backend.unpause(ID);
			await backend.stop(ID);
			assert.equal((await backend.inspect(ID)).running, false);
		});

		it("stops a machine without losing it, and starts it again", async () => {
			const { backend } = make();
			await backend.create(spec(backend));
			await backend.stop(ID);
			assert.equal((await backend.inspect(ID)).running, false);
			assert.deepEqual(await backend.listIds(), [ID], "a stopped machine still exists");
			assert.deepEqual(await backend.residentIds(), [], "but holds no memory");
			await backend.start(ID);
			assert.equal((await backend.inspect(ID)).running, true);
			assert.deepEqual(await backend.residentIds(), [ID]);
		});

		it("removes a machine for good, and removing it again is not an error", async () => {
			const { backend } = make();
			await backend.create(spec(backend));
			await backend.remove(ID);
			assert.equal(await backend.inspect(ID), null);
			assert.deepEqual(await backend.listIds(), []);
			await backend.remove(ID);
		});

		it("forks: the image carries the parent's disk, the fork records it, removing the image is safe", async () => {
			const { backend } = make();
			await backend.create(spec(backend));
			const image = await backend.commitFork(ID, FORK, { pauseFirst: true });
			assert.equal(typeof image, "string");
			await backend.create(spec(backend, FORK, { image }), image);
			assert.equal((await backend.inspect(FORK)).forkImage, image);
			assert.equal((await backend.inspect(ID)).paused, false, "the parent carries on after the copy");
			await backend.remove(FORK);
			await backend.removeImage(image);
			await backend.removeImage(image);
		});

		it("forks a paused parent without unfreezing it", async () => {
			const { backend } = make();
			await backend.create(spec(backend));
			await backend.pause(ID);
			await backend.commitFork(ID, FORK, { pauseFirst: false });
			assert.equal((await backend.inspect(ID)).paused, true);
		});

		it("keeps templates: listed by name, usable to start a machine, removable once", async () => {
			const { backend } = make();
			await backend.create(spec(backend));
			const image = await backend.commitTemplate(ID, TEMPLATE, { pauseFirst: true });
			const listed = await backend.templates();
			assert.deepEqual(listed.map((template) => template.name), [TEMPLATE]);
			assert.equal(typeof listed[0].size, "string");
			assert.equal(typeof listed[0].createdAt, "string");
			await backend.commitTemplate(ID, TEMPLATE, { pauseFirst: true });
			assert.equal((await backend.templates()).length, 1, "a template of the same name is replaced");
			await backend.create(spec(backend, FORK, { image }));
			assert.equal((await backend.inspect(FORK)).running, true);
			assert.equal(await backend.removeTemplate(TEMPLATE), true);
			assert.equal(await backend.removeTemplate(TEMPLATE), false);
			assert.deepEqual(await backend.templates(), []);
		});

		it("answers what the host needs to admit work", async () => {
			const { backend } = make();
			const free = await backend.diskFreeMiB();
			assert.ok(free === null || (Number.isFinite(free) && free >= 0));
			assert.ok(((await backend.cpuPercentages()) instanceof Map));
			assert.equal(await backend.address(ID), null);
		});
	});
}
