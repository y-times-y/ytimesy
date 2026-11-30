// Property tests for how model-step failures are classified: when another
// route may answer, when the same route retries, when the person must act.
//
// Fix commits: 56776267 (stop retrying a spent Codex plan allowance and say
// when it resets), 39c372dc (compact and retry a step the provider rejects
// for its context size), 31356e87 (the harness's own failures are never
// provider failures), df05def1 (failover skips a spent fallback account),
// 96707668 (retry a transient step failure on the same route first),
// e327097e (revoked Codex login), 14746f52 (limit wording first).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	ApiTurnCancelled,
	ClaudeSubscriptionLimitReached,
	CodexEgressUnavailable,
	ContextWindowExhausted,
	contextOverflow,
	HarnessRuntimeFailure,
	SubscriptionUsageLimitReached,
	subscriptionUsageLimitMessage,
	usageLimitReset,
} from "../../src/domain/api-turn-failure";
import {
	failoverReason,
	fallbackAccountReason,
	retriesSameRoute,
	subscriptionLimitResetsAt,
} from "../../src/domain/model-failover-reason";
import { propertyOptions } from "./support";

/** An error wrapped `depth` times, the way SDK retry layers wrap provider errors. */
function wrapped(inner: unknown, depth: number): Error {
	let current = inner;
	for (let i = 0; i < depth; i++)
		current = Object.assign(new Error(`wrapper ${i}`), { cause: current });
	return current as Error;
}
const httpError = (statusCode: number, message = "failed") =>
	Object.assign(new Error(message), { statusCode });

describe("spent Codex plan allowance (56776267)", () => {
	it("a usage_limit_reached body yields its reset time; any other body yields undefined", () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 4_000_000_000 }), (seconds) => {
				const body = JSON.stringify({
					error: { type: "usage_limit_reached", resets_at: seconds },
				});
				expect(usageLimitReset(body)?.getTime()).toBe(seconds * 1000);
				expect(
					usageLimitReset(
						JSON.stringify({
							error: { type: "rate_limit", resets_at: seconds },
						}),
					),
				).toBeUndefined();
			}),
			propertyOptions(),
		);
		fc.assert(
			fc.property(fc.string({ maxLength: 40 }), (text) => {
				const out = usageLimitReset(text);
				expect(out === undefined || out === null || out instanceof Date).toBe(
					true,
				);
			}),
			propertyOptions(),
		);
		expect(
			usageLimitReset(
				JSON.stringify({ error: { type: "usage_limit_reached" } }),
			),
		).toBeNull();
	});

	it("the message says when it resets: the minutes round up, and hours and minutes recompose", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 100_000 }),
				fc.integer({ min: 0, max: 59_999 }),
				(minutes, extraMs) => {
					const now = new Date(1_800_000_000_000);
					const resets = new Date(
						now.getTime() + (minutes - 1) * 60_000 + 1 + (extraMs % 59_999),
					);
					const text = subscriptionUsageLimitMessage(resets, now);
					const hours = /resets in (\d+) h (\d+) min/.exec(text);
					const only = /resets in (\d+) min/.exec(text);
					const shown = hours
						? Number(hours[1]) * 60 + Number(hours[2])
						: Number(only?.[1]);
					expect(shown).toBe(minutes);
					if (hours) expect(minutes).toBeGreaterThanOrEqual(60);
				},
			),
			propertyOptions(),
		);
	});

	it("a spent plan fails over as usage-limit through any wrapper depth, carries its reset, and never retries on the same route", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 5 }),
				fc.option(fc.integer({ min: 1, max: 4e9 }), { nil: null }),
				fc.boolean(),
				(depth, seconds, claude) => {
					const resetsAt = seconds === null ? null : new Date(seconds * 1000);
					const spent = claude
						? new ClaudeSubscriptionLimitReached(resetsAt)
						: new SubscriptionUsageLimitReached(resetsAt);
					const error = wrapped(spent, depth);
					expect(failoverReason(error)).toBe("usage-limit");
					expect(subscriptionLimitResetsAt(error)).toBe(
						resetsAt ? resetsAt.getTime() : undefined,
					);
					expect(retriesSameRoute(error, "usage-limit")).toBe(false);
					expect(retriesSameRoute(error, "rate-limited")).toBe(false);
				},
			),
			propertyOptions(),
		);
	});
});

describe("context overflow (39c372dc)", () => {
	const wordings = [
		(n: number) =>
			`This model's maximum context length is ${n} tokens. However, your messages resulted in ${n + 5} tokens.`,
		(n: number) => `prompt is too long: ${n + 7} tokens > ${n}`,
		(n: number) =>
			`The input token count (${n + 9}) exceeds the maximum number of tokens allowed (${n}).`,
		(n: number) =>
			`maximum prompt length is ${n} but the request contains ${n + 3} tokens`,
	];
	it("every known provider wording is recognised, with the sizes it states, however it is wrapped", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1000, max: 2_000_000 }),
				fc.integer({ min: 0, max: wordings.length - 1 }),
				fc.integer({ min: 0, max: 4 }),
				(limit, which, depth) => {
					const error = wrapped(
						new Error((wordings[which] as (n: number) => string)(limit)),
						depth,
					);
					const found = contextOverflow(error);
					expect(found).not.toBeNull();
					expect(found?.limitTokens).toBe(limit);
					expect((found?.requestedTokens ?? 0) > limit).toBe(true);
				},
			),
			propertyOptions(),
		);
	});

	it("a context_length_exceeded code is an overflow, text that is not about context is not, and nothing throws", () => {
		expect(
			contextOverflow(
				Object.assign(new Error("x"), { code: "context_length_exceeded" }),
			),
		).not.toBeNull();
		expect(contextOverflow(new ContextWindowExhausted())).not.toBeNull();
		fc.assert(
			fc.property(fc.stringMatching(/^[a-z ]{0,40}$/), (text) => {
				fc.pre(!/context|prompt|input|token|length/i.test(text));
				expect(contextOverflow(new Error(text))).toBeNull();
			}),
			propertyOptions(),
		);
		fc.assert(
			fc.property(fc.anything(), (value) => {
				const out = contextOverflow(value);
				expect(out === null || typeof out === "object").toBe(true);
			}),
			propertyOptions(),
		);
	});
});

describe("harness failures are never provider failures (31356e87)", () => {
	it("a harness runtime failure never fails over or retries, whatever it wraps", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					"context-compaction" as const,
					"step-preparation" as const,
				),
				fc.constantFrom(500, 502, 503, 529, 429, 408),
				fc.integer({ min: 0, max: 3 }),
				(stage, status, depth) => {
					const failure = new HarnessRuntimeFailure(
						stage,
						httpError(status, "boom"),
					);
					// An outer provider-looking wrapper (a 5xx) around the harness failure
					// must not make it fail over: typed failures decide first.
					const error = Object.assign(new Error("outer"), {
						statusCode: status,
						cause: wrapped(failure, depth),
					});
					expect(failoverReason(error)).toBeNull();
					expect(fallbackAccountReason(error)).toBeNull();
					expect(failure.message).toContain(
						"harness failure, not a model or provider failure",
					);
				},
			),
			propertyOptions(),
		);
	});

	it("the person's Stop never fails over", () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 5 }), (depth) => {
				expect(
					failoverReason(wrapped(new ApiTurnCancelled(), depth)),
				).toBeNull();
			}),
			propertyOptions(),
		);
	});

	it("a secret in the failure text never reaches the harness failure's message", () => {
		fc.assert(
			fc.property(fc.stringMatching(/^[A-Za-z0-9]{12,24}$/), (body) => {
				const secret = `sk-${body}`;
				const failure = new HarnessRuntimeFailure(
					"step-preparation",
					new Error(`bad ${secret} here`),
				);
				expect(failure.message).not.toContain(secret);
			}),
			propertyOptions(),
		);
	});
});

describe("HTTP status classification (96707668, 14746f52)", () => {
	it("provider outages and timeouts move or retry, caller errors never fail over", () => {
		fc.assert(
			fc.property(fc.integer({ min: 500, max: 599 }), (status) => {
				fc.pre(status !== 529 && status !== 504 && status !== 524);
				const reason = failoverReason(httpError(status));
				expect(reason).toBe("outage");
				expect(retriesSameRoute(httpError(status), reason as "outage")).toBe(
					true,
				);
			}),
			propertyOptions(),
		);
		for (const status of [408, 504, 524])
			expect(failoverReason(httpError(status))).toBe("timeout");
		expect(failoverReason(httpError(429))).toBe("rate-limited");
		expect(failoverReason(httpError(529))).toBe("overloaded");
		fc.assert(
			fc.property(fc.integer({ min: 400, max: 499 }), (status) => {
				fc.pre(status !== 408 && status !== 429);
				expect(failoverReason(httpError(status))).toBeNull();
			}),
			propertyOptions(),
		);
	});

	it("only the transient reasons retry on the same route, and never a blocked Codex egress", () => {
		const reasons = [
			"outage",
			"overloaded",
			"rate-limited",
			"usage-limit",
			"timeout",
		] as const;
		fc.assert(
			fc.property(fc.constantFrom(...reasons), (reason) => {
				const transient =
					reason === "outage" ||
					reason === "overloaded" ||
					reason === "timeout";
				expect(retriesSameRoute(httpError(503), reason)).toBe(transient);
				expect(retriesSameRoute(new CodexEgressUnavailable([]), reason)).toBe(
					false,
				);
			}),
			propertyOptions(),
		);
	});

	it("is total: any thrown value classifies without throwing", () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				failoverReason(value);
				fallbackAccountReason(value);
			}),
			propertyOptions({ numRuns: 300 }),
		);
	});
});

describe("a spent fallback account is skipped, not retried (df05def1)", () => {
	it("402 and credit wordings are out-of-credit; 401 and 403 are a refused key unless the text is a content refusal", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					"can only afford 3 tokens",
					"requires more credits",
					"insufficient balance",
					"credit balance is too low",
				),
				fc.integer({ min: 0, max: 3 }),
				(text, depth) => {
					expect(fallbackAccountReason(wrapped(new Error(text), depth))).toBe(
						"out-of-credit",
					);
					expect(fallbackAccountReason(wrapped(httpError(402), depth))).toBe(
						"out-of-credit",
					);
				},
			),
			propertyOptions(),
		);
		fc.assert(
			fc.property(
				fc.constantFrom(401, 403),
				fc.stringMatching(/^[a-z ]{0,20}$/),
				(status, text) => {
					fc.pre(
						!/moderation|flagged|content|safety|age|credit|afford|funds|balance/i.test(
							text,
						),
					);
					expect(fallbackAccountReason(httpError(status, text))).toBe(
						"key-refused",
					);
					expect(
						fallbackAccountReason(httpError(403, `${text} content policy`)),
					).toBeNull();
				},
			),
			propertyOptions(),
		);
	});
});
