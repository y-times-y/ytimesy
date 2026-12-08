import { describe, expect, it } from "vitest";
import { composerSendIsEnabled } from "./harness-access";
import {
	composerChatRanLocally,
	composerModelPlaces,
	isLocalRevision,
	localConnection,
	localConnectionId,
	localModelOptions,
	localModelSendRefusal,
	localRevision,
	localRouteId,
	modelAfterMoveToCloud,
	parseLocalConnectionId,
	parseLocalRevision,
	parseLocalRouteId,
	ySquaredComposerKind,
} from "./local-route";
import { harnessForModelId } from "./model-harness";

describe("a local chat's composer after its first send and after Move to cloud", () => {
	const local = "local/claude-code/claude-opus-5-5";
	const cloud = (id: string) => ({ id });
	const first = (models: readonly { id: string }[]) => models[0]?.id ?? "";
	it("stays a local chat once it has messages, before its place is read back", () => {
		expect(
			composerChatRanLocally({
				listedModelId: null,
				selectedModelId: local,
				newChat: false,
			}),
		).toBe(true);
		expect(
			composerChatRanLocally({
				listedModelId: null,
				selectedModelId: local,
				newChat: true,
			}),
		).toBe(false);
		expect(
			composerChatRanLocally({
				listedModelId: null,
				selectedModelId: "api/x",
				newChat: false,
			}),
		).toBe(false);
	});
	it("a cloud chat lists no local models, a local chat no cloud ones", () => {
		expect(
			composerModelPlaces({
				localReady: true,
				listedModelId: "api/x",
				newChat: false,
				chatPlace: "cloud",
			}),
		).toMatchObject({ cloud: true, local: false });
		expect(
			composerModelPlaces({
				localReady: true,
				listedModelId: local,
				newChat: false,
				chatPlace: "cloud",
			}),
		).toMatchObject({ cloud: true, local: false });
		expect(
			composerModelPlaces({
				localReady: true,
				listedModelId: local,
				newChat: false,
				chatPlace: "device",
			}),
		).toMatchObject({ cloud: false, local: true });
	});
	it("moving picks the last cloud model, else the preferred, else none", () => {
		expect(modelAfterMoveToCloud([cloud("a"), cloud("b")], "b", first)).toBe(
			"b",
		);
		expect(modelAfterMoveToCloud([cloud("a"), cloud("b")], local, first)).toBe(
			"a",
		);
		expect(modelAfterMoveToCloud([], local, first)).toBe("");
		expect(modelAfterMoveToCloud([cloud(local)], local, first)).toBe("");
	});
	it("the server refuses a local model on a cloud chat, with a clear message", () => {
		expect(
			localModelSendRefusal({ place: "cloud", namesPlace: false }),
		).toMatch(/runs in the cloud.*cloud model/);
		expect(localModelSendRefusal({ place: "device", namesPlace: false })).toBe(
			null,
		);
		expect(localModelSendRefusal({ place: "cloud", namesPlace: true })).toBe(
			null,
		);
	});
});

it("round-trips routes, revisions and connection ids", () => {
	const id = localRouteId("anthropic", "claude-sonnet-5-5");
	expect(id).toBe("local/anthropic/claude-sonnet-5-5");
	expect(parseLocalRouteId(id)).toEqual({
		provider: "anthropic",
		modelId: "claude-sonnet-5-5",
	});
	expect(parseLocalRouteId("local/evil/x")).toBeNull();
	expect(parseLocalRouteId("api/abc/x")).toBeNull();
	expect(parseLocalRevision(localRevision("openai"))).toEqual({
		provider: "openai",
	});
	expect(isLocalRevision("claude-code:x")).toBe(false);
	expect(parseLocalRevision('local:{"provider":"nope"}')).toBeNull();
	expect(parseLocalConnectionId("local:google")).toBe("google");
	expect(parseLocalConnectionId("local:compatible")).toBeNull();
});

it("offers the curated models of the providers with a key on this computer", () => {
	const options = localModelOptions(["anthropic"]);
	expect(options.length).toBeGreaterThan(0);
	expect(options.every((option) => option.provider === "anthropic")).toBe(true);
	expect(options.map((option) => option.id)).toContain(
		"local/anthropic/claude-sonnet-5-5",
	);
	expect(options[0]?.label).not.toContain("on this computer");
	expect(localModelOptions([])).toEqual([]);
	// The desktop's connection lists the same models, so the turn's check passes.
	const connection = localConnection("anthropic");
	expect(connection.revision).toBe(localRevision("anthropic"));
	expect(connection.models.map((model) => model.id)).toContain(
		"claude-sonnet-5-5",
	);
});

it("keeps a local chat to local models and a cloud chat to cloud ones", () => {
	const local = "local/anthropic/claude-sonnet-5-5";
	expect(
		composerModelPlaces({
			localReady: true,
			listedModelId: null,
			newChat: true,
		}),
	).toEqual({ cloud: true, local: true, chatIsLocal: false });
	expect(
		composerModelPlaces({
			localReady: true,
			listedModelId: local,
			newChat: false,
		}),
	).toEqual({ cloud: false, local: true, chatIsLocal: true });
	expect(
		composerModelPlaces({
			localReady: true,
			listedModelId: "api/x/y",
			newChat: false,
		}),
	).toEqual({ cloud: true, local: false, chatIsLocal: false });
	// Moved to the cloud: its last model was local, its next turn is not.
	expect(
		composerModelPlaces({
			localReady: true,
			listedModelId: local,
			newChat: false,
			chatPlace: "cloud",
		}),
	).toEqual({ cloud: true, local: false, chatIsLocal: false });
	// A browser (or an unpaired app) never offers local models.
	expect(
		composerModelPlaces({
			localReady: false,
			listedModelId: null,
			newChat: true,
		}),
	).toEqual({ cloud: true, local: false, chatIsLocal: false });
});

it("reaches Grok with an xAI key on this computer, as a cloud OpenAI-compatible connection to api.x.ai does", () => {
	const connection = localConnection("xai");
	expect(connection.provider).toBe("compatible");
	expect(connection.baseUrl).toBe("https://api.x.ai/v1");
	expect(connection.label).toBe("xAI (Grok) on this computer");
	const ids = connection.models.map((model) => model.id);
	expect(ids.length).toBeGreaterThan(0);
	expect(ids.every((id) => id.startsWith("grok-"))).toBe(true);
	// Its routes round-trip, and its turns name the provider.
	const [option] = localModelOptions(["xai"]);
	expect(option?.provider).toBe("xai");
	expect(parseLocalRouteId(option?.id ?? "")).toEqual({
		provider: "xai",
		modelId: ids[0],
	});
	expect(parseLocalRevision(localRevision("xai"))).toEqual({ provider: "xai" });
	expect(parseLocalConnectionId(localConnectionId("xai"))).toBe("xai");
});

describe("a Claude Code route (its provider id has a hyphen)", () => {
	it("parses and sends like any other local route", () => {
		const id = localRouteId("claude-code", "claude-opus-5-5");
		expect(id).toBe("local/claude-code/claude-opus-5-5");
		expect(parseLocalRouteId(id)).toEqual({
			provider: "claude-code",
			modelId: "claude-opus-5-5",
		});
		expect(
			composerSendIsEnabled({
				harnessId: "api",
				connection: { status: "authenticated" } as never,
				turnStatus: "idle",
				canSend: true,
				busy: false,
				draft: "fix the tests",
				modelId: id,
				slashDraft: false,
			}),
		).toBe(true);
	});
});

it("refuses a model id a shell would act on (Claude Code is started through cmd on Windows)", () => {
	for (const hostile of [
		"x & calc",
		"x | y",
		"x; rm -rf ~",
		"$(touch pwned)",
		"`id`",
		'x" --dangerously-skip-permissions',
		"x\nnext",
		"x > out",
	])
		expect(
			parseLocalRouteId(localRouteId("claude-code", hostile)),
			hostile,
		).toBeNull();
	for (const fine of [
		"claude-opus-5-5",
		"gpt-5.1-codex-max",
		"anthropic/claude-sonnet-5.5:thinking",
		"gemini-2.5-pro",
		"~anthropic/claude-latest",
	])
		expect(parseLocalRouteId(localRouteId("openrouter", fine))?.modelId).toBe(
			fine,
		);
});

it("a model on the user's computer runs the API harness, never Codex's", () => {
	expect(harnessForModelId("local/claude-code/claude-opus-5-5")).toBe("api");
	expect(harnessForModelId("local/openai/gpt-6")).toBe("api");
	expect(harnessForModelId("gpt-6.1-sol")).toBe("codex");
});

describe("a Y²'s composer", () => {
	const local = "local/claude-code/claude-opus-5-5";
	it("a computer Y² offers its computer's models only, even with no message yet", () => {
		expect(
			composerModelPlaces({
				localReady: true,
				listedModelId: local,
				newChat: true,
				chatPlace: null,
				ySquared: "computer",
			}),
		).toEqual({ cloud: false, local: true, chatIsLocal: true });
	});
	it("a cloud Y² offers cloud models only, never this computer's", () => {
		expect(
			composerModelPlaces({
				localReady: true,
				listedModelId: "api/x",
				newChat: true,
				chatPlace: null,
				ySquared: "cloud",
			}),
		).toEqual({ cloud: true, local: false, chatIsLocal: false });
	});
	it("names the kind from the chat's place, else from its stored model", () => {
		expect(
			ySquaredComposerKind({ ySquared: false, listedModelId: local }),
		).toBeNull();
		expect(ySquaredComposerKind({ ySquared: true, listedModelId: local })).toBe(
			"computer",
		);
		expect(
			ySquaredComposerKind({
				ySquared: true,
				listedModelId: null,
				chatPlace: "device",
			}),
		).toBe("computer");
		expect(
			ySquaredComposerKind({
				ySquared: true,
				listedModelId: "api/x",
				chatPlace: "cloud",
			}),
		).toBe("cloud");
		expect(ySquaredComposerKind({ ySquared: true, listedModelId: null })).toBe(
			"cloud",
		);
	});
});

it("offers Fast on a plan model that has it, and only on that one", () => {
	const options = localModelOptions(["codex"], {
		codex: [
			{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", fast: true },
			{ id: "gpt-6-luna", label: "GPT-6 Luna" },
		],
	});
	expect(
		options.find((o) => o.id === "local/codex/gpt-6.2-sol")?.speeds,
	).toEqual([{ id: "fast" }]);
	expect(
		options.find((o) => o.id === "local/codex/gpt-6-luna")?.speeds,
	).toBeUndefined();
});
