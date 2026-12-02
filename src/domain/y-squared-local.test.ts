import { describe, expect, it } from "vitest";
import {
	computerThreadChoices,
	computerThreadRefusal,
	Y_SQUARED_COMPUTER_NOTE,
} from "./y-squared-local";

const caps = {
	providers: ["openai"],
	folders: [{ name: "app", path: "/Users/a/app", repo: "a/app" }],
} as never;

describe("computer-placed Y² choices", () => {
	it("lists only the computer's own models, all marked as run on it", () => {
		const choices = computerThreadChoices(caps, true);
		expect(choices.enabled).toBe(true);
		expect(choices.models.length).toBeGreaterThan(0);
		for (const model of choices.models) {
			expect(model.id.startsWith("local/openai/")).toBe(true);
			expect(model.route).toBe("This computer");
			expect(model.usable).toBe(true);
			expect(model.harness).toBe("api");
		}
	});
	it("lists nothing for a computer that has not reported", () => {
		expect(computerThreadChoices(null, true).models).toEqual([]);
	});
});

describe("computerThreadRefusal", () => {
	const place = "d1";
	it("lets a thread on the same computer through", () => {
		expect(
			computerThreadRefusal(place, { place: "device", deviceId: "d1" }),
		).toBeNull();
	});
	it("refuses a cloud thread, another computer's and an unknown one", () => {
		expect(computerThreadRefusal(place, { place: "cloud" })).toMatch(/cloud/i);
		expect(
			computerThreadRefusal(place, { place: "device", deviceId: "d2" }),
		).toMatch(/another computer/i);
		expect(computerThreadRefusal(place, null)).toMatch(/cloud/i);
	});
	it("says nothing for a cloud-placed Y²", () => {
		expect(computerThreadRefusal(null, { place: "cloud" })).toBeNull();
	});
});

it("the note names the rule", () => {
	expect(Y_SQUARED_COMPUTER_NOTE).toMatch(/this computer/i);
});
