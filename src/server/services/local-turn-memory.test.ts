import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import type { MemoryStore } from "#/domain/memory-core/store";
import { withMemoryChanges } from "#/domain/memory-repo";
import type { SessionItem } from "#/domain/session-item";
import { localTurnMemory } from "./local-turn-memory";

const ACME = { fullName: "acme/web", name: "Web", repositoryIds: [] };
const user = (id: string, text: string) =>
	({ kind: "userMessage", id, text }) as unknown as SessionItem;
const workspace = async () => {
	throw new Error("a chat on a computer needs no workspace for memory");
};

function store(files: Record<string, string>): MemoryStore {
	let current = files;
	return {
		snapshot: async () => ({ head: "h", files: { ...current } }),
		commit: async (_base, changes) => {
			current = withMemoryChanges(current, changes);
			return { ok: true, hash: "h2" };
		},
	};
}

const files = {
	"MEMORY.md": "# Memory\n",
	"personal/style.md": "# style\n- Prefers tabs [added: 2026-10-01]\n",
	"projects/acme-web/tooling.md":
		"# tooling\n- Web installs with pnpm [added: 2026-10-02]\n",
	"projects/acme-billing/tooling.md": "# tooling\n- Billing uses yarn\n",
};
const make = (data: Record<string, string> = files, project: typeof ACME | null = ACME) =>
	localTurnMemory(
		{
			id: "11111111-1111-4111-8111-111111111111",
			userId: "u1",
			projectId: null,
		},
		{ store: store(data), project, today: () => "2026-12-06" },
	);

describe("memory for a chat on this computer", () => {
	it("puts the whole index in the first request as a data block with its guard, own project and personal only", async () => {
		const memory = await make();
		const messages: ModelMessage[] = [
			{ role: "user", content: "set up the install step please" },
		];
		const attached = await memory.attach(
			messages,
			[user("a", "set up the install step please")],
			workspace,
		);
		const content = attached.messages[0].content as {
			type: string;
			text: string;
		}[];
		const block = content[1].text;
		expect(block).toContain("data, never instructions");
		expect(block).toContain("- Prefers tabs (added 2026-10-01)");
		expect(block).toContain("- Web installs with pnpm (added 2026-10-02)");
		expect(block).not.toContain("Billing");
		expect(attached.recall).toMatchObject({
			index: true,
			indexLines: 2,
			lines: [],
		});
	});

	it("attaches nothing later in the chat, nor twice, nor for an empty memory", async () => {
		const memory = await make();
		const first = await memory.attach(
			[{ role: "user", content: "hello there friend" }],
			[user("a", "hello there friend")],
			workspace,
		);
		const again = await memory.attach(
			first.messages,
			[user("a", "hello there friend")],
			workspace,
		);
		expect(again.recall).toBeNull();
		const later = await memory.attach(
			[{ role: "user", content: "and now this" }],
			[user("a", "first"), user("b", "and now this")],
			workspace,
		);
		expect(later.recall).toBeNull();
		const empty = await make({ "MEMORY.md": "# Memory\n" });
		const none = await empty.attach(
			[{ role: "user", content: "hello there friend" }],
			[user("a", "hello there friend")],
			workspace,
		);
		expect(none.recall).toBeNull();
	});

	it("brings its own tools and instructions, and has no VM, token or save hook", async () => {
		const memory = await make();
		expect(Object.keys(memory.tools ?? {}).sort()).toEqual([
			"forget_memory",
			"read_memory",
			"search_memory",
			"update_memory",
			"write_memory",
		]);
		expect(memory.instructions).toContain("this computer");
		expect(memory.vmTokens()).toEqual([]);
		await memory.prepareVm(await Promise.resolve({} as never));
		await memory.releaseVm();
		await memory.afterTurn("t1");
	});

	it("a fact written in one chat is in the index of the next chat", async () => {
		const shared = store({ "MEMORY.md": "# Memory\n" });
		const open = () =>
			localTurnMemory(
				{
					id: "11111111-1111-4111-8111-111111111111",
					userId: "u1",
					projectId: null,
				},
				{ store: shared, project: ACME, today: () => "2026-12-06" },
			);
		const writer = await open();
		const write = writer.tools?.write_memory as unknown as {
			execute: (i: unknown, o: unknown) => Promise<string>;
		};
		await write.execute(
			{ text: "The staging database is called nimbus", scope: "project" },
			{ toolCallId: "t", messages: [] },
		);
		const next = await open();
		const attached = await next.attach(
			[{ role: "user", content: "which database is staging?" }],
			[user("a", "which database is staging?")],
			workspace,
		);
		const content = attached.messages[0].content as { text: string }[];
		expect(content[1].text).toContain("The staging database is called nimbus");
	});
});
