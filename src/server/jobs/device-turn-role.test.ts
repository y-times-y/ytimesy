import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { turnIsYSquared } from "./device-turn-role";

const Y2 = "11111111-1111-4111-8111-111111111111";
const CHAT = "22222222-2222-4222-8222-222222222222";

function session(ports: Record<string, unknown>) {
	return {
		turn: { session_id: CHAT },
		port: async (name: string) => {
			const value = ports[name];
			if (value instanceof Error) throw value;
			return value;
		},
	} as never;
}

describe("turnIsYSquared", () => {
	it("is false for an ordinary chat, whether or not its project has a Y²", async () => {
		expect(
			await turnIsYSquared(
				session({
					sessionMetadata: { id: CHAT, projectId: "p1" },
					projectYMode: { enabled: true, ySquaredId: Y2, computers: [] },
				}),
			),
		).toBe(false);
		expect(
			await turnIsYSquared(
				session({
					sessionMetadata: { id: CHAT, projectId: "p1" },
					projectYMode: null,
				}),
			),
		).toBe(false);
	});

	it("is true for the project's cloud Y² or one of its computers' Y²", async () => {
		expect(
			await turnIsYSquared(
				session({
					sessionMetadata: { id: Y2, projectId: "p1" },
					projectYMode: { enabled: true, ySquaredId: Y2, computers: [] },
				}),
			),
		).toBe(true);
		expect(
			await turnIsYSquared(
				session({
					sessionMetadata: { id: CHAT, projectId: "p1" },
					projectYMode: {
						enabled: true,
						ySquaredId: "x",
						computers: [{ id: CHAT }],
					},
				}),
			),
		).toBe(true);
	});

	it("is false for a helper chat of a Y² (it has a parent) and for a chat with no project", async () => {
		expect(
			await turnIsYSquared(
				session({
					sessionMetadata: { id: Y2, projectId: "p1", parentSessionId: "p" },
					projectYMode: { enabled: true, ySquaredId: Y2, computers: [] },
				}),
			),
		).toBe(false);
		expect(
			await turnIsYSquared(session({ sessionMetadata: { id: CHAT } })),
		).toBe(false);
	});

	it("fails closed: a role that cannot be read counts as a Y², which never gets computer use", async () => {
		expect(
			await turnIsYSquared(session({ sessionMetadata: new Error("down") })),
		).toBe(true);
		expect(
			await turnIsYSquared(
				session({
					sessionMetadata: { id: CHAT, projectId: "p1" },
					projectYMode: new Error("down"),
				}),
			),
		).toBe(true);
	});
});

describe("the runner's computer use decision", () => {
	it("reads the chat's role, not whether the ports carry Y² tool deps (a server-registered turn always does)", () => {
		const source = fs.readFileSync("src/server/jobs/device-runner.ts", "utf8");
		expect(source).toContain("turnIsYSquared(session)");
		expect(source).not.toMatch(/options\.computer && !ports\.ySquaredToolDeps/);
	});
});
