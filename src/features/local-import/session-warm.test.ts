import { describe, expect, it } from "vitest";
import { idleWarmAllowed } from "./session-warm";
import { AGENT_SESSIONS_KEEP_MS, agentSessionsQuery } from "./use-session-scan";

describe("warming the sessions list before the dialog opens", () => {
	it("runs quietly only in a visible window and not on battery", () => {
		expect(idleWarmAllowed({ visible: true, charging: true })).toBe(true);
		expect(idleWarmAllowed({ visible: true, charging: null })).toBe(true);
		expect(idleWarmAllowed({ visible: true, charging: false })).toBe(false);
		expect(idleWarmAllowed({ visible: false, charging: true })).toBe(false);
	});

	it("keeps the last answer for half an hour so the dialog paints it at once", () => {
		const query = agentSessionsQuery(true);
		expect(AGENT_SESSIONS_KEEP_MS).toBeGreaterThanOrEqual(30 * 60_000);
		expect(query.gcTime).toBe(AGENT_SESSIONS_KEEP_MS);
		expect(query.staleTime).toBeLessThan(query.gcTime);
	});
});
