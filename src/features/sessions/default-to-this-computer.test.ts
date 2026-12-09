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
