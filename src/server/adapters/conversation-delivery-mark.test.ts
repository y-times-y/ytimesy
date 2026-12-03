import { describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => [] as { text: string; values: unknown[] }[]);
vi.mock("./database", () => ({
	database: () => ({
		query: async (text: string, values: unknown[]) => {
			queries.push({ text, values });
			return { rows: [] };
		},
	}),
}));

import { markConversationDelivery } from "./conversation-delivery";

describe("marking a chat's delivery", () => {
	it("bumps the chat's delivery revision, as the items trigger does, for one session only", async () => {
		await markConversationDelivery("11111111-1111-4111-8111-111111111111");
		expect(queries).toHaveLength(1);
		expect(queries[0]?.values).toEqual([
			"11111111-1111-4111-8111-111111111111",
		]);
		expect(queries[0]?.text).toMatch(/insert into conversation_delivery/);
		expect(queries[0]?.text).toMatch(
			/nextval\('conversation_delivery_revision'\)/,
		);
		expect(queries[0]?.text).toMatch(/on conflict\(session_id\)/);
	});
});
