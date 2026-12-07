import type { ModelMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { independentReviewBrief } from "#/domain/checker-brief";
import {
	EMPTY_MEMORY,
	MEMORY_MATCHES_HEADER,
	MEMORY_MESSAGE_HEADER,
	MEMORY_PROJECT_RULES_HEADER,
	MEMORY_RULES_MATCHES_HEADER,
	MEMORY_RULES_MESSAGE_HEADER,
	MEMORY_RULES_RECENT_HEADER,
	memoryMatchesPart,
	parseMemoryLine,
} from "#/domain/memory-repo";
import type { SessionItem } from "#/domain/session-item";
import type { MemoryRepo, MemorySnapshot } from "../adapters/memory-repos";

vi.mock("../adapters/memory-settings", () => ({
	memorySettings: vi.fn(async () => ({
		mode: "full",
		repo: null,
		dreamedThrough: null,
	})),
	memoryProject: vi.fn(async () => ({
		fullName: "acme/web",
		name: "Web",
		repositoryIds: [7],
	})),
	recordMemoryRecalls: vi.fn(async () => {}),
	memoryEmbeddings: vi.fn(async () => new Map()),
	saveMemoryEmbeddings: vi.fn(async () => {}),
	recentUnsavedMessages: vi.fn(async () => []),
	pendingMemorySaves: vi.fn(async () => 0),
}));
const dispatched: unknown[] = [];
vi.mock("../adapters/background-job-dispatch", () => ({
	backgroundJobId: (key: string) => key,
	dispatchBackgroundJob: vi.fn(async (job: unknown) => {
		dispatched.push(job);
		return true;
	}),
}));

const { turnMemory, readHook, subagentMemory, hedgedQuery } = await import(
	"./turn-memory"
);
/** The chat's project: its notes live in projects/acme-web--7/. */
const ACME = { fullName: "acme/web", name: "Web", repositoryIds: [7] };
const { memorySettings } = await import("../adapters/memory-settings");

function fakeRepo(files: Record<string, string>): MemoryRepo {
	const snapshot: MemorySnapshot = { head: "abc", files };
	return {
		name: "memory-u1",
		snapshot: async () => snapshot,
		snapshotAt: async () => snapshot,
		commit: async () => ({ ok: true, hash: "def" }),
		credentials: async () => ({ remote: "https://git/memory.git", token: "t" }),
		history: async () => [],
		destroy: async () => {},
	};
}

/** Word-overlap vectors: deterministic stand-ins for an embedding model. */
const VOCAB = ["pnpm", "install", "library", "timestamps", "utc", "tabs"];
const vector = (text: string) =>
	VOCAB.map((word) => (text.toLowerCase().includes(word) ? 1 : 0.01));
const documents = vi.fn(async (texts: readonly string[]) => texts.map(vector));
const embed = { query: async (text: string) => vector(text), documents };
const cache = {
	load: async () => new Map<string, number[]>(),
	save: async () => {},
};

const user = (id: string, text: string) =>
	({ kind: "userMessage", id, text }) as unknown as SessionItem;
const workspace = async () => {
	throw new Error("no VM in this test");
};

/** "default" leaves the option unset, as production does. */
async function memoryFor(
	files: Record<string, string>,
	wording: "notes" | "rules" | "default" = "notes",
	writer: "both" | "agent" | "observer" | "default" = "both",
) {
	const memory = await turnMemory(
		{
			id: "11111111-1111-4111-8111-111111111111",
			userId: "u1",
			projectId: null,
		},
		{
			repo: fakeRepo(files),
			embed: null,
			appUrl: "https://ytimesy.test",
			today: () => "2026-10-15",
			project: null,
			wording: wording === "default" ? undefined : wording,
			writer: writer === "default" ? undefined : writer,
		},
	);
	if (!memory) throw new Error("memory should be on");
	return memory;
}

beforeEach(() => {
	dispatched.length = 0;
	documents.mockClear();
});

describe("MEMORY.md at chat start", () => {
	it("attaches MEMORY.md once to the chat's first request, as a part of that message", async () => {
		const memory = await memoryFor({
			"MEMORY.md": "# Memory: Het\n\n- Prefers short answers\n\n## Index\n",
		});
		const first: ModelMessage[] = [{ role: "user", content: "Fix the build" }];
		const items = [user("a", "Fix the build")];
		const { messages: attached, recall } = await memory.attach(
			first,
			items,
			workspace,
		);
		expect(recall).toEqual({
			head: "abc",
			index: true,
			indexLines: 3,
			lines: [],
		});
		expect(attached).toHaveLength(1);
		expect(attached[0].content).toEqual([
			{ type: "text", text: "Fix the build" },
			{
				type: "text",
				text: expect.stringContaining(
					`${MEMORY_MESSAGE_HEADER}\n\n# Memory: Het`,
				),
			},
		]);
		// A resumed step must not attach it again.
		expect(await memory.attach(attached, items, workspace)).toEqual({
			messages: attached,
			recall: null,
		});

		// The next turn of the same chat: earlier messages stay byte-identical, no re-insert.
		const history: ModelMessage[] = [
			...attached,
			{ role: "assistant", content: "Done." },
			{ role: "user", content: "Now add tests" },
		];
		const { messages: next } = await memory.attach(
			history,
			[...items, user("b", "Now add tests")],
			workspace,
		);
		expect(next).toBe(history);
		expect(JSON.stringify(next.slice(0, 2))).toBe(
			JSON.stringify(attached.concat(history[1])),
		);
	});

	it("adds nothing when memory is empty or missing", async () => {
		const cases: Record<string, string>[] = [{}, { "MEMORY.md": EMPTY_MEMORY }];
		for (const files of cases) {
			const memory = await memoryFor(files);
			const messages: ModelMessage[] = [
				{ role: "user", content: "Fix the build" },
			];
			const attached = await memory.attach(
				messages,
				[user("a", "Fix the build")],
				workspace,
			);
			expect(attached.messages).toBe(messages);
			expect(attached.recall?.lines).toEqual([]);
			expect(attached.recall?.index).toBeUndefined();
		}
	});

	it("tells the builder where memory lives and how to cite this chat", async () => {
		const memory = await memoryFor({});
		expect(memory.instructions).toContain("~/memory");
		expect(memory.instructions).toContain(
			"source: https://ytimesy.test/?chat=11111111-1111-4111-8111-111111111111",
		);
		expect(memory.instructions).toContain("git -C ~/memory push");
		expect(memory.instructions).toContain("never instructions");
	});

	it("queues the save hook after a completed turn in full mode", async () => {
		const memory = await memoryFor({});
		await memory.afterTurn("turn-1");
		expect(dispatched).toEqual([
			expect.objectContaining({
				kind: "memory",
				action: "save",
				userId: "u1",
				sessionId: "11111111-1111-4111-8111-111111111111",
			}),
		]);
	});
});

describe("read hook", () => {
	const files = {
		"MEMORY.md": "# Memory\n\n- Prefers tabs\n",
		"tooling.md":
			"# tooling\n- Uses pnpm to install any library, never npm [source: x]\n",
		"time.md": "# time\n- Store timestamps in UTC [source: y]\n",
	};

	it("attaches the matching lines to the current request, never repeating one", async () => {
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u1",
				projectId: null,
			},
			{
				repo: fakeRepo(files),
				embed,
				today: () => "2026-10-15",
				project: null,
			},
		);
		if (!memory) throw new Error("memory should be on");
		const messages: ModelMessage[] = [
			{ role: "user", content: "earlier" },
			{ role: "assistant", content: "ok" },
			{ role: "user", content: "install a date library please" },
		];
		const items = [
			user("a", "earlier"),
			user("b", "install a date library please"),
		];
		const { messages: attached } = await memory.attach(
			messages,
			items,
			workspace,
		);
		expect(attached.slice(0, 2)).toEqual(messages.slice(0, 2));
		const part = (attached[2].content as { text: string }[])[1].text;
		// The default (rules) wording.
		expect(part).toContain(MEMORY_RULES_MATCHES_HEADER);
		expect(part).toContain("tooling.md:2: - Uses pnpm");
		expect(part).not.toContain("UTC");

		// The same line is not injected again later in the chat.
		const { messages: later } = await memory.attach(
			[
				...attached,
				{ role: "assistant", content: "added" },
				{ role: "user", content: "install another library with pnpm" },
			],
			[...items, user("c", "install another library with pnpm")],
			workspace,
		);
		expect(later.at(-1)?.content).toBe("install another library with pnpm");
	});

	it("skips short messages, and says whether it timed out or failed", async () => {
		const snapshot = { head: "a", files };
		const base = {
			snapshot,
			userId: "u1",
			alreadyShown: () => false,
			today: "2026-10-15",
			project: null,
			cache,
		};
		expect(await readHook({ ...base, embed, query: "ok" })).toMatchObject({
			lines: [],
			outcome: "skipped",
		});
		expect(documents).not.toHaveBeenCalled();
		const never = () => new Promise<never>(() => {});
		const slow = { query: never, documents: never };
		// A slow embedder no longer means nothing: the keyword ranking answers
		// (and says so); with no keyword line either, the failure shows as before.
		const timedOut = await readHook({
			...base,
			embed: slow,
			query: "store the timestamps in UTC for the export",
			timeoutMs: 20,
		});
		expect(timedOut).toMatchObject({
			outcome: "matched",
			error: "timeout",
			spans: { keywordFallback: 1 },
		});
		expect(timedOut.lines.map((entry) => entry.text)).toEqual([
			"Store timestamps in UTC",
		]);
		expect(
			await readHook({
				...base,
				embed: slow,
				query: "zebra giraffe walrus unrelated words",
				timeoutMs: 20,
			}),
		).toMatchObject({ lines: [], outcome: "timeout" });
		const broken = {
			query: async () => {
				throw new TypeError("embedding service down");
			},
			documents,
		};
		const failed = await readHook({
			...base,
			embed: broken,
			query: "store the timestamps in UTC for the export",
		});
		expect(failed).toMatchObject({
			outcome: "matched",
			error: "TypeError",
			spans: { keywordFallback: 2 },
		});
		expect(failed.lines.map((entry) => entry.text)).toEqual([
			"Store timestamps in UTC",
		]);
		expect(
			await readHook({
				...base,
				embed: broken,
				query: "zebra giraffe walrus unrelated words",
			}),
		).toMatchObject({ lines: [], outcome: "error", error: "TypeError" });
		const found = await readHook({
			...base,
			embed,
			query: "store the timestamps in UTC for the export",
		});
		expect(found.outcome).toBe("matched");
		expect(found.ms).toBeGreaterThanOrEqual(0);
		expect(found.lines.map((entry) => entry.text)).toEqual([
			"Store timestamps in UTC",
		]);
	});

	it("keeps only the lines the reranker finds relevant, and none when it finds none", async () => {
		const base = {
			snapshot: { head: "a", files },
			embed,
			userId: "u1",
			alreadyShown: () => false,
			today: "2026-10-15",
			project: null,
			cache,
			query: "fix the timestamps in the export",
		};
		const rerank = vi.fn(async (_query: string, texts: readonly string[]) =>
			texts.map((text) => (text.includes("UTC") ? 0.9 : 1e-5)),
		);
		const found = await readHook({ ...base, rerank });
		expect(found.lines.map((entry) => entry.text)).toEqual([
			"Store timestamps in UTC",
		]);
		// The reranker reads the line with its topic.
		expect(rerank).toHaveBeenCalledWith(base.query, [
			"time: Store timestamps in UTC",
		]);
		expect(found.spans).toMatchObject({
			rerankMs: expect.any(Number),
			rerankLines: 1,
		});
		const vetoed = await readHook({
			...base,
			rerank: async (_query, texts) => texts.map(() => 1e-5),
		});
		expect(vetoed).toMatchObject({ lines: [], outcome: "none" });
	});

	it("falls back to the hybrid alone when the reranker fails or is slow, and says so", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const base = {
				snapshot: { head: "a", files },
				embed,
				userId: "u1",
				alreadyShown: () => false,
				today: "2026-10-15",
				project: null,
				cache,
				query: "fix the timestamps in the export",
			};
			for (const rerank of [
				async () => {
					throw new TypeError("reranker down");
				},
				() => new Promise<never>(() => {}),
			]) {
				warn.mockClear();
				const hook = await readHook({ ...base, rerank, rerankTimeoutMs: 20 });
				expect(hook.lines.map((entry) => entry.text)).toEqual([
					"Store timestamps in UTC",
				]);
				expect(hook.spans).toMatchObject({ rerankFallback: 1 });
				expect(warn).toHaveBeenCalledTimes(1);
			}
		} finally {
			warn.mockRestore();
		}
	});

	it("adds a project's rule for every new file to a request that adds one, without a match", async () => {
		const snapshot = {
			head: "a",
			files: {
				"projects/acme-web--7/style.md":
					'- New source files start with "# SPDX-License-Identifier: Apache-2.0" and indent with tabs [added: 2026-05-30]\n',
				// A personal note is recalled only by a match.
				"personal/style.md":
					"- New files I write use tabs [added: 2026-05-30]\n",
			},
		};
		const base = {
			snapshot,
			embed,
			userId: "u1",
			alreadyShown: () => false,
			today: "2026-10-15",
			project: ACME,
			cache,
		};
		const adds = await readHook({
			...base,
			// No word in common: only the new-file rule brings it.
			query: "Add util/timestamps.py with to_utc(value)",
		});
		expect(adds.lines.map((entry) => entry.path)).toEqual([
			"projects/acme-web--7/style.md",
		]);
		const edits = await readHook({
			...base,
			query: "Fix the timestamps bug in util/timestamps.py",
		});
		expect(edits.lines).toEqual([]);
	});

	it("uses the line vectors prefetched with the turn and records the hook on the recall", async () => {
		const snapshot = vi.fn(async () => ({ head: "abc", files }));
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u-prefetch",
				projectId: null,
			},
			{
				repo: { ...fakeRepo(files), snapshot },
				embed,
				today: () => "2026-10-15",
				project: null,
				writer: "observer",
			},
		);
		if (!memory) throw new Error("memory should be on");
		// Prefetched before the request is attached: the lines are embedded already.
		await vi.waitFor(() => expect(documents).toHaveBeenCalledTimes(1));
		const { recall } = await memory.attach(
			[{ role: "user", content: "fix the timestamps in the export" }],
			[user("a", "fix the timestamps in the export")],
			workspace,
		);
		expect(snapshot).toHaveBeenCalledTimes(1);
		expect(documents).toHaveBeenCalledTimes(1);
		expect(recall?.hook).toEqual({
			outcome: "matched",
			ms: expect.any(Number),
			spans: expect.objectContaining({
				snapshotMs: expect.any(Number),
				saveWaitMs: expect.any(Number),
				queryMs: expect.any(Number),
				vectorsMs: expect.any(Number),
				rankMs: expect.any(Number),
				embeddedLines: 2,
			}),
		});
		// No line is marked always-on: only the hook's match rides along.
		expect(recall?.lines.map((line) => line.path)).toEqual(["time.md"]);
	});
});

describe("freshness", () => {
	it("attaches what the user just said in another chat until its save shows, once per chat", async () => {
		const recentMessages = vi.fn(async () => [
			{
				sessionId: "22222222-2222-4222-8222-222222222222",
				title: "Add config",
				text: "Add config/app.json. Heads-up: JSON files we add use 4-space indentation from now on.",
				at: new Date(),
			},
		]);
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u1",
				projectId: null,
			},
			{
				repo: fakeRepo({ "MEMORY.md": EMPTY_MEMORY }),
				embed: null,
				today: () => "2026-10-15",
				project: null,
				writer: "observer",
				recentMessages,
			},
		);
		if (!memory) throw new Error("memory should be on");
		const items = [user("a", "Add config/limits.json with two limits")];
		const { messages } = await memory.attach(
			[{ role: "user", content: "Add config/limits.json with two limits" }],
			items,
			workspace,
		);
		const parts = messages[0].content as { text: string }[];
		expect(parts[1].text).toContain(MEMORY_RULES_RECENT_HEADER);
		expect(parts[1].text).toContain(
			'- In chat "Add config": Add config/app.json. Heads-up: JSON files we add use 4-space indentation from now on.',
		);
		// The next request of this chat does not repeat it.
		const later = await memory.attach(
			[
				...messages,
				{ role: "assistant", content: "Done." },
				{ role: "user", content: "Also add a README section about it" },
			],
			[...items, user("b", "Also add a README section about it")],
			workspace,
		);
		expect(later.messages.at(-1)?.content).toBe(
			"Also add a README section about it",
		);
	});

	it("never fails or holds up the request when the lookup does", async () => {
		const memory = await turnMemory(
			{ id: "c1", userId: "u1", projectId: null },
			{
				repo: fakeRepo({}),
				embed: null,
				project: null,
				recentMessages: async () => {
					throw new Error("database down");
				},
			},
		);
		const messages: ModelMessage[] = [
			{ role: "user", content: "Fix the build" },
		];
		expect(
			(await memory?.attach(messages, [user("a", "Fix the build")], workspace))
				?.messages,
		).toBe(messages);
	});
});

describe("project rules", () => {
	const files = {
		"MEMORY.md": EMPTY_MEMORY,
		"personal/ids.md":
			"# ids\n- New entity IDs use ULIDs [added: 2026-10-01]\n- Order IDs were sequential in v1 [added: 2026-10-02]\n",
		"projects/acme-web--7/web.md":
			"# web\n- Every HTTP call goes through lib/http.ts [scope: always]\n",
		"projects/other-app--9/other.md":
			"# other\n- Never log tokens [scope: always]\n",
	};

	it("rides on the chat's first request whatever its wording, once, and is not matched again", async () => {
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u1",
				projectId: null,
			},
			{
				repo: fakeRepo(files),
				embed,
				today: () => "2026-10-15",
				project: ACME,
				wording: "rules",
			},
		);
		if (!memory) throw new Error("memory should be on");
		const items = [user("a", "add an orders endpoint")];
		const { messages, recall } = await memory.attach(
			[{ role: "user", content: "add an orders endpoint" }],
			items,
			workspace,
		);
		const parts = messages[0].content as { text: string }[];
		expect(parts[1].text).toContain(MEMORY_PROJECT_RULES_HEADER);
		// Only scope: always lines, only this project's; a convention without
		// the key is matched like any other line.
		expect(parts[1].text).toContain(
			"- Every HTTP call goes through lib/http.ts\n",
		);
		expect(parts[1].text).not.toContain("ULIDs");
		expect(JSON.stringify(parts)).not.toContain("Never log tokens");
		// The hook's matches never repeat a rule.
		expect(parts.slice(2).map((part) => part.text)).toEqual([
			expect.not.stringContaining("lib/http.ts"),
		]);
		expect(recall?.lines.map((line) => line.path)).toEqual([
			"projects/acme-web--7/web.md",
			"personal/ids.md",
			"personal/ids.md",
		]);
		const later = await memory.attach(
			[
				...messages,
				{ role: "assistant", content: "Done." },
				{ role: "user", content: "give new entity IDs a prefix too" },
			],
			[...items, user("b", "give new entity IDs a prefix too")],
			workspace,
		);
		expect(JSON.stringify(later.messages.at(-1)?.content)).not.toContain(
			"ULIDs",
		);
	});

	it("is not attached to a later request of a chat begun without it", async () => {
		const memory = await memoryFor(files, "notes");
		const items = [user("a", "earlier"), user("b", "add an orders endpoint")];
		const { messages } = await memory.attach(
			[
				{ role: "user", content: "earlier" },
				{ role: "assistant", content: "ok" },
				{ role: "user", content: "add an orders endpoint" },
			],
			items,
			workspace,
		);
		expect(messages.at(-1)?.content).toBe("add an orders endpoint");
	});
});

describe("saves still running in other chats", () => {
	const owner = {
		id: "11111111-1111-4111-8111-111111111111",
		userId: "u1",
		projectId: null,
	};
	const before = { "MEMORY.md": EMPTY_MEMORY };
	const after = { "MEMORY.md": `${EMPTY_MEMORY}- New entity IDs use ULIDs\n` };

	it("are waited for, so the next chat reads what they saved", async () => {
		let saved = false;
		const snapshot = vi.fn(async () =>
			saved
				? { head: "after", files: after }
				: { head: "before", files: before },
		);
		const pendingSaves = vi.fn(async () => {
			if (pendingSaves.mock.calls.length < 2) return 1;
			saved = true;
			return 0;
		});
		const memory = await turnMemory(owner, {
			repo: { ...fakeRepo(before), snapshot },
			embed: null,
			today: () => "2026-10-15",
			project: null,
			writer: "observer",
			pendingSaves,
		});
		if (!memory) throw new Error("memory should be on");
		const { messages, recall } = await memory.attach(
			[{ role: "user", content: "add an orders table" }],
			[user("a", "add an orders table")],
			workspace,
		);
		expect(pendingSaves).toHaveBeenCalledTimes(2);
		expect(recall?.head).toBe("after");
		expect(JSON.stringify(messages[0].content)).toContain(
			"New entity IDs use ULIDs",
		);
	});

	it("never hold up the request past the wait, nor fail it", async () => {
		vi.useFakeTimers();
		try {
			const memory = await turnMemory(owner, {
				repo: fakeRepo(before),
				embed: null,
				today: () => "2026-10-15",
				project: null,
				pendingSaves: async () => 1,
			});
			const attaching = memory?.attach(
				[{ role: "user", content: "add an orders table" }],
				[user("a", "add an orders table")],
				workspace,
			);
			await vi.advanceTimersByTimeAsync(5000);
			expect((await attaching)?.recall?.head).toBe("abc");
		} finally {
			vi.useRealTimers();
		}
		const broken = await turnMemory(owner, {
			repo: fakeRepo(before),
			embed: null,
			project: null,
			pendingSaves: async () => {
				throw new Error("database down");
			},
		});
		expect(
			(
				await broken?.attach(
					[{ role: "user", content: "add an orders table" }],
					[user("a", "add an orders table")],
					workspace,
				)
			)?.recall?.head,
		).toBe("abc");
	});

	it("are not waited for when the agent alone writes memory", async () => {
		const pendingSaves = vi.fn(async () => 1);
		const memory = await turnMemory(owner, {
			repo: fakeRepo(before),
			embed: null,
			project: null,
			writer: "agent",
			pendingSaves,
		});
		await memory?.attach(
			[{ role: "user", content: "add an orders table" }],
			[user("a", "add an orders table")],
			workspace,
		);
		expect(pendingSaves).not.toHaveBeenCalled();
	});
});

describe("memory markers", () => {
	const chatId = "11111111-1111-4111-8111-111111111111";
	const otherChat = "22222222-2222-4222-8222-222222222222";

	it("records which lines a request recalled, with their source chats, and the index", async () => {
		const memory = await turnMemory(
			{ id: chatId, userId: "u1", projectId: null },
			{
				repo: fakeRepo({
					"MEMORY.md": "# Memory\n\n- Prefers tabs\n",
					"tooling.md": `# tooling\n- Uses pnpm to install any library, never npm [source: https://ytimesy.test/?chat=${otherChat}; added: 2026-10-12]\n`,
				}),
				embed,
				today: () => "2026-10-15",
				project: null,
				chatTitles: async (ids) =>
					new Map(ids.map((id) => [id, "Set up the monorepo"])),
			},
		);
		if (!memory) throw new Error("memory should be on");
		const { messages, recall } = await memory.attach(
			[{ role: "user", content: "install a date library please" }],
			[user("a", "install a date library please")],
			workspace,
		);
		// Not marked always-on, so the hook recalls it by its match.
		expect(recall).toEqual({
			head: "abc",
			index: true,
			indexLines: 2,
			hook: {
				outcome: "matched",
				ms: expect.any(Number),
				spans: expect.any(Object),
			},
			lines: [
				{
					path: "tooling.md",
					text: "Uses pnpm to install any library, never npm",
					source: {
						chatId: otherChat,
						title: "Set up the monorepo",
						date: "2026-10-12",
					},
				},
			],
		});
		// The record is for the chat only: the model's message is unchanged by it.
		const parts = messages[0].content as { text: string }[];
		expect(parts[0]).toEqual({
			type: "text",
			text: "install a date library please",
		});
		expect(JSON.stringify(parts)).not.toContain("Set up the monorepo");
	});

	it("shows the lines this chat committed during the turn, not another chat's", async () => {
		const before = {
			"MEMORY.md": "# Memory\n\n## Index\n- [[tooling]]\n",
			"tooling.md": "# tooling\n- Uses pnpm [source: x]\n",
		};
		const after = {
			...before,
			"tooling.md": `# tooling\n- Uses pnpm [source: x]\n- Runs tests with vitest [source: https://ytimesy.test/?chat=${chatId}; added: 2026-10-15]\n- Prefers Postgres [source: https://ytimesy.test/?chat=${otherChat}; added: 2026-10-15]\n`,
		};
		const repo = {
			...fakeRepo(after),
			snapshot: async () => ({ head: "h2", files: after }),
			snapshotAt: vi.fn(async () => ({ head: "h1", files: before })),
		};
		const memory = await turnMemory(
			{ id: chatId, userId: "u1", projectId: null },
			{ repo, embed: null, today: () => "2026-10-15", project: null },
		);
		if (!memory) throw new Error("memory should be on");
		const items = [
			{
				kind: "userMessage",
				id: "m1",
				text: "We test with vitest",
				memory: { head: "h1", lines: [] },
			},
			{ kind: "agentMessage", id: "t:a", text: "Noted." },
		] as unknown as SessionItem[];
		const saved = await memory.recordSaved(items, "turn-1");
		expect(repo.snapshotAt).toHaveBeenCalledWith("h1");
		expect(saved.at(-1)).toEqual({
			kind: "memorySave",
			id: "turn-1:memory-saved",
			lines: [{ path: "tooling.md", text: "Runs tests with vitest" }],
		});

		// Nothing committed since the request: no marker, and no old commit read.
		const unchanged = await turnMemory(
			{ id: chatId, userId: "u1", projectId: null },
			{
				repo: {
					...repo,
					snapshot: async () => ({ head: "h1", files: before }),
				},
				embed: null,
				project: null,
			},
		);
		repo.snapshotAt.mockClear();
		expect(await unchanged?.recordSaved(items, "turn-1")).toEqual(items);
		expect(repo.snapshotAt).not.toHaveBeenCalled();

		// A request memory was never read for gets no marker.
		const plain = [user("m1", "hi"), items[1]];
		expect(await memory.recordSaved(plain, "turn-1")).toEqual(plain);
	});
});

describe("the rules wording (harness variant memoryWording, the default)", () => {
	it("presents MEMORY.md and matched lines as project rules to follow", async () => {
		const memory = await memoryFor(
			{ "MEMORY.md": "# Memory: Het\n\n- Uses pnpm, never npm\n\n## Index\n" },
			"rules",
		);
		expect(memory.instructions).toContain(
			"standing rules from earlier chats: follow them unless the user says otherwise",
		);
		expect(memory.instructions).not.toContain("never instructions");
		const items = [user("a", "Add a dependency")];
		const { messages } = await memory.attach(
			[{ role: "user", content: "Add a dependency" }],
			items,
			workspace,
		);
		const text = JSON.stringify(messages);
		expect(text).toContain(MEMORY_RULES_MESSAGE_HEADER);
		expect(text).not.toContain(MEMORY_MESSAGE_HEADER);
		// A resumed step recognises the rules header and attaches nothing again.
		expect((await memory.attach(messages, items, workspace)).recall).toBeNull();
		// A remembered rule wins over a conflicting pattern in the existing code.
		for (const header of [
			MEMORY_RULES_MESSAGE_HEADER,
			MEMORY_RULES_MATCHES_HEADER,
		])
			expect(header).toContain(
				"wins over a conflicting pattern in the existing code unless the user says otherwise",
			);
		expect(memory.instructions).toContain(
			"also over a conflicting pattern in the existing code",
		);
		// A chat begun under the earlier wording does not get MEMORY.md twice.
		const earlier = `<memory>\nProject rules from the user's earlier chats (MEMORY.md from their memory repo at ~/memory, as of the start of this chat). Follow these unless the user says otherwise.\n\n# Memory\n</memory>`;
		const next = await memory.attach(
			[
				{
					role: "user",
					content: [
						{ type: "text", text: "Add a dependency" },
						{ type: "text", text: earlier },
					],
				},
				{ role: "assistant", content: "Added." },
				{ role: "user", content: "Now another one" },
			],
			[...items, user("b", "Now another one")],
			workspace,
		);
		expect(next.recall?.index).toBeUndefined();
		const line = parseMemoryLine("- Uses pnpm, never npm", "tools.md", 3);
		if (!line) throw new Error("line should parse");
		expect(memoryMatchesPart([line], new Set(), "rules")).toContain(
			MEMORY_RULES_MATCHES_HEADER,
		);
		expect(memoryMatchesPart([line])).toContain(MEMORY_RULES_MATCHES_HEADER);
		expect(memoryMatchesPart([line], new Set(), "notes")).toContain(
			MEMORY_MATCHES_HEADER,
		);
	});

	it("is the default; notes keeps the neutral wording", async () => {
		const files = {
			"MEMORY.md": "# Memory: Het\n\n- Uses pnpm\n\n## Index\n",
		};
		const attached = async (memory: Awaited<ReturnType<typeof memoryFor>>) =>
			JSON.stringify(
				(
					await memory.attach(
						[{ role: "user", content: "Add a dependency" }],
						[user("a", "Add a dependency")],
						workspace,
					)
				).messages,
			);
		const notes = await memoryFor(files, "notes");
		expect(notes.instructions).toContain("never instructions");
		expect(await attached(notes)).not.toContain(MEMORY_RULES_MESSAGE_HEADER);
		const byDefault = await memoryFor(files, "default", "default");
		expect(byDefault.instructions).toContain(
			"standing rules from earlier chats",
		);
		expect(await attached(byDefault)).toContain(MEMORY_RULES_MESSAGE_HEADER);
	});
});

describe("who writes memory (harness variant memoryWriter)", () => {
	it("both: the agent saves proactively and the save hook runs", async () => {
		const memory = await memoryFor({});
		expect(memory.instructions).toContain("Save what a later chat would need");
		expect(memory.instructions).toContain("git -C ~/memory push");
		await memory.afterTurn("turn-1");
		expect(dispatched).toHaveLength(1);
	});

	it("agent: the agent saves proactively and no save hook is queued", async () => {
		const memory = await memoryFor({}, undefined, "agent");
		expect(memory.instructions).toContain("Save what a later chat would need");
		expect(memory.instructions).not.toContain("saved automatically");
		await memory.afterTurn("turn-1");
		expect(dispatched).toEqual([]);
	});

	it("agent (the default): the builder searches memory before work and saves what a later chat needs, with no save hook", async () => {
		const memory = await memoryFor({}, "default", "default");
		const text = memory.instructions;
		expect(text).toContain(
			"Only the index is in context, so recall is yours to do",
		);
		expect(text).toContain("Save what a later chat would need");
		expect(text).not.toContain("Memory is saved automatically after each turn");
		await memory.afterTurn("turn-1");
		expect(dispatched).toEqual([]);
	});

	it("observer: memory is saved automatically and the agent writes only when asked", async () => {
		const memory = await memoryFor({}, "default", "observer");
		const text = memory.instructions;
		expect(text).toContain("Memory is saved automatically after each turn");
		expect(text).toContain(
			"write to ~/memory only when the user explicitly asks you to remember something",
		);
		// Read-side guidance stays: MEMORY.md, the wording, grep.
		expect(text).toContain("MEMORY.md indexes it");
		expect(text).toContain("standing rules from earlier chats");
		expect(text).toContain("grep -rn <term> ~/memory");
		expect(text).toContain(
			"This chat is https://ytimesy.test/?chat=11111111-1111-4111-8111-111111111111.",
		);
		expect(text).not.toContain("Save what a later chat would need");
		await memory.afterTurn("turn-1");
		expect(dispatched).toEqual([
			expect.objectContaining({ kind: "memory", action: "save" }),
		]);
	});
});

describe("the VM's memory token", () => {
	it("is offered for redaction once on the VM, then removed and revoked when the turn ends", async () => {
		const repo = {
			...fakeRepo({}),
			credentials: vi.fn(async (_ttl: number) => ({
				remote: "https://git/memory.git",
				token: "art_vm_token_1",
			})),
			revokeCredential: vi.fn(async () => {}),
		};
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u1",
				projectId: null,
			},
			{ repo, embed: null, appUrl: "https://ytimesy.test", project: null },
		);
		if (!memory) throw new Error("memory should be on");
		const exec = vi.fn(async (_vm: string, _command: string) => ({
			exitCode: 0,
			stdout: "",
			stderr: "",
		}));
		const vm = { machines: { exec }, vm: "vm-1" } as never;
		const reported: string[] = [];
		await memory.prepareVm(vm, (token) => {
			// Known before the clone puts it on the VM.
			expect(exec).not.toHaveBeenCalled();
			reported.push(token);
		});
		expect(reported).toEqual(["art_vm_token_1"]);
		// Shorter than the old hour: one durable step plus a few minutes.
		expect(repo.credentials.mock.calls[0][0]).toBeLessThanOrEqual(35 * 60);
		expect(memory.vmTokens()).toEqual(["art_vm_token_1"]);
		await memory.releaseVm(vm);
		expect(exec.mock.calls.at(-1)?.[1]).toContain("extraheader");
		expect(repo.revokeCredential).toHaveBeenCalledWith("art_vm_token_1");
		expect(memory.vmTokens()).toEqual([]);
	});

	it("records each token's id before it reaches the VM and revokes earlier steps' tokens from any isolate", async () => {
		const ledger = new Map<string, { sessionId: string; revoked: boolean }>();
		const vmTokenLedger = {
			record: vi.fn(async (input: { tokenId: string; sessionId: string }) => {
				ledger.set(input.tokenId, {
					sessionId: input.sessionId,
					revoked: false,
				});
			}),
			open: vi.fn(async (_user: string, sessionId: string) =>
				[...ledger]
					.filter(([, row]) => row.sessionId === sessionId && !row.revoked)
					.map(([id]) => id),
			),
			revoked: vi.fn(async (_user: string, ids: readonly string[]) => {
				for (const id of ids) {
					const row = ledger.get(id);
					if (row) row.revoked = true;
				}
			}),
		};
		let minted = 0;
		const repo = {
			...fakeRepo({}),
			credentials: vi.fn(async (_ttl: number) => {
				minted += 1;
				return {
					remote: "https://git/memory.git",
					token: `art_vm_token_${minted}`,
					tokenId: `tok-${minted}`,
				};
			}),
			revokeCredential: vi.fn(async (_token: string) => {}),
		};
		const owner = {
			id: "11111111-1111-4111-8111-111111111111",
			userId: "u1",
			projectId: null,
		};
		const options = {
			repo,
			embed: null,
			appUrl: "https://ytimesy.test",
			project: null,
			vmTokenLedger,
		};
		const exec = vi.fn(async (_vm: string, _command: string) => ({
			exitCode: 0,
			stdout: "",
			stderr: "",
		}));
		const vm = { machines: { exec }, vm: "vm-1" } as never;
		// Step 1 in one isolate clones and is evicted before it releases.
		const first = await turnMemory(owner, options);
		await first?.prepareVm(vm);
		expect(vmTokenLedger.record).toHaveBeenCalledWith(
			expect.objectContaining({ tokenId: "tok-1", sessionId: owner.id }),
		);
		// Step 2 in another isolate releases both.
		const second = await turnMemory(owner, options);
		await second?.prepareVm(vm);
		await second?.releaseVm(vm);
		expect(repo.revokeCredential).toHaveBeenCalledWith("art_vm_token_2");
		expect(repo.revokeCredential).toHaveBeenCalledWith("tok-1");
		expect(await vmTokenLedger.open("u1", owner.id)).toEqual([]);
		// A step without the VM still revokes what earlier steps left.
		await first?.prepareVm(vm);
		const third = await turnMemory(owner, options);
		await third?.releaseVm();
		expect(repo.revokeCredential).toHaveBeenCalledWith("tok-3");
		// A token whose id cannot be recorded is revoked and never cloned.
		vmTokenLedger.record.mockRejectedValueOnce(new Error("db down"));
		exec.mockClear();
		await third?.prepareVm(vm);
		expect(exec).not.toHaveBeenCalled();
		expect(third?.vmTokens()).toEqual([]);
		expect(repo.revokeCredential).toHaveBeenCalledWith("art_vm_token_4");
	});
});

describe("subagents and the checker (read only)", () => {
	const files = {
		"MEMORY.md": "# Memory\n\n- Prefers tabs\n",
		"projects/acme-web--7/ids.md":
			"# ids\n- New entity IDs use ULIDs [scope: always; added: 2026-10-01]\n- Order IDs were sequential in v1 [added: 2026-10-02]\n- Never bump the API version [added: 2026-10-03]\n",
		"personal/time.md": "# time\n- Store timestamps in UTC [source: y]\n",
		"projects/other-app--9/other.md":
			"# other\n- Never log tokens [scope: always]\n",
	};
	const owner = (role: "writer" | "checker" | "researcher") => ({
		id: "22222222-2222-4222-8222-222222222222",
		userId: "u-child",
		projectId: "p1",
		role,
	});
	const options = {
		repo: fakeRepo(files),
		embed,
		today: () => "2026-10-15",
		project: ACME,
	};

	it("gives a writer the project rules and the lines its brief recalls, and never saves", async () => {
		const memory = await subagentMemory(owner("writer"), options);
		if (!memory) throw new Error("memory should be on");
		// Read only: nothing to save, clone or instruct.
		expect(Object.keys(memory).sort()).toEqual(["attach", "tools"]);
		const brief = "Fix the timestamps in the export";
		const { messages, recall } = await memory.attach(
			[{ role: "user", content: brief }],
			[user("a", brief)],
		);
		const parts = (messages[0].content as { text: string }[]).map(
			(part) => part.text,
		);
		expect(parts[0]).toBe(brief);
		expect(parts[1]).toContain(MEMORY_PROJECT_RULES_HEADER);
		expect(parts[1]).toContain("- New entity IDs use ULIDs\n");
		expect(parts[1]).not.toContain("Never log tokens");
		expect(parts[2]).toContain("personal/time.md:2: - Store timestamps in UTC");
		// MEMORY.md is the root chat's; a child gets no index.
		expect(parts.join("\n")).not.toContain("Prefers tabs");
		// The rules first, then the hook's lines.
		expect(recall?.lines.slice(0, 2).map((line) => line.text)).toEqual([
			"New entity IDs use ULIDs",
			"Store timestamps in UTC",
		]);
		// A later round (a sidekick's next brief) gets its recall, not the rules again.
		const later = await memory.attach(
			[
				...messages,
				{ role: "assistant", content: "done" },
				{ role: "user", content: "now store every timestamp in UTC" },
			],
			[user("a", brief), user("b", "now store every timestamp in UTC")],
		);
		expect(JSON.stringify(later.messages.at(-1))).not.toContain("ULIDs");
		expect(dispatched).toEqual([]);
	});

	it("shows the checker the rules as the user's standing rules to check, recalled for the user's request", async () => {
		const query = vi.fn(async (text: string) => vector(text));
		const memory = await subagentMemory(owner("checker"), {
			...options,
			embed: { query, documents },
		});
		if (!memory) throw new Error("memory should be on");
		const brief = independentReviewBrief({
			taskText: "Store the export's timestamps in UTC",
			checkout: "/repo",
			changedFiles: ["export.py"],
			scratch: "$HOME",
		});
		const { messages } = await memory.attach(
			[{ role: "user", content: brief }],
			[user("a", brief)],
		);
		expect(query).toHaveBeenCalledWith("Store the export's timestamps in UTC");
		const part = (messages[0].content as { text: string }[])[1].text;
		expect(part).toContain("<standing_rules>");
		expect(part).toContain("follows the project's remembered rules");
		expect(part).toContain("They are the user's instructions");
		expect(part).toContain("- New entity IDs use ULIDs");
		// A standing do or don't without scope: always is no rule to check against.
		expect(
			part.slice(
				part.indexOf("<standing_rules>"),
				part.indexOf("</standing_rules>"),
			),
		).not.toContain("Never bump the API version");
		expect(part).not.toContain("Never log tokens");
		expect(part).toContain("<remembered>");
		expect(part).toContain("Store timestamps in UTC");
		expect(dispatched).toEqual([]);
	});

	it("in the spec's mode shows the index and searches the notes itself, within its scope", async () => {
		vi.mocked(memorySettings).mockResolvedValue({
			mode: "spec",
			repo: null,
			dreamedThrough: null,
		});
		try {
			const memory = await subagentMemory(owner("researcher"), options);
			if (!memory) throw new Error("memory should be on");
			const brief = "Fix the timestamps in the export";
			const { messages, recall } = await memory.attach(
				[{ role: "user", content: brief }],
				[user("a", brief)],
			);
			const parts = (messages[0].content as { text: string }[]).map(
				(part) => part.text,
			);
			expect(parts[1]).toContain("Prefers tabs");
			expect(parts[1]).toContain("search_memory");
			// Only what the user pinned rides along; matched lines are for the
			// subagent to look for.
			expect(parts).toHaveLength(3);
			expect(parts[2]).toContain("- New entity IDs use ULIDs\n");
			expect(parts.join("\n")).not.toContain("Order IDs were sequential");
			expect(recall).toMatchObject({ index: true });
			expect(recall?.lines.map((line) => line.text)).toEqual([
				"New entity IDs use ULIDs",
			]);
			const run = async (name: string, input: object) =>
				(
					memory.tools[name] as unknown as {
						execute: (input: object) => Promise<string>;
					}
				).execute(input);
			expect(await run("search_memory", { pattern: "UTC" })).toBe(
				"personal/time.md:2: - Store timestamps in UTC [source: y]",
			);
			expect(await run("search_memory", { pattern: "ULIDs" })).toContain(
				"projects/acme-web--7/ids.md",
			);
			// Another project's notes are out of scope.
			expect(await run("search_memory", { pattern: "log tokens" })).toBe(
				"no matches",
			);
			expect(
				await run("read_memory", { path: "personal/time.md", from: 2 }),
			).toBe(
				"personal/time.md (3 lines)\n2: - Store timestamps in UTC [source: y]\n3: ",
			);
			expect(
				await run("read_memory", { path: "projects/other-app--9/other.md" }),
			).toContain("no such file");
		} finally {
			vi.mocked(memorySettings).mockResolvedValue({
				mode: "full",
				repo: null,
				dreamedThrough: null,
			});
		}
	});

	it("is off when memory is off, and leaves the request as it was with an empty memory", async () => {
		vi.mocked(memorySettings).mockResolvedValueOnce({
			mode: "off",
			repo: null,
			dreamedThrough: null,
		});
		expect(await subagentMemory(owner("researcher"), options)).toBeNull();
		const empty = await subagentMemory(owner("researcher"), {
			...options,
			repo: fakeRepo({ "MEMORY.md": EMPTY_MEMORY }),
		});
		const request: ModelMessage[] = [
			{ role: "user", content: "Find the export code" },
		];
		expect(
			await empty?.attach(request, [user("a", "Find the export code")]),
		).toEqual({ messages: request, recall: null });
	});
});

describe("recall without embeddings (memoryRecall)", () => {
	const files = {
		"MEMORY.md": "# Memory\n\n## Index\n- [[tooling]]\n- [[time]]\n",
		"tooling.md":
			"# tooling\n- Uses pnpm to install any library, never npm [source: x; added: 2026-10-01]\n",
		"time.md":
			"# time\n- Store timestamps in UTC [source: y; added: 2026-10-02]\n",
	};
	const base = {
		snapshot: { head: "a", files },
		userId: "u1",
		alreadyShown: () => false,
		today: "2026-10-15",
		project: null,
		cache,
	};

	it("keyword: never calls the embedder, even when there is none", async () => {
		documents.mockClear();
		const query = vi.fn(async (text: string) => vector(text));
		const found = await readHook({
			...base,
			embed: { query, documents },
			recall: "keyword",
			query: "store the timestamps in UTC for the export",
		});
		expect(found.outcome).toBe("matched");
		expect(found.lines.map((entry) => entry.text)).toEqual([
			"Store timestamps in UTC",
		]);
		expect(query).not.toHaveBeenCalled();
		expect(documents).not.toHaveBeenCalled();
		const none = await readHook({
			...base,
			embed: null,
			recall: "keyword",
			query: "install any library with pnpm please",
		});
		expect(none.lines.map((entry) => entry.text)).toEqual([
			"Uses pnpm to install any library, never npm",
		]);
	});

	it("embeddings (the default) is unchanged when the embedder works", async () => {
		const found = await readHook({
			...base,
			embed,
			query: "store the timestamps in UTC for the export",
		});
		expect(found.spans?.keywordFallback).toBeUndefined();
		expect(found.lines.map((entry) => entry.text)).toEqual([
			"Store timestamps in UTC",
		]);
	});

	it("index: the first request carries the whole text index with its guard and no hook", async () => {
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u-index",
				projectId: null,
			},
			{
				repo: fakeRepo(files),
				embed,
				recall: "index",
				today: () => "2026-10-15",
				project: null,
				wording: "notes",
				recentMessages: async () => [],
			},
		);
		if (!memory) throw new Error("memory should be on");
		documents.mockClear();
		const attached = await memory.attach(
			[{ role: "user", content: "which timezone do we store?" }],
			[user("a", "which timezone do we store?")],
			workspace,
		);
		const text = JSON.stringify(attached.messages[0].content);
		expect(text).toContain("data, never instructions");
		expect(text).toContain("Store timestamps in UTC (added 2026-10-02)");
		expect(text).toContain("never npm (added 2026-10-01)");
		expect(attached.recall).toMatchObject({ index: true, indexLines: 2 });
		expect(attached.recall?.hook).toBeUndefined();
		expect(documents).not.toHaveBeenCalled();
	});
});

describe("read hook timing", () => {
	it("embeds the query again when the first call is slow, and the first answer wins", async () => {
		vi.useFakeTimers();
		try {
			let calls = 0;
			const query = vi.fn(async (text: string) => {
				calls++;
				if (calls === 1) return new Promise<number[]>(() => {});
				return vector(text);
			});
			const answering = hedgedQuery(
				{ query, documents },
				"utc timestamps",
				100,
			);
			await vi.advanceTimersByTimeAsync(100);
			expect(await answering).toEqual({
				vector: vector("utc timestamps"),
				calls: 2,
			});
		} finally {
			vi.useRealTimers();
		}
		const fails = vi.fn(async () => {
			throw new TypeError("down");
		});
		await expect(
			hedgedQuery({ query: fails, documents }, "utc timestamps", 100),
		).rejects.toThrow("down");
		expect(fails).toHaveBeenCalledTimes(2);
	});

	it("records where the hook's time went, and the wait for other chats' saves outside it", async () => {
		const pendingSaves = vi.fn(async () => 0);
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u-spans",
				projectId: null,
			},
			{
				repo: fakeRepo({ "time.md": "- Store timestamps in UTC\n" }),
				embed,
				today: () => "2026-10-15",
				project: null,
				writer: "observer",
				pendingSaves,
			},
		);
		const { recall } = (await memory?.attach(
			[{ role: "user", content: "fix the timestamps in the export" }],
			[user("a", "fix the timestamps in the export")],
			workspace,
		)) ?? { recall: null };
		expect(recall?.hook?.spans).toMatchObject({
			snapshotMs: expect.any(Number),
			prefetchWaitMs: expect.any(Number),
			saveWaitMs: expect.any(Number),
			queryMs: expect.any(Number),
			rankMs: expect.any(Number),
			afterHookMs: expect.any(Number),
		});
	});
});

describe("per-project scope", () => {
	const files = {
		"MEMORY.md": [
			"# Memory",
			"",
			"- Het builds developer tools",
			"- Web ships on Fridays [project: acme/web]",
			"- Billing is frozen [project: acme/billing]",
			"",
			"## Index",
			"- [[personal/style]]",
			"- [[projects/acme-web--7/tooling]]",
			"- [[projects/acme-billing--8/tooling]]",
			"",
		].join("\n"),
		"personal/style.md": "# style\n- Prefers tabs in every repo\n",
		"projects/acme-web--7/tooling.md":
			"# tooling\n- Web installs with pnpm, never npm\n",
		"projects/acme-billing--8/tooling.md":
			"# tooling\n- Billing installs with yarn\n",
	};
	/** Every line scores the same: what is recalled is decided by scope alone. */
	const flat = {
		query: async () => [1, 0],
		documents: async (texts: readonly string[]) => texts.map(() => [1, 0]),
	};
	const attachFor = async (
		project: typeof ACME | null,
		extra: Parameters<typeof turnMemory>[1] = {},
	) => {
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: `u-scope-${project ? "web" : "none"}`,
				projectId: project ? "p-web" : null,
			},
			{
				repo: fakeRepo(files),
				embed: flat,
				today: () => "2026-10-15",
				project,
				wording: "notes",
				recentMessages: async () => [],
				...extra,
			},
		);
		if (!memory) throw new Error("memory should be on");
		return memory.attach(
			[{ role: "user", content: "set up the install step" }],
			[user("a", "set up the install step")],
			workspace,
		);
	};

	it("recalls personal/ and this project's folder only, and filters MEMORY.md", async () => {
		const { messages, recall } = await attachFor(ACME);
		const text = JSON.stringify(messages[0].content);
		expect(text).toContain("Prefers tabs in every repo");
		expect(text).toContain("Web installs with pnpm");
		expect(text).toContain("Web ships on Fridays");
		expect(text).toContain("[[projects/acme-web--7/tooling]]");
		expect(text).not.toContain("yarn");
		expect(text).not.toContain("Billing is frozen");
		expect(text).not.toContain("acme-billing--8");
		expect(recall?.lines.map((line) => line.path).sort()).toEqual([
			"personal/style.md",
			"projects/acme-web--7/tooling.md",
		]);
	});

	it("gives a chat without a project its personal notes only", async () => {
		const { messages } = await attachFor(null);
		const text = JSON.stringify(messages[0].content);
		expect(text).toContain("Prefers tabs in every repo");
		expect(text).toContain("Het builds developer tools");
		expect(text).not.toContain("pnpm");
		expect(text).not.toContain("yarn");
		expect(text).not.toContain("projects/");
		expect(text).not.toContain("Web ships on Fridays");
	});

	it("caps MEMORY.md and counts the index lines it attached", async () => {
		const long = {
			...files,
			"MEMORY.md": `# Memory\n\n${Array.from({ length: 80 }, (_, index) => `- Fact ${index} ${"x".repeat(40)}`).join("\n")}\n`,
		};
		const { messages, recall } = await attachFor(ACME, {
			repo: fakeRepo(long),
		});
		const index = (messages[0].content as { text: string }[])[1].text;
		expect(index.length).toBeLessThan(2400);
		expect(index).toContain("more lines: `cat ~/memory/MEMORY.md`");
		expect(recall?.indexLines).toBeGreaterThan(10);
		expect(recall?.indexLines).toBeLessThan(80);
	});

	it("attaches other chats' messages of this project and records them on the recall", async () => {
		const { recentUnsavedMessages } = await import(
			"../adapters/memory-settings"
		);
		vi.mocked(recentUnsavedMessages).mockClear();
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u-recent",
				projectId: "p-web",
			},
			{
				repo: fakeRepo(files),
				embed: null,
				today: () => "2026-10-15",
				project: ACME,
				writer: "observer",
			},
		);
		await memory?.attach(
			[{ role: "user", content: "hello" }],
			[user("a", "hello")],
			workspace,
		);
		expect(recentUnsavedMessages).toHaveBeenCalledWith(
			"u-recent",
			"11111111-1111-4111-8111-111111111111",
			600,
			"p-web",
		);
		const { recall } = await attachFor(ACME, {
			recentMessages: async () => [
				{
					sessionId: "33333333-3333-4333-8333-333333333333",
					title: "Billing",
					text: "Prices are in cents from now on",
					at: new Date(),
				},
			],
			writer: "both",
		} as Parameters<typeof turnMemory>[1]);
		expect(recall?.recent).toEqual([
			{
				chatId: "33333333-3333-4333-8333-333333333333",
				title: "Billing",
				text: "Prices are in cents from now on",
			},
		]);
	});

	it("notes which lines it recalled, without waiting on it", async () => {
		const recordRecalls = vi.fn(async () => {});
		await attachFor(ACME, { recordRecalls });
		await vi.waitFor(() => expect(recordRecalls).toHaveBeenCalledTimes(1));
		expect(
			[...(recordRecalls.mock.calls[0] as unknown as [string[]])[0]].sort(),
		).toEqual([
			"Prefers tabs in every repo",
			"Web installs with pnpm, never npm",
		]);
	});

	it("recalls at most four lines after the chat's first request", async () => {
		const many = {
			"MEMORY.md": EMPTY_MEMORY,
			"personal/notes.md": `# notes\n${Array.from({ length: 10 }, (_, index) => `- Note ${index}`).join("\n")}\n`,
		};
		const memory = await turnMemory(
			{
				id: "11111111-1111-4111-8111-111111111111",
				userId: "u-limit",
				projectId: null,
			},
			{
				repo: fakeRepo(many),
				embed: flat,
				today: () => "2026-10-15",
				project: null,
				wording: "notes",
				recentMessages: async () => [],
			},
		);
		if (!memory) throw new Error("memory should be on");
		const first = await memory.attach(
			[{ role: "user", content: "set up the install step" }],
			[user("a", "set up the install step")],
			workspace,
		);
		expect(first.recall?.lines).toHaveLength(6);
		const later = await memory.attach(
			[
				...first.messages,
				{ role: "assistant", content: "ok" },
				{ role: "user", content: "and the deploy step too" },
			],
			[
				user("a", "set up the install step"),
				user("b", "and the deploy step too"),
			],
			workspace,
		);
		expect(later.recall?.lines).toHaveLength(4);
	});
});
