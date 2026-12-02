import { describe, expect, it, vi } from "vitest";
import { localRevision } from "#/domain/local-route";
import { deviceTurnPorts } from "./device-turn-ports";
import type { TurnBoxTurnSession } from "./turn-box-client";

describe("a computer's helper model choices", () => {
	it("come from the computer's own list through the edge, never the cloud's", async () => {
		const port = vi.fn(async (op: string) =>
			op === "deviceModels"
				? { models: [{ id: "local/openai/gpt-6-luna", label: "Luna" }] }
				: null,
		);
		const session = {
			turn: {
				user_id: "u1",
				session_id: "s1",
				connection_revision: localRevision("openai"),
			},
			port,
			modelSdkSettings: () => ({}),
			adapters: () => ({}),
			edgeOrigin: () => "https://edge.test",
			claudeRelay: () => undefined,
		} as unknown as TurnBoxTurnSession;
		const ports = await deviceTurnPorts(session, {
			logins: { apiKey: async () => "key" },
			workspace: (() => {
				throw new Error("unused");
			}) as never,
			commit: async () => undefined,
		});
		const models = await ports.subagentToolDeps?.modelChoices?.(
			"u1",
			"p1",
			"local/openai/gpt-6-luna",
		);
		expect(models).toEqual([{ id: "local/openai/gpt-6-luna", label: "Luna" }]);
		expect(port.mock.calls.map(([op]) => op)).toEqual(["deviceModels"]);
	});
});
