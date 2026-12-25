import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WakeLines } from "./wake-lines";

const lines = (count: number) =>
	Array.from({ length: count }, (_, n) => ({
		id: `w${n}`,
		reason: `job ${n}`,
		problem: null,
	}));
const markup = (props: Partial<Parameters<typeof WakeLines>[0]> = {}) =>
	renderToStaticMarkup(
		<WakeLines waits={lines(1)} onCancel={() => undefined} {...props} />,
	);

it("says in one line what the chat waits for, with Cancel", () => {
	const html = markup();
	expect(html).toContain("Waiting for job 0");
	expect(html).toContain('aria-label="Cancel waiting for job 0"');
});

it("draws nothing when nothing waits", () => {
	expect(markup({ waits: [] })).toBe("");
});

it("says why one stopped instead of claiming it waits", () => {
	const html = markup({
		waits: [{ id: "w", reason: "the checks", problem: "No access to GitHub." }],
	});
	expect(html).toContain("the checks: No access to GitHub.");
	expect(html).not.toContain("Waiting");
});

it("folds a long list behind the first two", () => {
	const html = markup({ waits: lines(5) });
	expect(html.match(/>Waiting for/g)).toHaveLength(2);
	expect(html).toContain("3 more");
});
