import { describe, expect, it } from "vitest";
import { memoryChoices, memorySections } from "@/lib/memory";

const projects = [
	{ id: "p1", fullName: "acme/web", branch: "main", repositoryId: 7 },
	{ id: "p2", fullName: "acme/api", branch: "main", repositoryId: 8 },
];
const files = {
	"MEMORY.md": "# Memory\n\n- [[deploy]] how we ship\n",
	"personal/notes.md": "# Notes\n\n- Use pnpm, not npm [scope: always; source: manual; added: 2026-12-01]\n- Prefers short replies [source: manual; added: 2026-12-02]\n",
	"projects/acme-web--7/deploy.md": "# Deploy\n\n- Ship from main [source: manual; added: 2026-12-03]\n- Ship from release [source: manual; added: 2026-11-01; expires: 2026-11-02]\n",
};

describe("what the agent remembers", () => {
	it("is grouped as Personal and then each project by its own name", () => {
		const sections = memorySections(files, projects, "", "2027-01-01");
		expect(sections.map(({ title, rows }) => [title, rows.map((row) => row.text)])).toEqual([
			["Personal", ["Use pnpm, not npm", "Prefers short replies"]],
			["web", ["Ship from main"]],
		]);
		expect(sections[0]?.rows[0]?.rule).toBe(true);
	});

	it("is searched by words, and empty groups are left out", () => {
		const sections = memorySections(files, projects, "ship", "2027-01-01");
		expect(sections.map(({ title }) => title)).toEqual(["web"]);
	});

	it("can apply to Personal or any project, in the folder it already has", () => {
		expect(memoryChoices(files, projects)).toEqual([
			{ value: null, label: "Personal" },
			{ value: "acme-api--8", label: "api" },
			{ value: "acme-web--7", label: "web" },
		]);
		// A renamed repository keeps its folder: the id decides.
		const renamed = [{ id: "p1", fullName: "acme/shop", branch: "main", repositoryId: 7 }];
		expect(memoryChoices(files, renamed)).toContainEqual({ value: "acme-web--7", label: "shop" });
	});
});
