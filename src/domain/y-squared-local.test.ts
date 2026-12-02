import { describe, expect, it } from "vitest";
import {
	computerThreadChoices,
	computerThreadRefusal,
	defaultComputerFolder,
	defaultComputerModel,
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

describe("a computer's Y² defaults", () => {
	const two = {
		providers: ["openai", "anthropic"],
		folders: [
			{ name: "app", path: "/Users/a/app", repo: "Me/App" },
			{ name: "other", path: "/Users/a/other", repo: "me/other" },
		],
	} as never;
	it("takes the model last used there when the computer still offers it", () => {
		const models = computerThreadChoices(two, true).models;
		const last = models[models.length - 1]?.id as string;
		expect(defaultComputerModel(two, last)).toBe(last);
	});
	it("takes the first offered model otherwise, and none without a model", () => {
		const first = computerThreadChoices(two, true).models[0]?.id;
		expect(defaultComputerModel(two, null)).toBe(first);
		expect(defaultComputerModel(two, "local/openai/gone")).toBe(first);
		expect(defaultComputerModel(null, null)).toBeNull();
		expect(
			defaultComputerModel({ providers: [], folders: [] } as never, null),
		).toBeNull();
	});
	it("takes the folder of the project's newest thread there when offered", () => {
		expect(
			defaultComputerFolder(two, {
				threadFolder: "/Users/a/other",
				repositories: ["me/app"],
			}),
		).toBe("/Users/a/other");
	});
	it("else the offered folder whose repository is the project's, ignoring case", () => {
		expect(
			defaultComputerFolder(two, {
				threadFolder: "/gone",
				repositories: ["me/APP"],
			}),
		).toBe("/Users/a/app");
		expect(
			defaultComputerFolder(two, {
				threadFolder: null,
				repositories: ["me/app"],
			}),
		).toBe("/Users/a/app");
	});
	it("none when no folder is the project's: Y² never picks an unrelated folder", () => {
		expect(
			defaultComputerFolder(two, { threadFolder: null, repositories: ["x/y"] }),
		).toBeNull();
		expect(
			defaultComputerFolder(null, {
				threadFolder: null,
				repositories: ["me/app"],
			}),
		).toBeNull();
	});
});
