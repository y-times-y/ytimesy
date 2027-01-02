import { describe, expect, it } from "vitest";
import type { PullRequestDetail } from "#/domain/pull-request-review";
import { lineKey, mergesWithApproval, nextStep, pullRows, pullStatus, sideOf, threadsForPull } from "@/lib/pulls";
import { diffLines } from "@/lib/timeline";

const check = (name: string, state: "passed" | "failed" | "pending" | "skipped") => ({ name, state, url: null });
const pull = (more: Partial<PullRequestDetail> = {}): PullRequestDetail =>
	({
		number: 12,
		state: "open",
		head: "fix/cart",
		base: "main",
		author: "sam",
		viewer: "kim",
		mergeable: true,
		mergeableState: "clean",
		checks: [check("Lint", "passed")],
		reviews: [],
		requestedReviewers: [],
		...more,
	}) as PullRequestDetail;
const review = (author: string, state: string) => ({ author, state, submittedAt: null });
const texts = (more: Partial<PullRequestDetail>) => pullStatus(pull(more)).map(({ text }) => text);

describe("whether a pull request can merge", () => {
	it("says so in three lines", () => {
		expect(texts({ reviews: [review("kim", "APPROVED")] })).toEqual([
			"1 check passed",
			"Approved by kim",
			"No conflicts with main",
		]);
	});

	it("names what is wrong, and only that can be fixed", () => {
		const status = pullStatus(
			pull({
				checks: [check("Lint", "passed"), check("Unit", "failed"), check("Docs", "skipped")],
				reviews: [review("kim", "APPROVED"), review("kim", "CHANGES_REQUESTED")],
				mergeable: false,
			}),
		);
		expect(status.map(({ text }) => text)).toEqual([
			"1 of 2 checks failing",
			"kim asked for changes",
			"Conflicts with main",
		]);
		expect(status.every(({ state }) => state === "failed")).toBe(true);
	});

	it("takes each person's latest verdict; a comment after it changes nothing", () => {
		const reviews = [review("kim", "CHANGES_REQUESTED"), review("kim", "APPROVED"), review("kim", "COMMENTED")];
		expect(texts({ reviews })[1]).toBe("Approved by kim");
		expect(texts({ reviews: [review("kim", "APPROVED"), review("kim", "DISMISSED")] })[1]).toBe("No review yet");
	});

	it("names who was asked to review", () => {
		const asked = [{ login: "kim", avatarUrl: null, bot: false }];
		expect(texts({ requestedReviewers: asked })[1]).toBe("Waiting for your review");
		expect(texts({ requestedReviewers: asked, viewer: "sam" })[1]).toBe("Waiting for kim");
	});

	it("says what still runs, and what GitHub has not worked out", () => {
		expect(texts({ checks: [check("a", "pending"), check("b", "passed")], mergeable: null })).toEqual([
			"1 of 2 checks running",
			"No review yet",
			"Checking for conflicts",
		]);
		expect(texts({ checks: [] })[0]).toBe("No checks");
		expect(texts({ mergeableState: "behind" })[2]).toBe("Behind main");
		expect(texts({ mergeableState: "blocked" })[2]).toBe("Blocked by branch rules");
	});
});

describe("the one button", () => {
	it("is the next thing to do", () => {
		expect(nextStep(pull({ state: "draft" }))).toBe("ready");
		expect(nextStep(pull())).toBe("merge");
		expect(nextStep(pull({ checks: [check("a", "failed")] }))).toBe("fix");
		expect(nextStep(pull({ mergeable: false }))).toBe("fix");
		expect(nextStep(pull({ mergeableState: "behind" }))).toBe("fix");
		expect(nextStep(pull({ reviews: [review("kim", "CHANGES_REQUESTED")] }))).toBe("fix");
		expect(nextStep(pull({ mergeableState: "blocked" }))).toBe("blocked");
		expect(nextStep(pull({ state: "merged", mergeable: false }))).toBeNull();
		expect(nextStep(pull({ state: "closed" }))).toBeNull();
	});
});

describe("approving and merging at once", () => {
	it("is for someone else's pull request the person has not approved", () => {
		expect(mergesWithApproval(pull())).toBe(true);
		expect(mergesWithApproval(pull({ reviews: [review("ada", "APPROVED")] }))).toBe(true);
		expect(mergesWithApproval(pull({ reviews: [review("Kim", "APPROVED")] }))).toBe(false);
		expect(mergesWithApproval(pull({ reviews: [review("kim", "APPROVED"), review("kim", "DISMISSED")] }))).toBe(true);
	});

	it("may be just what the branch rules wait for", () => {
		const blocked = pull({ mergeableState: "blocked" });
		expect(mergesWithApproval(blocked)).toBe(true);
		expect(mergesWithApproval({ ...blocked, checks: [check("a", "pending")] })).toBe(false);
	});

	it("is not for one's own, nor when it is unknown who is asking, nor when something is wrong", () => {
		expect(mergesWithApproval(pull({ viewer: "Sam" }))).toBe(false);
		expect(mergesWithApproval(pull({ viewer: null }))).toBe(false);
		expect(mergesWithApproval(pull({ checks: [check("a", "failed")] }))).toBe(false);
		expect(mergesWithApproval(pull({ state: "draft" }))).toBe(false);
	});
});

describe("the threads on a pull request", () => {
	const chat = (id: string, more: object) => ({ id, projectId: "p1", title: "", turnStatus: "idle" as const, ...more });

	it("are the one on its branch, or the one started to fix it, and its review", () => {
		const fix = chat("a", { title: "Fix PR #12" });
		const branch = chat("b", { title: "Cart", workingBranch: "fix/cart" });
		const reviewing = chat("c", { title: "Review PR #12" });
		expect(threadsForPull([fix, branch, reviewing], "p1", pull())).toEqual({ work: branch, review: reviewing });
		expect(threadsForPull([fix], "p1", pull()).work).toBe(fix);
	});

	it("are never another project's or another number's", () => {
		const chats = [chat("a", { projectId: "p2", title: "Fix PR #12" }), chat("b", { title: "Fix PR #120" })];
		expect(threadsForPull(chats, "p1", pull())).toEqual({ work: undefined, review: undefined });
	});
});

describe("the list", () => {
	it("puts those waiting on the person first, then the newest, and finds by words or number", () => {
		const listed = (number: number, updatedAt: string, more = {}) => ({ number, title: `Pull ${number}`, updatedAt, head: "x", labels: [], ...more });
		const projects = [
			{ id: "p1", fullName: "acme/web", branch: "main" },
			{ id: "p2", fullName: "acme/api", branch: "main" },
		];
		const read = {
			p1: [listed(1, "2026-12-03T00:00:00Z"), listed(2, "2026-12-01T00:00:00Z", { waiting: true })],
			p2: [listed(3, "2026-12-04T00:00:00Z")],
		} as never;
		const numbers = (query: string) => pullRows(projects, read, query).map(({ pull }) => pull.number);
		expect(numbers("")).toEqual([2, 3, 1]);
		expect(numbers("#3")).toEqual([3]);
		expect(numbers("api")).toEqual([3]);
		expect(numbers("nothing")).toEqual([]);
	});
});

it("knows which side of the diff a line is on", () => {
	const lines = diffLines("@@ -4,2 +4,2 @@\n same\n-old\n+new\n").slice(1);
	expect(lines.map(({ kind, number }) => lineKey(sideOf(kind), number ?? 0))).toEqual(["RIGHT:4", "LEFT:5", "RIGHT:5"]);
});
