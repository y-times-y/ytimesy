import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	BALLOON_GUEST_FLOOR_MIB,
	REFUSE_BELOW_MIB,
	SHED_BELOW_MIB,
	VM_RESERVE_MIB,
	admissionView,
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

describe("firecracker memory policy", () => {
	it("keeps the larger of 4 GiB and 8% of RAM for the host", () => {
		assert.equal(hostReserveMiB(16_384), 4096);
		assert.equal(hostReserveMiB(R8I), 5060);
	});

	it("an r8i.2xlarge admits about 45 machines, not the 82 to 97 the 768 MiB guess allowed", () => {
		const view = admissionView({ totalMiB: R8I, hostAvailableMiB: 62_000, rssMibs: [] });
		// The shared formula in density.mjs, as workspaces.mjs feeds it (it adds the headroom back).
		const slots = freeSlotsFor({ resident: 0, total: 0, memoryAvailableMiB: view.availableMiB + DENSITY.minHeadroomMiB, diskFreeMiB: 500_000, density: { ...DENSITY, newWorkspaceMiB: view.perWorkspaceMiB } });
		assert.equal(slots, Math.floor((R8I - 5060) / VM_RESERVE_MIB));
		assert.ok(slots >= 45 && slots <= 55, `got ${slots}`);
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
