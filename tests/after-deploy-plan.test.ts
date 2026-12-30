import { describe, expect, it } from "vitest";
import { chooseModel, findInProviders } from "../scripts/after-deploy-journeys";
import {
	blockedBy,
	CHECK_PATHS,
	type CheckRun,
	collectByScrolling,
	migrationsIn,
	missingReply,
	type PathId,
	type PathOutcome,
	problemAfterMessage,
	type RollbackPoint,
	replyHolds,
	rollbackPlan,
	rollbackVerified,
	shouldConfirm,
	summaryMarkdown,
	TURNS_PER_RUN,
	verdict,
} from "../scripts/after-deploy-plan";

const allPass = (): CheckRun => ({
	paths: CHECK_PATHS.map((p) => ({ id: p.id, status: "pass" as const })),
});
const failing = (id: PathId, detail = "no reply in 120 s"): CheckRun => ({
	paths: CHECK_PATHS.map(
		(p): PathOutcome =>
			p.id === id
				? { id: p.id, status: "fail", detail }
				: { id: p.id, status: "pass" },
	),
});

describe("the paths", () => {
	it("cover every path the owner asked for, in order, with a handful of turns", () => {
		expect(CHECK_PATHS.map((p) => p.id)).toEqual([
			"sign-in",
			"thread-list",
			"open-cloud-chat",
			"send-reply",
			"switch-model",
			"stop-turn",
			"super-agent",
			"reload-keeps-state",
		]);
		expect(TURNS_PER_RUN).toBe(4);
	});

	it("a path whose prerequisite failed is blocked, not tried", () => {
		const done = new Map<PathId, PathOutcome["status"]>([
			["sign-in", "pass"],
			["thread-list", "pass"],
			["open-cloud-chat", "pass"],
			["send-reply", "fail"],
		]);
		expect(blockedBy("switch-model", done)).toBe("send-reply");
		expect(blockedBy("stop-turn", done)).toBeNull();
		expect(blockedBy("super-agent", done)).toBeNull();
		expect(blockedBy("reload-keeps-state", done)).toBe("switch-model");
	});
});

describe("the verdict", () => {
	it("passes a clean run", () => {
		const v = verdict([allPass()]);
		expect(v.action).toBe("pass");
		expect(v.failures).toEqual([]);
	});

	it("confirms a failure with one more run before rolling back", () => {
		expect(shouldConfirm([failing("send-reply")])).toBe(true);
		expect(shouldConfirm([failing("send-reply"), failing("send-reply")])).toBe(
			false,
		);
		expect(shouldConfirm([allPass()])).toBe(false);
	});

	it("rolls back when the confirming run fails too, naming what failed", () => {
		const v = verdict([failing("send-reply"), failing("switch-model")]);
		expect(v.action).toBe("roll-back");
		expect(v.failures).toEqual([
			"Switch the chat's model, send again, the new model answers: no reply in 120 s",
		]);
	});

	it("keeps a deploy whose second run passes, and names the flaky path", () => {
		const v = verdict([failing("stop-turn"), allPass()]);
		expect(v.action).toBe("pass");
		expect(v.flaky).toEqual(["stop-turn"]);
		expect(v.headline).toMatch(/second run/);
	});

	it("rolls back when the site itself fails (sign-in answered 502)", () => {
		const down: CheckRun = {
			paths: [{ id: "sign-in", status: "fail", detail: "answered 502" }],
			fault: { kind: "site", detail: "test session answered 502" },
		};
		expect(shouldConfirm([down])).toBe(true);
		expect(verdict([down, down]).action).toBe("roll-back");
	});

	it("never rolls back when the check's own machinery broke", () => {
		const broken: CheckRun = {
			paths: [],
			fault: { kind: "check", detail: "test session rate limited (429)" },
		};
		expect(shouldConfirm([broken])).toBe(false);
		const v = verdict([broken]);
		expect(v.action).toBe("inconclusive");
		expect(v.failures[0]).toMatch(/could not run.*429/);
	});

	it("never rolls back because the test account's own plan is used up (2026-12-26: it did, over a card's width)", () => {
		const usedUp = failing(
			"super-agent",
			"the chat showed an error: Your ChatGPT plan's Codex usage is used up (resets in 3 min). Switching to Codex didn't work either: Your ChatGPT plan's Codex usage is used up.",
		);
		const v = verdict([usedUp, usedUp]);
		expect(v.action).toBe("inconclusive");
		expect(v.headline).toMatch(/plan/);
		expect(v.failures[0]).toMatch(/used up/);
	});

	it("a path that only got no answer from the used-up plan does not roll back either", () => {
		const run: CheckRun = {
			paths: CHECK_PATHS.map((p) =>
				p.id === "send-reply"
					? {
							id: p.id,
							status: "fail",
							detail: "Your ChatGPT plan's Codex usage is used up.",
						}
					: p.id === "super-agent"
						? { id: p.id, status: "fail", detail: "no reply in 150 s" }
						: { id: p.id, status: "pass" },
			),
		};
		expect(verdict([run, run]).action).toBe("inconclusive");
		// Without a path that names the plan, no answer is the deploy's fault.
		const silent = failing("super-agent", "no reply in 150 s");
		expect(verdict([silent, silent]).action).toBe("roll-back");
	});

	it("still rolls back when another path fails beside a used-up plan", () => {
		const both: CheckRun = {
			paths: CHECK_PATHS.map((p) =>
				p.id === "super-agent"
					? {
							id: p.id,
							status: "fail",
							detail: "Your ChatGPT plan's Codex usage is used up.",
						}
					: p.id === "thread-list"
						? { id: p.id, status: "fail", detail: "no threads in 30 s" }
						: { id: p.id, status: "pass" },
			),
		};
		expect(verdict([both, both]).action).toBe("roll-back");
	});

	it("is skipped, loudly, until the owner adds a missing secret", () => {
		const v = verdict([], { missing: ["YTIMESY_TEST_SESSION_TOKEN"] });
		expect(v.action).toBe("skipped");
		expect(v.headline).toMatch(/missing YTIMESY_TEST_SESSION_TOKEN/);
	});

	it("an empty run never counts as a pass", () => {
		expect(verdict([{ paths: [] }]).action).toBe("roll-back");
	});
});

const point = (over: Partial<RollbackPoint> = {}): RollbackPoint => ({
	capturedAt: "2026-12-12T10:00:00Z",
	target: "production",
	commit: "aaaaaaaaaaaa",
	builds: { site: "old-build", edge: "old-build", origin: "old-build" },
	originRelease: "releases/old.tgz",
	workers: {
		edge: {
			script: "edge-prod",
			versions: [{ versionId: "edge-old", percentage: 100 }],
		},
		web: {
			script: "web-prod",
			versions: [{ versionId: "web-old", percentage: 100 }],
		},
	},
	...over,
});
const v = (id: string) => [{ versionId: id, percentage: 100 }];

describe("the rollback plan", () => {
	it("a full deploy: origin, edge and web all go back to what served before", () => {
		const deployed = {
			originRelease: "releases/new.tgz",
			workers: { edge: v("edge-new"), web: v("web-new") },
		};
		expect(
			rollbackPlan({ point: point(), deployed, current: deployed }),
		).toEqual([
			{ kind: "origin", from: "releases/new.tgz", to: "releases/old.tgz" },
			{
				kind: "worker",
				name: "edge",
				script: "edge-prod",
				versions: v("edge-old"),
			},
			{
				kind: "worker",
				name: "web",
				script: "web-prod",
				versions: v("web-old"),
			},
		]);
	});

	it("an origin-only release: only the origin goes back; the Workers were not touched", () => {
		const deployed = {
			originRelease: "releases/new.tgz",
			workers: { edge: v("edge-old"), web: v("web-old") },
		};
		const steps = rollbackPlan({ point: point(), deployed, current: deployed });
		expect(steps[0]).toEqual({
			kind: "origin",
			from: "releases/new.tgz",
			to: "releases/old.tgz",
		});
		expect(steps.slice(1).every((s) => s.kind === "leave" && !s.problem)).toBe(
			true,
		);
	});

	it("a piece another deploy replaced since is left alone and flagged", () => {
		const deployed = {
			originRelease: "releases/new.tgz",
			workers: { edge: v("edge-new"), web: v("web-new") },
		};
		const current = {
			originRelease: "releases/newer.tgz",
			workers: { edge: v("edge-newer"), web: v("web-new") },
		};
		const steps = rollbackPlan({ point: point(), deployed, current });
		expect(steps).toEqual([
			expect.objectContaining({ kind: "leave", what: "origin", problem: true }),
			expect.objectContaining({
				kind: "leave",
				what: "edge Worker",
				problem: true,
			}),
			{
				kind: "worker",
				name: "web",
				script: "web-prod",
				versions: v("web-old"),
			},
		]);
	});

	it("a split traffic deploy goes back to the same split", () => {
		const split = [
			{ versionId: "web-a", percentage: 90 },
			{ versionId: "web-b", percentage: 10 },
		];
		const p = point({
			originRelease: null,
			workers: { web: { script: "web-prod", versions: split } },
		});
		const deployed = { originRelease: null, workers: { web: v("web-new") } };
		expect(rollbackPlan({ point: p, deployed, current: deployed })).toEqual([
			{ kind: "worker", name: "web", script: "web-prod", versions: split },
		]);
	});

	it("a Worker with no recorded previous version is flagged, not guessed", () => {
		const p = point({
			workers: { edge: { script: "edge-prod", versions: [] } },
		});
		const deployed = {
			originRelease: "releases/old.tgz",
			workers: { edge: v("edge-new") },
		};
		expect(rollbackPlan({ point: p, deployed, current: deployed })).toEqual([
			expect.objectContaining({ what: "origin", problem: false }),
			expect.objectContaining({ what: "edge Worker", problem: true }),
		]);
	});
});

describe("verifying the rollback", () => {
	const builds = { site: "old", edge: "old", origin: "old" };
	it("needs three matching reads in a row on every host", () => {
		const good = { site: "old", edge: "old", origin: "old" };
		const mixed = { site: "new", edge: "old", origin: "old" };
		expect(rollbackVerified([good, good], builds)).toBe(false);
		expect(rollbackVerified([good, mixed, good, good], builds)).toBe(false);
		expect(rollbackVerified([mixed, good, good, good], builds)).toBe(true);
	});

	it("skips hosts the target does not have", () => {
		expect(
			rollbackVerified(
				[{ site: null, edge: "old", origin: null }],
				{ site: null, edge: "old", origin: null },
				1,
			),
		).toBe(true);
	});
});

describe("the summary", () => {
	it("names failures, the rollback, the verification and migrations that stay", () => {
		const runs = [failing("send-reply"), failing("send-reply")];
		const text = summaryMarkdown({
			verdict: verdict(runs),
			runs,
			target: "production",
			build: "new-build",
			seconds: 251,
			turns: 2,
			point: point(),
			rollback: {
				steps: [
					{ kind: "origin", from: "releases/new.tgz", to: "releases/old.tgz" },
				],
				errors: [],
				verified: true,
			},
			migrations: migrationsIn([
				"src/a.ts",
				"supabase/migrations/20261212_add_x.sql",
			]),
		});
		expect(text).toMatch(/failed twice; rolling back/);
		expect(text).toMatch(/Send one message.*no reply in 120 s/);
		expect(text).toMatch(
			/origin: release releases\/new.tgz back to releases\/old.tgz/,
		);
		expect(text).toMatch(
			/Verified: every host serves the previous build again \(old-build\)/,
		);
		expect(text).toMatch(/NOT rolled back: `20261212_add_x.sql`/);
	});
});

describe("collecting a chat's messages by scrolling", () => {
	/** A transcript that renders three rows at a time and loads a page of older ones each time it reaches the top. */
	function fakeTranscript(total: number, perView = 3) {
		const all = Array.from(
			{ length: total },
			(_, i) => `user: message ${i + 1}`,
		);
		let firstShown = total - perView;
		return {
			read: async () =>
				all.slice(Math.max(0, firstShown), firstShown + perView),
			scrollToTop: async () => {
				firstShown = Math.max(0, firstShown - perView);
			},
			pause: async () => {},
		};
	}

	it("finds every message of a long chat, not only the ones on screen", async () => {
		const found = await collectByScrolling(fakeTranscript(10));
		expect(found).toHaveLength(10);
		expect(found).toContain("user: message 1");
		expect(found).toContain("user: message 10");
	});

	it("counts each message once, however often it shows", async () => {
		const found = await collectByScrolling({
			read: async () => ["user: a", "assistant: a", "user: a"],
			scrollToTop: async () => {},
			pause: async () => {},
		});
		expect(found).toEqual(["user: a", "assistant: a"]);
	});

	it("stops after three scrolls that add nothing, and never runs forever", async () => {
		let scrolls = 0;
		await collectByScrolling({
			read: async () => ["user: only"],
			scrollToTop: async () => {
				scrolls++;
			},
			pause: async () => {},
		});
		expect(scrolls).toBe(3);
		let endless = 0;
		await collectByScrolling({
			read: async () => [`user: ${endless}`],
			scrollToTop: async () => {
				endless++;
			},
			pause: async () => {},
			maxRounds: 40,
		});
		expect(endless).toBe(40);
	});
});

describe("the word a reply was asked for", () => {
	it("counts when some of its letters are lookalikes of another alphabet, or it is wrapped", () => {
		// Deploy 713a51c58: the Super agent answered with a Cyrillic "a".
		expect(replyHolds("delt\u04300e2h", "delta0e2h")).toBe(true);
		expect(replyHolds("**Delta0e2h**.", "delta0e2h")).toBe(true);
		expect(replyHolds("d\u0435lta\u200b0e2h", "delta0e2h")).toBe(true);
	});

	it("a wrong, cut or missing word does not count", () => {
		for (const reply of ["", "delta0e2", "delta0e3h", "delto0e2h", "alpha0e2h"])
			expect(replyHolds(reply, "delta0e2h"), reply).toBe(false);
	});

	it("a wrong answer is quoted, never called no reply", () => {
		expect(missingReply("delta0e2h", "Sure, here it is", 150_000)).toBe(
			'no reply with "delta0e2h" in 150 s; the last reply was "Sure, here it is"',
		);
		expect(missingReply("delta0e2h", null, 150_000)).toBe("no reply in 150 s");
		// Letters that look right are named, so the report shows why it failed.
		expect(missingReply("delta0e2h", "delt\u0430", 1000)).toContain(
			'"delt\\u0430"',
		);
	});
});

describe("the error a message just sent got", () => {
	const used = "Your ChatGPT plan's Codex usage is used up (resets in 2 h).";
	// 2026-12-29: the Super agent's long chat drops its oldest rows as new ones
	// show, so the number of errors on the page never rose; the check said "no
	// reply" and rolled a good deploy back.
	it("is found by its place after the message, however many the page showed before", () => {
		expect(
			problemAfterMessage(
				[
					{ kind: "problem", text: "an old one" },
					{ kind: "user", text: "Reply with delta" },
					{ kind: "problem", text: used },
				],
				"delta",
			),
		).toBe(used);
	});
	it("is none while only older messages have one", () => {
		expect(
			problemAfterMessage(
				[
					{ kind: "user", text: "before" },
					{ kind: "problem", text: used },
					{ kind: "user", text: "Reply with delta" },
				],
				"delta",
			),
		).toBeNull();
		// The message is not on the page yet: an error there is an earlier one's.
		expect(
			problemAfterMessage([{ kind: "problem", text: used }], "delta"),
		).toBeNull();
	});
});

describe("the model the check sends with", () => {
	const claude = ["Claude Opus 5.6", "Claude Haiku 5.5"];
	const chatgpt = ["GPT-6.1 Terra", "GPT-6.1 Sol"];
	const wanted = (labels: readonly string[]) =>
		chooseModel(labels, ["GPT-6 Luna", "GPT-6.1 Terra"]) !== null;

	it("looks through every provider: the menu opens on the one used last", async () => {
		// 2026-12-29: the menu opened on Claude, and a good deploy was rolled back.
		const opened: number[] = [];
		const found = await findInProviders(
			claude,
			2,
			async (index) => {
				opened.push(index);
				return index === 0 ? chatgpt : claude;
			},
			wanted,
		);
		expect(found.offered).toEqual(chatgpt);
		expect(opened).toEqual([0]);
	});

	it("opens no other provider when the first list has it, and names all it saw when none does", async () => {
		const never = async () => {
			throw new Error("not needed");
		};
		expect((await findInProviders(chatgpt, 2, never, wanted)).offered).toEqual(
			chatgpt,
		);
		const none = await findInProviders(
			claude,
			2,
			async (index) => (index === 0 ? ["Grok 5"] : claude),
			wanted,
		);
		expect(wanted(none.offered)).toBe(false);
		expect(none.seen).toEqual([...claude, "Grok 5"]);
	});
});
