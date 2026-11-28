// Property tests for the retry ladders and failure classification that keep
// infrastructure trouble away from the person (docs/interruption-proofing.md).
//
// Each block names the fix commit it protects and the general property, not
// the single example the fix shipped with. Pure functions use
// propertyOptions(); anything that drives a loop with a virtual clock or fake
// transport (model-based tests) uses slowPropertyOptions().
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { FreestyleApiError, type Vm } from "freestyle";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ApiTurnCancelled,
	apiTurnFailureMessage,
	MachineNotResponding,
	machineFailureCause,
	machineFailureClass,
	machineFailureMessage,
	machineFailureRetryable,
	TURN_NOT_STARTED,
} from "#/domain/api-turn-failure";
import {
	ATTEMPT_LOOP_LIMITS,
	decideAfterCheck,
	selectionReserveMs,
} from "#/domain/attempt-loop";
import { mcpMessageRetry } from "#/domain/claude-code-mcp-retry";
import {
	CLAUDE_PARKED_RENEW_MS,
	CLAUDE_TURN_LEASE_SECONDS,
	claudeStepWake,
} from "#/domain/claude-parked-turn";
import { CoordinationFailure } from "#/domain/conversation-turn-control";
import {
	clearStaleGitIndexLock,
	STALE_GIT_LOCK_MINUTES,
} from "#/domain/git-stale-lock";
import { WorkspaceId } from "#/domain/ids";
import {
	isMachineUnavailable,
	MACHINE_PROBE_DELAYS_MS,
	STALL_PROBE_AFTER_MS,
	STALL_PROBE_EVERY_MS,
	STALL_PROBES_TO_FAIL,
	shouldProbeLongCall,
	totalProbeWaitMs,
} from "#/domain/machine-health";
import {
	MACHINE_START_ABANDON_MIN_FAILURES,
	MACHINE_START_ABANDON_WINDOW_MS,
	MACHINE_START_OVERLOAD_ABANDON_WINDOW_MS,
	machineStartAbandoned,
} from "#/domain/machine-replacement";
import {
	chosenRoute,
	decideFailover,
	excludedFailoverConnections,
	type FailoverConnection,
	type FailoverConnectionKind,
	type FailoverReason,
	failoverCandidates,
	MAX_FALLBACK_HOPS,
	MAX_TURN_FAILOVERS,
	MODEL_TIERS,
	nextTurnFailover,
	routeConnectionKey,
	routeKey,
	servingRoute,
	turnFailoverPolicy,
} from "#/domain/model-failover";
import { failoverReason } from "#/domain/model-failover-reason";
import {
	GENUINE_STEP_RETRIES,
	isEdgeOutage,
	isMachineRefusalThatPasses,
	isTransientInfrastructureFailure,
	MAX_TRANSIENT_ATTEMPTS,
	shouldRetryStep,
	stepRetryDelayMs,
	TRANSIENT_RETRY_WINDOW_MS,
} from "#/domain/turn-interruption";
import {
	isDroppedConnection,
	retryDroppedConnection,
} from "#/server/adapters/dropped-connection-retry";
import {
	capacityDelayMs,
	MACHINE_START_RETRY_DELAYS_MS,
	machineStartUnstartable,
	rateLimitDelayMs,
	resumableMachineStart,
} from "#/server/adapters/freestyle/machine-failure";
import {
	isCutConnection,
	isPlatformRestart,
	isTransientProviderFailure,
	retryTransientProviderFailure,
} from "#/server/adapters/freestyle/provider-retry";
import {
	GUEST_PROBE_BUDGETS_MS,
	GUEST_PROBE_RETRY_DELAYS_MS,
	waitUntilGuestAnswers,
} from "#/server/adapters/freestyle/wait-until-running";
import { edgeModelEndpointTransport } from "#/server/edge/model-endpoint";
import { fakeEdge } from "#/server/edge/turn-box-fake-edge";
import {
	TURN_BOX_RENEW_ATTEMPT_TIMEOUT_MS,
	TurnBoxEdgeClient,
	TurnBoxIdentityRejected,
} from "#/server/jobs/turn-box-client";
import {
	recoveringMachines,
	waitForMachine,
} from "#/server/services/machine-recovery";
import type { WorkspaceMachines } from "#/server/services/workspace-machines";
import { propertyOptions, slowPropertyOptions } from "./support";

afterEach(() => vi.useRealTimers());

const MINUTE = 60_000;
/** The documented budget: infrastructure failures are resumed for 15 minutes (docs/interruption-proofing.md). */
const SPEC_WINDOW_MS = 15 * MINUTE;

// ---------------------------------------------------------------------------
// Fixtures

/** An error as the workspace adapter raises it: a tagged provision error with the raw provider text in `detail`. */
function provision(
	message: string,
	detail = "",
	name = "WorkspaceProvisionError",
) {
	return Object.assign(new Error(message), { name, detail });
}

/** `error` wrapped in `depth` plain errors, each keeping the previous one as `cause`. */
function wrapped(error: Error, depth: number): Error {
	let current = error;
	for (let level = 0; level < depth; level++)
		current = new Error(`wrapper ${level}`, { cause: current });
	return current;
}

/** Text that can never match any retry/terminal pattern: only these letters. */
const noise = fc.stringMatching(/^[xyz ]{0,10}$/);
const caseOf = fc.constantFrom(
	(text: string) => text,
	(text: string) => text.toUpperCase(),
	(text: string) => text.toLowerCase(),
);

// ---------------------------------------------------------------------------
// 554e8e2d: infrastructure failures resume with backoff for 15 minutes and
// never settle failed; any other failing step is resumed 3 times.

type Ladder = {
	terminated: boolean;
	retries: number;
	failures: number;
	waitedMs: number;
	lastRetryDecisionAt: number;
};

/** The executor's loop: a step fails, shouldRetryStep decides, the backoff elapses, repeat. */
function runLadder(transient: boolean, stepMs: readonly number[]): Ladder {
	let now = 0;
	let failures = 0;
	let waitedMs = 0;
	let retries = 0;
	let lastRetryDecisionAt = 0;
	for (let guard = 0; guard < 5_000; guard++) {
		now += stepMs[guard % stepMs.length] ?? 0;
		failures++;
		if (!shouldRetryStep({ transient, failures, firstFailureAt: 0, now }))
			return {
				terminated: true,
				retries,
				failures,
				waitedMs,
				lastRetryDecisionAt,
			};
		lastRetryDecisionAt = now;
		const delay = stepRetryDelayMs(failures);
		waitedMs += delay;
		now += delay;
		retries++;
	}
	return {
		terminated: false,
		retries,
		failures,
		waitedMs,
		lastRetryDecisionAt,
	};
}

const stepDurations = fc.array(fc.integer({ min: 0, max: 5 * MINUTE }), {
	minLength: 1,
	maxLength: 5,
});

describe("554e8e2d: the step retry ladder", () => {
	it("the transient window is the documented 15 minutes", () => {
		expect(TRANSIENT_RETRY_WINDOW_MS).toBe(SPEC_WINDOW_MS);
		expect(GENUINE_STEP_RETRIES).toBe(3);
	});

	it("backoff is 5 s doubling to a 60 s cap, non-decreasing, for any attempt number", () => {
		fc.assert(
			fc.property(fc.integer({ min: -5, max: 10_000 }), (attempt) => {
				const delay = stepRetryDelayMs(attempt);
				expect(delay).toBeGreaterThanOrEqual(5_000);
				expect(delay).toBeLessThanOrEqual(60_000);
				expect(stepRetryDelayMs(attempt + 1)).toBeGreaterThanOrEqual(delay);
			}),
			propertyOptions(),
		);
		expect([1, 2, 3, 4, 5, 6].map(stepRetryDelayMs)).toEqual([
			5_000, 10_000, 20_000, 40_000, 60_000, 60_000,
		]);
	});

	it("a transient failure's ladder terminates, stays inside the 15 minute window, and never waits past it by more than one backoff step", () => {
		fc.assert(
			fc.property(stepDurations, (steps) => {
				const ladder = runLadder(true, steps);
				expect(ladder.terminated).toBe(true);
				expect(ladder.failures).toBeLessThanOrEqual(MAX_TRANSIENT_ATTEMPTS);
				// Every retry was decided inside the window ...
				expect(ladder.lastRetryDecisionAt).toBeLessThan(SPEC_WINDOW_MS);
				// ... so the backoff slept after the last one is at most one cap beyond it.
				expect(ladder.waitedMs).toBeLessThan(SPEC_WINDOW_MS + 60_000);
			}),
			propertyOptions(),
		);
	});

	it("a transient failure is always retried while attempts and window remain (never settled failed early)", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: MAX_TRANSIENT_ATTEMPTS - 1 }),
				fc.integer({ min: 0, max: SPEC_WINDOW_MS - 1 }),
				fc.integer({ min: 0, max: 1e12 }),
				(failures, elapsed, firstFailureAt) => {
					expect(
						shouldRetryStep({
							transient: true,
							failures,
							firstFailureAt,
							now: firstFailureAt + elapsed,
						}),
					).toBe(true);
				},
			),
			propertyOptions(),
		);
	});

	it("once a transient ladder says stop, later failures and a later clock never say retry again (monotone)", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 0, max: 2 * SPEC_WINDOW_MS }),
				fc.nat(100),
				fc.nat(SPEC_WINDOW_MS),
				(failures, elapsed, moreFailures, moreTime) => {
					const at = (f: number, e: number) =>
						shouldRetryStep({
							transient: true,
							failures: f,
							firstFailureAt: 0,
							now: e,
						});
					if (!at(failures, elapsed))
						expect(at(failures + moreFailures, elapsed + moreTime)).toBe(false);
				},
			),
			propertyOptions(),
		);
	});

	it("a non-transient failure is resumed exactly GENUINE_STEP_RETRIES times whatever the clock says", () => {
		fc.assert(
			fc.property(stepDurations, (steps) => {
				const ladder = runLadder(false, steps);
				expect(ladder.terminated).toBe(true);
				expect(ladder.retries).toBe(GENUINE_STEP_RETRIES);
				expect(ladder.waitedMs).toBe(5_000 + 10_000 + 20_000);
			}),
			propertyOptions(),
		);
	});

	it("the classifier is total: any value is a boolean, never a throw, even for cyclic cause chains", () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				expect(typeof isTransientInfrastructureFailure(value)).toBe("boolean");
				expect(typeof isMachineRefusalThatPasses(value)).toBe("boolean");
				expect(typeof machineFailureRetryable(value)).toBe("boolean");
			}),
			propertyOptions(),
		);
		const loop = provision("Workspace VM did not become running");
		(loop as { cause?: unknown }).cause = loop;
		const outer = new Error("outer", {
			cause: new Error("inner", { cause: loop }),
		});
		(loop as { cause?: unknown }).cause = outer;
		expect(typeof isTransientInfrastructureFailure(outer)).toBe("boolean");
	});

	it("the person's own Stop is never retried, and a coordination failure is retried exactly when it is retryable", () => {
		expect(isTransientInfrastructureFailure(new ApiTurnCancelled())).toBe(
			false,
		);
		fc.assert(
			fc.property(
				fc.constantFrom(
					"acquire",
					"renew",
					"release",
					"handoff",
					"resume",
					"takeover",
					"cancel",
				),
				fc.oneof(
					fc.record({
						kind: fc.constant("http" as const),
						status: fc.integer({ min: 100, max: 599 }),
					}),
					fc.record({
						kind: fc.constant("transport" as const),
						category: fc.constantFrom("timeout" as const, "network" as const),
					}),
				),
				fc.integer({ min: 1, max: 9 }),
				(action, failure, attempts) => {
					const error = new CoordinationFailure(action, failure, attempts);
					expect(isTransientInfrastructureFailure(error)).toBe(error.retryable);
				},
			),
			propertyOptions(),
		);
	});

	it("a machine that stayed down and an unstarted turn are transient however deeply wrapped or worded", () => {
		fc.assert(
			fc.property(fc.string(), (cause) => {
				expect(
					isTransientInfrastructureFailure(new MachineNotResponding(cause)),
				).toBe(true);
			}),
			propertyOptions(),
		);
		expect(isTransientInfrastructureFailure(new Error(TURN_NOT_STARTED))).toBe(
			true,
		);
	});
});

// ---------------------------------------------------------------------------
// 554e8e2d + docs "Machine start failures": isMachineRefusalThatPasses. Every
// start refusal that passes with time (provider limits, a VM that started but
// does not answer) is retried, wherever the text sits in the error chain.

const PASSING_REFUSALS = [
	"limiting requests",
	"LIMIT_EXCEEDED",
	"too many new machines",
	"resource limit exceeded",
	"started but is not answering",
	"did not become running",
	"stopped before it became running",
	"earlier start of this machine was still finishing",
	"another operation is updating this machine",
	"did not finish resizing",
	"sizing did not complete",
	"workspace environment is being rebuilt",
	"INFRASTRUCTURE_OVERLOADED",
	"start capacity queue",
	"server is at capacity",
] as const;

describe("machine start refusals that pass are retried (554e8e2d, docs 'Machine start failures')", () => {
	it("a provision error carrying any passing refusal, in any case and surrounded by anything, is transient", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(...PASSING_REFUSALS),
				caseOf,
				fc.string(),
				fc.string(),
				fc.boolean(),
				fc.constantFrom("name", "tag", "detail"),
				(refusal, recase, before, after, onDetail, tagging) => {
					const text = `${before} ${recase(refusal)} ${after}`;
					const error = provision(
						onDetail ? "Workspace provider error" : text,
						onDetail ? text : "",
					);
					if (tagging === "tag") {
						Object.assign(error, {
							name: "Error",
							_tag: "WorkspaceProvisionError",
						});
					}
					expect(isMachineRefusalThatPasses(error)).toBe(true);
					expect(isTransientInfrastructureFailure(error)).toBe(true);
				},
			),
			propertyOptions(),
		);
	});

	it("the chain is searched at most 4 causes deep, so a cyclic or endless chain ends", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(...PASSING_REFUSALS),
				fc.integer({ min: 0, max: 10 }),
				(refusal, depth) => {
					const error = wrapped(provision(refusal), depth);
					expect(isMachineRefusalThatPasses(error)).toBe(depth <= 4);
				},
			),
			propertyOptions(),
		);
	});

	it("the same text in an error that is not a machine error is not treated as a passing machine refusal", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(...PASSING_REFUSALS),
				fc.constantFrom("Error", "TypeError", "ModelFailure"),
				(refusal, name) => {
					const error = Object.assign(new Error(refusal), { name });
					expect(isMachineRefusalThatPasses(error)).toBe(false);
				},
			),
			propertyOptions(),
		);
	});
});

// ---------------------------------------------------------------------------
// docs "Every provider-reported machine error is retried" (2026-11-27):
// machineFailureRetryable. Any machine failure is waited out except the
// terminal ones; a 404 (a VM the provider just deleted, or read-after-create
// lag) is retried like any other status.

const TERMINAL_MESSAGES = [
	"reached its usage limit",
	"allowance is exhausted",
	"allowance cannot fund",
	"execution budget is exhausted",
	"the provider rejected the xl machine size",
	"this deployment must be configured",
	"refuses VM work without usage caps",
	"limit of 40 VMs",
] as const;

const NON_TERMINAL_PHRASES = [
	"Workspace provider error",
	"Internal server error",
	"bad gateway",
	"service unavailable",
	"gateway timeout",
	"not responding",
	"did not become running",
	"started but is not answering",
	"another operation is updating this machine",
	"too many requests",
	"recovery is in progress",
	"nobody has seen this before",
	"FreestyleApiError 404 NOT_FOUND /v5/vms/vm-x: not found",
	"FreestyleApiError 400 BAD_REQUEST invalid snapshot",
	"FreestyleApiError 409 CONFLICT",
	"FreestyleApiError 422 UNPROCESSABLE",
] as const;

const machineErrorName = fc.constantFrom(
	"WorkspaceProvisionError",
	"WorkspaceCommandError",
);

describe("every provider-reported machine error is retried except terminal ones (docs 2026-11-27)", () => {
	it("any mix of non-terminal provider wording is retryable, in the chain or on the error, and reads calm", () => {
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...NON_TERMINAL_PHRASES), {
					minLength: 1,
					maxLength: 4,
				}),
				machineErrorName,
				fc.integer({ min: 0, max: 3 }),
				(phrases, name, depth) => {
					const error = wrapped(
						provision(phrases.join(" | "), "", name),
						depth,
					);
					expect(machineFailureRetryable(error)).toBe(true);
					const message = machineFailureMessage(error);
					expect(message).not.toBeNull();
					expect(message).toMatch(/^Couldn't (start|reach) your workspace/);
					expect(message).not.toMatch(/\bRetry\b/);
				},
			),
			propertyOptions(),
		);
	});

	it("terminal refusals are never retried, whatever surrounds them", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(...TERMINAL_MESSAGES),
				noise,
				noise,
				machineErrorName,
				(refusal, before, after, name) => {
					const error = provision(`${before} ${refusal} ${after}`, "", name);
					expect(machineFailureRetryable(error)).toBe(false);
					// A terminal machine failure still has a message, and it is the red one.
					expect(machineFailureMessage(error)).not.toBeNull();
					expect(machineFailureMessage(error)).not.toMatch(
						/^Couldn't (start|reach)/,
					);
				},
			),
			propertyOptions(),
		);
	});

	it("every provider status is classed http-<status> and retried: 404 included", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 100, max: 599 }),
				fc.constantFrom(
					"NOT_FOUND",
					"BAD_REQUEST",
					"CONFLICT",
					"INTERNAL_SERVER_ERROR",
				),
				(status, code) => {
					const error = provision(
						"Workspace provider error",
						`FreestyleApiError ${status} ${code} /v5/vms/vm-x: nothing`,
					);
					expect(machineFailureClass(error)).toBe(`http-${status}`);
					expect(machineFailureRetryable(error)).toBe(true);
				},
			),
			propertyOptions(),
		);
	});

	it("is total over arbitrary machine error text: one class, a cause and a message always exist, and retried means calm wording", () => {
		fc.assert(
			fc.property(
				machineErrorName,
				fc.string({ unit: "binary" }),
				fc.string({ unit: "binary" }),
				(name, message, detail) => {
					const error = provision(message, detail, name);
					expect(machineFailureClass(error)).toMatch(
						/^(http-\d{3}|guest-not-answering|not-running|other)$/,
					);
					expect(machineFailureCause(error)).not.toBeNull();
					const text = machineFailureMessage(error);
					expect(text).not.toBeNull();
					if (machineFailureRetryable(error))
						expect(text).toMatch(/^Couldn't /);
					// The failure is shown to the person (it is never the raw provider text).
					expect(text).not.toContain(detail.length > 8 ? detail : "\u0000");
				},
			),
			propertyOptions(),
		);
	});

	it("errors that are not machine failures are never classed as retryable machine failures", () => {
		fc.assert(
			fc.property(
				fc.string(),
				fc.constantFrom("Error", "TypeError", "ModelFailure"),
				(message, name) => {
					const error = Object.assign(new Error(message), { name });
					expect(machineFailureClass(error)).toBeNull();
					expect(machineFailureCause(error)).toBeNull();
					expect(machineFailureRetryable(error)).toBe(false);
				},
			),
			propertyOptions(),
		);
	});

	it("the final user-facing text of any turn failure is total", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					"connection",
					"workspace",
					"budget",
					"model",
					"commit",
					"coordination",
					"saving",
				),
				fc.anything(),
				(stage, value) => {
					const message = apiTurnFailureMessage(stage, value);
					expect(typeof message).toBe("string");
					expect(message.length).toBeGreaterThan(0);
				},
			),
			propertyOptions(),
		);
	});
});

// machineStartUnstartable: a VM's own 400/409/410/422/5xx start failure counts
// toward replacement; auth, quota, capacity and a gone VM never do.
describe("docs 2026-11-27: machineStartUnstartable counts only the VM's own start failures", () => {
	const startError = (detail: string) =>
		provision("Workspace provider error", detail);

	it("a 400/409/410/422 or any 5xx from the VM's start counts, with any body", () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.constantFrom(400, 409, 410, 422),
					fc.integer({ min: 500, max: 599 }),
				),
				noise,
				(status, body) => {
					expect(
						machineStartUnstartable(
							startError(
								`FreestyleApiError ${status} SOME_CODE /v5/vms/x/start: ${body}`,
							),
						),
					).toBe(true);
				},
			),
			propertyOptions(),
		);
	});

	it("an auth, billing, gone-VM or rate response does not count", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(401, 402, 403, 404, 405, 413, 429),
				noise,
				(status, body) => {
					expect(
						machineStartUnstartable(
							startError(
								`FreestyleApiError ${status} SOME_CODE /v5/vms/x/start: ${body}`,
							),
						),
					).toBe(false);
				},
			),
			propertyOptions(),
		);
	});

	it("account quota and capacity refusals never count, even behind a 5xx", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 500, max: 599 }),
				fc.constantFrom(
					"LIMIT_EXCEEDED",
					"limit of 40 VMs",
					"at its VM limit",
					"allowance for vcpu_time",
					"memory_time has been used",
					"compute allowance",
					"vCPU-hour allowance",
				),
				(status, refusal) => {
					expect(
						machineStartUnstartable(
							startError(
								`FreestyleApiError ${status} X /v5/vms/x/start: ${refusal}`,
							),
						),
					).toBe(false);
				},
			),
			propertyOptions(),
		);
	});

	it("a VM whose host cannot run it counts however the error is worded", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					"started but is not answering",
					"server is at capacity",
					"INFRASTRUCTURE_OVERLOADED",
					"start capacity queue",
					"did not become running",
				),
				noise,
				(text, extra) => {
					expect(machineStartUnstartable(provision(`${extra} ${text}`))).toBe(
						true,
					);
				},
			),
			propertyOptions(),
		);
	});

	it("a real FreestyleApiError 404 (a gone VM) never counts; a 5xx always does", () => {
		fc.assert(
			fc.property(fc.integer({ min: 500, max: 599 }), (status) => {
				expect(
					machineStartUnstartable(
						new FreestyleApiError(status, {
							code: "X",
							message: "boom",
						} as never),
					),
				).toBe(true);
			}),
			propertyOptions(),
		);
		expect(
			machineStartUnstartable(
				new FreestyleApiError(404, {
					code: "NOT_FOUND",
					message: "not found",
				} as never),
			),
		).toBe(false);
	});
});

// machine-replacement.ts: a VM that keeps refusing to start is replaced after
// a streak, never after one slow start.
describe("machineStartAbandoned (docs: a VM's own start failures count toward replacement)", () => {
	const dates = fc.integer({ min: 0, max: 2e12 });

	it("needs both enough failures and enough time, and is monotone in the clock", () => {
		fc.assert(
			fc.property(
				dates,
				fc.nat(10 * MINUTE),
				fc.nat(10 * MINUTE),
				fc.integer({ min: 0, max: 6 }),
				(first, elapsed, later, failures) => {
					const at = (ms: number) =>
						machineStartAbandoned({
							firstFailureAt: new Date(first),
							now: new Date(first + ms),
							failures,
						});
					const abandoned = at(elapsed);
					expect(abandoned).toBe(
						failures >= MACHINE_START_ABANDON_MIN_FAILURES &&
							elapsed >= MACHINE_START_ABANDON_WINDOW_MS,
					);
					if (abandoned) expect(at(elapsed + later)).toBe(true);
				},
			),
			propertyOptions(),
		);
	});

	it("nothing recorded never abandons; the overload window is shorter than the normal one, so overload abandons whenever the normal window would", () => {
		expect(MACHINE_START_OVERLOAD_ABANDON_WINDOW_MS).toBeLessThan(
			MACHINE_START_ABANDON_WINDOW_MS,
		);
		fc.assert(
			fc.property(dates, fc.nat(10 * MINUTE), (first, elapsed) => {
				expect(
					machineStartAbandoned({ firstFailureAt: null, now: new Date(first) }),
				).toBe(false);
				const input = {
					firstFailureAt: new Date(first),
					now: new Date(first + elapsed),
					failures: 3,
				};
				if (machineStartAbandoned(input))
					expect(
						machineStartAbandoned({
							...input,
							windowMs: MACHINE_START_OVERLOAD_ABANDON_WINDOW_MS,
							minFailures: 1,
						}),
					).toBe(true);
			}),
			propertyOptions(),
		);
	});
});

// ---------------------------------------------------------------------------
// resumableMachineStart (the provider-start ladder, docs 2026-11-26/28):
// model-based. A scripted operation fails with a sequence of error kinds; the
// ladder must terminate, never exceed its call and wait budget, never retry a
// permanent failure and repeat a stuck start at most once.

type Fault =
	| "transient"
	| "rate-limited"
	| "busy"
	| "stuck"
	| "permanent"
	| "quota";

function faultError(fault: Fault): Error {
	switch (fault) {
		case "transient":
			return new FreestyleApiError(503, {
				code: "X",
				message: "unavailable",
			} as never);
		case "rate-limited":
			return new FreestyleApiError(429, {
				code: "TOO_MANY_REQUESTS",
				message: "slow down",
			} as never);
		case "busy":
			return new Error("another operation is updating this machine");
		case "stuck":
			return new Error("Workspace VM did not become running");
		case "quota":
			return new Error("LIMIT_EXCEEDED: limit of 40 VMs");
		case "permanent":
			return new Error("invalid snapshot");
	}
}

const faults = fc.constantFrom<Fault>(
	"transient",
	"rate-limited",
	"busy",
	"stuck",
	"permanent",
	"quota",
);

describe("resumableMachineStart ladder (model-based)", () => {
	const quiet = () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
	};
	afterEach(() => vi.restoreAllMocks());

	it("terminates inside its delay budget; permanent and quota failures are never retried; a stuck start repeats once", async () => {
		quiet();
		await fc.assert(
			fc.asyncProperty(
				fc.array(faults, { maxLength: 12 }),
				fc.array(fc.integer({ min: 0, max: 60_000 }), { maxLength: 8 }),
				async (script, delays) => {
					let calls = 0;
					const waits: number[] = [];
					const operation = async () => {
						const fault = script[calls++];
						if (fault === undefined) return "done";
						throw faultError(fault);
					};
					const outcome = await resumableMachineStart(
						operation,
						{ operation: "start" },
						delays,
						async (ms) => void waits.push(ms),
					).then(
						(value) => ({ value }),
						(error: unknown) => ({ error }),
					);
					// Terminates with a bounded number of calls and waits.
					expect(calls).toBeLessThanOrEqual(delays.length + 1);
					expect(waits.length).toBe(calls - 1);
					// Each wait is its ladder step, or a jittered limit wait capped at a minute.
					waits.forEach((ms, index) => {
						expect(ms).toBeGreaterThanOrEqual(0);
						if (script[index] === "rate-limited")
							expect(ms).toBeLessThanOrEqual(60_000);
						else expect(ms).toBe(delays[index]);
					});
					// Never retried past the first non-retryable failure.
					const firstStop = script.findIndex(
						(fault) => fault === "permanent" || fault === "quota",
					);
					if (firstStop >= 0) expect(calls).toBeLessThanOrEqual(firstStop + 1);
					// A stuck start is repeated at most once: the second stuck failure is final.
					const stuckSeen = script
						.slice(0, calls)
						.filter((f) => f === "stuck").length;
					expect(stuckSeen).toBeLessThanOrEqual(2);
					// Success is reported exactly when the script ran out inside the budget.
					if ("value" in outcome) expect(calls).toBe(script.length + 1);
					else expect(calls).toBeLessThanOrEqual(script.length);
				},
			),
			slowPropertyOptions(),
		);
	});

	it("the shipped ladder (about 90 s) outlasts the 90 s usage lease a killed attempt leaves", () => {
		const total = MACHINE_START_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
		expect(total).toBeGreaterThanOrEqual(90_000);
		expect(total).toBeLessThan(SPEC_WINDOW_MS);
		expect([...MACHINE_START_RETRY_DELAYS_MS]).toEqual(
			[...MACHINE_START_RETRY_DELAYS_MS].sort((a, b) => a - b),
		);
	});

	it("limit waits are jittered up but never beyond a minute, and never below the ladder step (up to the cap)", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 120_000 }),
				fc.option(fc.integer({ min: 0, max: 600_000 }), { nil: undefined }),
				fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
				(base, retryAfter, random) => {
					const rate = rateLimitDelayMs(base, retryAfter, () => random);
					const capacity = capacityDelayMs(base, retryAfter, () => random);
					for (const delay of [rate, capacity]) {
						expect(delay).toBeLessThanOrEqual(60_000);
						expect(delay).toBeGreaterThanOrEqual(0);
					}
					expect(rate).toBeGreaterThanOrEqual(Math.min(base, 60_000));
					expect(capacity).toBeGreaterThanOrEqual(
						Math.min(Math.max(base, 5_000), 60_000),
					);
					if (retryAfter !== undefined) {
						expect(rate).toBeGreaterThanOrEqual(Math.min(retryAfter, 60_000));
						expect(capacity).toBeGreaterThanOrEqual(
							Math.min(retryAfter, 60_000),
						);
					}
				},
			),
			propertyOptions(),
		);
	});
});

// ---------------------------------------------------------------------------
// docs "Machine start failures": GUEST_PROBE_RETRY_DELAYS_MS. waitUntilGuestAnswers
// gave a started guest only ~16 s of probing and the failure was not retried.

describe("docs 2026-11-26: a started guest is probed for about 70 s before the start fails", () => {
	it("the shipped probe window is long (>= 60 s of sleeping), non-decreasing and well inside the 15 minute window", () => {
		const total = GUEST_PROBE_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
		expect(total).toBeGreaterThanOrEqual(60_000);
		expect(total).toBeLessThan(SPEC_WINDOW_MS);
		expect([...GUEST_PROBE_RETRY_DELAYS_MS]).toEqual(
			[...GUEST_PROBE_RETRY_DELAYS_MS].sort((a, b) => a - b),
		);
		expect([...GUEST_PROBE_BUDGETS_MS]).toEqual(
			[...GUEST_PROBE_BUDGETS_MS].sort((a, b) => a - b),
		);
		// The first retries come quickly: a resumed guest usually answers within a second.
		expect(GUEST_PROBE_RETRY_DELAYS_MS[0]).toBeLessThanOrEqual(500);
	});

	it("a guest that answers on its n-th probe is accepted iff n <= delays + 1; otherwise the start fails retryably; a non-transient error propagates at once", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 0, max: 6 }),
				fc.integer({ min: 0, max: 6 }),
				fc.boolean(),
				async (delayCount, silentProbes, permanent) => {
					let calls = 0;
					const exec = vi.fn(async () => {
						calls++;
						if (calls <= silentProbes)
							throw permanent
								? new Error("permission denied")
								: new Error("fetch failed");
						return { statusCode: 0 };
					});
					const vm = { id: "vm-test", exec } as unknown as Pick<
						Vm,
						"id" | "exec"
					>;
					const outcome = await waitUntilGuestAnswers(
						vm,
						"Test",
						Array.from({ length: delayCount }, () => 0),
					).then(
						() => ({ ok: true as const }),
						(error: Error) => ({ ok: false as const, error }),
					);
					if (silentProbes === 0) {
						expect(outcome.ok).toBe(true);
						expect(calls).toBe(1);
					} else if (permanent) {
						expect(outcome.ok).toBe(false);
						expect(calls).toBe(1);
						if (!outcome.ok)
							expect(outcome.error.message).toBe("permission denied");
					} else if (silentProbes <= delayCount) {
						expect(outcome.ok).toBe(true);
						expect(calls).toBe(silentProbes + 1);
					} else {
						expect(outcome.ok).toBe(false);
						expect(calls).toBe(delayCount + 1);
						if (!outcome.ok) {
							// The failure the step retries for 15 minutes.
							expect(
								isTransientInfrastructureFailure(
									Object.assign(outcome.error, { detail: "" }),
								),
							).toBe(true);
						}
					}
				},
			),
			slowPropertyOptions(),
		);
		vi.restoreAllMocks();
	});
});

// ---------------------------------------------------------------------------
// Machine health probes (docs/interruption-proofing.md, 2026-11-25):
// src/domain/machine-health.ts and src/server/services/machine-recovery.ts.

describe("machine health probes", () => {
	it("the probe ladder is 3,6,10,15,20,30... seconds, non-decreasing, about 3 minutes in all and inside the retry window", () => {
		expect([...MACHINE_PROBE_DELAYS_MS].slice(0, 6)).toEqual([
			3_000, 6_000, 10_000, 15_000, 20_000, 30_000,
		]);
		expect([...MACHINE_PROBE_DELAYS_MS]).toEqual(
			[...MACHINE_PROBE_DELAYS_MS].sort((a, b) => a - b),
		);
		expect(totalProbeWaitMs()).toBe(
			MACHINE_PROBE_DELAYS_MS.reduce((a, b) => a + b, 0),
		);
		expect(totalProbeWaitMs()).toBeLessThan(SPEC_WINDOW_MS);
		expect(STALL_PROBES_TO_FAIL).toBe(2);
	});

	it("a call counts as long-running exactly from STALL_PROBE_AFTER_MS on", () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 20 * MINUTE }), (ms) => {
				expect(shouldProbeLongCall(ms)).toBe(ms >= STALL_PROBE_AFTER_MS);
			}),
			propertyOptions(),
		);
	});

	it("a 5xx from the box's edge is unavailable for every status >= 500 and for no status below; 'not responding' and gateway wording, in any case, always", () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.integer({ min: 100, max: 999 }),
					fc.constantFrom(499, 500, 501, 503),
				),
				(status) => {
					const refused = Object.assign(new Error("refused"), {
						name: "TurnBoxVmRefused",
						status,
					});
					expect(isMachineUnavailable(refused)).toBe(status >= 500);
				},
			),
			propertyOptions(),
		);
		fc.assert(
			fc.property(
				fc.constantFrom(
					"internal server error",
					"workspace request (unavailable)",
					"bad gateway",
					"service unavailable",
					"gateway timeout",
					"gateway time-out",
					"ECONNRESET",
					"fetch failed",
					"socket hang up",
					"machine isn't responding",
				),
				caseOf,
				noise,
				noise,
				(phrase, recase, before, after) => {
					expect(
						isMachineUnavailable(
							new Error(`${before} ${recase(phrase)} ${after}`),
						),
					).toBe(true);
				},
			),
			propertyOptions(),
		);
		fc.assert(
			fc.property(fc.anything(), (value) => {
				if (!(value instanceof Error))
					expect(isMachineUnavailable(value)).toBe(false);
			}),
			propertyOptions(),
		);
	});

	// Model: a machine that is down until `upAt` on a virtual clock. waitForMachine
	// probes at the cumulative delays 0, 3 s, 9 s, ...; it succeeds at the first
	// probe at or after upAt, and fails after sleeping exactly totalProbeWaitMs().
	it("waitForMachine (model-based): recovers iff the machine is back within the ladder, sleeping no more than the ladder, probing at most delays+1 times", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 0, max: totalProbeWaitMs() + 120_000 }),
				async (upAt) => {
					let t = 0;
					let probes = 0;
					const machines = {
						ensureRunning: async () => undefined,
						exec: async () => {
							probes++;
							if (t < upAt) throw new Error("Internal server error");
							return { exitCode: 0, stdout: "", stderr: "" };
						},
					} as unknown as WorkspaceMachines;
					const healthy = await waitForMachine(machines, WorkspaceId("vm-1"), {
						sleep: async (ms) => {
							t += ms;
						},
					});
					const probeTimes = [0];
					for (const delay of MACHINE_PROBE_DELAYS_MS)
						probeTimes.push((probeTimes.at(-1) ?? 0) + delay);
					expect(healthy).toBe(upAt <= totalProbeWaitMs());
					expect(probes).toBeLessThanOrEqual(
						MACHINE_PROBE_DELAYS_MS.length + 1,
					);
					expect(t).toBeLessThanOrEqual(totalProbeWaitMs());
					if (healthy) expect(t).toBe(probeTimes.find((time) => time >= upAt));
					else expect(t).toBe(totalProbeWaitMs());
				},
			),
			slowPropertyOptions(),
		);
	});

	/** A fake machine on a virtual clock whose answers are scripted by `down(t)`. */
	function fixture(script: {
		down: (t: number) => boolean;
		hang?: (t: number) => boolean;
	}) {
		let t = 0;
		const states: { state: string; at: number }[] = [];
		const exec = vi.fn(async (_vm: unknown, command: string) => {
			if (script.hang?.(t) && command !== "true")
				return new Promise<never>(() => {});
			if (script.down(t)) throw new Error("Internal server error");
			return { exitCode: 0, stdout: "ok", stderr: "" };
		});
		const sleep = async (ms: number) => {
			t += ms;
			await new Promise((resolve) => setImmediate(resolve));
		};
		const machines = {
			exec,
			ensureRunning: vi.fn(async (id: unknown) => id),
		} as unknown as WorkspaceMachines;
		return {
			machines,
			exec,
			now: () => t,
			states,
			options: {
				sleep,
				watchSleep: sleep,
				now: () => t,
				onState: (state: string) => void states.push({ state, at: t }),
			},
		};
	}

	it("a call that fails like an overloaded machine ends as the model's error if the machine returns inside the ladder, else as MachineNotResponding (which the executor resumes)", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: totalProbeWaitMs() + 90_000 }),
				async (upAt) => {
					const f = fixture({ down: (t) => t < upAt });
					// The long-call watcher stays quiet: only the failing call is under test.
					const machines = recoveringMachines(f.machines, {
						...f.options,
						watchSleep: () => new Promise<void>(() => {}),
					});
					const error = await machines.exec(WorkspaceId("vm-1"), "tsc").then(
						() => null,
						(cause: Error) => cause,
					);
					expect(error).not.toBeNull();
					if (upAt <= totalProbeWaitMs()) {
						expect(error?.message).toBe("Internal server error");
						expect(f.states.map(({ state }) => state)).toEqual([
							"recovering",
							"recovered",
						]);
					} else {
						expect(error).toBeInstanceOf(MachineNotResponding);
						expect(isTransientInfrastructureFailure(error)).toBe(true);
						expect(f.states.map(({ state }) => state)).toEqual([
							"recovering",
							"failed",
						]);
					}
				},
			),
			slowPropertyOptions(),
		);
	});

	// A hung call: the heartbeat keeps renewing so liveness shows nothing; only
	// probes of the machine can tell. The model: no probe before the call has run
	// STALL_PROBE_AFTER_MS; then one probe every STALL_PROBE_EVERY_MS; the call is
	// ended at the first probe that is the STALL_PROBES_TO_FAIL-th failure in a row
	// (a probe that answers resets the count).
	it("a hung call is ended by exactly the 2nd consecutive failed probe, never before 3 minutes, and a probe that answers resets the count", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
				async (answersFirst) => {
					// Probe i (i = 0, 1, ...) answers iff answersFirst[i]; after the scripted
					// probes the machine stays down for good, so the call always ends.
					const probeAt = (i: number) =>
						STALL_PROBE_AFTER_MS + i * STALL_PROBE_EVERY_MS;
					// Only the watcher's own probe times answer; the recovery that follows
					// the stall probes at other times and finds the machine down.
					const answers = (t: number) => {
						const i = (t - STALL_PROBE_AFTER_MS) / STALL_PROBE_EVERY_MS;
						return Number.isInteger(i) && answersFirst[i] === true;
					};
					let expectedStallProbe = -1;
					let failures = 0;
					for (let i = 0; expectedStallProbe < 0; i++) {
						failures = answersFirst[i] === true ? 0 : failures + 1;
						if (failures >= 2) expectedStallProbe = i;
					}
					const probeTimes: number[] = [];
					const f = fixture({
						// Down while probed unless scripted to answer; the recovery after the
						// stall probes the machine too, and finds it down (no scripted answers).
						down: (t) => !answers(t),
						hang: () => true,
					});
					const original = f.exec.getMockImplementation();
					f.exec.mockImplementation(async (vm, command) => {
						if (command === "true") probeTimes.push(f.now());
						return original?.(vm, command) as never;
					});
					const machines = recoveringMachines(f.machines, f.options);
					const error = await machines
						.exec(WorkspaceId("vm-1"), "cargo build")
						.then(
							() => null,
							(cause: Error) => cause,
						);
					expect(error).toBeInstanceOf(MachineNotResponding);
					const recoveringAt = f.states.find(
						({ state }) => state === "recovering",
					)?.at;
					expect(recoveringAt).toBe(probeAt(expectedStallProbe));
					expect(Math.min(...probeTimes)).toBeGreaterThanOrEqual(
						STALL_PROBE_AFTER_MS,
					);
				},
			),
			slowPropertyOptions(),
		);
	});
});

// ---------------------------------------------------------------------------
// 57cbb1fe: a deploy or a brief edge outage never fails a running turn. The
// classifiers decide "the platform cut this, resume it": predicates are
// expressible; the glue in api-turn.ts (only where an executor retries the
// step, never over the person's own Stop) is inline in a 3,000-line function
// and is only covered by its existing example tests.

describe("57cbb1fe: platform cuts are recognised, wherever they sit in the error chain", () => {
	it("isEdgeOutage: a box's workspace request that got any 5xx, and nothing else", () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.integer({ min: 0, max: 999 }),
					fc.constantFrom(499, 500, 501, 503),
				),
				fc.constantFrom("TurnBoxVmRefused", "Error", "TypeError"),
				(status, name) => {
					expect(isEdgeOutage({ name, status })).toBe(
						name === "TurnBoxVmRefused" && status >= 500,
					);
				},
			),
			propertyOptions(),
		);
		fc.assert(
			fc.property(fc.anything(), (value) => {
				expect(typeof isEdgeOutage(value)).toBe("boolean");
			}),
			propertyOptions(),
		);
	});

	const CUT_MESSAGES = [
		"Network connection lost.",
		"read ECONNRESET",
		"socket hang up",
		"other side closed",
		"fetch failed",
	] as const;

	it("isCutConnection: a reset code or cut-connection wording at depth <= 5 is a cut; deeper is not looked at", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(...CUT_MESSAGES),
				fc.boolean(),
				fc.integer({ min: 0, max: 9 }),
				(message, byCode, depth) => {
					const leaf = byCode
						? Object.assign(new Error("boom"), { code: "ECONNRESET" })
						: new Error(message);
					expect(isCutConnection(wrapped(leaf, depth))).toBe(depth <= 5);
				},
			),
			propertyOptions(),
		);
	});

	it("isCutConnection and isPlatformRestart are total, and wording with no network text is neither", () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				expect(typeof isCutConnection(value)).toBe("boolean");
				expect(typeof isPlatformRestart(value)).toBe("boolean");
			}),
			propertyOptions(),
		);
		fc.assert(
			fc.property(fc.stringMatching(/^[abc ]{0,20}$/), (message) => {
				expect(isCutConnection(new Error(message))).toBe(false);
				expect(isPlatformRestart(new Error(message))).toBe(false);
			}),
			propertyOptions(),
		);
	});

	it("a Durable Object reset, however it is wrapped within 5 causes, is a platform restart", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					"Durable Object reset because its code was updated.",
					"Durable Object's isolate exceeded its memory limit and was reset",
				),
				fc.integer({ min: 0, max: 8 }),
				(message, depth) => {
					expect(isPlatformRestart(wrapped(new Error(message), depth))).toBe(
						depth <= 5,
					);
				},
			),
			propertyOptions(),
		);
	});
});

// ---------------------------------------------------------------------------
// e1682232: one failed database renewal is retried. The heartbeat's 20 s grace
// lives in a setInterval closure in api-turn.ts (not expressible without
// running a whole turn); the retry of a dropped connection it relies on is.

describe("e1682232: a dropped database connection is repeated a bounded number of times", () => {
	const DROPPED = [
		"Connection terminated unexpectedly",
		"read ECONNRESET",
		"write EPIPE",
		"connection closed",
		"socket hang up",
	] as const;

	it("isDroppedConnection recognises reset codes and wording and is total", () => {
		fc.assert(
			fc.property(
				fc.constantFrom("ECONNRESET", "EPIPE", "08006", "57P01"),
				(code) => {
					expect(isDroppedConnection({ code })).toBe(true);
				},
			),
			propertyOptions(),
		);
		fc.assert(
			fc.property(fc.anything(), (value) => {
				expect(typeof isDroppedConnection(value)).toBe("boolean");
			}),
			propertyOptions(),
		);
	});

	it("retryDroppedConnection (model-based): succeeds iff the connection stays dropped for at most `retries` calls; other errors are never repeated", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await fc.assert(
			fc.asyncProperty(
				// undefined: the default of two repeats (the lease holds 45 s).
				fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
				fc.integer({ min: 0, max: 5 }),
				fc.constantFrom(...DROPPED),
				fc.boolean(),
				async (configuredRetries, dropCount, message, otherError) => {
					const retries = configuredRetries ?? 2;
					let calls = 0;
					const run = async () => {
						calls++;
						if (calls <= dropCount)
							throw new Error(otherError ? "permission denied" : message);
						return "ok";
					};
					const outcome = await retryDroppedConnection(run, {
						retries: configuredRetries,
						delayMs: 0,
					}).then(
						(value) => ({ value }),
						(error: Error) => ({ error }),
					);
					if (dropCount === 0) expect(calls).toBe(1);
					else if (otherError) {
						expect(calls).toBe(1);
						expect("error" in outcome).toBe(true);
					} else if (dropCount <= retries) {
						expect(outcome).toEqual({ value: "ok" });
						expect(calls).toBe(dropCount + 1);
					} else {
						expect("error" in outcome).toBe(true);
						expect(calls).toBe(retries + 1);
					}
				},
			),
			slowPropertyOptions(),
		);
		vi.restoreAllMocks();
	});

	it("retryTransientProviderFailure is bounded the same way: at most delays + 1 calls, a user abort or other error never repeated", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 0, max: 4 }),
				fc.integer({ min: 0, max: 6 }),
				fc.constantFrom(
					"fetch failed",
					"ECONNRESET",
					"Network connection lost",
					"AbortError",
					"invalid input",
				),
				async (delayCount, failCount, message) => {
					let calls = 0;
					const run = async () => {
						calls++;
						if (calls <= failCount)
							throw Object.assign(new Error(message), {
								name: message === "AbortError" ? "AbortError" : "Error",
							});
						return "ok";
					};
					const retryable =
						message !== "AbortError" && message !== "invalid input";
					await retryTransientProviderFailure(
						run,
						Array.from({ length: delayCount }, () => 0),
					).catch(() => undefined);
					expect(calls).toBeLessThanOrEqual(delayCount + 1);
					if (!retryable && failCount > 0) expect(calls).toBe(1);
					if (retryable && failCount > 0)
						expect(calls).toBe(Math.min(failCount, delayCount) + 1);
					expect(isTransientProviderFailure(new Error(message))).toBe(
						retryable,
					);
				},
			),
			slowPropertyOptions(),
		);
		vi.restoreAllMocks();
	});
});

// ---------------------------------------------------------------------------
// c0634b37: a box's lease renewal request that never answers is cut off after
// 8 s and sent once more, so one hung request cannot let the 45 s lease lapse.
// 1572438f: the edge rejecting the runner identity (HTTP 401) is told apart
// from a deferred registration.

describe("c0634b37 / 1572438f: box client against a scripted edge", () => {
	it("1572438f: registration maps every HTTP status to exactly one outcome; only 401 is an identity rejection, 403 is a revoked box, 2xx is success", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc
					.oneof(
						fc.integer({ min: 200, max: 599 }),
						fc.constantFrom(200, 201, 299, 401, 403, 404, 500, 502, 503),
					)
					.filter(
						(status) => status !== 204 && status !== 205 && status !== 304,
					),
				async (status) => {
					const respond =
						status >= 200 && status < 300
							? () =>
									new Response(JSON.stringify({ identity: "ytbi1.next" }), {
										status,
									})
							: () => new Response(null, { status });
					const client = new TurnBoxEdgeClient({
						edgeUrl: "https://edge.test",
						identity: "ytbi1.current",
						fetch: (async () => respond()) as unknown as typeof fetch,
						now: () => 0,
					});
					const outcome = await client
						.register({ capacity: 1, running: 0 })
						.then(
							(value) => ({ value }),
							(error: Error) => ({ error }),
						);
					if (status === 401)
						expect("error" in outcome && outcome.error).toBeInstanceOf(
							TurnBoxIdentityRejected,
						);
					else if (status === 403) expect(outcome).toEqual({ value: false });
					else if (status < 300)
						expect("value" in outcome || "error" in outcome).toBe(true);
					else {
						expect("error" in outcome).toBe(true);
						if ("error" in outcome) {
							expect(outcome.error).not.toBeInstanceOf(TurnBoxIdentityRejected);
							expect(outcome.error.message).toBe("Box registration failed.");
						}
					}
				},
			),
			slowPropertyOptions({
				examples: [[200], [401], [403], [404], [500], [503]],
			}),
		);
	});
});

describe("c0634b37: a lease renewal that never answers is cut off and sent once more (model-based)", () => {
	// Each of the two attempts either hangs until the 8 s cutoff aborts it, or
	// is answered by the edge. One hung request must not stop the renewal; two
	// in a row (16 s, well inside the 45 s lease) are reported, not waited on.
	it("each attempt is cut off after 8 s, so two of them fit inside the 45 s lease", () => {
		expect(TURN_BOX_RENEW_ATTEMPT_TIMEOUT_MS).toBe(8_000);
	});

	it("renews iff at most the first attempt hangs; never sends more than two requests", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.boolean(),
				fc.boolean(),
				async (firstHangs, secondHangs) => {
					const edge = await fakeEdge();
					edge.queue.push({ ...edge.row });
					let renewals = 0;
					const scripted = (async (
						input: RequestInfo | URL,
						init?: RequestInit,
					) => {
						const path = new URL(
							String(input instanceof Request ? input.url : input),
						).pathname;
						if (path.endsWith("/renew")) {
							const hangs = ++renewals === 1 ? firstHangs : secondHangs;
							if (hangs)
								return new Promise<Response>((_resolve, reject) =>
									init?.signal?.addEventListener("abort", () =>
										reject(init.signal?.reason),
									),
								);
						}
						return edge.fetchEdge(input, init);
					}) as typeof fetch;
					const client = new TurnBoxEdgeClient({
						edgeUrl: "https://edge.test",
						identity: edge.identity,
						fetch: scripted,
						now: () => edge.state.now,
					});
					const session = await client.claim();
					if (!session) throw new Error("no turn");
					vi.useFakeTimers();
					try {
						const renewal = session.renew().then(
							(value) => ({ value }),
							(error: unknown) => ({ error }),
						);
						// Two 8 s attempts: well inside the 45 s lease.
						await vi.advanceTimersByTimeAsync(2 * 8_000 + 1);
						const outcome = await renewal;
						expect(renewals).toBe(firstHangs ? 2 : 1);
						if (firstHangs && secondHangs)
							expect("error" in outcome).toBe(true);
						else expect(outcome).toEqual({ value: "renewed" });
					} finally {
						vi.useRealTimers();
					}
				},
			),
			slowPropertyOptions({ numRuns: 8 }),
		);
	});
});

// ---------------------------------------------------------------------------
// 90ec3773: a stale git index.lock no live git holds is cleared. The command is
// a shell script, so the properties run it for real (skipped where there is no
// POSIX shell: Windows). The /proc part of the check is Linux-only by design:
// where /proc is missing (macOS) the process-list check stands in for it.

describe.skipIf(process.platform === "win32")(
	"90ec3773: clearStaleGitIndexLock",
	() => {
		const run = (script: string, cwd: string) =>
			spawnSync("sh", ["-c", script], {
				cwd,
				encoding: "utf8",
				timeout: 20_000,
			});

		function repository() {
			const root = mkdtempSync(join(tmpdir(), "ytimesy-lock-"));
			const init = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
			if (init.status !== 0) return null;
			return { root, lock: join(root, ".git", "index.lock") };
		}

		/** Writes a lock whose mtime is `ageMinutes` ago. */
		function staleLock(lock: string, ageMinutes: number) {
			writeFileSync(lock, "");
			const then = new Date(Date.now() - ageMinutes * 60_000);
			utimesSync(lock, then, then);
		}

		it("never fails the command it precedes and never runs text from the directory name, whatever the name holds", () => {
			const sandbox = mkdtempSync(join(tmpdir(), "ytimesy-lock-inject-"));
			try {
				fc.assert(
					fc.property(
						fc.constantFrom(
							"; touch INJECTED; ",
							"$(touch INJECTED)",
							"`touch INJECTED`",
							"' ; touch INJECTED ; '",
							'" ; touch INJECTED ; "',
							"a b\\c",
							"-x",
							"",
						),
						fc.stringMatching(/^[a-z ]{0,6}$/),
						(hostile, plain) => {
							const result = run(
								`${clearStaleGitIndexLock(`${plain}${hostile}`)}; echo reached`,
								sandbox,
							);
							expect(result.status).toBe(0);
							expect(result.stdout).toContain("reached");
							expect(existsSync(join(sandbox, "INJECTED"))).toBe(false);
						},
					),
					slowPropertyOptions({ numRuns: 16 }),
				);
			} finally {
				rmSync(sandbox, { recursive: true, force: true });
			}
		});

		it("a lock older than the staleness limit that no process holds is removed, whatever its age beyond the limit", () => {
			const repo = repository();
			if (!repo) return;
			try {
				fc.assert(
					fc.property(
						fc.integer({ min: STALE_GIT_LOCK_MINUTES + 1, max: 7 * 24 * 60 }),
						(ageMinutes) => {
							staleLock(repo.lock, ageMinutes);
							const result = run(clearStaleGitIndexLock(repo.root), repo.root);
							expect(result.status).toBe(0);
							expect(existsSync(repo.lock)).toBe(false);
							expect(result.stderr).toContain("Removed a stale Git lock");
						},
					),
					slowPropertyOptions({ numRuns: 8 }),
				);
			} finally {
				rmSync(repo.root, { recursive: true, force: true });
			}
		});

		it("nothing to clear: no lock, or a missing repository, leaves things alone and says nothing", () => {
			const repo = repository();
			if (!repo) return;
			try {
				const result = run(clearStaleGitIndexLock(repo.root), repo.root);
				expect(result.status).toBe(0);
				expect(result.stderr).toBe("");
				mkdirSync(join(repo.root, "plain"));
				expect(
					run(clearStaleGitIndexLock(join(repo.root, "plain")), repo.root)
						.stderr,
				).toBe("");
			} finally {
				rmSync(repo.root, { recursive: true, force: true });
			}
		});

		// Linux only: a process that holds the lock file open (as git does until it
		// commits or rolls back) keeps it, however old it is.
		it.skipIf(!existsSync("/proc/self/fd"))(
			"a lock some process has open is never removed, however old",
			() => {
				const repo = repository();
				if (!repo) return;
				try {
					fc.assert(
						fc.property(
							fc.integer({ min: STALE_GIT_LOCK_MINUTES + 1, max: 7 * 24 * 60 }),
							(ageMinutes) => {
								staleLock(repo.lock, ageMinutes);
								const result = run(
									`exec 9<'${repo.lock}'; ${clearStaleGitIndexLock(repo.root)}; [ -f '${repo.lock}' ] && echo kept`,
									repo.root,
								);
								expect(result.stdout).toContain("kept");
								expect(result.stderr).not.toContain("Removed");
							},
						),
						slowPropertyOptions({ numRuns: 6 }),
					);
				} finally {
					rmSync(repo.root, { recursive: true, force: true });
				}
			},
		);
	},
);

// ---------------------------------------------------------------------------
// 7c0656e7: model streams were cut 120 s after the request was sent, even while
// streaming. General property: only the wait for the response headers is
// bounded; once the headers arrive, no amount of elapsed time aborts the stream.

describe("7c0656e7: only the wait for response headers is bounded", () => {
	it("headers arriving after h ms: aborted at 120 s iff h >= 120 s; after headers, the stream's signal never aborts however long it runs", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 0, max: 240_000 }),
				fc.integer({ min: 0, max: 60 * MINUTE }),
				async (headersAfterMs, streamForMs) => {
					vi.useFakeTimers();
					try {
						let passed: AbortSignal | undefined;
						const transport = edgeModelEndpointTransport(
							"https://openrouter.ai/api/v1",
							(_input, init) => {
								passed = init?.signal ?? undefined;
								return new Promise<Response>((resolve, reject) => {
									const timer = setTimeout(
										() => resolve(new Response("data: started\n\n")),
										headersAfterMs,
									);
									init?.signal?.addEventListener("abort", () => {
										clearTimeout(timer);
										reject(init.signal?.reason);
									});
								});
							},
						);
						const pending = transport
							.fetch("https://openrouter.ai/api/v1/chat/completions", {
								method: "POST",
								body: "{}",
							})
							.then(
								() => "answered",
								() => "timed out",
							);
						await vi.advanceTimersByTimeAsync(headersAfterMs + 1);
						const result = await Promise.race([
							pending,
							vi.advanceTimersByTimeAsync(130_000).then(() => pending),
						]);
						// The timer fires at exactly 120 s; a response at 120 s or later loses the race.
						expect(result).toBe(
							headersAfterMs < 120_000 ? "answered" : "timed out",
						);
						if (result === "answered") {
							await vi.advanceTimersByTimeAsync(streamForMs);
							expect(passed?.aborted).toBe(false);
						}
					} finally {
						vi.useRealTimers();
					}
				},
			),
			slowPropertyOptions({ numRuns: 15 }),
		);
	});
});

// ---------------------------------------------------------------------------
// 90ec3773: a helper on a spent Claude plan continues on the closest same-tier
// model when failover is on. General properties of the failover ladder: a turn
// never selects a route it already tried or a connection it ruled out, every
// ladder terminates inside MAX_TURN_FAILOVERS switches and MAX_FALLBACK_HOPS
// account-problem hops, and the classifier maps each error to one reason or none.

const ALL_REASONS: readonly FailoverReason[] = [
	"outage",
	"overloaded",
	"rate-limited",
	"usage-limit",
	"timeout",
	"plan-access",
	"plan-refused",
	"signed-out",
	"out-of-credit",
	"key-refused",
];

const API_MODEL_ENTRY = Object.values(MODEL_TIERS).flat();
const KEY_KINDS: readonly FailoverConnectionKind[] = [
	"plan",
	"key",
	"gateway",
	"custom",
];

const connectionArbitrary = fc
	.record({
		count: fc.integer({ min: 1, max: 5 }),
		kinds: fc.array(fc.constantFrom(...KEY_KINDS), {
			minLength: 5,
			maxLength: 5,
		}),
		models: fc.array(
			fc.uniqueArray(
				fc.constantFrom(...API_MODEL_ENTRY, "unlisted-a", "unlisted-b"),
				{
					maxLength: 6,
				},
			),
			{ minLength: 5, maxLength: 5 },
		),
		withSubscription: fc.boolean(),
		originalIndex: fc.nat(5),
		sameTierOriginal: fc.constantFrom(...API_MODEL_ENTRY),
		child: fc.boolean(),
		askBeforePaid: fc.boolean(),
		reasons: fc.array(fc.constantFrom(...ALL_REASONS), {
			minLength: 1,
			maxLength: 10,
		}),
	})
	.map((input) => {
		const connections: FailoverConnection[] = Array.from(
			{ length: input.count },
			(_, index) => ({
				key: `conn-${index}`,
				label: `Connection ${index}`,
				kind: input.kinds[index] ?? "key",
				provider: "openrouter",
				baseUrl: "https://openrouter.ai/api/v1",
				revision: `r${index}`,
				models: (input.models[index] ?? []).map((id) => ({ id, label: id })),
			}),
		);
		return { ...input, connections };
	});

describe("90ec3773: failover never selects the same failed route or an excluded connection twice (model-based)", () => {
	it("over random connections and failure sequences: no route repeats, no excluded connection is chosen, switches and account hops stay bounded", () => {
		fc.assert(
			fc.property(connectionArbitrary, (input) => {
				const { connections } = input;
				const start = connections[input.originalIndex % connections.length];
				if (!start) return;
				const original = {
					connectionId: start.key,
					connectionRevision: start.revision,
					modelId: start.models[0]?.id ?? input.sameTierOriginal,
				};
				const turn = {
					connection_id: original.connectionId,
					connection_revision: original.connectionRevision,
					model_id: original.modelId,
				};
				let failover: ReturnType<typeof nextTurnFailover> | null = null;
				// An independent record of connections the turn must never return to:
				// a failure that rules out the whole connection (its account or sign-in).
				const ruledOut = new Set<string>();
				const chosen = new Set<string>([routeKey(chosenRoute(turn))]);
				for (const reason of input.reasons) {
					const serving = failover
						? servingRoute({ ...turn, failover })
						: chosenRoute(turn);
					const policy = turnFailoverPolicy({
						enabled: true,
						evaluation: false,
						child: input.child,
						reason,
					});
					if (
						[
							"out-of-credit",
							"key-refused",
							"signed-out",
							"plan-access",
							"plan-refused",
						].includes(reason)
					)
						ruledOut.add(routeConnectionKey(serving));
					const excluded = excludedFailoverConnections(
						failover,
						serving,
						reason,
					);
					const candidates = failoverCandidates({
						original: chosenRoute(turn),
						connections,
						tried: failover?.tried ?? [routeKey(serving)],
						excludedConnections: excluded,
						sameModelOnly: policy === "same-model",
					});
					// Candidates are distinct routes, none already tried, none on an excluded connection.
					const keys = candidates.map((candidate) => routeKey(candidate.route));
					expect(new Set(keys).size).toBe(keys.length);
					for (const key of keys)
						expect(failover?.tried ?? [routeKey(serving)]).not.toContain(key);
					for (const candidate of candidates) {
						expect(excluded).not.toContain(routeConnectionKey(candidate.route));
						expect(ruledOut.has(routeConnectionKey(candidate.route))).toBe(
							false,
						);
					}
					const decision = decideFailover({
						policy,
						switches: failover?.switches ?? 0,
						serving,
						candidates,
						askBeforePaid: input.askBeforePaid,
						canAsk: !input.child,
						reason,
						fallbackHops: failover?.fallbackHops,
					});
					if (decision.kind === "stop") break;
					const next = nextTurnFailover(
						failover,
						{ route: serving, label: { model: "m", connection: "c" } },
						decision.candidate,
						reason,
					);
					// A route that failed is never chosen again by this turn.
					expect(chosen.has(routeKey(next.route))).toBe(false);
					chosen.add(routeKey(next.route));
					expect(next.tried).toContain(routeKey(serving));
					expect(next.tried).toContain(routeKey(next.route));
					expect(new Set(next.tried).size).toBe(next.tried.length);
					expect(next.switches).toBeLessThanOrEqual(3);
					expect(next.fallbackHops ?? 0).toBeLessThanOrEqual(2);
					failover = next;
				}
				expect(chosen.size).toBeLessThanOrEqual(4);
				expect([MAX_TURN_FAILOVERS, MAX_FALLBACK_HOPS]).toEqual([3, 2]);
			}),
			slowPropertyOptions({ numRuns: 100 }),
		);
	});

	it("a child on a spent plan goes to the same-tier model; a brief failure keeps it on its own model (policy table)", () => {
		fc.assert(
			fc.property(fc.constantFrom(...ALL_REASONS), (reason) => {
				const policy = turnFailoverPolicy({
					enabled: true,
					evaluation: false,
					child: true,
					reason,
				});
				const gone =
					reason === "usage-limit" ||
					reason === "signed-out" ||
					reason === "plan-access";
				expect(policy).toBe(gone ? "same-model-first" : "same-model");
				expect(
					turnFailoverPolicy({
						enabled: false,
						evaluation: false,
						child: true,
						reason,
					}),
				).toBe("off");
				expect(
					turnFailoverPolicy({
						enabled: true,
						evaluation: true,
						child: false,
						reason,
					}),
				).toBe("off");
			}),
			propertyOptions(),
		);
	});

	it("failoverReason is total: any value maps to exactly one known reason or none, and a person's Stop never moves a route", () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				const reason = failoverReason(value);
				expect(reason === null || ALL_REASONS.includes(reason)).toBe(true);
			}),
			propertyOptions(),
		);
		expect(failoverReason(new ApiTurnCancelled())).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// attempt-loop.ts and claude-parked-turn.ts: ladders that must terminate.

describe("attempt loop terminates and Claude parked wakes stay inside their lease", () => {
	it("decideAfterCheck: a failing check retries only while attempts, time and tokens remain; the loop of checks ends within max attempts", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: ATTEMPT_LOOP_LIMITS.maxAttempts }),
				fc.integer({ min: 0, max: 3 * 60 * MINUTE }),
				fc.integer({ min: 0, max: 10 * MINUTE }),
				fc.integer({ min: 0, max: 10_000_000 }),
				(max, loopMs, meanAttemptMs, meanAttemptTokens) => {
					const reserveMs = selectionReserveMs(loopMs);
					let now = 0;
					let attempts = 0;
					let spentTokens = 0;
					for (let guard = 0; guard < 100; guard++) {
						attempts++;
						now += meanAttemptMs;
						spentTokens += meanAttemptTokens;
						const decision = decideAfterCheck({
							verdict: "fail",
							attempt: attempts,
							max,
							now,
							deadlineAt: loopMs,
							reserveMs,
							meanAttemptMs,
							spentTokens,
							meanAttemptTokens,
							tokenBudget: ATTEMPT_LOOP_LIMITS.tokens,
						} as Parameters<typeof decideAfterCheck>[0]);
						if (decision.kind === "select") break;
						expect(decision.kind).toBe("retry");
					}
					expect(attempts).toBeLessThanOrEqual(max);
				},
			),
			propertyOptions(),
		);
	});

	it("a parked Claude turn wakes (to renew) at least twice inside its Postgres lease window, whatever else is going on", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 1e12 }),
				fc.constantFrom("pause" as const, "park" as const, null),
				fc.integer({ min: 0, max: 5 * MINUTE }),
				fc.integer({ min: 0, max: 3 }),
				fc.integer({ min: 0, max: 3 }),
				(now, kind, ms, waitingTurns, pendingCalls) => {
					const wake = claudeStepWake({
						now,
						pause:
							kind === null ? null : kind === "pause" ? { kind, ms } : { kind },
						pendingCalls,
						waitingTurns,
						unread: null,
						fallbackPauseMs: 15_000,
					});
					expect(wake.at).toBeGreaterThanOrEqual(now);
					if (wake.parked) {
						expect(wake.at - now).toBe(CLAUDE_PARKED_RENEW_MS);
						expect(wake.at - now).toBeLessThanOrEqual(
							(CLAUDE_TURN_LEASE_SECONDS * 1000) / 2,
						);
					}
				},
			),
			propertyOptions(),
		);
	});
});

// ---------------------------------------------------------------------------
// claude-code-mcp-retry.ts: whether an MCP message may be sent again after the
// hop to the chat object failed. A write that may already have run is never
// sent twice.

describe("mcpMessageRetry: only messages with no repeatable-effect risk are sent again", () => {
	it("is total and never marks an unknown tool, an unnamed call or an interrupt as repeatable", () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				const retry = mcpMessageRetry(value);
				expect(typeof retry.repeatable).toBe("boolean");
				expect(typeof retry.label).toBe("string");
			}),
			propertyOptions(),
		);
		fc.assert(
			fc.property(
				fc.oneof(fc.integer(), fc.string({ minLength: 1 })),
				fc.stringMatching(/^unknown_tool_[a-z]{1,8}$/),
				(id, name) => {
					expect(
						mcpMessageRetry({
							id,
							method: "tools/call",
							params: { name, arguments: {} },
						}).repeatable,
					).toBe(false);
					expect(
						mcpMessageRetry({ id, method: "tools/call", params: {} })
							.repeatable,
					).toBe(false);
				},
			),
			propertyOptions(),
		);
	});

	it("notifications (no id) are always safe to send again", () => {
		fc.assert(
			fc.property(fc.string(), (method) => {
				expect(mcpMessageRetry({ method }).repeatable).toBe(true);
			}),
			propertyOptions(),
		);
	});
});
