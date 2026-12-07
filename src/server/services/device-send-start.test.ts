import { describe, expect, it, vi } from "vitest";
import type { DeviceStartRequest } from "#/domain/turn-box-protocol";
import type { ApiTurn } from "../adapters/api-turns";
import { type DeviceStartPorts, startDeviceSend } from "./device-send-start";

const USER = "user-1";
const DEVICE = "44444444-4444-4444-8444-444444444444";
const CHAT = "11111111-1111-4111-8111-111111111111";
const TURN = "22222222-2222-4222-8222-222222222222";
const LEASE = "33333333-3333-4333-8333-333333333333";

const request: DeviceStartRequest = {
	chatId: CHAT,
	turnId: TURN,
	leaseId: LEASE,
	startedAt: 1_700_000_000_000,
	messageId: "55555555-5555-4555-8555-555555555555",
	text: "hello",
	modelId: "local:anthropic:claude",
};

const running = (over: Partial<ApiTurn> = {}) =>
	({
		id: TURN,
		session_id: CHAT,
		user_id: USER,
		state: "running",
		lease_id: LEASE,
		...over,
	}) as unknown as ApiTurn;

/** In-memory ports: the turn table, the chat, and a send that creates the turn like enqueueApiTurn does inside the scope. */
function ports(
	over: {
		chat?: Awaited<ReturnType<DeviceStartPorts["chat"]>>;
		send?: DeviceStartPorts["send"];
		rows?: Map<string, { turn: ApiTurn; deviceId: string | null }>;
		rate?: DeviceStartPorts["rate"];
	} = {},
) {
	const rows = over.rows ?? new Map();
	const calls: string[] = [];
	const value: DeviceStartPorts = {
		readTurn: async (_user, id) => {
			const row = rows.get(id);
			return row
				? {
						turn: row.turn,
						sessionId: row.turn.session_id,
						deviceId: row.deviceId,
						messageCount: 4,
					}
				: null;
		},
		chat: async () =>
			over.chat === undefined
				? { projectId: "p1", place: "device", deviceId: DEVICE, canary: false }
				: over.chat,
		rate: over.rate ?? (async () => calls.push("rate") as never),
		send:
			over.send ??
			(async ({ start, deviceId }) => {
				calls.push("send");
				rows.set(start.turnId, { turn: running(), deviceId });
			}),
	};
	return { value, rows, calls };
}

describe("a computer's own send registered with the server", () => {
	it("creates the turn the computer named, under its lease, and answers it", async () => {
		const p = ports();
		const outcome = await startDeviceSend(
			{ userId: USER, deviceId: DEVICE, request },
			p.value,
		);
		expect(outcome).toMatchObject({ ok: true, messageCount: 4 });
		expect(p.calls).toEqual(["rate", "send"]);
	});

	it("hands the send the id, the lease and the computer's start time", async () => {
		const send = vi.fn(async ({ start, deviceId }) => {
			rows.set(start.turnId, { turn: running(), deviceId });
		});
		const { value, rows } = ports({ send });
		await startDeviceSend({ userId: USER, deviceId: DEVICE, request }, value);
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				deviceId: DEVICE,
				projectId: "p1",
				start: { turnId: TURN, leaseId: LEASE, startedAt: request.startedAt },
			}),
		);
	});

	it("answers a repeated registration with the same turn and lease, without sending again", async () => {
		const p = ports();
		await startDeviceSend({ userId: USER, deviceId: DEVICE, request }, p.value);
		const again = await startDeviceSend(
			{ userId: USER, deviceId: DEVICE, request },
			p.value,
		);
		expect(again).toMatchObject({ ok: true });
		expect(p.calls.filter((call) => call === "send")).toHaveLength(1);
	});

	it("refuses a chat that is not the user's", async () => {
		const p = ports({ chat: null });
		expect(
			await startDeviceSend(
				{ userId: USER, deviceId: DEVICE, request },
				p.value,
			),
		).toMatchObject({ ok: false, code: "not-found" });
		expect(p.calls).toEqual([]);
	});

	it("refuses a cloud chat and a chat on another computer", async () => {
		for (const chat of [
			{
				projectId: "p1",
				place: "cloud" as const,
				deviceId: null,
				canary: false,
			},
			{
				projectId: "p1",
				place: "device" as const,
				deviceId: "99999999-9999-4999-8999-999999999999",
				canary: false,
			},
		]) {
			const p = ports({ chat });
			expect(
				await startDeviceSend(
					{ userId: USER, deviceId: DEVICE, request },
					p.value,
				),
			).toMatchObject({ ok: false, code: "not-here" });
			expect(p.calls).toEqual([]);
		}
	});

	it("refuses the canary's chat", async () => {
		const p = ports({
			chat: {
				projectId: "p1",
				place: "device",
				deviceId: DEVICE,
				canary: true,
			},
		});
		expect(
			await startDeviceSend(
				{ userId: USER, deviceId: DEVICE, request },
				p.value,
			),
		).toMatchObject({ ok: false, code: "refused" });
	});

	it("refuses with the send's own reason (limits, revocation, the web's gates)", async () => {
		const p = ports({
			send: async () => {
				throw new Error("Your usage window is used up.");
			},
		});
		expect(
			await startDeviceSend(
				{ userId: USER, deviceId: DEVICE, request },
				p.value,
			),
		).toEqual({
			ok: false,
			code: "refused",
			message: "Your usage window is used up.",
		});
	});

	it("refuses when the rate limit stops it, before anything is stored", async () => {
		const p = ports({
			rate: async () => {
				throw new Error("Too many messages.");
			},
		});
		expect(
			await startDeviceSend(
				{ userId: USER, deviceId: DEVICE, request },
				p.value,
			),
		).toMatchObject({ ok: false, code: "refused" });
		expect(p.calls).toEqual([]);
	});

	it("says queued when the send held the message behind a running turn instead of starting it", async () => {
		const p = ports({ send: async () => undefined });
		expect(
			await startDeviceSend(
				{ userId: USER, deviceId: DEVICE, request },
				p.value,
			),
		).toMatchObject({ ok: false, code: "queued" });
	});

	it("never adopts a turn id that exists for something else", async () => {
		const rows = new Map([
			[
				TURN,
				{ turn: running({ session_id: "other" } as never), deviceId: DEVICE },
			],
		]);
		expect(
			await startDeviceSend(
				{ userId: USER, deviceId: DEVICE, request },
				ports({ rows }).value,
			),
		).toMatchObject({ ok: false, code: "duplicate" });
		const queued = new Map([
			[TURN, { turn: running({ state: "queued" } as never), deviceId: DEVICE }],
		]);
		expect(
			await startDeviceSend(
				{ userId: USER, deviceId: DEVICE, request },
				ports({ rows: queued }).value,
			),
		).toMatchObject({ ok: false, code: "duplicate" });
	});
});

describe("a content-free registration (local-first phase 3)", () => {
	const free: DeviceStartRequest = {
		chatId: CHAT,
		turnId: TURN,
		leaseId: LEASE,
		startedAt: 1_700_000_000_000,
		messageId: "55555555-5555-4555-8555-555555555555",
		modelId: "local/codex/gpt-5",
		contentFree: true,
	};
	/** Ports whose contentFree register creates the turn row, like registerContentFreeTurn. */
	function freePorts(enabled = true, chat?: null) {
		const base = ports(chat === null ? { chat: null } : {});
		const calls: string[] = [];
		const value: DeviceStartPorts = {
			...base.value,
			contentFree: {
				enabled: () => enabled,
				openChat: async (input) => {
					calls.push(`open:${input.folderId}`);
				},
				register: async ({ request: sent }) => {
					calls.push("register");
					base.rows.set(sent.turnId, { turn: running(), deviceId: DEVICE });
					return { ok: true };
				},
			},
		};
		return { value, calls, base };
	}

	it("never stores or sends the message: no send, no text reaches a port", async () => {
		const p = freePorts();
		const outcome = await startDeviceSend(
			{ userId: USER, deviceId: DEVICE, request: free },
			p.value,
		);
		expect(outcome).toMatchObject({ ok: true, contentHome: "device" });
		expect(p.calls).toEqual(["register"]);
		expect(p.base.calls).not.toContain("send");
	});

	it("opens the metadata row for a chat that does not exist yet, with the opaque folder, then registers", async () => {
		const p = freePorts(true, null);
		await startDeviceSend(
			{
				userId: USER,
				deviceId: DEVICE,
				request: {
					...free,
					newChat: {
						projectId: "66666666-6666-4666-8666-666666666666",
						folderId: "folder:0123456789abcdef01234567",
					},
				},
			},
			p.value,
		);
		expect(p.calls).toEqual([
			"open:folder:0123456789abcdef01234567",
			"register",
		]);
	});

	it("registers a chat the app opened ahead (it exists): no new row, the registration places it", async () => {
		const p = freePorts();
		await startDeviceSend(
			{
				userId: USER,
				deviceId: DEVICE,
				request: {
					...free,
					newChat: {
						projectId: "66666666-6666-4666-8666-666666666666",
						folderId: "folder:0123456789abcdef01234567",
					},
				},
			},
			p.value,
		);
		expect(p.calls).toEqual(["register"]);
	});

	it("is refused for a user not on the rollout, with no database write", async () => {
		const p = freePorts(false);
		const outcome = await startDeviceSend(
			{ userId: USER, deviceId: DEVICE, request: free },
			p.value,
		);
		expect(outcome).toMatchObject({ ok: false, code: "account-chat" });
		expect(p.calls).toEqual([]);
	});

	it("a repeat finds its turn and keeps the content-free answer", async () => {
		const p = freePorts();
		await startDeviceSend(
			{ userId: USER, deviceId: DEVICE, request: free },
			p.value,
		);
		const again = await startDeviceSend(
			{ userId: USER, deviceId: DEVICE, request: free },
			p.value,
		);
		expect(again).toMatchObject({ ok: true, contentHome: "device" });
		expect(p.calls).toEqual(["register"]);
	});

	it("a message with no text that is not content-free is refused by the protocol", async () => {
		const { deviceStartRequest } = await import("#/domain/turn-box-protocol");
		const { contentFree: _drop, ...plain } = free;
		expect(deviceStartRequest.safeParse(plain).success).toBe(false);
		expect(deviceStartRequest.safeParse(free).success).toBe(true);
	});
});
