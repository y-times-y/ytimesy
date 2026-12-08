import { describe, expect, it } from "vitest";
import type { MemoryProject } from "../memory-layout";
import type { MemoryFiles } from "../memory-repo";
import { renderIndexView } from "./index-view";

const WEB: MemoryProject = {
	fullName: "acme/web",
	name: "Web",
	repositoryIds: [7],
};
const files: MemoryFiles = {
	"MEMORY.md": "# Memory\n\n## Index\n- [[personal/style]]\n",
	"personal/style.md":
		"# style\n- Prefers tabs [source: https://x/chat/1; added: 2026-10-01]\n- Old fact [added: 2026-09-01; expires: 2026-10-01]\n- Replaced [added: 2026-09-01; superseded-by: x]\n",
	"projects/acme-web--7/tooling.md":
		"# tooling\n- Web installs with pnpm [added: 2026-10-02; scope: always]\n",
	"projects/acme-billing--8/tooling.md": "# tooling\n- Billing uses yarn\n",
};

describe("the memory index shown in the prompt", () => {
	it("shows every live line of this chat's scope as text plus its added date, grouped by topic", () => {
		const view = renderIndexView({
			files,
			project: WEB,
			today: "2026-12-06",
			query: "install deps",
		});
		expect(view.mode).toBe("all");
		expect(view.shown).toBe(2);
		expect(view.total).toBe(2);
		expect(view.text).toContain("## personal/style");
		expect(view.text).toContain("- Prefers tabs (added 2026-10-01)");
		expect(view.text).toContain("## projects/acme-web--7/tooling");
		expect(view.text).toContain(
			"- Web installs with pnpm (always; added 2026-10-02)",
		);
		// No source URL, no retired line, nothing of another project.
		expect(view.text).not.toContain("https://");
		expect(view.text).not.toContain("Old fact");
		expect(view.text).not.toContain("Replaced");
		expect(view.text).not.toContain("Billing");
	});

	it("is empty for an empty memory", () => {
		expect(
			renderIndexView({
				files: { "MEMORY.md": "# Memory\n\n## Index\n" },
				project: null,
				today: "2026-12-06",
				query: null,
			}),
		).toMatchObject({ mode: "empty", shown: 0, text: "" });
	});

	describe("over budget", () => {
		const many: MemoryFiles = {
			"personal/notes.md": `# notes\n${Array.from(
				{ length: 30 },
				(_, i) =>
					`- Note ${i} about topic${i} [added: 2026-10-${String((i % 28) + 1).padStart(2, "0")}]`,
			).join(
				"\n",
			)}\n- Release builds use the zebra signing profile [added: 2026-11-01]\n`,
			"personal/rule.md":
				"# rule\n- Never ship on Fridays [added: 2026-11-02; scope: always]\n",
		};

		it("falls back to the keyword top lines for the request, and keeps always-on rules", () => {
			const view = renderIndexView({
				files: many,
				project: null,
				today: "2026-12-06",
				query: "which signing profile for the release build",
				budget: { maxLines: 10, maxChars: 50_000, fallbackLines: 5 },
			});
			expect(view.mode).toBe("ranked");
			expect(view.total).toBe(32);
			expect(view.shown).toBeLessThanOrEqual(6);
			expect(view.text).toContain("zebra signing profile");
			expect(view.text).toContain("Never ship on Fridays");
			expect(view.text).toMatch(/search_memory/);
			expect(view.text).toContain("32");
		});

		it("falls back to the newest lines when the request has no usable words", () => {
			const view = renderIndexView({
				files: many,
				project: null,
				today: "2026-12-06",
				query: null,
				budget: { maxLines: 10, maxChars: 50_000, fallbackLines: 3 },
			});
			expect(view.mode).toBe("ranked");
			expect(view.text).toContain("zebra signing profile");
		});

		it("also falls back when the characters, not the lines, are over budget", () => {
			const view = renderIndexView({
				files: many,
				project: null,
				today: "2026-12-06",
				query: "topic3",
				budget: { maxLines: 300, maxChars: 400, fallbackLines: 3 },
			});
			expect(view.mode).toBe("ranked");
			expect(view.text.length).toBeLessThan(1200);
		});
	});

	describe("measurement arms (docs/research/memory-index-vs-grep-2026-12-08.md)", () => {
		const input = {
			files,
			project: WEB,
			today: "2026-12-06",
			query: "install deps",
		};

		it("short: only the always-on rules and a list of the topic files, never the other notes", () => {
			const view = renderIndexView({ ...input, arm: { kind: "short" } });
			expect(view.mode).toBe("ranked");
			expect(view.text).toContain("Web installs with pnpm");
			expect(view.text).toContain("[[personal/style]] (1 notes)");
			expect(view.text).toContain("[[projects/acme-web--7/tooling]] (1 notes)");
			expect(view.text).not.toContain("Prefers tabs");
			expect(view.total).toBe(2);
		});

		it("short: shows at most 40 rule lines", () => {
			const many: MemoryFiles = {
				"personal/r.md": `# r\n${Array.from(
					{ length: 60 },
					(_, i) => `- rule ${i} [added: 2026-10-01; scope: always]`,
				).join("\n")}\n`,
			};
			const view = renderIndexView({
				...input,
				files: many,
				project: null,
				arm: { kind: "short" },
			});
			expect(view.shown).toBe(40);
		});

		it("fallback: always the keyword fallback, even for a small memory", () => {
			const view = renderIndexView({ ...input, arm: { kind: "fallback" } });
			expect(view.mode).toBe("ranked");
		});

		it("fixed: exactly the lines chosen elsewhere", () => {
			const view = renderIndexView({
				...input,
				arm: { kind: "fixed", lines: () => ["First line", "Second line"] },
			});
			expect(view.mode).toBe("ranked");
			expect(view.text).toBe("- First line\n- Second line");
			expect(view.shown).toBe(2);
		});
	});
});
