import { describe, expect, it } from "vitest";
import { SessionItemId } from "./ids";
import type { ComputerChoice } from "./local-capabilities";
import { localModelOptions, localRouteId } from "./local-route";
import type { SessionItem } from "./session-item";
import {
	isSideChat,
	sessionsInSubagentTree,
	sideChatInstructions,
	sideChatModelRefusal,
	sideChatModelText,
	sideChatPicker,
	sideChatReadOnly,
	sideChatSendTarget,
	slashCommandOpensSideChat,
} from "./side-chat";
import {
	composerSlashCommands,
	parseSlashDraft,
	slashMenuCommands,
} from "./slash-command";

const running = composerSlashCommands({
	authenticated: true,
	requiresAccountLogin: true,
	turnRunning: true,
	canSend: false,
	hasLastUserMessage: true,
	canCompact: false,
	hasModels: true,
});

describe("side chat", () => {
	it("lists /side in the command menu while Main is working", () => {
		const draft = parseSlashDraft("/");
		expect(draft).not.toBeNull();
		const menu = slashMenuCommands(
			draft ?? { query: "", argument: "" },
			running,
		);
		expect(menu.map((command) => command.trigger)).toContain("/side");
		const side = menu.find((command) => command.id === "side");
		expect(side && slashCommandOpensSideChat(side)).toBe(true);
	});

	it("sends on the side session and leaves the parent untouched", () => {
		expect(
			sideChatSendTarget({
				parentSessionId: "parent",
				sideSessionId: "side",
				sideTurnStatus: "idle",
			}),
		).toEqual({ sessionId: "side", queueOn: "none", parent: "untouched" });
		expect(
			sideChatSendTarget({
				parentSessionId: "parent",
				sideSessionId: "side",
				sideTurnStatus: "running",
			}),
		).toEqual({ sessionId: "side", queueOn: "side", parent: "untouched" });
		expect(() =>
			sideChatSendTarget({
				parentSessionId: "parent",
				sideSessionId: "parent",
				sideTurnStatus: "running",
			}),
		).toThrow(/cannot be the main chat/);
	});

	it("grounds the side turn in the main chat without addressing Main", () => {
		const items: SessionItem[] = [
			{
				kind: "userMessage",
				id: SessionItemId("user"),
				text: "Fix the login bug",
			},
			{
				kind: "agentMessage",
				id: SessionItemId("agent"),
				text: "Editing auth.ts",
			},
			{
				kind: "commandExecution",
				id: SessionItemId("cmd"),
				command: "npm test",
				cwd: null,
				status: "inProgress",
				output: null,
				exitCode: null,
			},
		];
		const text = sideChatModelText("what is Main doing?", items);
		expect(text).toContain("what is Main doing?");
		expect(text).toContain("Editing auth.ts");
		expect(text).toContain("npm test");
		expect(text).toContain("must not message or stop it");
	});

	it("keeps a side chat out of the helper tree", () => {
		const sessions = [
			{ id: "root", parentSessionId: null, agentBudget: null },
			{
				id: "side",
				parentSessionId: "root",
				agentBudget: { sideChat: true as const },
			},
			{
				id: "under-side",
				parentSessionId: "side",
				agentBudget: null,
			},
			{ id: "helper", parentSessionId: "root", agentBudget: null },
		];
		expect(isSideChat(sessions[1])).toBe(true);
		expect(
			sessionsInSubagentTree("root", sessions).map((session) => session.id),
		).toEqual(["root", "helper"]);
	});
});

it("reads but never writes the checkout while Main's turn runs", () => {
	expect(sideChatReadOnly("running")).toBe(true);
	for (const status of ["idle", "completed", "failed", undefined] as const)
		expect(sideChatReadOnly(status)).toBe(false);
	expect(sideChatInstructions()).toContain(
		"While Main is working, your tools are read-only",
	);
});

const localModel = localRouteId("anthropic", "claude-opus-5-5");
const cloudModel = "api/11111111-1111-4111-8111-111111111111/gpt-6";

function computer(overrides: Partial<ComputerChoice> = {}): ComputerChoice {
	return {
		id: "mac",
		name: "Work Mac",
		online: true,
		here: false,
		disabled: false,
		folders: [{ name: "app", path: "/Users/a/app" }],
		models: localModelOptions(["anthropic", "openai"]),
		...overrides,
	};
}

describe("a side chat of a chat on a computer", () => {
	const onMac = { place: "device", deviceId: "mac" } as const;

	it("takes only local models, and a cloud chat's side chat only cloud models", () => {
		expect(sideChatModelRefusal({ parent: onMac, modelId: localModel })).toBe(
			null,
		);
		expect(sideChatModelRefusal({ parent: onMac, modelId: cloudModel })).toBe(
			"This chat runs on your computer: pick a model from This computer.",
		);
		expect(
			sideChatModelRefusal({ parent: { place: "cloud" }, modelId: localModel }),
		).toBe(
			"This chat runs in the cloud. Choose a cloud model, or start a new chat on your computer.",
		);
		expect(
			sideChatModelRefusal({ parent: { place: "cloud" }, modelId: cloudModel }),
		).toBe(null);
	});

	it("lists that computer's models and starts on Main's current local model", () => {
		const picker = sideChatPicker({
			parent: onMac,
			computers: [computer()],
			mainModelId: localModel,
		});
		expect(picker).toMatchObject({ place: "device", unavailable: null });
		if (picker.place !== "device") throw new Error("expected device");
		expect(picker.models.map((model) => model.id)).toEqual(
			computer().models.map((model) => model.id),
		);
		expect(picker.models.every((model) => model.id.startsWith("local/"))).toBe(
			true,
		);
		expect(picker.defaultModelId).toBe(localModel);
	});

	it("falls back to the computer's first model when Main's is not offered, never to a cloud one", () => {
		const picker = sideChatPicker({
			parent: onMac,
			computers: [computer()],
			mainModelId: cloudModel,
		});
		if (picker.place !== "device") throw new Error("expected device");
		expect(picker.defaultModelId).toBe(picker.models[0]?.id);
		expect(picker.defaultModelId.startsWith("local/")).toBe(true);
	});

	it("says why when the computer is offline, has no models or is gone, and offers nothing", () => {
		const offline = sideChatPicker({
			parent: onMac,
			computers: [
				computer({
					online: false,
					disabled: true,
					note: "offline",
					models: [],
				}),
			],
			mainModelId: localModel,
		});
		expect(offline).toMatchObject({
			place: "device",
			models: [],
			defaultModelId: "",
			unavailable: "Work Mac is offline. Open ytimesy there.",
		});
		expect(
			sideChatPicker({
				parent: onMac,
				computers: [
					computer({ disabled: true, note: "not set up", models: [] }),
				],
				mainModelId: localModel,
			}),
		).toMatchObject({
			unavailable: "Work Mac has no models. Add a key or sign in there.",
		});
		expect(
			sideChatPicker({ parent: onMac, computers: [], mainModelId: localModel }),
		).toMatchObject({
			models: [],
			unavailable: "That computer is not paired with your account.",
		});
	});

	it("is the cloud picker for a cloud chat", () => {
		expect(
			sideChatPicker({
				parent: { place: "cloud" },
				computers: [computer()],
				mainModelId: cloudModel,
			}),
		).toEqual({ place: "cloud" });
	});
});
