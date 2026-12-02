import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import {
	parseSetupSlot,
	SETUP_SLOT_KEY,
	SETUP_SLOT_SCRIPT,
} from "./setup-slot";

function run(stored: string | null, storageThrows = false) {
	const slot = { dataset: {} as Record<string, string> };
	class FakeElement {}
	Object.setPrototypeOf(slot, FakeElement.prototype);
	runInNewContext(SETUP_SLOT_SCRIPT, {
		window: {
			localStorage: {
				getItem: (key: string) => {
					if (storageThrows) throw new Error("blocked");
					return key === SETUP_SLOT_KEY ? stored : null;
				},
			},
		},
		document: { currentScript: { previousElementSibling: slot } },
		HTMLElement: FakeElement,
	});
	return slot.dataset.slot;
}

it("holds the full card's place when this device has seen nothing", () => {
	expect(run(null)).toBeUndefined();
	expect(run("card")).toBeUndefined();
	expect(run("garbage")).toBeUndefined();
});

it("holds the folded line's place, or none, as this device last needed", () => {
	expect(run("bar")).toBe("bar");
	expect(run("none")).toBe("none");
});

it("keeps the full card's place when storage is blocked", () => {
	expect(run(null, true)).toBeUndefined();
});

it("the script and the component read a saved answer the same way", () => {
	for (const saved of [null, "card", "bar", "none", "x"]) {
		const fromScript = run(saved) ?? "card";
		expect(fromScript).toBe(parseSetupSlot(saved));
	}
});
