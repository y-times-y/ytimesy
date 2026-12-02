import assert from "node:assert/strict";
import test from "node:test";
import { DENSITY, freeSlotsFor, idleToStop, parseCpuPercent, parseMemAvailableMiB } from "./density.mjs";

test("a 32 GiB host admits far more than the old 3 workspaces", () => {
	// 29 GiB available, nothing resident: (29696 - 4096) / 768 = 33
	assert.equal(freeSlotsFor({ resident: 0, total: 0, memoryAvailableMiB: 29 * 1024, diskFreeMiB: 400_000 }), 33);
});

test("admission shrinks as memory is used and stops at the headroom", () => {
	assert.equal(freeSlotsFor({ resident: 20, total: 20, memoryAvailableMiB: 8192, diskFreeMiB: 400_000 }), 5);
	assert.equal(freeSlotsFor({ resident: 20, total: 20, memoryAvailableMiB: 4000, diskFreeMiB: 400_000 }), 0);
});

test("disk and the caps bound admission too", () => {
	assert.equal(freeSlotsFor({ resident: 0, total: 0, memoryAvailableMiB: 100_000, diskFreeMiB: 10_240 + 3072 * 4 }), 4);
	assert.equal(freeSlotsFor({ resident: 249, total: 249, memoryAvailableMiB: 100_000, diskFreeMiB: 900_000 }), 1);
	assert.equal(freeSlotsFor({ resident: 10, total: 1200, memoryAvailableMiB: 100_000, diskFreeMiB: 900_000 }), 0);
});

test("unknown memory or disk readings never block (the caps still do)", () => {
	assert.equal(freeSlotsFor({ resident: 0, total: 0, memoryAvailableMiB: null, diskFreeMiB: null }), DENSITY.maxResident);
});

test("reads MemAvailable and CPU text", () => {
	assert.equal(parseMemAvailableMiB("MemTotal: 1 kB\nMemAvailable:   20971520 kB\n"), 20480);
	assert.equal(parseMemAvailableMiB("nothing"), null);
	assert.equal(parseCpuPercent("12.34%"), 12.34);
	assert.equal(parseCpuPercent("--"), 0);
});

test("idle workspaces stop after the idle age, busy ones never", () => {
	const now = 10_000_000;
	const activity = new Map([
		["old", now - 11 * 60_000],
		["fresh", now - 30_000],
		["busy-old", now - 20 * 60_000],
	]);
	const cpu = new Map([["busy-old", 40]]);
	assert.deepEqual(idleToStop({ ids: ["old", "fresh", "busy-old"], activity, cpu, now, memoryAvailableMiB: 30_000 }), ["old"]);
});

test("under memory pressure, workspaces idle a minute are stopped, idlest first, a few per pass", () => {
	const now = 10_000_000;
	const ids = Array.from({ length: 10 }, (_, i) => `ws${i}`);
	const activity = new Map(ids.map((id, i) => [id, now - (2 + i) * 60_000]));
	const stopped = idleToStop({ ids, activity, cpu: new Map(), now, memoryAvailableMiB: 3000 });
	assert.equal(stopped.length, 6); // the 6 idlest under pressure (the two past the normal 10 minutes are among them)
	assert.equal(stopped[0], "ws9");
});

test("a workspace seen for the first time counts as just touched", () => {
	const now = 5_000_000;
	assert.deepEqual(idleToStop({ ids: ["new"], activity: new Map(), cpu: new Map(), now, memoryAvailableMiB: 1000 }), []);
});
