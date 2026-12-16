import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
	query: vi.fn(async () => ({ rows: [{ email: "a@example.com" }] })),
}));
vi.mock("./database", () => ({ database: () => db }));
vi.mock("./user-customizations", () => ({
	readUserCustomizations: async () => ({
		styles: [],
		mods: [
			{
				folder: "charts",
				files: {
					"mod.json": JSON.stringify({
						id: "charts",
						name: "Charts",
						version: "1.0.0",
						api: 2,
						slots: [
							{
								type: "reply.block",
								id: "chart",
								title: "Chart",
								entry: "c.html",
								fence: "chart",
								hint: "JSON",
							},
						],
					}),
					"c.html": "",
				},
			},
		],
	}),
}));

const { replyRenderersForUser } = await import("./reply-renderers");
const SETTING = "YTIMESY_CUSTOMIZATION_USERS";

afterEach(() => {
	delete process.env[SETTING];
	db.query.mockClear();
});

describe("the reply renderers a turn names", () => {
	it("are none, with no read at all, while the customization flag is off", async () => {
		expect(await replyRenderersForUser("u1")).toEqual([]);
		expect(db.query).not.toHaveBeenCalled();
	});

	it("are the account's when the flag is on for everyone, or for this person", async () => {
		const chart = [{ via: "fence", name: "chart", hint: "JSON" }];
		process.env[SETTING] = "*";
		expect(await replyRenderersForUser("u1")).toEqual(chart);
		process.env[SETTING] = "a@example.com";
		expect(await replyRenderersForUser("u1")).toEqual(chart);
		process.env[SETTING] = "someone-else";
		expect(await replyRenderersForUser("u1")).toEqual([]);
	});
});
