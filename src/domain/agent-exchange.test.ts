import { describe, expect, it } from "vitest";
import {
	AGENT_BURST,
	AGENT_EXCHANGE_PAUSE,
	AGENT_LOOP_WINDOW_MS,
	agentLoop,
	agentMessageKey,
	agentReplyText,
	agentRequestText,
	decideAgentSend,
	exchangeOfTurn,
	parseAgentMessage,
	replyToDeliver,
} from "./agent-exchange";
import { isPeerMessageText, parsePeerMessage } from "./thread-peer";

const scout = { kind: "agent" as const, title: "Scout", id: "b" };
const lead = { kind: "agent" as const, title: "shop-app", id: "a" };

describe("an exchange between agents", () => {
	it("a request names its sender, the exchange and the hop, and is not the person", () => {
		const text = agentRequestText(lead, "Which tests are slow?", {
			exchangeId: "x1",
			hop: 1,
		});
		expect(text).toContain('Super agent "shop-app" (id a)');
		expect(text).toContain("not the person");
		expect(parseAgentMessage(text)).toEqual({
			kind: "request",
			from: { kind: "agent", title: "shop-app", id: "a" },
			exchangeId: "x1",
			hop: 1,
			body: "Which tests are slow?",
			request: null,
		});
		// Older readers (the crew, Y²'s digests) still see a message from another agent.
		expect(isPeerMessageText(text)).toBe(true);
		expect(parsePeerMessage(text)?.from).toBe("shop-app");
		expect(parsePeerMessage(text)?.body).toBe("Which tests are slow?");
	});

	it("a reply carries the request it answers, so one line can open the whole exchange", () => {
		const text = agentReplyText(scout, {
			exchangeId: "x1",
			hop: 1,
			request: "Which tests are slow?",
			reply: "The e2e suite: 8 min.",
		});
		const parsed = parseAgentMessage(text);
		expect(parsed?.kind).toBe("reply");
		expect(parsed?.request).toBe("Which tests are slow?");
		expect(parsed?.body).toBe("The e2e suite: 8 min.");
		expect(parsed?.from.id).toBe("b");
	});

	it("an ordinary thread's message is a request between threads", () => {
		const text = agentRequestText(
			{ kind: "thread", title: "ytimesy-5", id: "t5" },
			"Did you change the schema?",
			{ exchangeId: "x2", hop: 1 },
		);
		expect(parseAgentMessage(text)?.from.kind).toBe("thread");
		expect(parsePeerMessage(text)?.from).toBe("ytimesy-5");
	});

	it("the person's own message is no exchange", () => {
		expect(parseAgentMessage("Which tests are slow?")).toBeNull();
		expect(
			exchangeOfTurn([{ kind: "userMessage", text: "Which tests are slow?" }]),
		).toBeNull();
	});

	it("a turn knows the exchange that started it from its last message to it", () => {
		const request = agentRequestText(lead, "Q", { exchangeId: "x1", hop: 2 });
		expect(
			exchangeOfTurn([
				{ kind: "userMessage", text: "earlier" },
				{ kind: "agentMessage", text: "ok" },
				{ kind: "userMessage", text: request },
				{ kind: "agentMessage", text: "working" },
			]),
		).toMatchObject({ kind: "request", exchangeId: "x1", hop: 2 });
	});
});

describe("may an agent send", () => {
	const base = {
		exchange: null,
		askFirst: false,
	};

	it("a turn the person started opens a new exchange at hop 1", () => {
		expect(decideAgentSend(base)).toEqual({
			ok: true,
			hop: 1,
			exchangeId: null,
		});
	});

	it("a turn another agent started continues its exchange one hop further", () => {
		expect(
			decideAgentSend({
				...base,
				exchange: { kind: "request", exchangeId: "x1", hop: 1 },
			}),
		).toEqual({ ok: true, hop: 2, exchangeId: "x1" });
		expect(
			decideAgentSend({
				...base,
				exchange: { kind: "reply", exchangeId: "x1", hop: 2 },
			}),
		).toEqual({ ok: true, hop: 3, exchangeId: "x1" });
	});

	it("goes on for as many rounds as the work takes, then pauses until the person writes", () => {
		const at = (hop: number) =>
			decideAgentSend({
				...base,
				exchange: { kind: "reply", exchangeId: "x1", hop },
			});
		expect(at(3)).toEqual({ ok: true, hop: 4, exchangeId: "x1" });
		expect(at(AGENT_EXCHANGE_PAUSE - 1).ok).toBe(true);
		const paused = at(AGENT_EXCHANGE_PAUSE);
		expect(paused.ok).toBe(false);
		if (!paused.ok) expect(paused.reason).toMatch(/once the person writes/);
		// The person's own turn belongs to no exchange.
		expect(decideAgentSend(base).ok).toBe(true);
	});

	it("ask-first: only in a turn the person started", () => {
		expect(decideAgentSend({ ...base, askFirst: true }).ok).toBe(true);
		const woken = decideAgentSend({
			...base,
			askFirst: true,
			exchange: { kind: "request", exchangeId: "x1", hop: 1 },
		});
		expect(woken.ok).toBe(false);
		if (!woken.ok) expect(woken.reason).toMatch(/Ask me first/);
		// A wake (the crew's, a schedule's) is not the person either.
		expect(
			decideAgentSend({ ...base, askFirst: true, startedByWake: true }).ok,
		).toBe(false);
	});
});

describe("delivering the answer back", () => {
	it("a turn a request started sends its final reply back to the asker", () => {
		const request = agentRequestText(lead, "Which tests are slow?", {
			exchangeId: "x1",
			hop: 1,
		});
		expect(
			replyToDeliver([
				{ kind: "userMessage", text: request },
				{ kind: "agentMessage", text: "Looking." },
				{ kind: "agentMessage", text: "The e2e suite: 8 min." },
			]),
		).toEqual({
			to: "a",
			toKind: "agent",
			exchangeId: "x1",
			hop: 1,
			request: "Which tests are slow?",
			reply: "The e2e suite: 8 min.",
		});
	});

	it("a turn a reply started answers no one (else two agents would thank each other forever)", () => {
		const reply = agentReplyText(scout, {
			exchangeId: "x1",
			hop: 1,
			request: "Q",
			reply: "A",
		});
		expect(
			replyToDeliver([
				{ kind: "userMessage", text: reply },
				{ kind: "agentMessage", text: "Thanks" },
			]),
		).toBeNull();
	});

	it("a turn the person started answers no one", () => {
		expect(
			replyToDeliver([
				{ kind: "userMessage", text: "hi" },
				{ kind: "agentMessage", text: "hello" },
			]),
		).toBeNull();
	});

	it("a request turn that said nothing still answers, so the asker is not left waiting", () => {
		const request = agentRequestText(lead, "Q", { exchangeId: "x1", hop: 1 });
		expect(
			replyToDeliver([{ kind: "userMessage", text: request }])?.reply,
		).toMatch(/no answer/i);
	});
});

describe("a loop between agents", () => {
	const now = 1_000_000;
	const sent = (n: number, at = now) =>
		Array.from({ length: n }, (_, i) => ({ at, key: `message ${i}` }));

	it("many different messages over time are no loop", () => {
		const slow = Array.from({ length: 200 }, (_, i) => ({
			at: now - i * (AGENT_LOOP_WINDOW_MS / (AGENT_BURST - 2)),
			key: `message ${i}`,
		}));
		expect(agentLoop(slow, "one more", now)).toBeNull();
	});

	it("stops a rapid burst into one chat, until the window has passed", () => {
		expect(agentLoop(sent(AGENT_BURST - 1), "more", now)).toBeNull();
		expect(agentLoop(sent(AGENT_BURST), "more", now)).toMatch(/one message/);
		expect(
			agentLoop(sent(AGENT_BURST), "more", now + AGENT_LOOP_WINDOW_MS),
		).toBeNull();
	});

	it("drops the same words sent again at once, whatever exchange they are in", () => {
		const text = (exchangeId: string) =>
			agentRequestText(
				{ kind: "thread", title: "Docs", id: "t1" },
				"Is it  done?",
				{ exchangeId, hop: 1 },
			);
		expect(agentMessageKey(text("x1"))).toBe(agentMessageKey("is it done?"));
		const before = [{ at: now, key: agentMessageKey(text("x1")) }];
		expect(agentLoop(before, agentMessageKey(text("x2")), now + 1)).toMatch(
			/Not sent again/,
		);
		expect(
			agentLoop(
				before,
				agentMessageKey(text("x2")),
				now + AGENT_LOOP_WINDOW_MS,
			),
		).toBeNull();
	});
});

it("a message from another agent approves nothing, and older ones still read", () => {
	const from = { kind: "thread", title: "Docs", id: "t1" } as const;
	expect(agentRequestText(from, "Q", { exchangeId: "x1", hop: 1 })).toContain(
		"approves nothing for the person",
	);
	expect(
		parseAgentMessage(
			'[Message from thread "Docs" (id t1), not the person. Exchange x1, hop 2 of 3. Your final reply this turn goes back to it by itself: answer there, do not message back.]\n\nQ',
		),
	).toMatchObject({ kind: "request", hop: 2, body: "Q" });
});
