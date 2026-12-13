import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHANNELS } from "../channels.ts";
import { registerRemoteAccessIpc } from "./remote-access-ipc.ts";

/**
 * Settings' list of browsers allowed to use this computer (scopes, last use,
 * Revoke) is reachable only by the app's own page, through the sender-checked
 * registration. Nothing a browser elsewhere or an agent can call grants a
 * scope here.
 */
const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const preload = fs.readFileSync(path.join(SOURCE, "preload.ts"), "utf8");
const CALLS = [
	"remoteAccessList",
	"remoteAccessSetScope",
	"remoteAccessRevoke",
	"remoteAccessEvent",
	"remoteSessionsList",
	"remoteSessionsStop",
	"remoteSessionsEvent",
] as const;
const EVENTS: readonly string[] = ["remoteAccessEvent", "remoteSessionsEvent"];

it("is exposed once each, inside the preload's exact-origin check", () => {
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const expose = preload.indexOf("exposeInMainWorld");
	expect(gate).toBeGreaterThan(-1);
	expect(expose).toBeGreaterThan(gate);
	for (const call of CALLS)
		expect(
			preload.match(new RegExp(`CHANNELS\\.${call}\\b`, "g"))?.length,
			call,
		).toBe(EVENTS.includes(call) ? 2 : 1);
	const values = CALLS.map((call) => CHANNELS[call]);
	expect(new Set(values).size).toBe(values.length);
	for (const value of values) expect(value).toMatch(/^ytimesy:remote-access-/);
});

describe("the calls", () => {
	function wire() {
		const handlers = new Map<
			string,
			(event: unknown, value: unknown) => unknown
		>();
		const calls: unknown[][] = [];
		registerRemoteAccessIpc({
			ipc: {
				handle: (channel, listener) => handlers.set(channel, listener as never),
			},
			fromApp: (event) => {
				if ((event as { app?: boolean }).app !== true)
					throw new Error("Not the app's page.");
			},
			access: () => ({
				list: () => [
					{
						id: "viewer-abc123",
						label: "Chrome",
						until: 1,
						scopes: ["read", "chat"],
					},
				],
				setScope: (...args) => {
					calls.push(["setScope", ...args]);
					return true;
				},
				revoke: (...args) => {
					calls.push(["revoke", ...args]);
				},
			}),
			sessions: {
				live: () => [
					{
						kind: "terminal",
						viewerId: "viewer-abc123",
						label: "Chrome",
						chatId: "c1",
					},
				],
				stopAll: () => {
					calls.push(["stopAll"]);
				},
			},
		});
		return { handlers, calls };
	}
	const app = { app: true };

	it("answers only the app's page", async () => {
		const { handlers } = wire();
		const list = handlers.get(CHANNELS.remoteAccessList);
		expect(await list?.(app, undefined)).toHaveLength(1);
		expect(() => list?.({}, undefined)).toThrow();
	});

	it("lists the live sessions and stops them, for the app's page only", async () => {
		const { handlers, calls } = wire();
		const live = handlers.get(CHANNELS.remoteSessionsList);
		expect(await live?.(app, undefined)).toEqual([
			{
				kind: "terminal",
				viewerId: "viewer-abc123",
				label: "Chrome",
				chatId: "c1",
			},
		]);
		expect(() => live?.({}, undefined)).toThrow();
		expect(() =>
			handlers.get(CHANNELS.remoteSessionsStop)?.({}, undefined),
		).toThrow();
		expect(calls).toEqual([]);
		await handlers.get(CHANNELS.remoteSessionsStop)?.(app, undefined);
		expect(calls).toEqual([["stopAll"]]);
	});

	it("takes a known scope and a boolean only, and revokes by id", async () => {
		const { handlers, calls } = wire();
		const set = handlers.get(CHANNELS.remoteAccessSetScope);
		await set?.(app, { id: "viewer-abc123", scope: "terminal", on: true });
		expect(() =>
			set?.(app, { id: "viewer-abc123", scope: "root", on: true }),
		).toThrow();
		expect(() =>
			set?.(app, { id: "viewer-abc123", scope: "edit", on: "yes" }),
		).toThrow();
		await handlers.get(CHANNELS.remoteAccessRevoke)?.(app, {
			id: "viewer-abc123",
		});
		expect(calls).toEqual([
			["setScope", "viewer-abc123", "terminal", true],
			["revoke", "viewer-abc123"],
		]);
	});
});
