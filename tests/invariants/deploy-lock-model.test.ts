import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireDeployLock } from "../../scripts/deploy-lock";
import { exploreAllInterleavings } from "./bounded-explorer";
import { deployLockModel, rollbackModel } from "./deploy-lock-model";

/** DEP-01..03 (docs/invariants/deploy.md). No deploy, lock or rollback against production runs here. */
describe("DEP-01: at most one production deploy holds the lock", () => {
	it("counterexample from a clean start: a reader between the exclusive create and its write takes the lock over", () => {
		const result = exploreAllInterleavings(deployLockModel({}));
		expect(result.complete).toBe(true);
		expect(
			result.shortestViolation.get("!two-deployers-hold-the-lock"),
		).toEqual([
			"deployer 1 creates the lock file (still empty)",
			"deployer 2 finds the lock file and reads holder (empty)",
			"deployer 1 writes its pid into the lock file",
			"deployer 2 takes the lock over (holder gone or unreadable)",
		]);
	});

	it("counterexample after a crashed deploy: two deployers both take the stale lock over", () => {
		const result = exploreAllInterleavings(deployLockModel({ staleLockOf: 9 }));
		expect(
			result.shortestViolation.get("!two-deployers-hold-the-lock"),
		).toEqual([
			"deployer 1 finds the lock file and reads holder 9",
			"deployer 2 finds the lock file and reads holder 9",
			"deployer 1 takes the lock over (holder gone or unreadable)",
			"deployer 2 takes the lock over (holder gone or unreadable)",
		]);
	});

	it("the real acquireDeployLock takes over a lock file whose live holder has not written its pid yet", () => {
		const path = join(mkdtempSync(join(tmpdir(), "deploy-lock-")), "lock");
		writeFileSync(path, ""); // deployer 1, between its exclusive create and its write
		const release = acquireDeployLock("production", {
			path,
			pid: 2,
			alive: () => true, // every pid counts as alive: the takeover is not a liveness verdict
		});
		expect(JSON.parse(readFileSync(path, "utf8")).pid).toBe(2);
		release();
	});
});

describe("DEP-02: a failed deploy's rollback never undoes another deploy that passed", () => {
	it("counterexample: the rollback decision and the rollback are separate steps", () => {
		const result = exploreAllInterleavings(rollbackModel());
		expect(result.complete).toBe(true);
		expect(
			result.shortestViolation.get("!good-deploy-lost-to-rollback"),
		).toEqual([
			"A reads the live version (v0)",
			"A uploads its build; its smoke check fails",
			"A sees its own upload still live and decides to roll back",
			"B reads the live version (A)",
			"B uploads its build and passes the smoke check",
			"A rolls back to v0",
		]);
	});
});
