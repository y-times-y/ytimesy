import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	BALLOON_GUEST_FLOOR_MIB,
	REFUSE_BELOW_MIB,
	SHED_BELOW_MIB,
	VM_RESERVE_MIB,
	admissionView,
	refuseBelowMiB,
	shedBelowMiB,
	balloonTargetMiB,
	committedMiB,
	hostReserveMiB,
	memoryPressure,
	parseMemAvailableMiB,
	parseMemTotalMiB,
	vmMemoryCapMiB,
} from "./firecracker-memory.mjs";
import { freeSlotsFor, DENSITY } from "./density.mjs";

const R8I = 63_256; // MemTotal of an r8i.2xlarge (64 GiB), MiB
const M7I_METAL = 386_000; // about what Linux sees of an m7i.metal-24xl (384 GiB), MiB

describe("firecracker memory policy", () => {
	it("keeps the larger of 4 GiB and 8% of RAM for the host", () => {
		assert.equal(hostReserveMiB(16_384), 4096);
		assert.equal(hostReserveMiB(R8I), 5060);
	});

	it("the reserve is the busy figure measured in the 100-user run (p95 659 MiB, max 684) plus margin: 900", () => {
		assert.equal(VM_RESERVE_MIB, 900);
	});

	it("a 64 GiB host admits what its reserve allows: floor((RAM - host reserve) / 900)", () => {
		const view = admissionView({ totalMiB: R8I, hostAvailableMiB: 62_000, rssMibs: [] });
		// The shared formula in density.mjs, as workspaces.mjs feeds it (it adds the headroom back).
		const slots = freeSlotsFor({ resident: 0, total: 0, memoryAvailableMiB: view.availableMiB + DENSITY.minHeadroomMiB, diskFreeMiB: 500_000, density: { ...DENSITY, newWorkspaceMiB: view.perWorkspaceMiB } });
		assert.equal(slots, Math.floor((R8I - 5060) / VM_RESERVE_MIB));
		assert.equal(slots, 64);
	});

	it("counts every resident machine at the reservation, or at what it holds when that is more", () => {
		assert.equal(committedMiB([250, 250, 250]), 3 * VM_RESERVE_MIB);
		assert.equal(committedMiB([250, 3000]), VM_RESERVE_MIB + 3000);
		assert.equal(committedMiB([Number.NaN]), VM_RESERVE_MIB);
	});

	it("a machine that grew past its reservation takes slots away", () => {
		const idle = admissionView({ totalMiB: R8I, hostAvailableMiB: 40_000, rssMibs: new Array(20).fill(300) });
		const grown = admissionView({ totalMiB: R8I, hostAvailableMiB: 40_000, rssMibs: [...new Array(19).fill(300), 8000] });
		assert.ok(grown.availableMiB < idle.availableMiB);
		assert.equal(idle.availableMiB - grown.availableMiB, 8000 - VM_RESERVE_MIB);
	});

	it("admits nothing while the host's real memory is low, and says so", () => {
		const low = admissionView({ totalMiB: R8I, hostAvailableMiB: REFUSE_BELOW_MIB - 1, rssMibs: [] });
		assert.equal(low.availableMiB, 0);
		assert.equal(low.pressure, "refuse");
		const fine = admissionView({ totalMiB: R8I, hostAvailableMiB: REFUSE_BELOW_MIB, rssMibs: [] });
		assert.ok(fine.availableMiB > 0);
	});

	it("one signal drives admission and the idle reaper: shed first, refuse a little lower", () => {
		assert.equal(memoryPressure(SHED_BELOW_MIB), "ok");
		assert.equal(memoryPressure(SHED_BELOW_MIB - 1), "shed");
		assert.equal(memoryPressure(REFUSE_BELOW_MIB - 1), "refuse");
		assert.equal(memoryPressure(null), "ok");
		assert.ok(SHED_BELOW_MIB > REFUSE_BELOW_MIB);
		const view = admissionView({ totalMiB: R8I, hostAvailableMiB: SHED_BELOW_MIB - 10, rssMibs: [] });
		assert.equal(view.shedBelowMiB, SHED_BELOW_MIB);
		assert.equal(view.hostAvailableMiB, SHED_BELOW_MIB - 10);
	});

	it("a 384 GiB metal host admits about 390 machines (RAM minus the 8% host reserve, 900 MiB each)", () => {
		const view = admissionView({ totalMiB: M7I_METAL, hostAvailableMiB: 380_000, rssMibs: [] });
		const slots = freeSlotsFor({ resident: 0, total: 0, memoryAvailableMiB: view.availableMiB + DENSITY.minHeadroomMiB, diskFreeMiB: 1_250 * 1024, density: { ...DENSITY, maxResident: view.maxResident, newWorkspaceMiB: view.perWorkspaceMiB } });
		assert.equal(slots, Math.floor((M7I_METAL - hostReserveMiB(M7I_METAL)) / VM_RESERVE_MIB));
		assert.ok(slots >= 385 && slots <= 400, `got ${slots}`);
		assert.ok(view.maxResident >= slots, "the resident cap built for 75-slot hosts does not clip a big host");
	});

	it("the low marks scale with the host: max(10 GiB, 6% of RAM) to refuse, 1.2 times that to shed", () => {
		assert.equal(refuseBelowMiB(R8I), REFUSE_BELOW_MIB);
		assert.equal(shedBelowMiB(R8I), SHED_BELOW_MIB);
		assert.equal(refuseBelowMiB(M7I_METAL), Math.round(M7I_METAL * 0.06));
		assert.equal(shedBelowMiB(M7I_METAL), Math.round(Math.round(M7I_METAL * 0.06) * 1.2));
		assert.equal(memoryPressure(refuseBelowMiB(M7I_METAL) - 1, M7I_METAL), "refuse");
		assert.equal(memoryPressure(refuseBelowMiB(M7I_METAL), M7I_METAL), "shed");
		assert.equal(memoryPressure(shedBelowMiB(M7I_METAL), M7I_METAL), "ok");
		// 15 GiB free is plenty on a 64 GiB host and already pressure on a 384 GiB one.
		assert.equal(memoryPressure(15_000, R8I), "ok");
		assert.equal(memoryPressure(15_000, M7I_METAL), "refuse");
		const view = admissionView({ totalMiB: M7I_METAL, hostAvailableMiB: 25_000, rssMibs: [] });
		assert.equal(view.pressure, "shed");
		assert.equal(view.shedBelowMiB, shedBelowMiB(M7I_METAL));
	});

	it("a machine's hard cap is its RAM plus the VMM's overhead", () => {
		assert.equal(vmMemoryCapMiB(8192), 8192 + 256);
	});

	it("inflates the balloon by what an idle guest has free, keeping some, and never squeezes it below its floor", () => {
		assert.equal(balloonTargetMiB({ guestMiB: 8192, memFreeMiB: 6000 }), 5744);
		assert.equal(balloonTargetMiB({ guestMiB: 4096, memFreeMiB: 4000 }), 4096 - BALLOON_GUEST_FLOOR_MIB);
		assert.equal(balloonTargetMiB({ guestMiB: 4096, memFreeMiB: 100 }), 0);
	});

	it("reads MemTotal and MemAvailable", () => {
		const text = "MemTotal:       64774144 kB\nMemFree: 1 kB\nMemAvailable:   63000000 kB\n";
		assert.equal(parseMemTotalMiB(text), 63256);
		assert.equal(parseMemAvailableMiB(text), 61523);
		assert.equal(parseMemTotalMiB("x"), null);
	});
});
