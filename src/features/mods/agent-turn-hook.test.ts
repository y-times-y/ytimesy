import { describe, expect, it } from "vitest";
import { markAgentTurn } from "./agent-turn-hook";

describe("the agent's turn as a style hook", () => {
	it('marks the page with data-agent-turn="running" while a turn runs, and removes it after', () => {
		const root = { dataset: {} as Record<string, string | undefined> };
		markAgentTurn(root, true);
		expect(root.dataset.agentTurn).toBe("running");
		markAgentTurn(root, false);
		expect(root.dataset.agentTurn).toBeUndefined();
	});
});
