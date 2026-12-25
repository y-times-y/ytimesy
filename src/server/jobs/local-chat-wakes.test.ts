import { beforeEach, expect, it, vi } from "vitest";
import {
	CHAT_WAKE_LIMITS,
	type WakeInput,
	wakeInput,
} from "#/domain/chat-wake";
import {
	createLocalChatWakes,
	type LocalWake,
	type LocalWakeStore,
} from "./local-chat-wakes";

const start = Date.UTC(2026, 11, 25, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The app's store: what it holds outlives an engine, as a restart does. */
function memoryStore(): LocalWakeStore & { rows: Map<string, string> } {
	const rows = new Map<string, string>();
	return {
		rows,
		all: () => [...rows.values()].map((row) => JSON.parse(row) as LocalWake),
		save: (wake) => void rows.set(wake.id, JSON.stringify(wake)),
		remove: (id) => void rows.delete(id),
	};
}

let now = start;
let store = memoryStore();
const submit = vi.fn();
const route = vi.fn((_chatId: string): string | null => "local/openai/model");
const live = vi.fn((_chatId: string) => true);
const engine = () =>
	createLocalChatWakes({
		store,
		submit,
		route,
		live,
		now: () => now,
		timezone: () => "UTC",
	});
const call = (
	wakes: ReturnType<typeof engine>,
	input: Partial<WakeInput>,
	chatId = "chat",
) =>
	wakes.answer(
		chatId,
		wakeInput.parse({ action: "create", reason: "the tests", ...input }),
	);
beforeEach(() => {
	now = start;
	store = memoryStore();
	submit.mockReset().mockResolvedValue({ started: true });
	route.mockReset().mockReturnValue("local/openai/model");
	live.mockReset().mockReturnValue(true);
});

it("wakes the chat at the time, once, also after the app was closed", async () => {
	const said = call(engine(), { time: { inMinutes: 10 }, note: "Merge." });
	expect(said).toMatch(/computer is on and ytimesy is open/);
	const restarted = engine();
	await restarted.tick();
	expect(submit).not.toHaveBeenCalled();
	now = start + 3 * HOUR;
	await restarted.tick();
	await restarted.tick();
	expect(submit).toHaveBeenCalledOnce();
	const request = submit.mock.calls[0]?.[0];
	expect(request).toMatchObject({ chatId: "chat", sentBy: "wake" });
	expect(request.text).toContain("Merge.");
	expect(request.text).toContain("late");
	expect(restarted.waiting("chat")).toEqual([]);
});

it("sends the same message again when the app died before it was settled", async () => {
	const wakes = engine();
	call(wakes, { time: { inMinutes: 1 } });
	now = start + MINUTE;
	submit.mockImplementationOnce(() => new Promise(() => {}));
	void wakes.tick();
	await Promise.resolve();
	now = start + 2 * HOUR;
	await engine().tick();
	const [first, second] = submit.mock.calls.map((entry) => entry[0]);
	expect(second).toEqual(first);
	expect(second.messageId).toBeTruthy();
});

it("repeats, skipping the times the computer slept through", async () => {
	const wakes = engine();
	call(wakes, { time: { everyMinutes: 10 } });
	now = start + 65 * MINUTE;
	await wakes.tick();
	await wakes.tick();
	expect(submit).toHaveBeenCalledOnce();
	now = start + 70 * MINUTE;
	await wakes.tick();
	expect(submit).toHaveBeenCalledTimes(2);
	now = start + CHAT_WAKE_LIMITS.repeatExpiryMs + MINUTE;
	await wakes.tick();
	expect(wakes.waiting("chat")).toEqual([]);
});

it("refuses what cannot reach a computer, with the reason and another way", () => {
	const wakes = engine();
	for (const input of [
		{ github: { event: "check_run" } },
		{ webhook: { source: "CI" } },
	]) {
		const said = call(wakes, input);
		expect(said).toMatch(/^Not created\..*computer/);
		expect(said).toContain("command");
	}
	expect(wakes.waiting("chat")).toEqual([]);
});

it("keeps to the limits of a day, and puts a wake off instead of losing it", async () => {
	const wakes = engine();
	call(wakes, { time: { everyMinutes: 5 } });
	for (let n = 1; n <= CHAT_WAKE_LIMITS.firesPerChatPerDay + 20; n++) {
		now = start + n * 5 * MINUTE;
		await wakes.tick();
	}
	expect(submit).toHaveBeenCalledTimes(CHAT_WAKE_LIMITS.firesPerChatPerDay);
	now = start + 5 * MINUTE + 24 * HOUR;
	await wakes.tick();
	expect(submit).toHaveBeenCalledTimes(CHAT_WAKE_LIMITS.firesPerChatPerDay + 1);
});

it("counts a cancelled wake's fires too, and limits the active ones", async () => {
	const wakes = engine();
	for (let n = 0; n < CHAT_WAKE_LIMITS.activePerChat; n++)
		call(wakes, { time: { inMinutes: 5 } });
	expect(call(wakes, { time: { inMinutes: 5 } })).toMatch(/already has 10/);
	const [first] = wakes.waiting("chat");
	expect(wakes.cancel("chat", first?.id ?? "")).toBe(true);
	expect(call(wakes, { time: { inMinutes: 5 } })).not.toMatch(/^Not/);
	expect(wakes.cancel("another chat", wakes.waiting("chat")[0]?.id ?? "")).toBe(
		false,
	);
});

it("tries a declined send again, then stops and says so", async () => {
	const wakes = engine();
	call(wakes, { time: { inMinutes: 1 } });
	submit.mockResolvedValue({ started: false, reason: "off" });
	for (let n = 0; n < 10; n++) {
		now += HOUR;
		await wakes.tick();
	}
	expect(submit).toHaveBeenCalledTimes(CHAT_WAKE_LIMITS.deliveryAttempts);
	expect(wakes.waiting("chat")[0]?.problem).toBeTruthy();
});

it("ends the wakes of a chat that was archived, removed or moved away", async () => {
	const wakes = engine();
	call(wakes, { time: { inMinutes: 1 } });
	live.mockReturnValue(false);
	now = start + HOUR;
	await wakes.tick();
	live.mockReturnValue(true);
	await wakes.tick();
	expect(submit).not.toHaveBeenCalled();
	expect(wakes.waiting("chat")).toEqual([]);
});
