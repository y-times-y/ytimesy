import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The README translations must keep the structure of README.md. A change to
// the English file that is not carried over (a new section, code block, link
// or image) fails here, so a translation cannot fall behind unnoticed.

const LANGUAGES = [
	{ file: "README.md", name: "English" },
	{ file: "README.ja.md", name: "日本語" },
	{ file: "README.zh-CN.md", name: "简体中文" },
	{ file: "README.ko.md", name: "한국어" },
	{ file: "README.pt-BR.md", name: "Português (Brasil)" },
] as const;

const languageFiles = new Set<string>(LANGUAGES.map(({ file }) => file));

function fileUrl(file: string): URL {
	return new URL(`../${file}`, import.meta.url);
}

function read(file: string): string {
	return readFileSync(fileUrl(file), "utf8");
}

/** The language row as it must appear in `current`: every other language linked, this one bold. */
function languageRow(current: string): string {
	return LANGUAGES.map(({ file, name }) =>
		file === current ? `**${name}**` : `[${name}](${file})`,
	).join(" · ");
}

function sectionHeadings(markdown: string): number {
	return markdown.match(/^## /gm)?.length ?? 0;
}

function codeFences(markdown: string): number {
	return markdown.match(/^```/gm)?.length ?? 0;
}

/** Every link and image target, markdown or HTML, apart from the language row's own links. */
function targets(markdown: string): string[] {
	const found = new Set<string>();
	for (const match of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
		found.add(match[1]);
	}
	for (const match of markdown.matchAll(/\b(?:src|srcset|href)="([^"]+)"/g)) {
		found.add(match[1]);
	}
	return [...found].filter((target) => !languageFiles.has(target)).sort();
}

const english = read("README.md");

it("puts the language row at the top of the English README", () => {
	expect(english).toContain(languageRow("README.md"));
});

describe.each(LANGUAGES.filter(({ file }) => file !== "README.md"))(
	"$file",
	({ file }) => {
		it("exists", () => {
			expect(existsSync(fileUrl(file))).toBe(true);
		});

		it("has the language row, with its own language not linked", () => {
			expect(read(file)).toContain(languageRow(file));
		});

		it("has the same number of sections as README.md", () => {
			expect(sectionHeadings(read(file))).toBe(sectionHeadings(english));
		});

		it("has the same number of code fences as README.md", () => {
			expect(codeFences(english) % 2).toBe(0);
			expect(codeFences(read(file))).toBe(codeFences(english));
		});

		it("links to the same URLs and images as README.md", () => {
			expect(targets(read(file))).toEqual(targets(english));
		});
	},
);
