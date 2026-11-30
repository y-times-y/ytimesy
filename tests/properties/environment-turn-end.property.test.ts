// Property tests for step receipts, stalled workspace prepares, environment
// detection and chat titles.
//
// Fix commits: 8b342995 (turns have no deadline or step cap: a claimed step
// never carries a remaining time), 64ec623c (recover workspaces stuck queued),
// ce8a701e (an npm install without a lockfile never writes one),
// ccff9a0c (a chat's title comes from its first message).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	type ConversationStepStorage,
	claimConversationStep,
	type StepReceipt,
} from "../../src/domain/conversation-step-receipts";
import { WORKSPACE_QUEUE_STALL_SECONDS } from "../../src/domain/environment-build-limits";
import { detectEnvironment } from "../../src/domain/environment-detection";
import type {
	WorkflowStep,
	WorkflowStepOutcome,
} from "../../src/domain/model-workflow";
import {
	type WorkspaceStatus,
	workspacePrepareStalled,
} from "../../src/domain/project-workspace";
import { sessionTitleFromText } from "../../src/domain/session-item";
import { propertyOptions } from "./support";

type Command =
	| { readonly kind: "claim"; readonly index: number; readonly resume: boolean }
	| {
			readonly kind: "finish";
			readonly index: number;
			readonly outcome: WorkflowStepOutcome;
	  };

const stepOf = (index: number) => ({ index }) as unknown as WorkflowStep;
const keyOf = (step: WorkflowStep) => step.index;

// 8b342995: the receipt table is a replay fence. Model: a map index -> receipt.
describe("conversation step receipts (8b342995)", () => {
	it("matches a receipt-table model under any claim/finish/resume sequence, and never carries a deadline", () => {
		const command = fc.oneof(
			fc.record({
				kind: fc.constant("claim" as const),
				index: fc.integer({ min: 1, max: 4 }),
				resume: fc.boolean(),
			}),
			fc.record({
				kind: fc.constant("finish" as const),
				index: fc.integer({ min: 1, max: 4 }),
				outcome: fc.constantFrom(
					"continue",
					"completed",
					"failed",
					"cancelled",
				) as fc.Arbitrary<WorkflowStepOutcome>,
			}),
		);
		fc.assert(
			fc.property(
				fc.array(command as fc.Arbitrary<Command>, { maxLength: 30 }),
				fc.integer({ min: 0, max: 1e12 }),
				(commands, now) => {
					const table = new Map<number, StepReceipt>();
					const storage: ConversationStepStorage = {
						read: (step) => table.get(keyOf(step)),
						insert: (step, startedAt) => {
							table.set(keyOf(step), {
								state: "processing",
								startedAt,
							} as StepReceipt);
						},
						finish: (step, outcome) => {
							const row = table.get(keyOf(step));
							if (!row || row.state === "done") return false;
							table.set(keyOf(step), { ...row, state: "done", outcome });
							return true;
						},
					} as ConversationStepStorage;
					for (const c of commands) {
						const step = stepOf(c.index);
						if (c.kind === "finish") {
							storage.finish(step, c.outcome);
							continue;
						}
						const before = table.get(c.index);
						const previous = table.get(c.index - 1);
						const result = claimConversationStep(storage, step, now, c.resume);
						expect(result).not.toHaveProperty("remainingMs");
						if (before?.state === "done" && before.outcome) {
							expect(result).toEqual({ kind: "done", outcome: before.outcome });
						} else if (before) {
							// An unknown-outcome receipt is a fence: only a resume lifts it.
							expect(result.kind).toBe(c.resume ? "claimed" : "unavailable");
						} else if (
							c.index > 1 &&
							!(previous?.state === "done" && previous.outcome === "continue")
						) {
							expect(result.kind).toBe("unavailable");
							expect(table.has(c.index)).toBe(false);
						} else {
							expect(result).toEqual({ kind: "claimed" });
							expect(table.get(c.index)?.startedAt).toBe(now);
						}
					}
				},
			),
			propertyOptions(),
		);
	});
});

const workspaceStatuses: readonly WorkspaceStatus[] = [
	"queued",
	"provisioning",
	"cloning",
	"installing",
	"ready",
	"failed",
];

// 64ec623c: a prepare that never reached a build is shown as stalled.
describe("stalled workspace prepare (64ec623c)", () => {
	it("is stalled exactly when queued for at least the stall window", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(...workspaceStatuses),
				fc.integer({ min: 0, max: 100_000 }),
				fc.integer({ min: 1_600_000_000_000, max: 1_900_000_000_000 }),
				(status, ageSeconds, now) => {
					const workspace = {
						status,
						updatedAt: new Date(now - ageSeconds * 1000).toISOString(),
					};
					expect(workspacePrepareStalled(workspace, now)).toBe(
						status === "queued" && ageSeconds >= WORKSPACE_QUEUE_STALL_SECONDS,
					);
				},
			),
			propertyOptions(),
		);
	});

	it("the boundary: one second short is not stalled, the stall window exactly is", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1_600_000_000_000, max: 1_900_000_000_000 }),
				(now) => {
					const at = (seconds: number) => ({
						status: "queued" as const,
						updatedAt: new Date(now - seconds * 1000).toISOString(),
					});
					expect(
						workspacePrepareStalled(at(WORKSPACE_QUEUE_STALL_SECONDS - 1), now),
					).toBe(false);
					expect(
						workspacePrepareStalled(at(WORKSPACE_QUEUE_STALL_SECONDS), now),
					).toBe(true);
				},
			),
			propertyOptions(),
		);
	});

	it("an unreadable timestamp is never stalled, and stalling is monotone in the clock", () => {
		fc.assert(
			fc.property(
				fc.string({ maxLength: 8 }),
				fc.integer(),
				(updatedAt, now) => {
					fc.pre(Number.isNaN(Date.parse(updatedAt)));
					expect(
						workspacePrepareStalled({ status: "queued", updatedAt }, now),
					).toBe(false);
				},
			),
			propertyOptions(),
		);
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 100_000 }),
				fc.integer({ min: 0, max: 100_000 }),
				(a, b) => {
					const at = new Date(1_800_000_000_000).toISOString();
					const [early, late] = a <= b ? [a, b] : [b, a];
					const stalled = (delta: number) =>
						workspacePrepareStalled(
							{ status: "queued", updatedAt: at },
							1_800_000_000_000 + delta * 1000,
						);
					if (stalled(early)) expect(stalled(late)).toBe(true);
				},
			),
			propertyOptions(),
		);
	});
});

// ce8a701e: detecting an environment must never choose a command that writes
// a lockfile into the user's repository.
describe("environment detection (ce8a701e)", () => {
	const lockfiles = [
		"package-lock.json",
		"pnpm-lock.yaml",
		"yarn.lock",
		"uv.lock",
		"poetry.lock",
	];
	const others = [
		"package.json",
		"requirements.txt",
		"go.mod",
		"Cargo.toml",
		"README.md",
		"src",
		"Dockerfile",
	];

	it("an npm project without a lockfile installs with --no-package-lock; with one, it installs exactly from it", () => {
		fc.assert(
			fc.property(
				fc.subarray(others.concat(lockfiles), { maxLength: 8 }),
				(files) => {
					const env = detectEnvironment(files);
					if (!files.includes("package.json")) return;
					const install = env.install ?? "";
					if (files.includes("pnpm-lock.yaml"))
						expect(install).toBe("corepack pnpm install --frozen-lockfile");
					else if (files.includes("yarn.lock"))
						expect(install).toBe("corepack yarn install --frozen-lockfile");
					else if (files.includes("package-lock.json"))
						expect(install).toBe("npm ci");
					else expect(install).toBe("npm install --no-package-lock");
				},
			),
			propertyOptions(),
		);
	});

	it("never chooses an install that updates a lockfile, whatever files are present", () => {
		fc.assert(
			fc.property(
				fc.subarray(others.concat(lockfiles), { maxLength: 10 }),
				(files) => {
					const install = detectEnvironment(files).install ?? "";
					expect(install).not.toMatch(
						/\b(?:npm|yarn|pnpm) install\b(?!.*(?:--no-package-lock|--frozen-lockfile))/,
					);
					expect(install).not.toMatch(/uv lock|poetry lock|npm i\b/);
				},
			),
			propertyOptions(),
		);
	});
});

// ccff9a0c: the title of a new chat is the first line of its first message.
describe("chat titles (ccff9a0c)", () => {
	it("is never empty, is one line, and is the first non-blank line of the text when there is one", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 200 }), (text) => {
				const title = sessionTitleFromText(text);
				expect(title.length).toBeGreaterThan(0);
				expect(title).not.toContain("\n");
				const first = text.trim().split("\n")[0]?.trim() ?? "";
				if (!first) expect(title).toBe("New session");
				else expect(first.startsWith(title.replace(/…$/, ""))).toBe(true);
			}),
			propertyOptions(),
		);
	});
});
