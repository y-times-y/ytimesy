import { describe, expect, it } from "vitest";
import type { IssueSummary } from "#/domain/github-issues";
import { issueRows, threadForIssue } from "@/lib/issues";

const issue = (number: number, more: Partial<IssueSummary> = {}): IssueSummary => ({
	number,
	title: `Issue ${number}`,
	url: `https://github.com/acme/web/issues/${number}`,
	state: "open",
	stateReason: null,
	author: { login: "sam", avatarUrl: null, bot: false },
	labels: [],
	assignees: [],
	comments: 0,
	createdAt: "2026-12-01T00:00:00Z",
	updatedAt: "2026-12-01T00:00:00Z",
	...more,
});
const projects = [
	{ id: "p1", fullName: "acme/web", branch: "main" },
	{ id: "p2", fullName: "acme/api", branch: "main" },
];

describe("the issues of every project", () => {
	it("puts those waiting on the person first, then the newest", () => {
		const rows = issueRows(
			projects,
			{
				p1: [issue(1, { updatedAt: "2026-12-03T00:00:00Z" }), issue(2, { waiting: true })],
				p2: [issue(3, { updatedAt: "2026-12-04T00:00:00Z" })],
			},
			"",
		);
		expect(rows.map((row) => row.issue.number)).toEqual([2, 3, 1]);
		expect(rows[1]?.name).toBe("api");
	});

	it("finds one by its words, its number or a label", () => {
		const read = {
			p1: [issue(12, { title: "Cart total is wrong" }), issue(40, { labels: [{ name: "bug", color: "ff0000" }] as IssueSummary["labels"] })],
		};
		const found = (query: string) => issueRows(projects, read, query).map((row) => row.issue.number);
		expect(found("cart")).toEqual([12]);
		expect(found("#40")).toEqual([40]);
		expect(found("bug")).toEqual([40]);
		expect(found("nothing")).toEqual([]);
	});
});

describe("the thread working on an issue", () => {
	const chat = (id: string, more: object) => ({ id, projectId: "p1", title: "", turnStatus: "idle" as const, ...more });

	it("is the one on its pull request, else the one started for it", () => {
		const started = chat("a", { title: "Issue #12: Cart total is wrong" });
		const onBranch = chat("b", { title: "Renamed", workingBranch: "fix/cart" });
		const pulls = [{ number: 50, state: "open" as const, head: "fix/cart" }];
		expect(threadForIssue([started, onBranch], "p1", { number: 12, pullRequests: pulls })?.id).toBe("b");
		expect(threadForIssue([started, onBranch], "p1", { number: 12 })?.id).toBe("a");
	});

	it("is never another project's with the same number", () => {
		const other = chat("a", { projectId: "p2", title: "Issue #12: Other" });
		expect(threadForIssue([other], "p1", { number: 12 })).toBeUndefined();
	});
});
