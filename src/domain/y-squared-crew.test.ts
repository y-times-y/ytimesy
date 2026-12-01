import { describe, expect, it } from "vitest";
import { peerMessageText } from "./thread-peer";
import {
	crewAskLine,
	crewRequestFromStartItems,
	crewWakeBody,
	metadataOnlyCrewNote,
	metadataOnlyCrewRow,
	parseCrewNote,
} from "./y-squared-crew";

describe("crewAskLine", () => {
	const ask = (items: unknown[]) => crewAskLine(items as never);
	it("names the question and its options, or the secrets' names", () => {
		expect(
			ask([
				{ kind: "userMessage", id: "u", text: "go" },
				{
					kind: "userQuestion",
					id: "q",
					questions: [
						{
							question: "stderr or stdout?",
							options: [{ label: "stderr" }, { label: "stdout" }],
						},
						{ question: "second", options: [{ label: "a" }, { label: "b" }] },
					],
				},
			]),
		).toBe(
			'asks "stderr or stdout?" options: stderr / stdout (+1 more question)',
		);
		expect(
			ask([
				{
					kind: "secretRequest",
					id: "s",
					secrets: [{ name: "STAGING_API_KEY" }, { name: "DB_URL" }],
				},
			]),
		).toBe("asks for secrets STAGING_API_KEY, DB_URL");
	});
	it("is null when the person already replied or nothing is asked", () => {
		expect(
			ask([
				{ kind: "userQuestion", id: "q", questions: [] },
				{ kind: "userMessage", id: "u", text: "stderr" },
			]),
		).toBeNull();
		expect(ask([{ kind: "agentMessage", id: "a", text: "done" }])).toBeNull();
	});
	it("rides the wake line and tells Y² to ask it itself", () => {
		const body = crewWakeBody({
			events: [
				{
					kind: "waiting",
					title: "Verbose flag",
					detail: 'question; asks "stderr?" options: a / b',
				},
			],
			working: [],
			now: 0,
		});
		expect(body).toContain('asks "stderr?" options: a / b');
		expect(body).toContain("put that question to the person yourself");
	});
});

describe("a peer message in the crew wake", () => {
	const peer = peerMessageText(
		{ title: "Fix login", id: "t1" },
		"Please rebase on main",
	);
	it("names the sending thread instead of the wrapper", () => {
		const request = crewRequestFromStartItems([
			{ kind: "userMessage", id: "m1", text: peer } as never,
		]);
		expect(request).toBe('From thread "Fix login": Please rebase on main');
	});
	it("tells Y² the message came from another thread, not the person", () => {
		const body = crewWakeBody({
			events: [
				{
					kind: "direct",
					title: "Ship it",
					detail: 'From thread "Fix login": Please rebase on main',
				} as never,
			],
			working: [],
			now: 0,
		});
		expect(body).toContain(
			'"Ship it" got a message from another thread, not the person (From thread "Fix login": Please rebase on main).',
		);
		expect(body).not.toContain("from the person");
	});
	it("says a thread started by another thread's message was not started by the person", () => {
		const body = crewWakeBody({
			events: [
				{
					kind: "started",
					title: "Ship it",
					detail: 'From thread "Fix login": Please rebase on main',
				} as never,
			],
			working: [],
			now: 0,
		});
		expect(body).toContain(
			'Another thread started "Ship it" with a message, not the person',
		);
		expect(body).not.toContain("The person started");
	});
});

describe("settled tidy trigger", () => {
	it("rides only on a wake with a finished thread, adding no timer", async () => {
		const { crewWakeBody, SETTLED_TIDY_LINE } = await import(
			"./y-squared-crew"
		);
		const base = { working: [], now: 0 };
		expect(
			crewWakeBody({
				...base,
				events: [{ kind: "finished", title: "A", detail: null } as never],
			}),
		).toContain(SETTLED_TIDY_LINE);
		expect(
			crewWakeBody({
				...base,
				events: [{ kind: "waiting", title: "A", detail: null } as never],
			}),
		).not.toContain(SETTLED_TIDY_LINE);
	});
});

describe("local chats are metadata only for Y²", () => {
	it("drops every word of the chat from a note and keeps its state", () => {
		const note = parseCrewNote({
			sessionId: "s1",
			userId: "u1",
			projectId: "p1",
			state: "waiting",
			waitingOn: "question",
			title: "Fix login",
			prUrl: "https://github.com/a/b/pull/1",
			lastReply: "secret reply",
			lastRequest: "secret request",
			canvas: "showed canvas",
			ask: "Which key?",
			result: "secret result",
			failure: "secret failure",
		});
		if (!note) throw new Error("note");
		const stripped = metadataOnlyCrewNote(note);
		expect(stripped).toMatchObject({
			sessionId: "s1",
			state: "waiting",
			waitingOn: "question",
			title: "Fix login",
			prUrl: null,
			lastReply: null,
			lastRequest: null,
			canvas: null,
			ask: null,
			result: null,
			failure: null,
		});
	});

	it("drops the words from a stored row", () => {
		const row = metadataOnlyCrewRow({
			sessionId: "s1",
			title: "Fix login",
			state: "finished",
			waitingOn: null,
			prUrl: "https://github.com/a/b/pull/1",
			lastReply: "r",
			lastRequest: "q",
			updatedAt: 1,
			createdAt: 1,
			lastActiveAt: 1,
			workingSince: null,
			personMessage: "m",
		});
		expect(JSON.stringify(row)).not.toMatch(/"(r|q|m)"|pull/);
		expect(row.title).toBe("Fix login");
	});
});
