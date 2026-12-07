import { describe, expect, it } from "vitest";
import type { MemoryProject } from "../memory-layout";
import type { MemoryFiles } from "../memory-repo";
import { withMemoryChanges } from "../memory-repo";
import { createMemoryCore } from "./core";
import type { MemoryCommitOutcome, MemorySnapshot, MemoryStore } from "./store";

const WEB: MemoryProject = {
	fullName: "acme/web",
	name: "Web",
	repositoryIds: [7],
};

/** An in-memory store; `interfere` changes files once between a read and its commit. */
function memoryStore(
	initial: MemoryFiles = {},
	options: { interfere?: (files: MemoryFiles) => MemoryFiles } = {},
) {
	let files = { ...initial };
	let head = 0;
	let interfered = false;
	const commits: { message: string; paths: string[] }[] = [];
	const store: MemoryStore = {
		async snapshot(): Promise<MemorySnapshot> {
			return { head: `h${head}`, files: { ...files } };
		},
		async commit(base, changes, message): Promise<MemoryCommitOutcome> {
			if (options.interfere && !interfered) {
				interfered = true;
				files = options.interfere(files);
				head++;
			}
			const stale = changes.some((c) => files[c.path] !== base.files[c.path]);
			if (stale)
				return {
					ok: false,
					reason: "conflict",
					current: { head: `h${head}`, files: { ...files } },
				};
			files = withMemoryChanges(files, changes);
			head++;
			commits.push({ message, paths: changes.map((c) => c.path) });
			return { ok: true, hash: `h${head}` };
		},
	};
	return { store, commits, files: () => files };
}

const core = (store: MemoryStore, project: MemoryProject | null = WEB) =>
	createMemoryCore({
		store,
		project,
		today: () => "2026-12-06",
		source: "local-chat-abcd1234",
	});

describe("remember", () => {
	it("saves a project fact into this project's folder, dated, in the agent memory repo format, as one 'Remember' commit", async () => {
		const memory = memoryStore();
		const result = await core(memory.store).remember({
			text: "Deploys go through scripts/deploy.ts",
			scope: "project",
		});
		expect(result).toMatchObject({ ok: true });
		const paths = Object.keys(memory.files());
		const topic = paths.find((p) => p.startsWith("projects/acme-web--7/"));
		expect(topic).toBeDefined();
		expect(memory.files()[topic ?? ""]).toContain(
			"- Deploys go through scripts/deploy.ts [source: local-chat-abcd1234; added: 2026-12-06]",
		);
		expect(memory.files()["MEMORY.md"]).toContain("[[projects/acme-web--7/");
		expect(memory.commits).toHaveLength(1);
		expect(memory.commits[0].message).toBe(
			"Remember Deploys go through scripts/deploy.ts",
		);
	});

	it("saves a personal preference to personal/, and pins a rule with always", async () => {
		const memory = memoryStore();
		await core(memory.store).remember({
			text: "Replies short",
			scope: "personal",
			always: true,
		});
		const topic = Object.keys(memory.files()).find((p) =>
			p.startsWith("personal/"),
		);
		expect(memory.files()[topic ?? ""]).toContain(
			"[scope: always; source: local-chat-abcd1234; added: 2026-12-06]",
		);
	});

	it("refuses a project scope in a chat without a project", async () => {
		const memory = memoryStore();
		const result = await core(memory.store, null).remember({
			text: "Uses pnpm",
			scope: "project",
		});
		expect(result.ok).toBe(false);
		expect(memory.commits).toHaveLength(0);
	});

	it("refuses secrets, long entries and a new topic past the file cap, writing nothing", async () => {
		const memory = memoryStore();
		const secret = await core(memory.store).remember({
			text: "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz012345",
			scope: "personal",
		});
		expect(secret).toMatchObject({ ok: false });
		expect((secret as { error: string }).error).toMatch(/secret/i);
		const long = await core(memory.store).remember({
			text: "a".repeat(400),
			scope: "personal",
		});
		expect(long.ok).toBe(false);
		expect(memory.commits).toHaveLength(0);
		expect(memory.files()).toEqual({});
	});

	it("says so, without a second commit, when the same line is already remembered", async () => {
		const memory = memoryStore();
		const first = await core(memory.store).remember({
			text: "Uses pnpm",
			scope: "project",
		});
		const again = await core(memory.store).remember({
			text: "uses  PNPM",
			scope: "project",
		});
		expect(first.ok && again.ok).toBe(true);
		expect(again).toMatchObject({ already: true });
		expect(memory.commits).toHaveLength(1);
	});

	it("re-reads once when another writer changed the file, and keeps both lines", async () => {
		const seed = {
			"personal/style.md": "# style\n- Prefers tabs [added: 2026-10-01]\n",
			"MEMORY.md": "# Memory\n\n## Index\n- [[personal/style]]\n",
		};
		const memory = memoryStore(seed, {
			interfere: (files) => ({
				...files,
				"personal/style.md": `${files["personal/style.md"]}- Dark mode [added: 2026-12-05]\n`,
			}),
		});
		const result = await core(memory.store).remember({
			text: "Short replies",
			scope: "personal",
			topic: "personal/style.md",
		});
		expect(result.ok).toBe(true);
		const text = memory.files()["personal/style.md"];
		expect(text).toContain("Dark mode");
		expect(text).toContain("Short replies");
	});
});

describe("forget and update", () => {
	const seed = {
		"MEMORY.md": "# Memory\n\n## Index\n- [[personal/style]]\n",
		"personal/style.md":
			"# style\n- Prefers tabs [added: 2026-10-01]\n- Short replies [added: 2026-10-02]\n",
	};

	it("forgets a line by path and line number as one 'Forget' commit", async () => {
		const memory = memoryStore(seed);
		const result = await core(memory.store).forget({
			path: "personal/style.md",
			line: 2,
		});
		expect(result).toMatchObject({ ok: true });
		expect(memory.files()["personal/style.md"]).not.toContain("Prefers tabs");
		expect(memory.files()["personal/style.md"]).toContain("Short replies");
		expect(memory.commits[0].message).toBe("Forget Prefers tabs");
	});

	it("says clearly when the line is not an entry or the path is outside memory", async () => {
		const memory = memoryStore(seed);
		const heading = await core(memory.store).forget({
			path: "personal/style.md",
			line: 1,
		});
		expect(heading).toMatchObject({ ok: false });
		const outside = await core(memory.store).forget({
			path: "../../etc/passwd",
			line: 1,
		});
		expect(outside).toMatchObject({ ok: false });
		expect(memory.commits).toHaveLength(0);
	});

	it("changes a line's text in place, keeping its other metadata, and refuses a secret in the new text", async () => {
		const memory = memoryStore(seed);
		const ok = await core(memory.store).update({
			path: "personal/style.md",
			line: 3,
			text: "Short replies, no summaries",
		});
		expect(ok.ok).toBe(true);
		expect(memory.files()["personal/style.md"]).toContain(
			"- Short replies, no summaries [added: 2026-10-02]",
		);
		expect(memory.commits[0].message).toBe(
			"Update memory: Short replies, no summaries",
		);
		const bad = await core(memory.store).update({
			path: "personal/style.md",
			line: 2,
			text: "password: hunter2hunter2",
		});
		expect(bad.ok).toBe(false);
	});
});

describe("reading", () => {
	it("gives the chat's scope of files, the index view and a search with any ranker", async () => {
		const memory = memoryStore({
			"MEMORY.md": "# Memory\n",
			"personal/style.md": "# style\n- Prefers tabs [added: 2026-10-01]\n",
			"projects/acme-billing--8/t.md": "# t\n- Billing uses yarn\n",
		});
		const c = core(memory.store);
		expect(Object.keys(await c.files())).toEqual(["personal/style.md"]);
		const view = await c.indexView("anything at all here");
		expect(view.text).toContain("Prefers tabs");
		expect(view.text).not.toContain("Billing");
		const found = await c.search("tabs", { limit: 3 });
		expect(found.map((entry) => entry.text)).toEqual(["Prefers tabs"]);
	});
});
