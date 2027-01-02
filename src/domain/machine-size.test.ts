import { describe, expect, it } from "vitest";
import {
	DEFAULT_MACHINE_SIZE,
	effectiveMachineResources,
	MACHINE_SIZES,
	type MachineSizeId,
	machineChangeProblem,
	machineFits,
	machineSize,
	machineSizeId,
	machineSpecShort,
	machineSpecText,
} from "./machine-size";

describe("machine sizes", () => {
	it("defaults task machines to 4 vCPU, 8 GiB RAM and 16 GiB disk (medium: measured sufficient)", () => {
		expect(DEFAULT_MACHINE_SIZE).toBe("medium");
		expect(machineSize()).toMatchObject({
			cpu: 4,
			memory: 8192,
			storage: 16384,
		});
	});
	it("has unique, ordered presets and rejects arbitrary resources", () => {
		expect(MACHINE_SIZES.map((size) => size.id)).toEqual([
			"small",
			"medium",
			"large",
			"extra-large",
		]);
		expect(machineSizeId.safeParse("huge").success).toBe(false);
	});
	it("offers Ultra through the existing saved preference with bounded resources", () => {
		expect(machineSize("extra-large")).toMatchObject({
			name: "Ultra",
			cpu: 8,
			memory: 16384,
			storage: 65536,
		});
		for (const size of MACHINE_SIZES) {
			expect(size.cpu).toBeLessThanOrEqual(8);
			expect(size.memory).toBeLessThanOrEqual(16384);
			expect(size.storage).toBeLessThanOrEqual(65536);
		}
	});
	it("grows prepared copies without shrinking inherited resources", () => {
		expect(
			effectiveMachineResources(machineSize("small"), machineSize("large")),
		).toEqual({ cpu: 4, memory: 16384, storage: 16384 });
		expect(
			effectiveMachineResources(
				{ cpu: 4, memory: 16384, storage: 65536 },
				machineSize(),
			),
		).toEqual({ cpu: 4, memory: 16384, storage: 65536 });
		expect(
			effectiveMachineResources(
				machineSize("extra-large"),
				machineSize("small"),
			),
		).toEqual({ cpu: 8, memory: 16384, storage: 65536 });
	});
});

it("says a machine size in words, the default when none is set", () => {
	expect(machineSpecText("small")).toBe(
		"Small · 2 vCPU · 4 GiB RAM · 16 GiB disk",
	);
	expect(machineSpecText("extra-large")).toBe(
		"Ultra · 8 vCPU · 16 GiB RAM · 64 GiB disk",
	);
	expect(machineSpecText()).toBe("Medium · 4 vCPU · 8 GiB RAM · 16 GiB disk");
	expect(machineSpecText(null)).toBe(machineSpecText("medium"));
});

it("a person picks by CPUs and memory", () => {
	expect(MACHINE_SIZES.map(({ id }) => machineSpecShort(id))).toEqual([
		"2 CPUs · 4 GB",
		"4 CPUs · 8 GB",
		"4 CPUs · 16 GB",
		"8 CPUs · 16 GB",
	]);
});

it("offers every size to a new thread, and only as large or larger to one with a machine", () => {
	const offered = (has: MachineSizeId | null) =>
		MACHINE_SIZES.filter(({ id }) => machineFits(id, has)).map(({ id }) => id);
	expect(offered(null)).toHaveLength(4);
	expect(offered("medium")).toEqual(["medium", "large", "extra-large"]);
	expect(offered("extra-large")).toEqual(["extra-large"]);
});

it("says why a machine is not the picked size, and nothing when it is", () => {
	expect(machineChangeProblem({ kind: "first-start" })).toBeNull();
	expect(
		machineChangeProblem({ kind: "grown", fromGiB: 8, memoryGiB: 16 }),
	).toBeNull();
	expect(
		machineChangeProblem({ kind: "refused", reason: "it is starting" }),
	).toBe("The machine was not changed: it is starting.");
});
