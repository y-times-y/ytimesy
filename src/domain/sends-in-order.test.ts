import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSendsInOrder, SendStoppedError } from "./sends-in-order";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function held() {
	let answer = () => {};
	let fail = () => {};
	const promise = new Promise<void>((done, failed) => {
		answer = done;
		fail = () => failed(new Error("not sent"));
	});
	return { promise, answer, fail };
}
const settled = () => vi.advanceTimersByTimeAsync(0);

function line() {
	const inOrder = createSendsInOrder({ maxWaitMs: 30_000 });
	const log: string[] = [];
	const say = (chat: string, text: string, until?: Promise<void>) =>
		inOrder.send(chat, async () => {
			log.push(text);
			await until;
			return text;
		});
	return { inOrder, log, say };
}

it("sends a chat's messages one after another, and other chats' at once", async () => {
	const { log, say } = line();
	const first = held();
	const sent = [
		say("a", "first", first.promise),
		say("a", "second"),
		say("a", "third"),
		say("b", "another chat"),
	];
	await settled();
	expect(log).toEqual(["first", "another chat"]);
	first.answer();
	await Promise.all(sent);
	expect(log).toEqual(["first", "another chat", "second", "third"]);
});

it("a failed send fails for its own message only: the next one still goes", async () => {
	const { say } = line();
	const first = held();
	const failing = expect(say("a", "first", first.promise)).rejects.toThrow(
		"not sent",
	);
	const second = say("a", "second");
	first.fail();
	await failing;
	expect(await second).toBe("second");
});

it("a send that never settles cannot block the chat: the next goes after 30 s, and later ones as usual", async () => {
	const { log, say } = line();
	void say("a", "never answered", held().promise);
	const second = say("a", "second");
	await vi.advanceTimersByTimeAsync(29_999);
	expect(log).toEqual(["never answered"]);
	await vi.advanceTimersByTimeAsync(1);
	expect(await second).toBe("second");
	expect(await say("a", "third")).toBe("third");
});

it("an answer after the 30 s does not let two later sends go at once", async () => {
	const { log, say } = line();
	const late = held();
	const second = held();
	void say("a", "late", late.promise);
	void say("a", "second", second.promise);
	void say("a", "third");
	await vi.advanceTimersByTimeAsync(30_000);
	late.answer();
	await settled();
	expect(log).toEqual(["late", "second"]);
	second.answer();
	await settled();
	expect(log).toEqual(["late", "second", "third"]);
});

it("Stop: waiting messages are not sent (newest handed back first), and the one on its way is stopped before anything later goes", async () => {
	const { inOrder, log, say } = line();
	const first = held();
	void say("a", "first", first.promise);
	const back: string[] = [];
	for (const text of ["second", "third"])
		say("a", text).catch((error) => {
			expect(error).toBeInstanceOf(SendStoppedError);
			back.push(text);
		});
	inOrder.stop("a", async () => void log.push("stop"));
	const later = say("a", "sent after Stop");
	await settled();
	expect(back).toEqual(["third", "second"]);
	expect(log).toEqual(["first"]);
	first.answer();
	await later;
	expect(log).toEqual(["first", "stop", "sent after Stop"]);
});

it("Stop with nothing on its way does nothing more", async () => {
	const { inOrder, log, say } = line();
	await say("a", "answered");
	await settled();
	inOrder.stop("a", async () => void log.push("stop"));
	await settled();
	expect(log).toEqual(["answered"]);
});

it("a send waiting for the connection keeps its place, and hears Stop", async () => {
	const inOrder = createSendsInOrder({ maxWaitMs: 30_000 });
	const log: string[] = [];
	const first = held();
	let stopped = false;
	void inOrder.send("a", async (turn) => {
		turn.hold();
		turn.stopped.addEventListener("abort", () => {
			stopped = true;
		});
		await first.promise;
		log.push("first");
	});
	const second = inOrder.send("a", async () => void log.push("second"));
	const given = expect(second).rejects.toBeInstanceOf(SendStoppedError);
	await vi.advanceTimersByTimeAsync(120_000);
	expect(log).toEqual([]);
	inOrder.stop("a", async () => void log.push("stop"));
	expect(stopped).toBe(true);
	first.answer();
	await settled();
	await given;
	expect(log).toEqual(["first", "stop"]);
});
