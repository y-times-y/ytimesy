import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	assetsToPrune,
	assetVersion,
	decide,
	e2eGate,
	NIGHTLY_FEED,
	newestReleasedVersion,
	nightlyVersion,
	type WorkflowRun,
} from "../scripts/desktop-nightly";
import { isNewerVersion } from "../scripts/release-preflight";

const SHA = "0cacfd77d0123456789012345678901234567890";

describe("the nightly version", () => {
	it("extends the newest beta, so it sits between that beta and the next", () => {
		const v = nightlyVersion({
			newestReleased: "0.2.0-beta.9",
			run: 412,
			sha: SHA,
		});
		expect(v).toBe("0.2.0-beta.9.nightly.412.g0cacfd7");
		expect(isNewerVersion(v, "0.2.0-beta.9")).toBe(true);
		expect(isNewerVersion("0.2.0-beta.10", v)).toBe(true);
		expect(isNewerVersion("0.2.0", v)).toBe(true);
		expect(isNewerVersion(v, "0.2.0-beta.8")).toBe(true);
	});
	it("grows with the run number, past a digit count change", () => {
		const a = nightlyVersion({
			newestReleased: "0.2.0-beta.9",
			run: 99,
			sha: SHA,
		});
		const b = nightlyVersion({
			newestReleased: "0.2.0-beta.9",
			run: 100,
			sha: "ffffffffff",
		});
		expect(isNewerVersion(b, a)).toBe(true);
		expect(isNewerVersion(a, b)).toBe(false);
	});
	it("after a stable release it is for the next minor's first beta", () => {
		const v = nightlyVersion({ newestReleased: "0.2.0", run: 5, sha: SHA });
		expect(v).toBe("0.3.0-beta.0.nightly.5.g0cacfd7");
		expect(isNewerVersion(v, "0.2.0")).toBe(true);
		expect(isNewerVersion("0.3.0-beta.1", v)).toBe(true);
		expect(isNewerVersion("0.3.0", v)).toBe(true);
	});
	it("never reads a numeric-looking sha as a number (leading zeros are not semver)", () => {
		const v = nightlyVersion({
			newestReleased: "0.2.0-beta.9",
			run: 1,
			sha: "0123456789",
		});
		expect(v.endsWith(".g0123456")).toBe(true);
	});
	it("finds the newest released version among tags", () => {
		expect(
			newestReleasedVersion([
				"desktop-v0.2.0-beta.9",
				"desktop-v0.2.0-beta.10",
				"desktop-v0.2.0-beta.2",
				"cli-v9.0.0",
				"",
			]),
		).toBe("0.2.0-beta.10");
		expect(newestReleasedVersion([])).toBeNull();
	});
	// electron-updater decides with the `semver` package: ask it too when it is installed
	// (packages/desktop installs it; the root workspace does not).
	const desktopRequire = createRequire(
		resolve(import.meta.dirname, "../packages/desktop/package.json"),
	);
	let semver: typeof import("semver") | null = null;
	try {
		semver = desktopRequire("semver");
	} catch {}
	it.skipIf(!semver)(
		"agrees with the semver package electron-updater uses",
		() => {
			const s = semver as typeof import("semver");
			const nightly = nightlyVersion({
				newestReleased: "0.2.0-beta.9",
				run: 412,
				sha: SHA,
			});
			const order = [
				"0.2.0-beta.8",
				"0.2.0-beta.9",
				nightly,
				"0.2.0-beta.10",
				"0.2.0",
			];
			expect(s.valid(nightly)).toBe(nightly);
			expect([...order].reverse().sort(s.compare)).toEqual(order);
			expect(s.gt(nightly, "0.2.0-beta.9")).toBe(true);
			expect(s.lt(nightly, "0.2.0")).toBe(true);
		},
	);
});

const run = (over: Partial<WorkflowRun>): WorkflowRun => ({
	head_sha: SHA,
	status: "completed",
	conclusion: "success",
	event: "push",
	created_at: "2026-12-21T10:00:00Z",
	...over,
});

describe("the E2E gate", () => {
	const none = () => [];
	it("passes on a green run for the commit", () => {
		expect(
			e2eGate({ runs: [run({})], buildSha: SHA, changedSince: none }).ok,
		).toBe(true);
	});
	it("fails on a red newest run, ignoring cancelled ones", () => {
		const runs = [
			run({ conclusion: "failure", created_at: "2026-12-21T09:00:00Z" }),
			run({ conclusion: "cancelled", created_at: "2026-12-21T11:00:00Z" }),
			run({ conclusion: "success", created_at: "2026-12-20T09:00:00Z" }),
		];
		expect(e2eGate({ runs, buildSha: SHA, changedSince: none }).ok).toBe(false);
	});
	it("fails with no finished run, and ignores pull request runs", () => {
		expect(e2eGate({ runs: [], buildSha: SHA, changedSince: none }).ok).toBe(
			false,
		);
		expect(
			e2eGate({
				runs: [run({ event: "pull_request" })],
				buildSha: SHA,
				changedSince: none,
			}).ok,
		).toBe(false);
	});
	it("accepts an older green run only when nothing that starts E2E changed since", () => {
		const old = run({ head_sha: "a".repeat(40) });
		expect(
			e2eGate({ runs: [old], buildSha: SHA, changedSince: () => ["docs/x.md"] })
				.ok,
		).toBe(true);
		expect(
			e2eGate({
				runs: [old],
				buildSha: SHA,
				changedSince: () => ["docs/x.md", "src/a.ts"],
			}).ok,
		).toBe(false);
	});
});

describe("the decision", () => {
	const base = {
		onMain: true,
		ci: { state: "passed" } as const,
		e2e: { ok: true, detail: "E2E green on 0cacfd7.", runId: "77" } as const,
		force: false,
		lastBuiltSha: "b".repeat(40),
		sha: SHA,
		version: "0.2.0-beta.9.nightly.1.g0cacfd7",
	};
	it("builds when main moved and both gates are green", () => {
		const { plan, problems } = decide(base);
		expect(problems).toEqual([]);
		expect(plan.build).toBe(true);
		expect(plan.e2eRun).toBe("77");
	});
	it("does not build when main has not moved, unless forced", () => {
		expect(decide({ ...base, lastBuiltSha: SHA }).plan.build).toBe(false);
		expect(decide({ ...base, lastBuiltSha: SHA, force: true }).plan.build).toBe(
			true,
		);
	});
	it("refuses on red CI even with force", () => {
		const ci = {
			state: "failed",
			detail: "CI finished with failure.",
		} as const;
		const { plan, problems } = decide({ ...base, ci, force: true });
		expect(plan.build).toBe(false);
		expect(problems.length).toBe(1);
	});
	it("refuses on red E2E, and force overrides only that", () => {
		const e2e = { ok: false, detail: "ended failure." } as const;
		expect(decide({ ...base, e2e }).plan.build).toBe(false);
		expect(decide({ ...base, e2e, force: true }).plan.build).toBe(true);
	});
	it("refuses off main", () => {
		expect(decide({ ...base, onMain: false }).plan.build).toBe(false);
	});
});

describe("pruning the nightly feed", () => {
	const files = (v: string) => [
		`ytimesy-${v}-mac-universal.dmg`,
		`ytimesy-${v}-mac-universal.zip`,
		`ytimesy-${v}-mac-universal.zip.blockmap`,
		`nightly-${v}.latest-mac.yml`,
	];
	const versions = [1, 2, 3, 4].map(
		(n) => `0.2.0-beta.9.nightly.${n}.gabcdef${n}`,
	);
	const names = ["latest-mac.yml", ...versions.flatMap(files)];
	it("names the version of each file, and none for the feed's own file", () => {
		expect(assetVersion(files(versions[0])[0])).toBe(versions[0]);
		expect(assetVersion(files(versions[0])[3])).toBe(versions[0]);
		expect(assetVersion("latest-mac.yml")).toBeNull();
	});
	it("drops whole old versions, keeps the newest and the promoted", () => {
		const drop = assetsToPrune(names, 2, [versions[0]]);
		expect(drop.sort()).toEqual(files(versions[1]).sort());
		expect(drop).not.toContain("latest-mac.yml");
	});
});

describe("the workflow only publishes to the nightly feed and is off", () => {
	const text = readFileSync(
		resolve(
			import.meta.dirname,
			"../.github/workflows/desktop-beta-nightly.yml",
		),
		"utf8",
	);
	const active = text
		.split("\n")
		.filter((line) => !line.trim().startsWith("#"))
		.join("\n");
	it("has no active schedule or other trigger than workflow_dispatch", () => {
		expect(
			existsSync(
				resolve(
					import.meta.dirname,
					"../.github/workflows/desktop-beta-nightly.yml",
				),
			),
		).toBe(true);
		expect(active).not.toMatch(/^\s*schedule:/m);
		expect(active).not.toMatch(/^\s*cron:/m);
		const on = active.match(/^on:\n((?:[ \t]+.*\n|\n)+)/m)?.[1] ?? "";
		expect(on.match(/^ {2}[a-z_]+:/gm)).toEqual(["  workflow_dispatch:"]);
		expect(text).toMatch(
			/^\s*#\s+schedule:\n\s*#\s+- cron: "0 \*\/6 \* \* \*"/m,
		);
	});
	it("names no feed but the nightly one in any release command", () => {
		expect(NIGHTLY_FEED).toBe("desktop-beta-nightly");
		expect(active).not.toMatch(/desktop-stable|desktop-beta(?!-nightly)/);
		const releaseCommands =
			active.match(/gh release (?:create|upload|edit|delete-asset)[^\n]*/g) ??
			[];
		expect(releaseCommands.length).toBeGreaterThan(0);
		for (const command of releaseCommands) expect(command).toContain('"$FEED"');
		expect(active).toMatch(/FEED: desktop-beta-nightly/);
	});
	it("signs and uploads only outside the dry run", () => {
		expect(active).toMatch(
			/needs\.plan\.outputs\.build == 'true' && !inputs\.dry_run/,
		);
		expect(active).toMatch(/publish:[\s\S]*?if: [^\n]*!inputs\.dry_run/);
	});
});
