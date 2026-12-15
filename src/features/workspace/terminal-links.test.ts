import { expect, it } from "vitest";
import { terminalLinksAt, terminalLinksIn } from "./terminal-links";

it("finds an address with its cells, without the sentence's punctuation", () => {
	const [link] = terminalLinksIn("see https://example.com/a?x=1, ok", 80, 3);
	expect(link).toEqual({
		url: "https://example.com/a?x=1",
		start: { x: 5, y: 3 },
		end: { x: 29, y: 3 },
	});
});

it("finds an address that wraps across rows", () => {
	const url =
		"https://www.npmjs.com/auth/cli/9a480f33-6f69-47d5-984a-b7528b4041ad";
	const [link] = terminalLinksIn(`Go to ${url}`, 40, 1);
	expect(link?.url).toBe(url);
	expect(link?.start).toEqual({ x: 7, y: 1 });
	expect(link?.end.y).toBe(2);
});

it("ignores other schemes and bare schemes", () => {
	expect(
		terminalLinksIn("file:///etc/passwd and https:// alone", 80, 1),
	).toEqual([]);
});

it("joins wrapped rows from the buffer and answers for any row of the link", () => {
	const url =
		"https://www.npmjs.com/auth/cli/9a480f33-6f69-47d5-984a-b7528b4041ad";
	const cols = 30;
	const rows = [
		{ isWrapped: false, text: url.slice(0, 30) },
		{ isWrapped: true, text: url.slice(30, 60) },
		{ isWrapped: true, text: url.slice(60) },
	];
	const buffer = {
		getLine: (index: number) => {
			const row = rows[index];
			return row
				? {
						isWrapped: row.isWrapped,
						translateToString: () => row.text,
					}
				: undefined;
		},
	};
	for (const row of [1, 2, 3])
		expect(terminalLinksAt(buffer, row, cols).map((l) => l.url)).toEqual([url]);
});
