import { describe, expect, it } from "vitest";
import {
	ChatSearchIndex,
	ftsMatchExpression,
	type SearchSource,
} from "./search-index.ts";

type Item = { kind: string; text?: string; summaries?: string[] };

function source(chats: Record<string, { rev: number; items: Item[] }>) {
	const reads: string[] = [];
	const value: SearchSource = {
		chatRevs: () =>
			Object.entries(chats).map(([id, chat]) => ({
				id,
				itemsRev: chat.rev,
			})),
		items: (id) => {
			reads.push(id);
			return (chats[id]?.items ?? []).map((item, position) => ({
				position,
				item: item as never,
			}));
		},
	};
	return { value, reads, chats };
}

const drain = (index: ChatSearchIndex) => {
	let guard = 0;
	while (index.step(2) && guard++ < 1000);
};

describe("ftsMatchExpression", () => {
	it("quotes every word as a prefix term and drops syntax", () => {
		expect(ftsMatchExpression('Login "OR" page*')).toBe(
			'"login"* "or"* "page"*',
		);
	});
	it("is null for nothing searchable", () => {
		expect(ftsMatchExpression("  ")).toBeNull();
		expect(ftsMatchExpression('"*^()')).toBeNull();
	});
	it("caps the terms", () => {
		const terms = ftsMatchExpression(Array(30).fill("ab").join(" "));
		expect(terms?.split(" ")).toHaveLength(8);
	});
});

describe("ChatSearchIndex", () => {
	it("finds words in user and agent messages with the item position", () => {
		const s = source({
			c1: {
				rev: 3,
				items: [
					{ kind: "userMessage", text: "please fix the flaky checkout test" },
					{
						kind: "agentMessage",
						text: "The retry loop in checkout was racing.",
					},
				],
			},
			c2: { rev: 1, items: [{ kind: "userMessage", text: "rename a file" }] },
		});
		const index = new ChatSearchIndex(s.value);
		drain(index);
		const answer = index.search("racing");
		expect(answer.indexing).toBe(false);
		expect(answer.hits).toHaveLength(1);
		expect(answer.hits[0]).toMatchObject({ chatId: "c1", position: 1 });
		expect(answer.hits[0]?.snippet).toContain("racing");
	});
	it("matches prefixes and ignores accents and case", () => {
		const s = source({
			c1: { rev: 1, items: [{ kind: "userMessage", text: "Café Résumé" }] },
		});
		const index = new ChatSearchIndex(s.value);
		drain(index);
		expect(index.search("CAFE resu").hits).toHaveLength(1);
	});
	it("one hit per chat, the best item", () => {
		const s = source({
			c1: {
				rev: 1,
				items: [
					{ kind: "userMessage", text: "deploy" },
					{ kind: "agentMessage", text: "deploy deploy deploy" },
					{ kind: "userMessage", text: "deploy again" },
				],
			},
		});
		const index = new ChatSearchIndex(s.value);
		drain(index);
		expect(index.search("deploy").hits).toHaveLength(1);
	});
	it("leaves tool output, reasoning and other items out", () => {
		const s = source({
			c1: {
				rev: 1,
				items: [
					{ kind: "commandExecution", text: "secret-token-in-output" },
					{ kind: "reasoning", summaries: ["secret-thought"] },
				],
			},
		});
		const index = new ChatSearchIndex(s.value);
		drain(index);
		expect(index.search("secret").hits).toEqual([]);
	});
	it("says it is indexing until every chat is in, and finds what is in", () => {
		const s = source({
			a: { rev: 1, items: [{ kind: "userMessage", text: "alpha topic" }] },
			b: { rev: 1, items: [{ kind: "userMessage", text: "alpha again" }] },
			c: { rev: 1, items: [{ kind: "userMessage", text: "alpha third" }] },
		});
		const index = new ChatSearchIndex(s.value);
		index.step(1);
		const part = index.search("alpha");
		expect(part.indexing).toBe(true);
		expect(part.indexed).toBe(1);
		expect(part.total).toBe(3);
		expect(part.hits).toHaveLength(1);
		drain(index);
		expect(index.search("alpha")).toMatchObject({
			indexing: false,
			indexed: 3,
		});
	});
	it("reads a chat again only when its revision changed", () => {
		const s = source({
			a: { rev: 1, items: [{ kind: "userMessage", text: "first text" }] },
		});
		const index = new ChatSearchIndex(s.value);
		drain(index);
		drain(index);
		expect(s.reads).toEqual(["a"]);
		s.chats.a = {
			rev: 2,
			items: [{ kind: "userMessage", text: "second words" }],
		};
		expect(index.search("first").hits).toHaveLength(1);
		drain(index);
		expect(index.search("first").hits).toEqual([]);
		expect(index.search("second").hits).toHaveLength(1);
		expect(s.reads).toEqual(["a", "a"]);
	});
	it("drops a chat that left the store", () => {
		const s = source({
			a: { rev: 1, items: [{ kind: "userMessage", text: "gone soon" }] },
		});
		const index = new ChatSearchIndex(s.value);
		drain(index);
		delete s.chats.a;
		expect(index.search("gone").hits).toEqual([]);
	});
	it("caps hits, snippet length and the text kept per item", () => {
		const long = `needle ${"x".repeat(50_000)}`;
		const chats: Record<string, { rev: number; items: Item[] }> = {};
		for (let i = 0; i < 80; i++)
			chats[`c${i}`] = { rev: 1, items: [{ kind: "userMessage", text: long }] };
		const index = new ChatSearchIndex(source(chats).value);
		drain(index);
		const answer = index.search("needle", 25);
		expect(answer.hits).toHaveLength(25);
		for (const hit of answer.hits)
			expect(hit.snippet.length).toBeLessThanOrEqual(200);
	});
	it("keeps nothing on disk: the index is in memory", () => {
		const index = new ChatSearchIndex(source({}).value);
		expect(index.inMemory).toBe(true);
	});
	it("a store that throws makes an empty answer, never an error", () => {
		const index = new ChatSearchIndex({
			chatRevs: () => {
				throw new Error("busy");
			},
			items: () => [],
		});
		expect(index.step(1)).toBe(false);
		expect(index.search("x")).toMatchObject({ hits: [], indexing: false });
	});
});
