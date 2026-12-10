import { describe, expect, it } from "vitest";
import type { MemoryProject } from "../memory-layout";
import type { MemoryFiles } from "../memory-repo";
import { filesInScope, recallableLines, scopedLines } from "./scope";

/** Characterization of the scope rules the hosted read hook has always used. */
const WEB: MemoryProject = {
	fullName: "acme/web",
	name: "Web",
	repositoryIds: [7],
};
const files: MemoryFiles = {
	"MEMORY.md": "# Memory\n\n## Index\n- [[personal/style]]\n",
	"personal/style.md":
		"# style\n- Prefers tabs [added: 2026-10-01]\n- Short replies [added: 2026-10-03]\n",
	"projects/acme-web--7/tooling.md":
		"# tooling\n- Web installs with pnpm [added: 2026-10-02]\n",
	"projects/acme-billing--8/tooling.md": "# tooling\n- Billing uses yarn\n",
	"legacy.md": "- Old untagged line\n- Billing only [project: acme/billing]\n",
};

describe("scope of a chat's memory", () => {
	it("scopedLines: personal, this project's folder and untagged legacy lines; never the index or another project", () => {
		const texts = scopedLines({ head: "h", files }, WEB).map(
			(entry) => entry.text,
		);
		expect(texts.sort()).toEqual(
			[
				"Old untagged line",
				"Prefers tabs",
				"Short replies",
				"Web installs with pnpm",
			].sort(),
		);
	});

	it("a chat without a project sees personal and untagged legacy lines only", () => {
		const texts = scopedLines({ head: "h", files }, null).map(
			(entry) => entry.text,
		);
		expect(texts).not.toContain("Web installs with pnpm");
		expect(texts).not.toContain("Billing uses yarn");
		expect(texts).toContain("Prefers tabs");
	});

	it("recallableLines are newest first by added date", () => {
		const texts = recallableLines({ head: "h", files }, WEB).map(
			(entry) => entry.text,
		);
		expect(texts.slice(0, 3)).toEqual([
			"Short replies",
			"Web installs with pnpm",
			"Prefers tabs",
		]);
	});

	it("filesInScope keeps personal and this project's topic files, not the index, other projects or legacy files", () => {
		expect(Object.keys(filesInScope(files, WEB)).sort()).toEqual([
			"personal/style.md",
			"projects/acme-web--7/tooling.md",
		]);
		expect(Object.keys(filesInScope(files, null))).toEqual([
			"personal/style.md",
		]);
	});
});
