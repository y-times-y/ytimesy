import { expect, it } from "vitest";
import {
	type LocalChatListEntry,
	localChatListedModel,
	withLocalChats,
} from "./local-chat-reads";
import { localRevision } from "./local-route";
import { localThreadRows } from "./local-thread-list";

it("a chat made on this computer lists the model of its last send or pick", () => {
	expect(
		localChatListedModel({
			fields: { listedModelId: "local/codex/gpt-6.1-sol" },
			route: { modelId: "local/openai/gpt-5" },
		}),
	).toBe("local/codex/gpt-6.1-sol");
});

it("without a pick it lists its last turn's route, then an imported session's model, else nothing", () => {
	expect(
		localChatListedModel({ route: { modelId: "local/openai/gpt-5" } }),
	).toBe("local/openai/gpt-5");
	// As this computer keeps it: the bare model, and the login it ran on.
	expect(
		localChatListedModel({
			route: {
				modelId: "claude-opus-5-6",
				revision: localRevision("claude-code"),
			},
		}),
	).toBe("local/claude-code/claude-opus-5-6");
	expect(localChatListedModel({ model: "claude-opus-4-1" })).toBe(
		"claude-opus-4-1",
	);
	expect(localChatListedModel({ fields: { listedModelId: "" } })).toBe(
		undefined,
	);
	expect(localChatListedModel(null)).toBeUndefined();
});

const entry = (over: Partial<LocalChatListEntry> = {}): LocalChatListEntry => ({
	id: "c1",
	title: "t",
	folder: "/x/app",
	state: "idle",
	updatedAt: 1,
	itemsRev: 1,
	complete: true,
	localOnly: true,
	...over,
});

it("a local-only row and a local project's row carry the list entry's model", () => {
	const [row] = localThreadRows([entry({ model: "local/codex/gpt-6.1-sol" })]);
	expect(row?.chat.listedModelId).toBe("local/codex/gpt-6.1-sol");
	const added = withLocalChats(
		[],
		[
			entry({
				projectId: "local-0123456789abcdef",
				model: "local/openai/gpt-5",
			}),
		],
		"local-0123456789abcdef",
	);
	expect(added[0]).toMatchObject({ listedModelId: "local/openai/gpt-5" });
});
