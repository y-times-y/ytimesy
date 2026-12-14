import { describe, expect, it } from "vitest";
import {
	computerThreadChoices,
	computerThreadRefusal,
	defaultComputerFolder,
	defaultComputerModel,
	Y_SQUARED_COMPUTER_NOTE,
} from "./y-squared-local";
import { modelListText } from "./y-squared-models";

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
			expect(model.route).toBe("OpenAI on this computer");
			expect(model.usable).toBe(true);
			expect(model.harness).toBe("api");
		}
	});
	it("lists nothing for a computer that has not reported", () => {
		expect(computerThreadChoices(null, true).models).toEqual([]);
	});
});

// The model-list decision for each login combination on the computer: what the
// local Super agent may start or retry a thread on, and why there is nothing.
describe("the computer's models for each login combination", () => {
	const listed = (
		providers: string[],
		logins?: Parameters<typeof computerThreadChoices>[2],
	) =>
		computerThreadChoices({ providers, folders: [] } as never, true, logins);
	it("Claude Code login only: its models, usable, named as Claude Code", () => {
		const choices = listed(["claude-code"], { claudeCode: "signed-in" });
		expect(choices.models.length).toBeGreaterThan(0);
		for (const model of choices.models) {
			expect(model.id.startsWith("local/claude-code/")).toBe(true);
			expect(model.usable).toBe(true);
			expect(model.route).toBe("Claude Code on this computer");
		}
		expect(modelListText(choices)).not.toMatch(/No model is connected/);
	});
	it("Codex CLI login only: the ChatGPT plan's models", () => {
		const choices = listed(["codex"], { claudeCode: "missing" });
		expect(choices.models.length).toBeGreaterThan(0);
		expect(choices.models.every((m) => m.id.startsWith("local/codex/"))).toBe(
			true,
		);
		expect(choices.models[0]?.route).toBe(
			"ChatGPT plan (Codex) on this computer",
		);
	});
	it("Claude Code and Codex together: both", () => {
		const ids = listed(["codex", "claude-code"]).models.map((m) => m.id);
		expect(ids.some((id) => id.startsWith("local/codex/"))).toBe(true);
		expect(ids.some((id) => id.startsWith("local/claude-code/"))).toBe(true);
	});
	it("an API key only: that provider's models", () => {
		const choices = listed(["anthropic"], { claudeCode: "missing" });
		expect(choices.models.length).toBeGreaterThan(0);
		expect(
			choices.models.every((m) => m.id.startsWith("local/anthropic/")),
		).toBe(true);
	});
	it("no login at all: says there is no model login on this computer, never a generic line", () => {
		const choices = listed([], { claudeCode: "missing" });
		expect(choices.models).toEqual([]);
		const text = modelListText(choices);
		expect(text).toMatch(/no model login on this computer/i);
		expect(text).not.toMatch(/No model is connected/);
	});
	it("Claude Code signed out: says so and how to sign in again", () => {
		const text = modelListText(listed([], { claudeCode: "signed-out" }));
		expect(text).toMatch(/Claude Code .*signed out/i);
		expect(text).toMatch(/`claude`/);
	});
	it("a Codex CLI login that could not be used (expired): says the ChatGPT login expired", () => {
		const text = modelListText(
			listed([], { claudeCode: "missing", codexCliUnusable: true }),
		);
		expect(text).toMatch(/ChatGPT login .*expired/i);
		expect(text).toMatch(/codex login/);
	});
	it("a computer that has not reported: says so, not that nothing is connected", () => {
		const text = modelListText(computerThreadChoices(null, true));
		expect(text).toMatch(/not reported/i);
		expect(text).not.toMatch(/No model is connected/);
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
