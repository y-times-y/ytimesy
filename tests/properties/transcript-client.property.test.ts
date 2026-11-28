// Property tests for transcript paging and the client's view reducer
// (optimistic messages, settled views, deltas, row keys, reload guard).
//
// Every property cites the fix commit it protects. The open chat's reducer is
// an inline `setSession` callback in src/features/workspace/workspace-home.tsx
// (applySessionView), which cannot be imported; `applyServerView` below mirrors
// its order of steps from the same exported pure functions
// (sessionViewAppliesToOpenChat, itemsKeepingFreshSend,
// sessionViewShouldReplaceOpenTurn). If that callback changes order, update the
// mirror.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chatIsRefreshing } from "../../src/domain/chat-refresh";
import {
	childTaskEventQueueText,
	isHiddenWakeStart,
} from "../../src/domain/child-task-activity";
import { SessionItemId } from "../../src/domain/ids";
import { createLiveProgressCopy } from "../../src/domain/live-progress";
import {
	applySessionDelta,
	type HeldSessionRead,
	type SessionReadDelta,
} from "../../src/domain/session-delta";
import {
	composerSubmitTarget,
	FRESH_SEND_GRACE_MS,
	itemsKeepingFreshSend,
	type SessionItem,
	type SessionTurnStatus,
	sessionViewShouldReplaceOpenTurn,
	type UserMessageItem,
	withQueuedUserMessages,
} from "../../src/domain/session-item";
import { sidebarChatStatus } from "../../src/domain/sidebar-chat-status";
import { sessionViewAppliesToOpenChat } from "../../src/domain/sidebar-chats";
import type { TimelineRow } from "../../src/domain/timeline-activity";
import { timelineRowKeys } from "../../src/domain/timeline-row-keys";
import {
	latestTranscriptPage,
	olderTranscriptPage,
	TRANSCRIPT_PAGE_ANCHOR_ITEMS,
	TRANSCRIPT_PAGE_ITEMS,
	transcriptPageBefore,
	withEarlierPages,
	withOlderPage,
} from "../../src/domain/transcript-page";
import {
	reuseUnchangedItems,
	sameJsonValue,
} from "../../src/domain/unchanged-items";
import {
	guardAgainstResend,
	NEAR_DUPLICATE_SIMILARITY,
	PERSON_MESSAGE_WINDOW_MS,
} from "../../src/domain/y-squared-duplicate";
import {
	CHUNK_RELOAD_GUARD_MS,
	chunkReloadAllowed,
	isChunkLoadFailure,
	isStaleBuildError,
	reloadForStaleBuild,
} from "../../src/features/app/new-build-reload";
import { propertyOptions, slowPropertyOptions } from "./support";

// ---------------------------------------------------------------- builders

const id = (value: string) => SessionItemId(value);
const person = (value: string, text = `person ${value}`): UserMessageItem => ({
	kind: "userMessage",
	id: id(value),
	text,
});
const wake = (value: string): UserMessageItem => ({
	kind: "userMessage",
	id: id(value),
	text: childTaskEventQueueText(`6f1c2a9e-0d4b-4c51-9a63-${value}`),
});
const reply = (value: string, pad = 0): SessionItem => ({
	kind: "agentMessage",
	id: id(value),
	text: `reply ${value}${"x".repeat(pad)}`,
});
const ids = (items: readonly SessionItem[]) => items.map((item) => item.id);
const isWake = isHiddenWakeStart;

type Spec = "person" | "wake" | "reply" | "bigReply";
const specArb: fc.Arbitrary<Spec> = fc.oneof(
	{ weight: 5, arbitrary: fc.constant<Spec>("reply") },
	{ weight: 2, arbitrary: fc.constant<Spec>("person") },
	{ weight: 3, arbitrary: fc.constant<Spec>("wake") },
	{ weight: 1, arbitrary: fc.constant<Spec>("bigReply") },
);
function build(specs: readonly Spec[], prefix = "i"): SessionItem[] {
	return specs.map((spec, index) => {
		const key = `${prefix}${index}`;
		if (spec === "person") return person(key);
		if (spec === "wake") return wake(key);
		return reply(key, spec === "bigReply" ? 70_000 : 0);
	});
}
const transcriptArb = fc
	.array(specArb, { maxLength: 90 })
	.map((specs) => build(specs));

// ---------------------------------------------------------- transcript pages

describe("transcript paging", () => {
	// 86599064 / 2e3c3e94: a chat loads in pages of whole turns, newest first.
	// General property: the pages, read newest to oldest, partition the
	// transcript: nothing lost, nothing twice, order kept, every page non-empty.
	it("pages partition the transcript (no item lost or duplicated, order kept)", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.integer({ min: 1, max: 8 }),
				(items, turns) => {
					let page = latestTranscriptPage(items, turns);
					const pages = [page];
					while (page.hasOlderItems) {
						expect(pages.length).toBeLessThanOrEqual(items.length + 1);
						const first = page.items[0];
						expect(first).toBeDefined();
						const older = olderTranscriptPage(
							items,
							(first as SessionItem).id,
							turns,
						);
						expect(older).not.toBeNull();
						page = older as NonNullable<typeof older>;
						expect(page.items.length).toBeGreaterThan(0);
						pages.unshift(page);
					}
					expect(ids(pages.flatMap((p) => p.items))).toEqual(ids(items));
				},
			),
			propertyOptions(),
		);
	});

	// Same fix family: a page is the exact slice that ends at `end`, never empty
	// when there is anything before `end`, and hasOlderItems says whether items
	// remain before it.
	it("a page is a non-empty suffix of what precedes `end`, and flags older items exactly", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.nat(100),
				fc.integer({ min: 1, max: 8 }),
				(items, rawEnd, turns) => {
					const end = items.length === 0 ? 0 : rawEnd % (items.length + 1);
					const page = transcriptPageBefore(items, end, turns);
					if (end === 0) {
						expect(page.items).toEqual([]);
						expect(page.hasOlderItems).toBe(false);
						return;
					}
					expect(page.items.length).toBeGreaterThan(0);
					const start = end - page.items.length;
					expect(start).toBeGreaterThanOrEqual(0);
					expect(ids(page.items)).toEqual(ids(items.slice(start, end)));
					expect(page.hasOlderItems).toBe(start > 0);
				},
			),
			propertyOptions(),
		);
	});

	// d91acbbb: hidden wake-turn starts filled the newest pages and pushed the
	// person's messages into older history. General property: however many
	// hidden wake starts surround it, the person's latest message is on the
	// newest page whenever it is within the page's item budget of the end.
	it("the latest person message is on the newest page for any number of hidden wake starts", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.integer({ min: 0, max: 2_500 }),
				fc.integer({ min: 0, max: 150 }),
				fc.integer({ min: 1, max: 6 }),
				(before, hidden, visibleAfter, turns) => {
					// The person's message, then `visibleAfter` replies with `hidden`
					// wake starts spread between them and after the last one.
					const per =
						visibleAfter === 0 ? 0 : Math.floor(hidden / visibleAfter);
					const tail: SessionItem[] = [];
					let n = 0;
					let wakes = 0;
					for (let r = 0; r < visibleAfter; r++) {
						for (let w = 0; w < per; w++, wakes++) tail.push(wake(`tw${n++}`));
						tail.push(reply(`tr${n++}`));
					}
					for (; wakes < hidden; wakes++) tail.push(wake(`tw${n++}`));
					const latest = person("LATEST");
					const items = [...before, latest, ...tail];
					const page = latestTranscriptPage(items, turns);
					expect(ids(page.items)).toContain(latest.id);
				},
			),
			propertyOptions(),
		);
	});

	// d91acbbb: "the latest person message is reached back to within 600 visible
	// items": a page cut by the item limit that spans wake turns is extended back
	// to the person's latest message.
	it("a page cut by the item limit is extended back to the latest person message (within the anchor)", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.integer({
					min: TRANSCRIPT_PAGE_ITEMS + 1,
					max: TRANSCRIPT_PAGE_ANCHOR_ITEMS - 20,
				}),
				fc.integer({ min: 1, max: 4 }),
				(before, replies, turns) => {
					const latest = person("LATEST");
					const items = [
						...before,
						latest,
						...Array.from({ length: replies }, (_, n) => reply(`r${n}`)),
						wake("w-end"),
						reply("w-end-reply"),
					];
					const page = latestTranscriptPage(items, turns);
					expect(ids(page.items)).toContain(latest.id);
					expect(page.items.at(-1)).toBe(items.at(-1));
				},
			),
			propertyOptions(),
		);
	});

	// d91acbbb: hidden wake starts "do not use the page budget": the visible
	// items on a page never exceed the anchor bound, and a page never ends in
	// the middle (it always ends at `end`).
	it("a page holds a bounded number of visible items however many wake starts there are", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.integer({ min: 1, max: 8 }),
				(items, turns) => {
					const page = latestTranscriptPage(items, turns);
					const visible = page.items.filter((item) => !isWake(item)).length;
					const oversized = page.items.length === 1;
					expect(oversized || visible <= TRANSCRIPT_PAGE_ANCHOR_ITEMS).toBe(
						true,
					);
				},
			),
			propertyOptions(),
		);
	});

	// 86599064 / c6de6f3d: loading older pages onto the open view
	// (withOlderPage) rebuilds the transcript with unique ids in order.
	it("older pages added one by one rebuild the transcript in order, once", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.integer({ min: 1, max: 6 }),
				(items, turns) => {
					const chatId = "chat-1";
					let view: {
						agentSessionId: string;
						items: readonly SessionItem[];
						hasOlderItems: boolean;
					} = { agentSessionId: chatId, ...latestTranscriptPage(items, turns) };
					let guard = 0;
					while (view.hasOlderItems && guard++ <= items.length + 1) {
						const beforeId = (view.items[0] as SessionItem).id;
						const older = olderTranscriptPage(items, beforeId, turns);
						if (!older) throw new Error("cursor lost");
						view = withOlderPage(view, { ...older, chatId, beforeId });
						expect(new Set(ids(view.items)).size).toBe(view.items.length);
					}
					expect(ids(view.items)).toEqual(ids(items));
				},
			),
			propertyOptions(),
		);
	});

	// c6de6f3d (snapshot of the last turns merged onto the older pages already
	// loaded): the merged view is always a suffix of the grown transcript with
	// unique ids; older pages are kept exactly when the new page connects.
	it("a newer last page merged onto loaded older pages is a contiguous suffix of the chat, once", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.array(specArb, { maxLength: 30 }),
				fc.integer({ min: 1, max: 6 }),
				fc.nat(60),
				(items, more, turns, loadedBack) => {
					const grown = [...items, ...build(more, "g")];
					const start =
						items.length === 0 ? 0 : loadedBack % (items.length + 1);
					const current = {
						agentSessionId: "c",
						items: items.slice(start),
						hasOlderItems: start > 0,
					};
					const next = {
						agentSessionId: "c",
						...latestTranscriptPage(grown, turns),
					};
					const merged = withEarlierPages(current, next);
					expect(new Set(ids(merged.items)).size).toBe(merged.items.length);
					const from = grown.length - merged.items.length;
					expect(from).toBeGreaterThanOrEqual(0);
					expect(ids(merged.items)).toEqual(ids(grown.slice(from)));
					// Older pages stay exactly when the new page joined them.
					const joined = merged.items.length > next.items.length;
					expect(merged.hasOlderItems).toBe(
						joined ? current.hasOlderItems : next.hasOlderItems,
					);
					// The new page is always at the end of the merged view.
					expect(ids(merged.items.slice(-next.items.length))).toEqual(
						ids(next.items),
					);
				},
			),
			propertyOptions(),
		);
	});
});

describe("older page overlapping the view", () => {
	// 86599064: an older page read while the chat grew may overlap the view's
	// first items; they are shown once, in transcript order.
	it("withOlderPage shows an overlapped item once, in order", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.nat(100),
				fc.nat(100),
				fc.nat(20),
				(items, rawStart, rawBack, overlap) => {
					fc.pre(items.length > 1);
					const start = 1 + (rawStart % (items.length - 1));
					const from = start - 1 - (rawBack % start);
					const to = Math.min(items.length, start + overlap);
					const view = {
						agentSessionId: "c",
						items: items.slice(start),
						hasOlderItems: true,
					};
					const merged = withOlderPage(view, {
						chatId: "c",
						beforeId: (items[start] as SessionItem).id,
						items: items.slice(from, to),
						hasOlderItems: from > 0,
					});
					expect(ids(merged.items)).toEqual(ids(items.slice(from)));
					expect(merged.hasOlderItems).toBe(from > 0);
				},
			),
			propertyOptions(),
		);
	});
});

// ------------------------------------------------------------ session deltas

describe("session deltas", () => {
	const row = {
		turnStatus: "completed" as SessionTurnStatus,
		workspaceId: null,
		selectedBranch: null,
		listedModelId: "m",
	};
	const held = (
		items: readonly SessionItem[],
		hasOlderItems: boolean,
		queuedCount = 0,
	): HeldSessionRead<{
		items: readonly SessionItem[];
		turnStatus: SessionTurnStatus;
		workspaceId: string | null;
		listedModelId: string;
		hasOlderItems: boolean;
	}> => ({
		view: {
			items,
			turnStatus: "running",
			workspaceId: null,
			listedModelId: "m",
			hasOlderItems,
		},
		token: { rev: 1, count: items.length },
		queuedCount,
		fullAt: 0,
	});
	const deltaOf = (
		anchorId: string | null,
		tail: readonly SessionItem[],
		queued: readonly UserMessageItem[] = [],
	): SessionReadDelta => ({
		mode: "delta",
		token: { rev: 2, count: 0 },
		row,
		change: { anchorId, tail },
		queued,
	});

	// 2e3c3e94 ("deltas cut like pages"): applying a delta puts the changed tail
	// after the anchor and keeps everything before it, in order; applying the
	// same delta again changes nothing (idempotent).
	it("a delta replaces the tail after its anchor, keeps the prefix in order, and is idempotent", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.array(specArb, { maxLength: 25 }),
				fc.nat(100),
				fc.boolean(),
				(base, tailSpecs, rawAt, hasOlder) => {
					const keep = base.length === 0 ? 0 : rawAt % (base.length + 1);
					const tail = build(tailSpecs, "d");
					const anchor = keep === 0 ? null : (base[keep - 1] as SessionItem).id;
					const delta = deltaOf(anchor, tail);
					const first = applySessionDelta(held(base, hasOlder), delta, false);
					if (anchor === null && hasOlder) {
						// A tail that starts the chat cannot join a view with older pages.
						expect(first).toBeNull();
						return;
					}
					expect(first).not.toBeNull();
					const result = first as NonNullable<typeof first>;
					expect(ids(result.view.items)).toEqual(
						ids([...base.slice(0, keep), ...tail]),
					);
					for (let index = 0; index < keep; index++)
						expect(result.view.items[index]).toBe(base[index]);
					const again = applySessionDelta(
						held(result.view.items, hasOlder, result.queuedCount),
						delta,
						false,
					);
					expect(again).not.toBeNull();
					expect(ids((again as NonNullable<typeof again>).view.items)).toEqual(
						ids(result.view.items),
					);
				},
			),
			propertyOptions(),
		);
	});

	// 2e3c3e94: a delta that would give two items one id is refused (the caller
	// reads the chat whole); an accepted delta never yields duplicate ids.
	it("a delta never produces duplicate item ids", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.array(fc.nat(200), { maxLength: 10 }),
				fc.nat(100),
				(base, collide, rawAt) => {
					const keep = base.length === 0 ? 0 : rawAt % (base.length + 1);
					const anchor = keep === 0 ? null : (base[keep - 1] as SessionItem).id;
					const tail: SessionItem[] = collide.map((n, index) =>
						base.length && n % 2 === 0
							? reply((base[n % base.length] as SessionItem).id as string)
							: reply(`fresh${index}`),
					);
					const result = applySessionDelta(
						held(base, false),
						deltaOf(anchor, tail),
						false,
					);
					if (result)
						expect(new Set(ids(result.view.items)).size).toBe(
							result.view.items.length,
						);
				},
			),
			propertyOptions(),
		);
	});

	// 2e3c3e94: a delta with no change and nothing waiting keeps the view's own
	// items array (an unchanged poll redraws nothing).
	it("a delta with no change keeps the same items array", () => {
		fc.assert(
			fc.property(transcriptArb, (base) => {
				const result = applySessionDelta(
					held(base, false),
					{ ...deltaOf(null, []), change: null },
					false,
				);
				expect((result as NonNullable<typeof result>).view.items).toBe(base);
			}),
			propertyOptions(),
		);
	});

	// 79a900d2 / 6995358d: waiting messages come after the transcript, in send
	// order, each once; one the transcript already holds is no longer waiting.
	// Applying a delta that carries them twice shows them once.
	it("waiting messages follow the transcript once and a delta re-applied adds none twice", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.array(fc.boolean(), { maxLength: 6 }),
				(base, inTranscript) => {
					const queued = inTranscript.map((present, index) =>
						present && base.length
							? ({
									...person("x"),
									id: (base[index % base.length] as SessionItem).id,
								} as UserMessageItem)
							: person(`q${index}`),
					);
					const shown = withQueuedUserMessages(base, queued);
					expect(shown.length).toBe(
						base.length +
							queued.filter((item) => !ids(base).includes(item.id)).length,
					);
					expect(new Set(ids(shown)).size).toBe(shown.length);
					expect(ids(shown.slice(0, base.length))).toEqual(ids(base));
					const result = applySessionDelta(
						held(base, false),
						{ ...deltaOf(null, []), change: null, queued },
						false,
					);
					const first = result as NonNullable<typeof result>;
					const second = applySessionDelta(
						held(first.view.items, false, first.queuedCount),
						{ ...deltaOf(null, []), change: null, queued },
						false,
					) as NonNullable<typeof result>;
					expect(ids(second.view.items)).toEqual(ids(first.view.items));
					expect(second.queuedCount).toBe(first.queuedCount);
				},
			),
			propertyOptions(),
		);
	});
});

// ------------------------------------- optimistic message: model-based test

// 9ead3b4a: "a message the person just sent stays shown until a server view
// holds it (never blinks out, never twice)". Model: one server per chat (items,
// status, history of snapshots; a stale view is an older snapshot) and a random
// sequence of send / server takes it (same id or another) / reply / settle /
// view (fresh or stale, for either chat) / clock tick / switch chat. After every
// step: ids are unique, no foreign chat's items show, the sent message shows at
// most once, and while it is within FRESH_SEND_GRACE_MS of being sent it shows
// exactly once.
type Chat = "A" | "B";
type Snapshot = { items: SessionItem[]; status: SessionTurnStatus };
type Op =
	| { t: "send"; text: number }
	| { t: "takes"; altId: boolean; jitter: number; rewrite: boolean }
	| { t: "reply" }
	| { t: "wake" }
	| { t: "settle"; altId: boolean }
	| { t: "view"; chat: Chat; age: number }
	| { t: "tick"; ms: number }
	| { t: "switch" };

const opArb: fc.Arbitrary<Op> = fc.oneof(
	{
		weight: 3,
		arbitrary: fc.record({ t: fc.constant("send" as const), text: fc.nat(2) }),
	},
	{
		weight: 3,
		arbitrary: fc.record({
			t: fc.constant("takes" as const),
			altId: fc.boolean(),
			jitter: fc.integer({ min: 0, max: 1500 }),
			rewrite: fc.boolean(),
		}),
	},
	{ weight: 2, arbitrary: fc.record({ t: fc.constant("reply" as const) }) },
	{ weight: 2, arbitrary: fc.record({ t: fc.constant("wake" as const) }) },
	{
		weight: 2,
		arbitrary: fc.record({
			t: fc.constant("settle" as const),
			altId: fc.boolean(),
		}),
	},
	{
		weight: 6,
		arbitrary: fc.record({
			t: fc.constant("view" as const),
			chat: fc.constantFrom<Chat>("A", "B"),
			age: fc.nat(4),
		}),
	},
	{
		weight: 3,
		arbitrary: fc.record({
			t: fc.constant("tick" as const),
			ms: fc.constantFrom(1, 500, 4_000, 20_000, 31_000),
		}),
	},
	{ weight: 1, arbitrary: fc.record({ t: fc.constant("switch" as const) }) },
);

type View = {
	agentSessionId: Chat;
	items: readonly SessionItem[];
	turnStatus: SessionTurnStatus;
};

/** Mirror of the open chat's applySessionView setSession callback (see header). */
function applyServerView(current: View, next: View, now: number): View {
	if (
		!sessionViewAppliesToOpenChat({
			openChatId: current.agentSessionId,
			agentSessionId: next.agentSessionId,
		})
	)
		return current;
	const kept = itemsKeepingFreshSend(current.items, next.items, now);
	const shown = kept !== next.items ? { ...next, items: [...kept] } : next;
	if (
		!sessionViewShouldReplaceOpenTurn({
			currentStatus: current.turnStatus,
			nextStatus: shown.turnStatus,
			currentItems: current.items,
			nextItems: shown.items,
		})
	)
		return current;
	return shown;
}

const TEXTS = ["ok", "continue", "run the tests"];

/** Runs the ops; returns the first violated invariant, or null. */
function runModel(
	ops: readonly Op[],
	options: { uniqueTexts: boolean } = { uniqueTexts: true },
): string | null {
	let now = 1_800_000_000_000;
	let counter = 0;
	const server: Record<
		Chat,
		{ items: SessionItem[]; status: SessionTurnStatus; history: Snapshot[] }
	> = {
		A: { items: [reply("A:r0")], status: "completed", history: [] },
		B: { items: [reply("B:r0")], status: "completed", history: [] },
	};
	const snap = (chat: Chat) =>
		server[chat].history.push({
			items: [...server[chat].items],
			status: server[chat].status,
		});
	snap("A");
	snap("B");
	let open: Chat = "A";
	let view: View = {
		agentSessionId: "A",
		items: [...server.A.items],
		turnStatus: "completed",
	};
	let sent: {
		id: string;
		alt: string;
		text: string;
		at: number;
		held: boolean;
		chat: Chat;
	} | null = null;

	const takes = (altId: boolean, jitter: number, rewrite = false) => {
		if (!sent || sent.held || sent.chat !== open) return;
		const stored: SessionItem = {
			kind: "userMessage",
			id: id(altId ? sent.alt : sent.id),
			// The server may store other words (attachments noted, preamble) but then
			// keeps the send's own id.
			text: rewrite && !altId ? `${sent.text} (stored)` : sent.text,
			timing: { startedAt: sent.at + jitter },
		};
		server[open].items.push(stored);
		server[open].status = "running";
		sent.held = true;
		snap(open);
	};

	for (const [step, op] of ops.entries()) {
		switch (op.t) {
			case "send": {
				if (sent && sent.chat === open && !sent.held) break; // one send in flight
				counter++;
				const text = options.uniqueTexts
					? `message ${counter}`
					: (TEXTS[op.text % TEXTS.length] as string);
				sent = {
					id: `${open}:m${counter}`,
					alt: `${open}:srv${counter}`,
					text,
					at: now,
					held: false,
					chat: open,
				};
				view = {
					...view,
					turnStatus: "running",
					items: [
						...view.items,
						{
							kind: "userMessage",
							id: id(sent.id),
							text,
							timing: { startedAt: now },
						},
					],
				};
				break;
			}
			case "takes":
				takes(op.altId, op.jitter, op.rewrite);
				break;
			case "reply":
				if (sent?.held && sent.chat === open) {
					server[open].items.push(reply(`${open}:a${++counter}`));
					snap(open);
				}
				break;
			case "wake":
				// A wake turn (Y², a helper's report) starts: running, hidden start.
				server[open].items.push(wake(`${open}:w${++counter}`));
				server[open].status = "running";
				snap(open);
				break;
			case "settle":
				takes(op.altId, 0);
				if (!sent || sent.held) {
					server[open].items.push(reply(`${open}:s${++counter}`));
					server[open].status = "completed";
					snap(open);
				}
				break;
			case "view": {
				const history = server[op.chat].history;
				const picked = history[
					Math.max(0, history.length - 1 - op.age)
				] as Snapshot;
				view = applyServerView(
					view,
					{
						agentSessionId: op.chat,
						items: picked.items,
						turnStatus: picked.status,
					},
					now,
				);
				break;
			}
			case "tick":
				now += op.ms;
				break;
			case "switch": {
				open = open === "A" ? "B" : "A";
				const latest = server[open].history.at(-1) as Snapshot;
				view = {
					agentSessionId: open,
					items: [...latest.items],
					turnStatus: latest.status,
				};
				sent = null;
				break;
			}
		}
		const where = `step ${step} (${op.t})`;
		const all = ids(view.items);
		if (new Set(all).size !== all.length)
			return `${where}: duplicate ids ${all.join(",")}`;
		if (view.agentSessionId !== open) return `${where}: view of the wrong chat`;
		const foreign = all.find((value) => !String(value).startsWith(`${open}:`));
		if (foreign) return `${where}: foreign item ${foreign}`;
		if (sent && sent.chat === open) {
			const mine = view.items.filter(
				(item) =>
					item.kind === "userMessage" &&
					(item.id === sent?.id || item.id === sent?.alt),
			).length;
			if (mine > 1) return `${where}: the sent message shows ${mine} times`;
			if (mine === 0 && now - sent.at <= FRESH_SEND_GRACE_MS)
				return `${where}: the sent message blinked out ${now - sent.at} ms after the send`;
		}
	}
	return null;
}

describe("optimistic message (9ead3b4a)", () => {
	it("shows the sent message exactly once at every step of any sequence of sends, views, settles and chat switches", () => {
		fc.assert(
			fc.property(fc.array(opArb, { maxLength: 40 }), (ops) => {
				expect(runModel(ops)).toBeNull();
			}),
			slowPropertyOptions({ numRuns: 300 }),
		);
	});

	// 9ead3b4a / 79a900d2: the exact scenario of the fix, as a fixed example.
	it("keeps a send that a stale view lacks, then shows it once when a view holds it", () => {
		expect(
			runModel([
				{ t: "send", text: 0 },
				{ t: "view", chat: "A", age: 0 },
				{ t: "tick", ms: 500 },
				{ t: "takes", altId: true, jitter: 400, rewrite: false },
				{ t: "view", chat: "A", age: 1 },
				{ t: "view", chat: "A", age: 0 },
				{ t: "settle", altId: false },
				{ t: "view", chat: "A", age: 0 },
			]),
		).toBeNull();
	});

	// 9ead3b4a: only the last message is vouched for. Two fresh sends in flight
	// (the composer lets a second one through before the first is held) and a
	// view that holds neither drops the earlier one.
	// BUG?: itemsKeepingFreshSend keeps only lastUserMessage(current); the first
	// of two just-sent messages blinks out. Possibly unreachable through the UI
	// (a send during a run is queued), so recorded as a failing example.
	it.fails("keeps every message sent within the grace period, not just the last", () => {
		const now = 1_800_000_000_000;
		const sentAt = (value: string, at: number): SessionItem => ({
			...person(value, `text ${value}`),
			timing: { startedAt: at },
		});
		const current = [
			reply("r0"),
			sentAt("m1", now - 2_000),
			sentAt("m2", now - 1_000),
		];
		const kept = itemsKeepingFreshSend(current, [reply("r0")], now);
		expect(ids(kept)).toEqual(["r0", "m1", "m2"]);
	});

	// BUG: the same words sent twice in a row ("continue"): while a wake turn
	// runs, a view holding only the first copy is taken as holding the second
	// (same words, started within 5 s), so the new send blinks out.
	// Counterexample found by the model (seed 20261128, 20000 runs, shrunk):
	it.fails("model: the same words sent twice in a row never blink out", () => {
		expect(
			runModel(
				[
					{ t: "send", text: 2 },
					{ t: "settle", altId: false },
					{ t: "wake" },
					{ t: "send", text: 2 },
					{ t: "view", chat: "A", age: 0 },
				],
				{ uniqueTexts: false },
			),
		).toBeNull();
	});

	// 9ead3b4a: the held-by-text rule treats a same-words message started up to 5 s
	// earlier as "the server holds it". With repeated words ("continue") a view
	// that holds only the earlier copy makes the new send blink out.
	// The model finds it; recorded as a failing example (suite stays green).
	// BUG: "ok" sent twice within 5 s: a running view holding only the first
	// "ok" is taken as holding the second, which then blinks out.
	it.fails("a repeated message sent within 5 s of the earlier copy is not mistaken for it", () => {
		const now = 1_800_000_000_000;
		const first: SessionItem = {
			...person("srv1", "ok"),
			timing: { startedAt: now - 3_000 },
		};
		const second: SessionItem = {
			...person("m2", "ok"),
			timing: { startedAt: now },
		};
		const kept = itemsKeepingFreshSend(
			[reply("r0"), first, second],
			[reply("r0"), first],
			now,
		);
		expect(ids(kept)).toContain("m2");
	});
});

describe("itemsKeepingFreshSend rules (9ead3b4a)", () => {
	const now = 1_800_000_000_000;
	const at = (item: UserMessageItem, startedAt: number): UserMessageItem => ({
		...item,
		timing: { startedAt },
	});
	it("keeps a message no view holds, last, until the grace period passes; never twice", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				fc.integer({ min: 0, max: FRESH_SEND_GRACE_MS * 2 }),
				fc.constantFrom("absent", "same-id-other-text", "other-id-same-text"),
				(base, age, how) => {
					const sent = at(person("SENT", "my words"), now - age);
					const current = [...base, sent];
					const held: SessionItem[] =
						how === "absent"
							? []
							: how === "same-id-other-text"
								? [
										at(
											person("SENT", "my words, trimmed by the server"),
											now - age,
										),
									]
								: [at(person("srv-uuid", "  my words "), now - age + 300)];
					const next = [...base, ...held];
					const result = itemsKeepingFreshSend(current, next, now);
					if (how !== "absent" || age > FRESH_SEND_GRACE_MS) {
						expect(result).toBe(next);
					} else {
						expect(ids(result)).toEqual([...ids(next), "SENT"]);
					}
					const copies = result.filter(
						(item) =>
							item.kind === "userMessage" &&
							item.text.trim().startsWith("my words"),
					);
					expect(copies.length).toBeLessThanOrEqual(1);
				},
			),
			propertyOptions(),
		);
	});
	it("never keeps a wake message as the person's", () => {
		fc.assert(
			fc.property(transcriptArb, (base) => {
				const hidden = { ...wake("hw"), timing: { startedAt: now } };
				const next = [...base];
				expect(itemsKeepingFreshSend([...base, hidden], next, now)).toBe(next);
			}),
			propertyOptions(),
		);
	});
});

// b575c626: a settled view that holds the sent message replaces the running
// turn even when a wake note follows it; a settled view without it never does
// (it would erase the message just sent).
describe("settled views replacing a running turn (b575c626, 9ead3b4a)", () => {
	const afterArb = fc.array(fc.constantFrom<Spec>("reply", "wake", "person"), {
		maxLength: 8,
	});
	it("a settled view holding the sent message replaces the running turn wherever the message sits", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				afterArb,
				fc.constantFrom<SessionTurnStatus>("completed", "idle"),
				(before, after, status) => {
					const sent = person("SENT", "my request");
					const next = [...before, sent, ...build(after, "n"), reply("final")];
					const current = [...before, sent];
					expect(
						sessionViewShouldReplaceOpenTurn({
							currentStatus: "running",
							nextStatus: status,
							currentItems: current,
							nextItems: next,
						}),
					).toBe(true);
				},
			),
			propertyOptions(),
		);
	});
	it("a settled view lacking the sent message never replaces the running turn (unless stopped)", () => {
		fc.assert(
			fc.property(
				transcriptArb,
				afterArb,
				fc.constantFrom<SessionTurnStatus>("completed", "idle"),
				(before, after, status) => {
					const sent = person("SENT", "my request");
					const next = [...before, ...build(after, "n"), reply("final")];
					const input = {
						currentStatus: "running" as const,
						nextStatus: status,
						currentItems: [...before, sent],
						nextItems: next,
					};
					expect(sessionViewShouldReplaceOpenTurn(input)).toBe(false);
					expect(
						sessionViewShouldReplaceOpenTurn({
							...input,
							nextStatus: "running",
						}),
					).toBe(true);
					expect(
						sessionViewShouldReplaceOpenTurn({
							...input,
							nextStatus: "idle",
							stopRequested: true,
						}),
					).toBe(true);
				},
			),
			propertyOptions(),
		);
	});
});

// ------------------------------------------------- small client state rules

describe("composer, refresh cue and sidebar status", () => {
	// 6995358d (same-chat queue): a send while a turn runs is never treated as a
	// new-chat draft (that dropped the session id and opened another chat).
	it("a send during a running turn never starts a new chat, whatever the draft flag", () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
				fc.constantFrom<SessionTurnStatus>("running", "completed", "idle"),
				(newChatDraft, openChatId, turnStatus) => {
					const target = composerSubmitTarget({
						newChatDraft,
						openChatId,
						turnStatus,
					});
					if (turnStatus === "running") {
						expect(target.startsNewChat).toBe(false);
						if (openChatId) expect(target.sessionId).toBe(openChatId);
						else expect(target.waitForChat).toBe(true);
					} else {
						expect(target.startsNewChat).toBe(newChatDraft);
						if (!newChatDraft && openChatId)
							expect(target.sessionId).toBe(openChatId);
					}
				},
			),
			propertyOptions(),
		);
	});

	// 7ca310a0: while the browser's saved copy waits for the server's read, the
	// chat shows an Updating cue; once the first read landed (or none is under
	// way) it never does, so no stale spinner outlives the server's answer.
	it("the Updating cue shows exactly while a shown saved copy awaits a read that is under way", () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				(shown, firstReadPending, reading) => {
					const refreshing = chatIsRefreshing({
						shown,
						firstReadPending,
						reading,
					});
					expect(refreshing).toBe(shown && firstReadPending && reading);
					if (!firstReadPending) expect(refreshing).toBe(false);
				},
			),
			propertyOptions(),
		);
	});

	// b24aa044 / 6995358d (sidebar spinner): one status per row, by priority.
	it("a sidebar row shows one status: asking beats working beats setup beats failed", () => {
		const waiting = fc.constantFrom(
			null,
			"question",
			"plan",
			"paused",
			"secret",
			"push",
			"failed" as const,
		);
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				waiting,
				fc.boolean(),
				(running, waitsForSetup, waitingOn, unread) => {
					const status = sidebarChatStatus({
						running,
						waitsForSetup,
						waitingOn: waitingOn as never,
						unread,
					});
					if (waitingOn && waitingOn !== "failed")
						expect(status.kind).toBe("asking");
					else if (running) expect(status.kind).toBe("working");
					else if (waitsForSetup) expect(status.kind).toBe("setup");
					else if (waitingOn === "failed") expect(status.kind).toBe("failed");
					else expect(status.kind).toBe(unread ? "unread" : "idle");
				},
			),
			propertyOptions(),
		);
	});

	// 24de505a: a live delta the copy cannot apply answers "resync" (never throws,
	// never a half-merged copy); another chat's events are ignored.
	it("a live delta merges onto its copy in order, and one it cannot apply asks to resync", () => {
		fc.assert(
			fc.property(
				fc.string({ minLength: 1 }),
				fc.string({ minLength: 1 }),
				fc.nat(8),
				fc.nat(8),
				(mine, other, held, added) => {
					fc.pre(mine !== other);
					const old = Array.from({ length: held }, (_, n) => reply(`o${n}`));
					const fresh = Array.from({ length: added }, (_, n) => reply(`n${n}`));
					const body = (base: string, rows: readonly SessionItem[]) => ({
						sessionId: mine,
						baseItemsRev: base,
						window: { itemsRev: "7", first: 0, end: held + rows.length },
						rows: rows.map((item, n) => ({ position: held + n, item })),
						queued: [],
						hasOlderItems: false,
						turnStatus: "running",
					});
					const snapshot = {
						sessionId: mine,
						items: old,
						turnStatus: "running",
						window: { itemsRev: "6", first: 0, end: held, hidden: [] },
					};
					// A delta before any snapshot cannot be applied.
					const copy = createLiveProgressCopy(mine);
					expect(copy.delta(body("6", fresh))).toBe("resync");
					expect(
						copy.delta({ ...body("6", fresh), sessionId: other }),
					).toBeNull();
					expect(copy.full({ ...snapshot, sessionId: other })).toBeNull();
					// With its snapshot it appends the new rows after the old items.
					copy.full(snapshot);
					const merged = copy.delta(body("6", fresh));
					expect(merged).not.toBe("resync");
					expect(
						ids((merged as unknown as { items: SessionItem[] }).items),
					).toEqual(ids([...old, ...fresh]));
					// The same delta again is at the wrong revision: resync, never a guess.
					expect(copy.delta(body("6", fresh))).toBe("resync");
					expect(copy.delta(body("7", []))).toBe("resync");
				},
			),
			propertyOptions(),
		);
	});
});

// ------------------------------------------ unchanged items and row keys

describe("redraw and scroll stability", () => {
	const jsonArb = fc.jsonValue();
	// a2c1b9eb: draw again only rows whose data changed. The result always holds
	// the next data; every item equal to its previous one is that very object;
	// nothing changed returns the previous array itself.
	it("reuseUnchangedItems returns next's data, reusing every equal previous object", () => {
		fc.assert(
			fc.property(
				fc.array(fc.record({ n: fc.nat(8), payload: jsonArb }), {
					maxLength: 12,
				}),
				fc.array(fc.record({ n: fc.nat(8), payload: jsonArb }), {
					maxLength: 12,
				}),
				(a, b) => {
					const withIds = (list: typeof a) =>
						list
							.filter(
								(item, index) =>
									list.findIndex((o) => o.n === item.n) === index,
							)
							.map((item) => ({ id: `id${item.n}`, payload: item.payload }));
					const previous = withIds(a);
					const next = withIds(b).map((item) => structuredCloneJson(item));
					const result = reuseUnchangedItems(previous, next);
					expect(sameJsonValue(result, next)).toBe(true);
					result.forEach((item, index) => {
						const old = previous.find((p) => p.id === item.id);
						if (old && sameJsonValue(old, next[index])) expect(item).toBe(old);
					});
					if (sameJsonValue(previous, next)) expect(result).toBe(previous);
				},
			),
			propertyOptions(),
		);
	});

	// 4f7fabf9: loading an older page must not change the key of the row the
	// reader sits on (the list lost their place and threw them to the top).
	// Rows: work groups over a run of items; the view starts inside a group.
	it("a group keeps its key when an older page adds its earlier items; keys are unique", () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 1, max: 5 }), {
					minLength: 1,
					maxLength: 10,
				}),
				fc.nat(60),
				(sizes, rawStart) => {
					const all: SessionItem[] = [];
					const groups: SessionItem[][] = sizes.map((size, g) =>
						Array.from({ length: size }, (_, n) => {
							const item = reply(`g${g}-${n}`);
							all.push(item);
							return item;
						}),
					);
					const rowOf = (items: SessionItem[], g: number): TimelineRow =>
						items.length === 1 && g % 2 === 0
							? { kind: "item", item: items[0] as SessionItem }
							: {
									kind: "work",
									label: "Worked",
									id: (items[0] as SessionItem).id,
									items,
								};
					const start = rawStart % all.length;
					// The page the reader has: every group clipped at `start`.
					const clipped = groups
						.map((items, g) => ({
							items: items.filter((item) => all.indexOf(item) >= start),
							g,
						}))
						.filter(({ items }) => items.length > 0)
						.map(({ items, g }) => rowOf(items, g));
					const first = timelineRowKeys(clipped);
					// The whole transcript after the older page joined.
					const whole = groups.map((items, g) => rowOf(items, g));
					const joined = timelineRowKeys(whole, first.memory);
					expect(new Set(joined.keys.values()).size).toBe(whole.length);
					expect(new Set(first.keys.values()).size).toBe(clipped.length);
					// The row at the top of the reader's view keeps its key.
					const top = clipped[0] as TimelineRow;
					const topItemId =
						top.kind === "item"
							? top.item.id
							: (top.items[0] as SessionItem).id;
					const joinedRow = whole.find((row) =>
						row.kind === "item"
							? row.item.id === topItemId
							: row.items.some((item) => item.id === topItemId),
					) as TimelineRow;
					if (top.kind !== "item" && joinedRow.kind !== "item")
						expect(joined.keys.get(joinedRow)).toBe(first.keys.get(top));
				},
			),
			propertyOptions(),
		);
	});
});

function structuredCloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value));
}

// ------------------------------------------------------ Y² duplicate guard

// 25295066: Y² must not re-send what the person already told a thread.
describe("Y² re-send guard (25295066)", () => {
	const wordsArb = fc.uniqueArray(fc.stringMatching(/^[a-z]{3,8}$/), {
		minLength: 4,
		maxLength: 12,
	});
	const now = 1_800_000_000_000;
	it("the person's text, reworded longer, is refused inside the window and allowed outside it", () => {
		fc.assert(
			fc.property(
				wordsArb,
				fc.nat(5),
				fc.integer({ min: 1, max: PERSON_MESSAGE_WINDOW_MS }),
				(words, extra, age) => {
					const said = words.join(" ");
					const resent = `${said} ${Array.from({ length: extra }, (_, n) => `zq${n}`).join(" ")}`;
					const inside = guardAgainstResend({
						text: resent,
						personText: said,
						personAt: now - age,
						now,
					});
					expect(inside.kind).toBe("duplicate");
					const outside = guardAgainstResend({
						text: resent,
						personText: said,
						personAt: now - PERSON_MESSAGE_WINDOW_MS - 1,
						now,
					});
					expect(outside.kind).toBe("ok");
					expect(
						guardAgainstResend({
							text: resent,
							personText: null,
							personAt: null,
							now,
						}).kind,
					).toBe("ok");
				},
			),
			propertyOptions(),
		);
	});
	it("a text sharing no words is not a duplicate; new information with a reason passes", () => {
		fc.assert(
			fc.property(wordsArb, wordsArb, (left, right) => {
				const said = left.map((w) => `a${w}`).join(" ");
				const text = right.map((w) => `b${w}`).join(" ");
				const base = { text, personText: said, personAt: now - 1_000, now };
				expect(guardAgainstResend(base).kind).toBe("needs-reason");
				expect(
					guardAgainstResend({
						...base,
						addsNewInformation: true,
						reason: "new fact",
					}).kind,
				).toBe("ok");
				expect(NEAR_DUPLICATE_SIMILARITY).toBeGreaterThan(0);
			}),
			propertyOptions(),
		);
	});
});

// ----------------------------------------------------- stale chunk recovery

// c7c04308 / e2d95192: an old tab asking a newer deploy for code reloads onto
// the new build at most once per CHUNK_RELOAD_GUARD_MS (no reload loop on a
// broken deploy), and only chunk-load style failures count as stale-build.
describe("stale chunk recovery (c7c04308, e2d95192)", () => {
	it("never reloads twice within the guard window, whatever the sequence of failures", () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 0, max: CHUNK_RELOAD_GUARD_MS * 2 }), {
					maxLength: 30,
				}),
				(gaps) => {
					const store = new Map<string, string>();
					let now = 1_800_000_000_000;
					const reloads: number[] = [];
					const io = {
						storage: {
							getItem: (key: string) => store.get(key) ?? null,
							setItem: (key: string, value: string) =>
								void store.set(key, value),
						},
						now: () => now,
						reload: () => void reloads.push(now),
					};
					gaps.forEach((gap, index) => {
						now += gap;
						const reloaded = reloadForStaleBuild(io);
						expect(reloaded).toBe(
							reloads.at(-1) === now && reloads.length > 0 && reloaded,
						);
						if (index === 0) expect(reloaded).toBe(true);
					});
					for (let i = 1; i < reloads.length; i++)
						expect(
							(reloads[i] as number) - (reloads[i - 1] as number),
						).toBeGreaterThanOrEqual(CHUNK_RELOAD_GUARD_MS);
					// Without storage there is no loop guard, so it never reloads.
					expect(reloadForStaleBuild({ ...io, storage: null })).toBe(false);
				},
			),
			propertyOptions(),
		);
	});
	it("chunkReloadAllowed only refuses a recent finite timestamp", () => {
		fc.assert(
			fc.property(
				fc.oneof(fc.constant(null), fc.string(), fc.integer().map(String)),
				fc.integer(),
				(last, nowMs) => {
					const n = Number(last);
					const refuses =
						Boolean(last) &&
						Number.isFinite(n) &&
						nowMs - n < CHUNK_RELOAD_GUARD_MS;
					expect(chunkReloadAllowed(last, nowMs)).toBe(!refuses);
				},
			),
			propertyOptions(),
		);
	});
	it("any message of a failed dynamic import is a stale-build error; non-errors never are", () => {
		const messages = [
			"Failed to fetch dynamically imported module",
			"error loading dynamically imported module",
			"Importing a module script failed",
			"Unable to preload CSS",
		];
		fc.assert(
			fc.property(
				fc.constantFrom(...messages),
				fc.string(),
				fc.string(),
				fc.anything(),
				(message, pre, post, other) => {
					const error = new TypeError(`${pre}${message}${post}`);
					expect(isChunkLoadFailure(error)).toBe(true);
					expect(isStaleBuildError(error)).toBe(true);
					fc.pre(!(other instanceof Error));
					expect(isStaleBuildError(other)).toBe(false);
					const preload = new SyntaxError("Unexpected token");
					preload.stack = `SyntaxError\n at x (assets/preload-helper-abc.js:1:1)`;
					expect(isStaleBuildError(preload)).toBe(true);
				},
			),
			propertyOptions(),
		);
	});
});
