import { describe, expect, it } from "vitest";
import { defaultLocalModel } from "./default-to-this-computer";

const claude = { id: "local/claude-code/opus" };
const codex = { id: "local/codex/gpt" };
const grok = { id: "local/xai/grok" };
const here = (models: readonly { id: string }[]) => ({
	here: true,
	disabled: false,
	models,
});
const base = {
	desktop: true,
	newChat: true,
	explicitCloud: false,
	localModelChosen: false,
	target: here([grok, codex, claude]),
};

describe("defaultLocalModel", () => {
	it("desktop, new chat, ready: this computer, Claude Code first", () => {
		expect(defaultLocalModel(base)).toBe(claude.id);
	});
	it("falls to Codex, then the first listed model", () => {
		expect(defaultLocalModel({ ...base, target: here([grok, codex]) })).toBe(
			codex.id,
		);
		expect(defaultLocalModel({ ...base, target: here([grok]) })).toBe(grok.id);
	});
	it("prefers the remembered local model", () => {
		expect(defaultLocalModel({ ...base, rememberedModelId: codex.id })).toBe(
			codex.id,
		);
	});
	it("ignores a remembered model this computer does not list", () => {
		expect(defaultLocalModel({ ...base, rememberedModelId: "gpt-x" })).toBe(
			claude.id,
		);
	});
	it("an explicit Cloud pick sticks", () => {
		expect(defaultLocalModel({ ...base, explicitCloud: true })).toBeNull();
	});
	it("web is unchanged", () => {
		expect(defaultLocalModel({ ...base, desktop: false })).toBeNull();
	});
	it("nothing detected, not paired or not ready stays Cloud", () => {
		expect(defaultLocalModel({ ...base, target: here([]) })).toBeNull();
		expect(defaultLocalModel({ ...base, target: null })).toBeNull();
		expect(
			defaultLocalModel({
				...base,
				target: { ...here([claude]), disabled: true },
			}),
		).toBeNull();
	});
	it("another paired computer is not this computer", () => {
		expect(
			defaultLocalModel({
				...base,
				target: { ...here([claude]), here: false },
			}),
		).toBeNull();
	});
	it("existing chats and already-local drafts are left alone", () => {
		expect(defaultLocalModel({ ...base, newChat: false })).toBeNull();
		expect(defaultLocalModel({ ...base, localModelChosen: true })).toBeNull();
	});
});

it("leaves a chat's own local model alone when this computer does not list it right now (never the last model of another chat)", () => {
	const target = {
		here: true,
		disabled: false,
		models: [{ id: "local/codex/gpt-x" }],
	};
	const base = {
		desktop: true,
		newChat: true,
		explicitCloud: false,
		localModelChosen: false,
		target,
		rememberedModelId: "local/codex/gpt-x",
	};
	expect(
		defaultLocalModel({ ...base, keepModelId: "local/claude-code/sonnet" }),
	).toBeNull();
	// A cloud model id, or none, is still replaced by a ready local model.
	expect(defaultLocalModel({ ...base, keepModelId: "openai/gpt-x" })).toBe(
		"local/codex/gpt-x",
	);
	expect(defaultLocalModel({ ...base, keepModelId: null })).toBe(
		"local/codex/gpt-x",
	);
});

it("a computer's Super agent opened in a browser opens on that computer's model, as it does in the app there", () => {
	// Closed to new chats from other devices: its Super agent is not a new chat.
	const there = { here: false, disabled: true, models: [grok, claude] };
	expect(
		defaultLocalModel({
			...base,
			desktop: false,
			target: there,
			computerSuperAgent: true,
		}),
	).toBe(claude.id);
	// Any other chat in a browser is unchanged.
	expect(defaultLocalModel({ ...base, desktop: false, target: there })).toBe(
		null,
	);
});

it("a new chat in a project of another computer opens on that computer's model, unless it is closed to new chats from other devices", () => {
	const there = { here: false, disabled: false, models: [grok, codex] };
	expect(
		defaultLocalModel({
			...base,
			desktop: false,
			target: there,
			computerProject: true,
		}),
	).toBe(codex.id);
	expect(
		defaultLocalModel({
			...base,
			desktop: false,
			target: { ...there, disabled: true },
			computerProject: true,
		}),
	).toBe(null);
});
