import { expect, it } from "vitest";
import { conversationSnapshotSchema } from "./conversation-delivery";
import { startingTurnLabel, turnPhaseOf } from "./turn-phase";

it("says what the server knows: the workspace is being prepared, else the message is being read", () => {
	expect(startingTurnLabel("workspace")).toBe("Preparing your workspace…");
	expect(startingTurnLabel("waking")).toBe("Waking this chat's machine…");
	expect(startingTurnLabel(undefined)).toBe("Working on it…");
});

it("tells a sleeping machine from a new one, with a phase that pages opened before a deploy still take", () => {
	expect(turnPhaseOf({ phase: "workspace", waking: true })).toBe("waking");
	expect(turnPhaseOf({ phase: "workspace" })).toBe("workspace");
	expect(turnPhaseOf({})).toBeUndefined();
	const progress = {
		sessionId: "11111111-1111-4111-8111-111111111111",
		items: [],
		turnStatus: "running" as const,
		phase: "workspace" as const,
		waking: true,
	};
	expect(
		conversationSnapshotSchema.parse({
			userId: "u",
			sessionId: progress.sessionId,
			revision: "1",
			progress,
		}).progress,
	).toEqual(progress);
});
