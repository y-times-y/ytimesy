import { describe, expect, it, vi } from "vitest";
import { APP_CUSTOMIZE_TOOL } from "#/domain/app-customize";
import { localRevision } from "#/domain/local-route";
import { LOOK_TOOL } from "#/domain/mods-self-check";
import type { DeviceCustomize, DeviceExtraTool } from "./device-turn-ports";
import { deviceTurnPorts } from "./device-turn-ports";
import type { TurnBoxTurnSession } from "./turn-box-client";

const PROJECT = "/Users/me/project";
const MODS = "/Users/me/Library/Application Support/ytimesy/mods";

function customize(): DeviceCustomize & {
	starts: number;
	finishes: number;
} {
	return {
		starts: 0,
		finishes: 0,
		owns: (folder) => folder === MODS,
		start: async function (this: { starts: number }) {
			this.starts++;
		},
		afterTool: async () => null,
		beforeFinish: async function (this: { finishes: number }) {
			this.finishes++;
			return null;
		},
		inspect: async () => "",
		look: async () => ({ text: "pictures", images: [] }),
	};
}

function session(folder: string) {
	return {
		turn: {
			id: "turn-1",
			user_id: "u1",
			session_id: "s1",
			connection_revision: localRevision("openai"),
		},
		port: vi.fn(async (op: string) => {
			if (op === "devicePlacement") return { folder };
			if (op === "mcpListing")
				return { catalog: [], purposes: {}, unavailable: [] };
			return null;
		}),
		modelSdkSettings: () => ({}),
		adapters: () => ({}),
		edgeOrigin: () => "https://edge.test",
		claudeRelay: () => undefined,
	} as unknown as TurnBoxTurnSession;
}

const appCustomize = (): DeviceExtraTool => ({
	name: APP_CUSTOMIZE_TOOL,
	description: "change the app",
	inputSchema: { type: "object" },
	builtIn: true,
	call: async () => "saved",
});

describe("look and the self-check on any chat", () => {
	it("gives look to a project chat, and checks only once that chat changes the app", async () => {
		const eyes = customize();
		const ports = await deviceTurnPorts(session(PROJECT), {
			logins: { apiKey: async () => "key" },
			workspace: (() => {
				throw new Error("unused");
			}) as never,
			commit: async () => undefined,
			extraTools: async () => [appCustomize()],
			customize: eyes,
		});
		const listed = await ports.mcpTools?.(new AbortController().signal);
		expect(listed?.tools[LOOK_TOOL.name]).toBeDefined();
		expect(listed?.tools[APP_CUSTOMIZE_TOOL]).toBeDefined();
		expect(eyes.starts).toBe(0);
		expect(await ports.turnGuard?.active?.()).toBe(false);

		await listed?.tools[APP_CUSTOMIZE_TOOL]?.execute?.(
			{ action: "guide" },
			{
				toolCallId: "g",
				messages: [],
				abortSignal: new AbortController().signal,
			},
		);
		expect(eyes.starts).toBe(0);
		expect(await ports.turnGuard?.active?.()).toBe(false);

		await listed?.tools[APP_CUSTOMIZE_TOOL]?.execute?.(
			{ action: "write", path: "styles/white.css", content: "body{}" },
			{
				toolCallId: "w",
				messages: [],
				abortSignal: new AbortController().signal,
			},
		);
		expect(eyes.starts).toBe(1);
		expect(await ports.turnGuard?.active?.()).toBe(true);
		expect(await ports.turnGuard?.beforeFinish()).toBeNull();
		expect(eyes.finishes).toBe(1);
	});

	it("checks a chat in the mods folder from the start, before it writes", async () => {
		const eyes = customize();
		const ports = await deviceTurnPorts(session(MODS), {
			logins: { apiKey: async () => "key" },
			workspace: (() => {
				throw new Error("unused");
			}) as never,
			commit: async () => undefined,
			customize: eyes,
		});
		const listed = await ports.mcpTools?.(new AbortController().signal);
		expect(listed?.tools[LOOK_TOOL.name]).toBeDefined();
		expect(eyes.starts).toBe(1);
		expect(await ports.turnGuard?.active?.()).toBe(true);
	});
});
