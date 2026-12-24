import { describe, expect, it, vi } from "vitest";
import { TurnBoxPortForbidden } from "#/domain/turn-box-protocol";

vi.mock("./database", () => ({
	database: () => {
		throw new Error("no database in this test");
	},
}));

import type { ApiTurn } from "./api-turns";
import { ySquaredPort } from "./turn-box-y-squared-port";

const Y2 = "11111111-1111-4111-8111-111111111111";
const THREAD = "33333333-3333-4333-8333-333333333333";
const LOCAL = "local/openai/gpt-6";
const FOLDER = "/Users/a/app";

type Place =
	| { place: "cloud" }
	| { place: "device"; deviceId: string | null; folder: string | null };

function world(places: Record<string, Place>, threadModel = LOCAL) {
	const calls: { dep: string; args: unknown[] }[] = [];
	const record =
		(dep: string, answer: unknown = null) =>
		async (...args: unknown[]) => {
			calls.push({ dep, args });
			return answer;
		};
	const chats: Record<string, Record<string, unknown>> = {
		[Y2]: { id: Y2, projectId: "p1", parentSessionId: null, harness: "api" },
		[THREAD]: {
			id: THREAD,
			projectId: "p1",
			parentSessionId: null,
			agentRole: null,
			harness: "api",
			listedModelId: threadModel,
		},
	};
	const crewKeys: string[] = [];
	const run = {
		crew: (key: string) => {
			crewKeys.push(key);
			return null;
		},
		metadata: async (_user: string, id: string) => chats[id] ?? null,
		deviceChats: async (_user: string, device: string, ids: string[]) =>
			new Set(
				ids.filter((id) => {
					const place = places[id];
					return place?.place === "device" && place.deviceId === device;
				}),
			),
		localChats: async (_user: string, ids: string[]) =>
			new Set(ids.filter((id) => places[id]?.place === "device")),
		send: record("send", { turnStatus: "running" }),
		models: record("models", {
			enabled: true,
			failover: false,
			models: [{ id: LOCAL, usable: true }],
		}),
		setModel: record("setModel", { found: true, lineWritten: true }),
	} as never;
	const turn = { id: "t1", user_id: "u1", session_id: Y2 } as ApiTurn;
	return {
		calls,
		crewKeys,
		call: (dep: Parameters<typeof ySquaredPort>[1], args: unknown[]) =>
			ySquaredPort(turn, dep, JSON.parse(JSON.stringify(args)), {
				run,
				machines: () => ({}) as never,
				owner: (async (_u: string, id: string) => chats[id] ?? null) as never,
				placement: (async (_u: string, id: string) =>
					places[id] ?? { place: "cloud" }) as never,
				// A Y² placed on a computer is that computer's; any other is the cloud one.
				yMode: (async () =>
					places[Y2]?.place === "device"
						? {
								enabled: true,
								ySquaredId: "cloud-y2",
								computers: [{ id: Y2, deviceId: "d1" }],
							}
						: { enabled: true, ySquaredId: Y2, computers: [] }) as never,
			}),
	};
}

const refused = (promise: Promise<unknown>) =>
	expect(promise).rejects.toBeInstanceOf(TurnBoxPortForbidden);
const here: Place = { place: "device", deviceId: "d1", folder: FOLDER };
const sendTo = (modelId: string, sessionId?: string) => [
	{
		userId: "u1",
		projectId: "p1",
		...(sessionId ? { sessionId } : { createNew: true }),
		machineSize: "large",
	},
	{ text: "t\n\nb", modelId, idempotencyKey: `k-${modelId}-${sessionId}` },
];

describe("ySquared port: Y² placed on a computer keeps what it sends on that computer", () => {
	it("places a new thread on Y²'s own computer and folder, never on a machine size", async () => {
		const w = world({ [Y2]: here });
		await w.call("send", sendTo(LOCAL));
		const send = w.calls.find((c) => c.dep === "send");
		expect(send?.args[1]).toMatchObject({ harnessId: "api", createNew: true });
		expect(send?.args[1]).not.toHaveProperty("machineSize");
		expect(send?.args[2]).toMatchObject({
			modelId: LOCAL,
			localPlace: { deviceId: "d1", folder: FOLDER },
		});
	});

	it("refuses a new thread on a cloud model, whatever the box asks", async () => {
		const w = world({ [Y2]: here });
		await refused(w.call("send", sendTo("gpt-6.2-sol")));
		expect(w.calls.filter((c) => c.dep === "send")).toHaveLength(0);
	});

	it("messages a thread on the same computer", async () => {
		const w = world({ [Y2]: here, [THREAD]: here });
		await w.call("send", sendTo(LOCAL, THREAD));
		expect(w.calls.filter((c) => c.dep === "send")).toHaveLength(1);
		// No new place for an existing thread.
		expect(w.calls.find((c) => c.dep === "send")?.args[2]).not.toHaveProperty(
			"localPlace",
		);
	});

	it("refuses a cloud thread, another computer's thread and a thread on a cloud model", async () => {
		await refused(world({ [Y2]: here }).call("send", sendTo(LOCAL, THREAD)));
		await refused(
			world({
				[Y2]: here,
				[THREAD]: { place: "device", deviceId: "d2", folder: "/x" },
			}).call("send", sendTo(LOCAL, THREAD)),
		);
		await refused(
			world({ [Y2]: here, [THREAD]: here }, "gpt-6.2-sol").call(
				"send",
				sendTo("gpt-6.2-sol", THREAD),
			),
		);
	});

	it("asks for the computer's models, and will not change a cloud thread's model", async () => {
		const w = world({ [Y2]: here });
		await w.call("models", ["u1", "p1"]);
		expect(w.calls.find((c) => c.dep === "models")?.args[2]).toBe("d1");
		await refused(
			w.call("setModel", [
				{ sessionId: THREAD, modelId: LOCAL, line: "x", changeId: "c" },
			]),
		);
		const ok = world({ [Y2]: here, [THREAD]: here });
		await ok.call("setModel", [
			{ sessionId: THREAD, modelId: LOCAL, line: "x", changeId: "c" },
		]);
		expect(ok.calls.some((c) => c.dep === "setModel")).toBe(true);
	});

	it("has its own crew, keyed by its own chat; the cloud Y²'s is the project's", async () => {
		const mine = world({ [Y2]: here });
		await mine.call("crewList", []);
		expect(mine.crewKeys).toEqual([Y2]);
		const cloud = world({});
		await cloud.call("crewList", []);
		expect(cloud.crewKeys).toEqual(["p1"]);
	});

	it("reads and manages only threads on its own computer: a cloud thread, another computer's and another Y² are refused", async () => {
		const read = (w: ReturnType<typeof world>) =>
			w.call("outcome", ["u1", THREAD]);
		await refused(read(world({ [Y2]: here })));
		await refused(
			read(
				world({
					[Y2]: here,
					[THREAD]: { place: "device", deviceId: "d2", folder: "/x" },
				}),
			),
		);
		await refused(world({ [Y2]: here }).call("archive", ["u1", THREAD]));
		// Another of the project's Y²s is never a thread.
		const other = world({ [Y2]: here, "cloud-y2": here });
		await refused(other.call("outcome", ["u1", "cloud-y2"]));
	});

	it("a cloud-placed Y² is unchanged: machine size kept, no local place added", async () => {
		const w = world({});
		await w.call("send", sendTo("gpt-6.2-sol"));
		const send = w.calls.find((c) => c.dep === "send");
		expect(send?.args[1]).toMatchObject({ machineSize: "large" });
		expect(send?.args[2]).not.toHaveProperty("localPlace");
	});
});

describe("ySquared port: which threads are on the computer", () => {
	it("answers from Y²'s own computer, never one the box names", async () => {
		const other: Place = { place: "device", deviceId: "d2", folder: "/x" };
		const w = world({ [Y2]: here, [THREAD]: here, "other-chat": other });
		expect(await w.call("deviceChats", ["u1", [THREAD, "other-chat"]])).toEqual(
			[THREAD],
		);
		// A cloud Y² has no computer: nothing is on it.
		expect(
			await world({ [Y2]: { place: "cloud" } }).call("deviceChats", [
				"u1",
				[THREAD],
			]),
		).toEqual([]);
		await refused(w.call("deviceChats", ["someone-else", [THREAD]]));
		await refused(w.call("deviceChats", ["u1", "not a list"]));
	});

	it("says which chats are private to a computer", async () => {
		const w = world({ [Y2]: { place: "cloud" }, [THREAD]: here });
		expect(await w.call("localChats", ["u1", [THREAD, "other-chat"]])).toEqual([
			THREAD,
		]);
		await refused(w.call("localChats", ["someone-else", [THREAD]]));
		await refused(w.call("localChats", ["u1", "not a list"]));
	});

	it("says whether a chat is a Y² of the project, from the project's mode", async () => {
		const w = world({ [Y2]: here });
		expect(await w.call("isYSquared", ["u1", Y2])).toBe(true);
		expect(await w.call("isYSquared", ["u1", THREAD])).toBe(false);
		await refused(w.call("isYSquared", ["someone-else", Y2]));
	});
});
