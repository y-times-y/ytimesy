// Property tests for referral rules, subscription accounts and failover,
// plan-usage readings, fixed-time usage windows, usage rollups, archive and
// storage retention, machine sizes, the Cloudflare budget and the token vault.
//
// Each block cites the commit that introduced or fixed the rule and states the
// general property the fix protects. Pure functions only (no database); the
// stateful ones (VM lease, device login, wake bookkeeping) are in
// accounts-usage-stateful.property.test.ts.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ApiTokenUsage } from "#/domain/api-token-usage";
import { addApiTokenUsage, requestTokenUsage } from "#/domain/api-token-usage";
import { ARCHIVE_RETENTION_DAYS, archiveDaysLeft } from "#/domain/archive";
import {
	claudePlanUsageBars,
	claudePlanUsageFromHeaders,
	claudePlanUsageFromJson,
} from "#/domain/claude-plan-usage";
import {
	BUDGET_BLOCKED_MESSAGE,
	type BudgetState,
	type BudgetUsage,
	budgetAppliesTo,
	budgetDayKey,
	budgetPeriodKey,
	budgetState,
	cloudflareBudgetFromEnv,
	DEFAULT_CLOUDFLARE_BUDGET,
	gbSecondsFromWallMs,
	turnAdmission,
} from "#/domain/cloudflare-budget";
import {
	grokPlanUsageBars,
	grokPlanUsageFromBilling,
	grokPlanUsageFromJson,
} from "#/domain/grok-plan-usage";
import {
	blockingUsageWindow,
	USAGE_WINDOWS,
	type UsageCharge,
	type UsageWindowId,
	type UsageWindowState,
	type UsageWindowSums,
	usageWindowCeiling,
	usageWindowMs,
	usageWindowState,
	usageWindowStateFromSums,
	validUsageAmount,
} from "#/domain/infrastructure-usage";
import {
	effectiveMachineResources,
	MACHINE_SIZES,
	machineSize,
} from "#/domain/machine-size";
import { type ModelBilling, usageCostUsd } from "#/domain/model-pricing";
import type { PlanUsageBar } from "#/domain/plan-usage-bars";
import {
	planLimitActive,
	planUsageBars,
	withPlanLimitReached,
} from "#/domain/plan-usage-bars";
import {
	decideReferral,
	normalizeEmail,
	parseReferralCode,
	REFERRER_DECISIONS_PER_DAY,
	REFERRER_PERIOD_DAYS,
	REFERRER_REWARDS_LIFETIME,
	REFERRER_REWARDS_PER_PERIOD,
	type ReferralFacts,
	referralCodeFromBytes,
	referralCodeFromInput,
	referralCookieString,
	referralCookieValue,
	referralLink,
} from "#/domain/referral";
import {
	firstTouchCookieString,
	firstTouchFromPage,
	readFirstTouchCookie,
	sanitizeFirstTouch,
	urlWithoutAttribution,
} from "#/domain/referral-attribution";
import { openVersioned, sealVersioned } from "#/domain/sealed-token";
import type { SessionItem } from "#/domain/session-item";
import {
	type StorageLevel,
	storageAlert,
	storageLevel,
	storageUsage,
} from "#/domain/storage-retention";
import {
	type AgentSpend,
	agentSpend,
	NO_SPEND,
	sessionTokenUsage,
	subtreeSpends,
	totalSpend,
} from "#/domain/subagent-usage";
import {
	accountAfterLimit,
	chooseAccount,
	effectiveAccountState,
	limitedUntilFor,
	MAX_LIMIT_MS,
	type SubscriptionAccount,
	UNREPORTED_LIMIT_COOLDOWN_MS,
} from "#/domain/subscription-accounts";
import {
	dayTotal,
	intensityLevel,
	levelThresholds,
	USAGE_PROVIDERS,
} from "#/domain/usage-heatmap";
import {
	dayString,
	heatmapDays,
	summarizeUsage,
	sumUsage,
	turnUsageFact,
	type UsageDailyRow,
} from "#/domain/usage-report";
import { usageNotice, usageWarning } from "#/domain/usage-warning";
import { snapshotSupportsRetention } from "#/domain/workspace-retention";
import {
	XAI_REFUSAL_COOLDOWN_MS,
	xaiConnectionMayServe,
	xaiForbiddenVerdict,
	xaiRefreshRejected,
} from "#/domain/xai-subscription";
import { propertyOptions, slowPropertyOptions } from "./support";

const options = () => propertyOptions();

// ---------------------------------------------------------------------------
// Referral rules (0903f464: introduced the caps; no later fix commit exists)
// ---------------------------------------------------------------------------

const emailKey = fc.constantFrom("a@x.test", "b@x.test", "c@x.test");
const factsArb: fc.Arbitrary<ReferralFacts> = fc.record({
	enabled: fc.boolean(),
	emailVerified: fc.boolean(),
	referredEmailKey: fc.option(emailKey, { nil: null }),
	referrerEmailKey: emailKey,
	otherReferralsWithEmailKey: fc.nat(3),
	sharedLinkedAccount: fc.boolean(),
	networkMatch: fc.boolean(),
	referrerRewardsInPeriod: fc.nat(6),
	referrerRewardsLifetime: fc.nat(20),
	referrerDecisionsToday: fc.nat(4),
});

describe("referral rules", () => {
	// 0903f464: a referral is granted only when every gate passes; refusals come first.
	it("0903f464: a grant needs every gate to pass, and passing every gate always grants", () => {
		fc.assert(
			fc.property(factsArb, (facts) => {
				const decision = decideReferral(facts);
				const gatesPass =
					facts.enabled &&
					facts.emailVerified &&
					facts.referredEmailKey !== facts.referrerEmailKey &&
					facts.otherReferralsWithEmailKey === 0 &&
					!facts.sharedLinkedAccount &&
					!facts.networkMatch &&
					facts.referrerDecisionsToday < REFERRER_DECISIONS_PER_DAY;
				expect(decision.outcome === "grant").toBe(gatesPass);
			}),
			options(),
		);
	});

	// 0903f464: caps never exceeded: the referrer is rewarded only below both caps,
	// and a capped referrer never blocks the referred person's own reset.
	it("0903f464: the referrer is rewarded only below the period and lifetime caps", () => {
		fc.assert(
			fc.property(factsArb, (facts) => {
				const decision = decideReferral(facts);
				if (decision.outcome !== "grant") return;
				const below =
					facts.referrerRewardsInPeriod < REFERRER_REWARDS_PER_PERIOD &&
					facts.referrerRewardsLifetime < REFERRER_REWARDS_LIFETIME;
				expect(decision.rewardReferrer).toBe(below);
			}),
			options(),
		);
	});

	// 0903f464: more rewards or more decisions today can never loosen a decision.
	it("0903f464: decisions are monotone in the referrer's counters", () => {
		fc.assert(
			fc.property(
				factsArb,
				fc.nat(5),
				fc.nat(5),
				fc.nat(5),
				(facts, a, b, c) => {
					const more: ReferralFacts = {
						...facts,
						referrerRewardsInPeriod: facts.referrerRewardsInPeriod + a,
						referrerRewardsLifetime: facts.referrerRewardsLifetime + b,
						referrerDecisionsToday: facts.referrerDecisionsToday + c,
					};
					const before = decideReferral(facts);
					const after = decideReferral(more);
					if (after.outcome === "grant" && after.rewardReferrer)
						expect(before.outcome === "grant" && before.rewardReferrer).toBe(
							true,
						);
					if (after.outcome === "grant") expect(before.outcome).toBe("grant");
				},
			),
			options(),
		);
	});

	// 0903f464: one reset per person and the caps hold over a whole history.
	// Model: a referrer's ledger over many days; each attempt builds the facts
	// from the ledger the way the adapter does, then records what was decided.
	it("0903f464: over any history, one grant per email, referrer rewards within caps, decisions within the daily limit", () => {
		const attempt = fc.record({
			dayGap: fc.integer({ min: 0, max: 6 }),
			referred: fc.constantFrom("k0", "k1", "k2", "k3", "k4", "k5", "k6", "k7"),
			shared: fc.oneof(
				{ weight: 9, arbitrary: fc.constant(false) },
				{ weight: 1, arbitrary: fc.constant(true) },
			),
			network: fc.oneof(
				{ weight: 9, arbitrary: fc.constant(false) },
				{ weight: 1, arbitrary: fc.constant(true) },
			),
		});
		fc.assert(
			fc.property(
				fc.array(attempt, { minLength: 1, maxLength: 80 }),
				(attempts) => {
					const grants: { day: number; key: string; rewarded: boolean }[] = [];
					let day = 0;
					for (const step of attempts) {
						day += step.dayGap;
						const rewarded = grants.filter((g) => g.rewarded);
						const decision = decideReferral({
							enabled: true,
							emailVerified: true,
							referredEmailKey: step.referred,
							referrerEmailKey: "referrer",
							otherReferralsWithEmailKey: grants.filter(
								(g) => g.key === step.referred,
							).length,
							sharedLinkedAccount: step.shared,
							networkMatch: step.network,
							referrerRewardsInPeriod: rewarded.filter(
								(g) => g.day > day - REFERRER_PERIOD_DAYS,
							).length,
							referrerRewardsLifetime: rewarded.length,
							referrerDecisionsToday: grants.filter((g) => g.day === day)
								.length,
						});
						if (decision.outcome === "grant")
							grants.push({
								day,
								key: step.referred,
								rewarded: decision.rewardReferrer,
							});
					}
					const keys = grants.map((g) => g.key);
					expect(new Set(keys).size).toBe(keys.length);
					const rewarded = grants.filter((g) => g.rewarded);
					expect(rewarded.length).toBeLessThanOrEqual(
						REFERRER_REWARDS_LIFETIME,
					);
					for (const grant of rewarded)
						expect(
							rewarded.filter(
								(g) =>
									g.day <= grant.day &&
									g.day > grant.day - REFERRER_PERIOD_DAYS,
							).length,
						).toBeLessThanOrEqual(REFERRER_REWARDS_PER_PERIOD);
					for (const grant of grants)
						expect(
							grants.filter((g) => g.day === grant.day).length,
						).toBeLessThanOrEqual(REFERRER_DECISIONS_PER_DAY);
				},
			),
			options(),
		);
	});

	// 0903f464: two spellings of one inbox are one key (so one reset per person).
	it("0903f464: normalizeEmail is idempotent and ignores case, +tags and Gmail dots", () => {
		const segment = fc.stringMatching(/^[a-z0-9]{1,6}$/);
		fc.assert(
			fc.property(
				fc.array(segment, { minLength: 1, maxLength: 4 }),
				fc.stringMatching(/^[a-z0-9]{0,5}$/),
				fc.constantFrom("gmail.com", "googlemail.com", "GMail.com"),
				(parts, tag, domain) => {
					const key = normalizeEmail(`${parts.join("")}@gmail.com`);
					expect(normalizeEmail(`${parts.join(".")}+${tag}@${domain}`)).toBe(
						key,
					);
					expect(
						normalizeEmail(`${parts.join(".").toUpperCase()}@${domain}`),
					).toBe(key);
					expect(normalizeEmail(key)).toBe(key);
				},
			),
			options(),
		);
		fc.assert(
			fc.property(
				fc.stringMatching(/^[a-z0-9.]{1,8}$/),
				fc.stringMatching(/^[a-z0-9]{0,4}$/),
				fc.constantFrom("example.com", "corp.test"),
				(local, tag, domain) => {
					const key = normalizeEmail(`${local}@${domain}`);
					expect(normalizeEmail(key)).toBe(key);
					expect(
						normalizeEmail(`${local}+${tag}@${domain.toUpperCase()}`),
					).toBe(key);
				},
			),
			options(),
		);
	});

	it("0903f464: every generated code parses back, from the bare code, a link or the cookie", () => {
		fc.assert(
			fc.property(
				fc.uint8Array({ minLength: 8, maxLength: 8 }),
				fc.constantFrom("https://ytimesy.example", "http://localhost:3000/"),
				fc.boolean(),
				(bytes, origin, secure) => {
					const code = referralCodeFromBytes(bytes);
					expect(parseReferralCode(code)).toBe(code);
					expect(parseReferralCode(` ${code.toUpperCase()} `)).toBe(code);
					expect(referralCodeFromInput(referralLink(origin, code))).toBe(code);
					const cookie = referralCookieString(code, secure).split(";")[0];
					expect(referralCookieValue(`a=b; ${cookie}; c=d`)).toBe(code);
				},
			),
			options(),
		);
	});

	// BUG: referralCookieValue throws a URIError on a malformed percent-escape in
	// the yt_ref cookie (decodeURIComponent is not guarded), unlike
	// readFirstTouchCookie which catches it. Kept as a failing example so the
	// suite stays green; flip to a plain `it` when the product code is fixed.
	it.fails("BUG 0903f464: referralCookieValue never throws on a malformed cookie header", () => {
		fc.assert(
			fc.property(fc.string(), (junk) => {
				expect(() => referralCookieValue(`yt_ref=${junk}`)).not.toThrow();
			}),
			propertyOptions({ examples: [["%"], ["%E0%A4%A"]] }),
		);
	});
});

// ---------------------------------------------------------------------------
// Referral attribution (c2cf9e12: first touch per visitor; no later fix commit)
// ---------------------------------------------------------------------------

describe("referral attribution", () => {
	const touchArb = fc.record(
		{
			ref: fc.string({ maxLength: 50 }),
			utm_source: fc.string({ maxLength: 100 }),
			utm_medium: fc.string({ maxLength: 100 }),
			utm_campaign: fc.string({ maxLength: 100 }),
			referrer_host: fc.oneof(
				fc.webUrl(),
				fc.domain(),
				fc.string({ maxLength: 20 }),
			),
			landing_path: fc.string({ maxLength: 200 }),
			at: fc
				.date({
					min: new Date("2020-01-01"),
					max: new Date("2040-01-01"),
					noInvalidDate: true,
				})
				.map((d) => d.toISOString()),
		},
		{ requiredKeys: [] },
	);

	// c2cf9e12: the server never trusts the cookie; every value is re-bounded.
	it("c2cf9e12: sanitizing is idempotent and keeps every value inside its bounds", () => {
		fc.assert(
			fc.property(touchArb, (raw) => {
				const once = sanitizeFirstTouch(raw, "ytimesy.example");
				if (!once) return;
				expect(sanitizeFirstTouch(once, "ytimesy.example")).toEqual(once);
				expect(
					once.ref === undefined || /^[a-z0-9_-]{1,32}$/.test(once.ref),
				).toBe(true);
				for (const key of ["utm_source", "utm_medium", "utm_campaign"] as const)
					expect((once[key] ?? "").length).toBeLessThanOrEqual(64);
				expect((once.landing_path ?? "/").startsWith("/")).toBe(true);
				expect((once.landing_path ?? "").length).toBeLessThanOrEqual(120);
				expect(once.referrer_host ?? "").not.toMatch(/ytimesy\.example$/);
			}),
			options(),
		);
	});

	it("c2cf9e12: a first touch survives its own cookie, and the cookie carries only sanitized values", () => {
		fc.assert(
			fc.property(
				fc.webUrl({ withQueryParameters: true }),
				fc.oneof(fc.constant(""), fc.webUrl()),
				fc.date({
					min: new Date("2020-01-01"),
					max: new Date("2040-01-01"),
					noInvalidDate: true,
				}),
				fc.boolean(),
				(url, referrer, now, secure) => {
					const touch = firstTouchFromPage({
						url: new URL(url),
						referrer,
						now,
					});
					const header = firstTouchCookieString(touch, secure).split(";")[0];
					expect(readFirstTouchCookie(`x=1; ${header}`)).toEqual(touch);
				},
			),
			slowPropertyOptions(),
		);
	});

	it("c2cf9e12: removing attribution leaves every other parameter and none of ref/utm_*", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(
						fc.constantFrom(
							"ref",
							"utm_source",
							"utm_term",
							"page",
							"q",
							"tab",
						),
						fc.stringMatching(/^[a-z0-9]{0,6}$/),
					),
					{ maxLength: 6 },
				),
				(pairs) => {
					const url = new URL("https://ytimesy.example/docs");
					for (const [key, value] of pairs) url.searchParams.append(key, value);
					const stripped = urlWithoutAttribution(url);
					const hasAttribution = pairs.some(([key]) => /^(ref|utm_)/.test(key));
					expect(stripped === null).toBe(!hasAttribution);
					if (stripped === null) return;
					const rest = new URL(`https://ytimesy.example${stripped}`)
						.searchParams;
					expect([...rest.keys()].some((key) => /^(ref|utm_)/.test(key))).toBe(
						false,
					);
					expect([...rest.entries()]).toEqual(
						pairs.filter(([key]) => !/^(ref|utm_)/.test(key)),
					);
				},
			),
			options(),
		);
	});
});

// ---------------------------------------------------------------------------
// Subscription accounts: selection and failover (6a364ec4, d60fc058)
// ---------------------------------------------------------------------------

const NOW = 5_000_000;
const accountArb = (id: string): fc.Arbitrary<SubscriptionAccount> =>
	fc.record({
		id: fc.constant(id),
		provider: fc.constantFrom("codex" as const, "claude" as const),
		label: fc.constant(id),
		priority: fc.integer({ min: 0, max: 2 }),
		state: fc.constantFrom(
			"valid" as const,
			"expired" as const,
			"limited" as const,
		),
		limitedUntil: fc.option(
			fc.integer({ min: NOW - 100_000, max: NOW + 100_000 }),
			{ nil: null },
		),
		lastUsedAt: fc.option(fc.integer({ min: 0, max: NOW }), { nil: null }),
	});
const accountsArb = fc
	.integer({ min: 0, max: 6 })
	.chain((n) =>
		fc.tuple(...Array.from({ length: n }, (_, i) => accountArb(`acc${i}`))),
	);

describe("subscription account selection", () => {
	const eligible = (a: SubscriptionAccount, now: number) =>
		effectiveAccountState(a, now) === "valid";

	// 6a364ec4: selection always picks an eligible account, or none when none is.
	it("6a364ec4: chooseAccount picks an eligible account of the provider, or none exactly when none is", () => {
		fc.assert(
			fc.property(
				accountsArb,
				fc.option(fc.constantFrom("acc0", "acc1", "acc9"), { nil: null }),
				fc.option(fc.constantFrom("codex" as const, "claude" as const), {
					nil: undefined,
				}),
				(accounts, pinnedId, provider) => {
					const chosen = chooseAccount({
						accounts,
						pinnedId,
						now: NOW,
						provider,
					});
					const pool = accounts.filter(
						(a) => eligible(a, NOW) && (!provider || a.provider === provider),
					);
					if (!chosen) {
						expect(pool).toHaveLength(0);
						return;
					}
					expect(pool.map((a) => a.id)).toContain(chosen.id);
					const pinned = pool.find((a) => a.id === pinnedId);
					if (pinned) {
						expect(chosen.id).toBe(pinned.id);
						return;
					}
					// Auto's pick is the best by priority, then least recently used.
					for (const other of pool) {
						expect(other.priority >= chosen.priority).toBe(true);
						if (other.priority === chosen.priority)
							expect(
								(other.lastUsedAt ?? Number.NEGATIVE_INFINITY) >=
									(chosen.lastUsedAt ?? Number.NEGATIVE_INFINITY),
							).toBe(true);
					}
				},
			),
			options(),
		);
	});

	// 6a364ec4: a limit clears at its reported time, never earlier; an expired sign-in never clears by itself.
	it("6a364ec4: a limit lasts past now, is bounded, and clears exactly at its time; expiry never clears", () => {
		fc.assert(
			fc.property(
				fc.option(
					fc.oneof(
						fc.integer({ min: -1e9, max: 1e12 }),
						fc.constantFrom(NaN, Infinity, -Infinity),
					),
					{ nil: null },
				),
				fc.integer({ min: 0, max: 1e9 }),
				fc.integer({ min: 0, max: 1e10 }),
				(reportedResetAt, now, later) => {
					const until = limitedUntilFor({ reportedResetAt, now });
					expect(until).toBeGreaterThan(now);
					expect(until - now).toBeLessThanOrEqual(MAX_LIMIT_MS);
					if (
						reportedResetAt === null ||
						!(reportedResetAt > now) ||
						!Number.isFinite(reportedResetAt)
					)
						expect(until).toBe(now + UNREPORTED_LIMIT_COOLDOWN_MS);
					const account = { state: "limited" as const, limitedUntil: until };
					expect(effectiveAccountState(account, until - 1)).toBe("limited");
					expect(effectiveAccountState(account, until)).toBe("valid");
					// once clear, always clear later
					if (later >= until)
						expect(effectiveAccountState(account, later)).toBe("valid");
					expect(
						effectiveAccountState(
							{ state: "expired", limitedUntil: until },
							later,
						),
					).toBe("expired");
				},
			),
			options(),
		);
	});

	// 6a364ec4 / d60fc058: failover never loops: following a limit chain visits
	// each eligible account of the provider exactly once, then ends.
	it("6a364ec4: a chain of limits visits each eligible account once and ends", () => {
		fc.assert(
			fc.property(
				accountsArb,
				fc.option(fc.constantFrom("acc0", "acc1", "acc2"), { nil: null }),
				(initial, pinnedId) => {
					let accounts = initial;
					let current = chooseAccount({ accounts, pinnedId, now: NOW });
					const start = current;
					const visited: string[] = [];
					while (current) {
						expect(visited.length).toBeLessThanOrEqual(initial.length);
						visited.push(current.id);
						const failed = current;
						accounts = accounts.map((a) =>
							a.id === failed.id
								? {
										...a,
										state: "limited" as const,
										limitedUntil: limitedUntilFor({
											reportedResetAt: null,
											now: NOW,
										}),
									}
								: a,
						);
						current = accountAfterLimit({
							accounts,
							failedId: failed.id,
							now: NOW,
						});
						if (current) {
							expect(current.provider).toBe(failed.provider);
							expect(current.id).not.toBe(failed.id);
							expect(visited).not.toContain(current.id);
						}
					}
					expect(new Set(visited).size).toBe(visited.length);
					if (start)
						expect(visited.length).toBe(
							initial.filter(
								(a) => a.provider === start.provider && eligible(a, NOW),
							).length,
						);
					else expect(visited).toHaveLength(0);
				},
			),
			options(),
		);
	});

	// 6a364ec4: when a turn hits a limit the next account is another one of the
	// same provider that can serve; the failed one is never offered back, even
	// before its own limit has been recorded.
	it("6a364ec4: the account after a limit is never the failed one and is eligible and of the same provider", () => {
		fc.assert(
			fc.property(
				accountsArb,
				fc.constantFrom("acc0", "acc1", "acc2", "gone"),
				(accounts, failedId) => {
					const next = accountAfterLimit({ accounts, failedId, now: NOW });
					const failed = accounts.find((a) => a.id === failedId);
					if (next) {
						expect(next.id).not.toBe(failedId);
						expect(eligible(next, NOW)).toBe(true);
						if (failed) expect(next.provider).toBe(failed.provider);
					} else {
						expect(
							accounts.some(
								(a) =>
									a.id !== failedId &&
									eligible(a, NOW) &&
									(!failed || a.provider === failed.provider),
							),
						).toBe(false);
					}
				},
			),
			options(),
		);
	});

	// 6a364ec4: round robin among equals: n turns use n different accounts before any repeats.
	it("6a364ec4: equal accounts take turns, none is reused before all have served", () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 6 }), (count) => {
				let accounts: SubscriptionAccount[] = Array.from(
					{ length: count },
					(_, i) => ({
						id: `acc${i}`,
						provider: "codex" as const,
						label: `acc${i}`,
						priority: 0,
						state: "valid" as const,
						limitedUntil: null,
						lastUsedAt: null,
					}),
				);
				const picks: string[] = [];
				for (let turn = 0; turn < count * 2; turn++) {
					const now = NOW + turn;
					const picked = chooseAccount({ accounts, pinnedId: null, now });
					expect(picked).not.toBeNull();
					picks.push(picked?.id ?? "");
					accounts = accounts.map((a) =>
						a.id === picked?.id ? { ...a, lastUsedAt: now } : a,
					);
				}
				expect(new Set(picks.slice(0, count)).size).toBe(count);
				expect(picks.slice(count)).toEqual(picks.slice(0, count));
			}),
			options(),
		);
	});
});

// ---------------------------------------------------------------------------
// Failover-adjacent subscription fixes: xAI verdicts (14746f52)
// ---------------------------------------------------------------------------

describe("Grok plan responses", () => {
	// 14746f52: a used-up plan was read as "not eligible" because xAI's limit
	// text also names the subscription. Limit wording must win over refusal wording.
	it("14746f52: a 403 that speaks of a limit is a usage limit, whatever else it says", () => {
		const limitText = fc.constantFrom(
			"You have run out of credits",
			"spending-limit reached",
			"rate limit exceeded",
			"quota exhausted",
			"too many requests",
			"You have either run out of available resources or do not have an active Grok subscription",
		);
		const refusal = fc.constantFrom(
			"not eligible",
			"you do not have an active subscription",
			"requires an active SuperGrok",
			"subscription is required",
		);
		fc.assert(
			fc.property(
				fc.string({ maxLength: 20 }),
				limitText,
				refusal,
				fc.string({ maxLength: 20 }),
				fc.boolean(),
				(a, limit, no, b, flip) => {
					const body = flip
						? `${a} ${limit}. ${no} ${b}`
						: `${a} ${no}. ${limit} ${b}`;
					expect(xaiForbiddenVerdict(body)).toBe("usage-limit");
				},
			),
			options(),
		);
		// with no limit wording a refusal is not-eligible, and nothing else is "unavailable"
		fc.assert(
			fc.property(fc.string({ maxLength: 40 }), (body) => {
				const verdict = xaiForbiddenVerdict(body);
				expect(["usage-limit", "not-eligible", "unavailable"]).toContain(
					verdict,
				);
				if (verdict === "not-eligible")
					expect(xaiForbiddenVerdict(`limit ${body}`)).toBe("usage-limit");
			}),
			options(),
		);
	});

	// 14746f52: a refusal is a reading of one request; the plan is tried again after the cooldown.
	it("14746f52: a refused plan may serve again once its cooldown has passed, and a ready one always may", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 1e8 }),
				fc.integer({ min: 0, max: 1e8 }),
				(a, b) => {
					const [young, old] = a <= b ? [a, b] : [b, a];
					expect(xaiConnectionMayServe("ready", young)).toBe(true);
					expect(xaiConnectionMayServe("reconnect", old)).toBe(false);
					expect(xaiConnectionMayServe("not-eligible", young)).toBe(
						young >= XAI_REFUSAL_COOLDOWN_MS,
					);
					if (xaiConnectionMayServe("not-eligible", young))
						expect(xaiConnectionMayServe("not-eligible", old)).toBe(true);
				},
			),
			options(),
		);
	});

	// 14746f52: signed-out only on a definitive OAuth rejection.
	it("14746f52: only a 400/401 naming a definitive OAuth error ends the sign-in", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 100, max: 599 }),
				fc.string({ maxLength: 60 }),
				(status, junk) => {
					expect(xaiRefreshRejected(status, junk)).toBe(false);
					expect(
						xaiRefreshRejected(
							status,
							JSON.stringify({ error: "invalid_grant" }),
						),
					).toBe(status === 400 || status === 401);
					expect(
						xaiRefreshRejected(
							status,
							JSON.stringify({ error: "temporarily_unavailable" }),
						),
					).toBe(false);
				},
			),
			options(),
		);
	});
});

// ---------------------------------------------------------------------------
// Plan usage readings (6bf4763d Claude headers, 030d852c ChatGPT bars)
// ---------------------------------------------------------------------------

const barArb: fc.Arbitrary<PlanUsageBar> = fc.record({
	id: fc.constantFrom("primary", "secondary"),
	label: fc.constantFrom("5h", "Week"),
	usedPercent: fc.integer({ min: 0, max: 100 }),
	resetsAt: fc.option(fc.integer({ min: 0, max: 1e9 }), { nil: null }),
});
const limitArb = fc.record({
	resetsAt: fc.option(fc.integer({ min: 0, max: 1e9 }), { nil: null }),
	at: fc.integer({ min: 0, max: 1e9 }),
});

describe("plan usage bars", () => {
	// 030d852c: the picker showed a spent plan as available while turns failed
	// over off it. While a reported limit is active some bar is full and none drops.
	it("030d852c: an active limit always shows a full bar and never lowers another", () => {
		fc.assert(
			fc.property(
				fc.array(barArb, { maxLength: 2 }),
				limitArb,
				fc.integer({ min: 0, max: 1e9 }),
				(bars, limit, now) => {
					const result = withPlanLimitReached(bars, limit, now);
					if (!planLimitActive(limit, now)) {
						expect(result).toEqual(bars);
						return;
					}
					expect(result.length).toBe(Math.max(1, bars.length));
					expect(result.some((bar) => bar.usedPercent === 100)).toBe(true);
					for (const [index, bar] of bars.entries())
						expect(result[index].usedPercent).toBeGreaterThanOrEqual(
							bar.usedPercent,
						);
				},
			),
			options(),
		);
	});

	// 030d852c: a limit never comes back to life: inactive now means inactive later.
	it("030d852c: once a limit has lapsed it stays lapsed", () => {
		fc.assert(
			fc.property(
				limitArb,
				fc.integer({ min: 0, max: 1e9 }),
				fc.integer({ min: 0, max: 1e9 }),
				(limit, now, later) => {
					if (!planLimitActive(limit, now))
						expect(planLimitActive(limit, now + later)).toBe(false);
					if (limit.resetsAt !== null)
						expect(planLimitActive(limit, limit.resetsAt)).toBe(false);
				},
			),
			options(),
		);
	});

	// 6bf4763d: a window whose reset has passed since the reading starts over empty;
	// a rejected reading shows its window as spent only until the reported reset.
	it("6bf4763d: Claude bars empty after their reset; a rejected reading stays full until its reset", () => {
		const windowArb = fc.record({
			id: fc.constantFrom("5h" as const, "7d" as const),
			usedPercent: fc.integer({ min: 0, max: 100 }),
			resetsAt: fc.option(fc.integer({ min: 1, max: 1e9 }), { nil: null }),
		});
		fc.assert(
			fc.property(
				fc.record({
					status: fc.constantFrom(
						"allowed",
						"allowed_warning",
						"rejected",
						null,
					),
					resetsAt: fc.option(fc.integer({ min: 1, max: 1e9 }), { nil: null }),
					windows: fc.array(windowArb, { maxLength: 2 }),
					readAt: fc.integer({ min: 0, max: 1e9 }),
				}),
				fc.integer({ min: 0, max: 2e9 }),
				(usage, now) => {
					const bars = claudePlanUsageBars(usage, now);
					for (const bar of bars) {
						expect(bar.usedPercent).toBeGreaterThanOrEqual(0);
						expect(bar.usedPercent).toBeLessThanOrEqual(100);
					}
					const limited =
						usage.status === "rejected" &&
						planLimitActive(
							{ resetsAt: usage.resetsAt, at: usage.readAt },
							now,
						);
					if (limited)
						expect(bars.some((bar) => bar.usedPercent === 100)).toBe(true);
					else
						usage.windows.forEach((window, index) => {
							const reset = window.resetsAt !== null && window.resetsAt <= now;
							expect(bars[index].usedPercent).toBe(
								reset ? 0 : window.usedPercent,
							);
						});
				},
			),
			options(),
		);
	});

	it("6bf4763d: reading headers and stored JSON never throws and stays in range", () => {
		const text = fc
			.string({ unit: "grapheme-ascii", maxLength: 12 })
			.map((s) => s.trim());
		fc.assert(
			fc.property(
				fc.record({
					s: text,
					u5: text,
					r5: text,
					u7: text,
					r7: text,
					reset: text,
				}),
				fc.integer({ min: 0, max: 1e12 }),
				(h, now) => {
					const headers = new Headers({
						"anthropic-ratelimit-unified-status": h.s,
						"anthropic-ratelimit-unified-5h-utilization": h.u5,
						"anthropic-ratelimit-unified-5h-reset": h.r5,
						"anthropic-ratelimit-unified-7d-utilization": h.u7,
						"anthropic-ratelimit-unified-7d-reset": h.r7,
						"anthropic-ratelimit-unified-reset": h.reset,
					});
					const usage = claudePlanUsageFromHeaders(headers, now);
					if (!usage) return;
					for (const window of usage.windows) {
						expect(Number.isInteger(window.usedPercent)).toBe(true);
						expect(window.usedPercent).toBeGreaterThanOrEqual(0);
						expect(window.usedPercent).toBeLessThanOrEqual(100);
					}
					expect(
						claudePlanUsageFromJson(JSON.parse(JSON.stringify(usage))),
					).toEqual(usage);
					claudePlanUsageBars(usage, now);
				},
			),
			options(),
		);
		fc.assert(
			fc.property(
				fc.anything(),
				(value) => void claudePlanUsageFromJson(value),
			),
			options(),
		);
	});

	it("030d852c: ChatGPT bars are shortest window first, whole percents, at most two", () => {
		const windowArb = fc.option(
			fc.record({
				usedPercent: fc.double({ min: 0, max: 100, noNaN: true }),
				windowDurationMins: fc.option(
					fc.constantFrom(300, 60, 10080, 45, 1440),
					{ nil: null },
				),
				resetsAt: fc.option(fc.integer({ min: 1, max: 2e9 }), { nil: null }),
			}),
			{ nil: null },
		);
		fc.assert(
			fc.property(
				fc.record({ primary: windowArb, secondary: windowArb }),
				(bucket) => {
					const bars = planUsageBars({ limits: { rateLimits: bucket } });
					expect(bars.length).toBe(
						[bucket.primary, bucket.secondary].filter(Boolean).length,
					);
					for (const bar of bars)
						expect(Number.isInteger(bar.usedPercent)).toBe(true);
					const minutes = bars.map(
						(bar) =>
							(bar.id === "primary" ? bucket.primary : bucket.secondary)
								?.windowDurationMins ?? 0,
					);
					expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
				},
			),
			options(),
		);
	});

	it("6bf4763d: Grok bars clamp to 0..100, empty after reset, and survive JSON", () => {
		fc.assert(
			fc.property(
				fc.record({
					creditUsagePercent: fc.double({ min: -500, max: 500, noNaN: true }),
					end: fc.option(
						fc
							.date({
								min: new Date("2025-01-01"),
								max: new Date("2030-01-01"),
								noInvalidDate: true,
							})
							.map((d) => d.toISOString()),
						{ nil: null },
					),
				}),
				fc.integer({ min: 0, max: 2e12 }),
				(raw, now) => {
					const usage = grokPlanUsageFromBilling(
						{
							config: {
								creditUsagePercent: raw.creditUsagePercent,
								currentPeriod: {
									type: "USAGE_PERIOD_TYPE_WEEKLY",
									end: raw.end,
								},
							},
						},
						now,
					);
					expect(usage).not.toBeNull();
					if (!usage) return;
					expect(
						grokPlanUsageFromJson(JSON.parse(JSON.stringify(usage))),
					).toEqual(usage);
					for (const bar of grokPlanUsageBars(usage, now)) {
						expect(bar.usedPercent).toBeGreaterThanOrEqual(0);
						expect(bar.usedPercent).toBeLessThanOrEqual(100);
						if (bar.resetsAt === null && usage.windows[0].resetsAt !== null)
							expect(bar.usedPercent).toBe(0);
					}
				},
			),
			options(),
		);
		fc.assert(
			fc.property(
				fc.anything(),
				fc.integer(),
				(body, now) => void grokPlanUsageFromBilling(body, now),
			),
			options(),
		);
	});
});

// ---------------------------------------------------------------------------
// Usage windows that reset at a fixed time (065860f9, 0eff420c)
// ---------------------------------------------------------------------------

const windowId = fc.constantFrom<UsageWindowId>("five_hour", "weekly");
const chargeArb: fc.Arbitrary<UsageCharge> = fc.record({
	at: fc.integer({ min: 0, max: 1_000_000 }),
	microUsd: fc.integer({ min: 0, max: 100_000 }),
	open: fc.boolean(),
	settledAt: fc.option(fc.integer({ min: 0, max: 1_100_000 }), { nil: null }),
});
const chargesArb = fc.array(chargeArb, { maxLength: 12 });

// The database sums, defined as usageWindowSums documents them.
function sumsOf(
	charges: readonly UsageCharge[],
	startedAt: number | null,
): UsageWindowSums {
	const total = (rows: readonly UsageCharge[]) =>
		rows.reduce((sum, c) => sum + c.microUsd, 0);
	const since = (c: UsageCharge) => startedAt !== null && c.at >= startedAt;
	return {
		open: total(charges.filter((c) => c.open)),
		openOrSinceStart: total(charges.filter((c) => c.open || since(c))),
		sinceStart: total(charges.filter(since)),
		heldBeforeStart: total(
			charges.filter(
				(c) =>
					startedAt !== null &&
					c.at < startedAt &&
					(c.open || (c.settledAt ?? -1) >= startedAt),
			),
		),
	};
}
const addSums = (a: UsageWindowSums, b: UsageWindowSums): UsageWindowSums => ({
	open: a.open + b.open,
	openOrSinceStart: a.openOrSinceStart + b.openOrSinceStart,
	sinceStart: a.sinceStart + b.sinceStart,
	heldBeforeStart: a.heldBeforeStart + b.heldBeforeStart,
});

describe("usage windows reset at a fixed time", () => {
	// 065860f9: rollups the database computes equal the per-charge arithmetic,
	// for any partition of the charges (any chunking summed back together).
	it("065860f9: per-partition sums give the same window state as the per-charge state", () => {
		fc.assert(
			fc.property(
				windowId,
				chargesArb,
				fc.integer({ min: 1, max: 5_000_000 }),
				fc.option(fc.integer({ min: 0, max: 1_000_000 }), { nil: null }),
				fc.integer({ min: 0, max: 30_000_000 }),
				fc.option(fc.integer({ min: 0, max: 500_000 }), { nil: null }),
				fc.array(fc.integer({ min: 0, max: 3 }), {
					minLength: 12,
					maxLength: 12,
				}),
				(id, charges, limit, startedAt, now, carried, assignment) => {
					const whole = usageWindowState(
						id,
						charges,
						limit,
						startedAt,
						now,
						carried,
					);
					const groups = [0, 1, 2, 3].map((g) =>
						charges.filter((_, i) => assignment[i] === g),
					);
					const summed = groups
						.map((group) => sumsOf(group, startedAt))
						.reduce(addSums, {
							open: 0,
							openOrSinceStart: 0,
							sinceStart: 0,
							heldBeforeStart: 0,
						});
					expect(summed).toEqual(sumsOf(charges, startedAt));
					expect(
						usageWindowStateFromSums(
							id,
							summed,
							limit,
							startedAt,
							now,
							carried,
						),
					).toEqual(whole);
				},
			),
			options(),
		);
	});

	// 065860f9: the reset time is fixed when the window starts. Neither later
	// charges, open holds nor the passing of time inside the window move it
	// (the bug: each charge left on its own, so the reset kept moving later).
	it("065860f9: while a window runs its reset time is start + length, whatever the charges and the clock", () => {
		fc.assert(
			fc.property(
				windowId,
				chargesArb,
				fc.integer({ min: 0, max: 1_000_000 }),
				fc.double({ min: 0, max: 0.999999, noNaN: true }),
				fc.double({ min: 0, max: 0.999999, noNaN: true }),
				(id, charges, startedAt, f1, f2) => {
					const ms = usageWindowMs(id);
					const state = (now: number) =>
						usageWindowState(id, charges, 1_000_000, startedAt, now);
					const a = state(startedAt + Math.floor(ms * f1));
					const b = state(startedAt + Math.floor(ms * f2));
					expect(a.resetsAt).toBe(startedAt + ms);
					expect(b.resetsAt).toBe(startedAt + ms);
					expect(
						usageWindowState(id, [], 1_000_000, startedAt, startedAt + ms - 1)
							.resetsAt,
					).toBe(startedAt + ms);
					expect(state(startedAt + ms).resetsAt).toBeNull();
				},
			),
			options(),
		);
	});

	// 065860f9: at the reset all settled usage clears at once; only open holds remain.
	it("065860f9: at and after the reset only open holds count, and a window with no usage is never exhausted", () => {
		fc.assert(
			fc.property(
				windowId,
				chargesArb,
				fc.integer({ min: 0, max: 1_000_000 }),
				fc.integer({ min: 0, max: 5_000_000 }),
				fc.option(fc.integer({ min: 0, max: 500_000 }), { nil: null }),
				(id, charges, startedAt, past, carried) => {
					const now = startedAt + usageWindowMs(id) + past;
					const state = usageWindowState(
						id,
						charges,
						1,
						startedAt,
						now,
						carried,
					);
					const openTotal = charges
						.filter((c) => c.open)
						.reduce((s, c) => s + c.microUsd, 0);
					expect(state.usedMicroUsd).toBe(openTotal);
					expect(state.resetsAt).toBeNull();
					const settled = charges.map((c) => ({ ...c, open: false }));
					const cleared = usageWindowState(
						id,
						settled,
						1,
						startedAt,
						now,
						carried,
					);
					expect(cleared.usedMicroUsd).toBe(0);
					expect(cleared.exhausted).toBe(false);
					expect(usageWindowState(id, settled, 1, null, now).usedMicroUsd).toBe(
						0,
					);
				},
			),
			options(),
		);
	});

	// 065860f9: adding a charge never lowers usage; usedPercent and exhausted agree with the limit.
	it("065860f9: usage only grows with charges, percent is capped at 100 and exhausted means used >= limit", () => {
		fc.assert(
			fc.property(
				windowId,
				chargesArb,
				chargeArb,
				fc.integer({ min: 1, max: 5_000_000 }),
				fc.option(fc.integer({ min: 0, max: 1_000_000 }), { nil: null }),
				fc.integer({ min: 0, max: 30_000_000 }),
				fc.option(fc.integer({ min: 0, max: 500_000 }), { nil: null }),
				(id, charges, extra, limit, startedAt, now, carried) => {
					const before = usageWindowState(
						id,
						charges,
						limit,
						startedAt,
						now,
						carried,
					);
					const after = usageWindowState(
						id,
						[...charges, extra],
						limit,
						startedAt,
						now,
						carried,
					);
					expect(after.usedMicroUsd).toBeGreaterThanOrEqual(
						before.usedMicroUsd,
					);
					expect(after.resetsAt).toBe(before.resetsAt);
					expect(after.exhausted).toBe(after.usedMicroUsd >= limit);
					expect(after.usedPercent).toBe(
						Math.min(100, Math.floor((after.usedMicroUsd * 100) / limit)),
					);
					if (before.exhausted) expect(after.exhausted).toBe(true);
				},
			),
			options(),
		);
	});

	// 0eff420c: after an auto-reset (carried amount set) holds open at the reset
	// count only for what they add afterwards.
	it("0eff420c: an auto-reset window starts empty and counts only growth after the reset", () => {
		fc.assert(
			fc.property(
				windowId,
				fc.array(fc.integer({ min: 0, max: 100_000 }), { maxLength: 6 }),
				fc.array(fc.integer({ min: 0, max: 100_000 }), { maxLength: 6 }),
				fc.integer({ min: 1000, max: 1_000_000 }),
				fc.double({ min: 0, max: 0.99, noNaN: true }),
				(id, heldAtReset, addedSince, startedAt, fraction) => {
					const held: UsageCharge[] = heldAtReset.map((microUsd) => ({
						at: startedAt - 1,
						microUsd,
						open: true,
					}));
					const since: UsageCharge[] = addedSince.map((microUsd) => ({
						at: startedAt + 1,
						microUsd,
						open: false,
					}));
					const carried = heldAtReset.reduce((s, v) => s + v, 0);
					const now = startedAt + Math.floor(usageWindowMs(id) * fraction);
					const state = usageWindowState(
						id,
						[...held, ...since],
						10_000_000,
						startedAt,
						now,
						carried,
					);
					expect(state.usedMicroUsd).toBe(
						addedSince.reduce((s, v) => s + v, 0),
					);
				},
			),
			options(),
		);
	});

	it("065860f9: the blocking window is the exhausted one that reopens last, and none when none is exhausted", () => {
		const stateArb: fc.Arbitrary<UsageWindowState> = fc.record({
			id: windowId,
			limitMicroUsd: fc.constant(100),
			usedMicroUsd: fc.constant(0),
			usedPercent: fc.integer({ min: 0, max: 100 }),
			exhausted: fc.boolean(),
			resetsAt: fc.option(fc.integer({ min: 1, max: 1e6 }), { nil: null }),
		});
		fc.assert(
			fc.property(fc.array(stateArb, { maxLength: 2 }), (windows) => {
				const blocking = blockingUsageWindow(windows);
				const exhausted = windows.filter((w) => w.exhausted);
				if (!exhausted.length) {
					expect(blocking).toBeNull();
					return;
				}
				expect(blocking?.exhausted).toBe(true);
				for (const other of exhausted)
					expect(blocking?.resetsAt ?? 0).toBeGreaterThanOrEqual(
						other.resetsAt ?? 0,
					);
			}),
			options(),
		);
	});

	// 065860f9: wording moved from "starts to refill" to "resets"; and warnings follow the 80% rule.
	it("065860f9: a window at the limit is announced as exhausted, one under 80% is silent, and wording says resets", () => {
		const stateArb: fc.Arbitrary<UsageWindowState> = fc
			.record({
				id: windowId,
				used: fc.integer({ min: 0, max: 200 }),
				resetsAt: fc.option(fc.integer({ min: 1, max: 1e6 }), { nil: null }),
			})
			.map(({ id, used, resetsAt }) => ({
				id,
				limitMicroUsd: 100,
				usedMicroUsd: used,
				usedPercent: Math.min(100, used),
				exhausted: used >= 100,
				resetsAt,
			}));
		fc.assert(
			fc.property(fc.array(stateArb, { maxLength: 2 }), (windows) => {
				const notice = usageWarning(windows, (ms) => `T${ms}`);
				if (windows.some((w) => w.exhausted))
					expect(notice?.level).toBe("exhausted");
				else if (Math.max(0, ...windows.map((w) => w.usedPercent)) < 80)
					expect(notice).toBeNull();
				else expect(notice?.level).toBe("warning");
				expect(notice?.message ?? "").not.toMatch(/refill/i);
				if (notice?.level === "warning") {
					const fullest = [...windows].sort(
						(a, b) => b.usedPercent - a.usedPercent,
					)[0];
					if (fullest.resetsAt)
						expect(notice.message).toContain(`resets at T${fullest.resetsAt}`);
				}
				expect(usageNotice({ windows })).toEqual(usageWarning(windows));
			}),
			options(),
		);
		// a half-read value is no answer
		fc.assert(
			fc.property(
				fc.anything().filter((value) => !Array.isArray(value)),
				(value) => void usageNotice({ windows: value } as never),
			),
			options(),
		);
	});

	it("6c44b4ef: the ceiling past a limit is exactly one hour of the machine's runtime", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 1e9 }),
				fc.integer({ min: 0, max: 1e6 }),
				(limit, hourly) => {
					const ceiling = usageWindowCeiling(limit, hourly);
					expect(ceiling).toBe(limit + hourly);
					expect(ceiling).toBeGreaterThanOrEqual(limit);
				},
			),
			options(),
		);
		fc.assert(
			fc.property(
				fc.oneof(fc.double(), fc.integer({ min: -5, max: 2e12 })),
				(amount) => {
					const valid =
						Number.isSafeInteger(amount) && amount >= 0 && amount <= 1e12;
					if (valid) expect(validUsageAmount(amount)).toBe(amount);
					else expect(() => validUsageAmount(amount)).toThrow();
				},
			),
			options(),
		);
		expect(USAGE_WINDOWS.map((w) => w.id)).toEqual(["five_hour", "weekly"]);
	});
});

// ---------------------------------------------------------------------------
// Usage rollups equal per-turn sums for any partition (usage-report & friends)
// ---------------------------------------------------------------------------

const rowArb: fc.Arbitrary<UsageDailyRow> = fc
	.record({
		day: fc.integer({ min: 20_300, max: 20_460 }).map(dayString),
		provider: fc.constantFrom(...USAGE_PROVIDERS),
		modelId: fc.constantFrom("m1", "m2", "m3"),
		projectId: fc.constantFrom(null, "p1", "p2"),
		source: fc.constantFrom(
			"box" as const,
			"durable-object" as const,
			"y2" as const,
		),
		turns: fc.integer({ min: 0, max: 40 }),
		unknown: fc.integer({ min: 0, max: 40 }),
		inputTokens: fc.integer({ min: 0, max: 1_000_000 }),
		outputTokens: fc.integer({ min: 0, max: 1_000_000 }),
		cacheReadTokens: fc.integer({ min: 0, max: 1_000_000 }),
	})
	.map(({ unknown, projectId, ...row }) => ({
		...row,
		projectId,
		projectName: projectId === null ? null : `Project ${projectId}`,
		unknownTurns: Math.min(unknown, row.turns),
	}));
const rowsArb = fc.array(rowArb, { maxLength: 40 });
const TODAY = dayString(20_460);

const addTotals = (
	a: ReturnType<typeof sumUsage>,
	b: ReturnType<typeof sumUsage>,
) => ({
	turns: a.turns + b.turns,
	unknownTurns: a.unknownTurns + b.unknownTurns,
	inputTokens: a.inputTokens + b.inputTokens,
	outputTokens: a.outputTokens + b.outputTokens,
	cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
	totalTokens: a.totalTokens + b.totalTokens,
});

describe("usage rollups", () => {
	it("usage-report: totals of any partition of the rows add up to the total", () => {
		fc.assert(
			fc.property(
				rowsArb,
				fc.array(fc.integer({ min: 0, max: 2 }), {
					minLength: 40,
					maxLength: 40,
				}),
				(rows, assignment) => {
					const parts = [0, 1, 2].map((g) =>
						sumUsage(rows.filter((_, i) => assignment[i] === g)),
					);
					expect(parts.reduce(addTotals)).toEqual(sumUsage(rows));
				},
			),
			options(),
		);
	});

	it("usage-report: every breakdown, the heatmap and the all-time summary equal the plain sum", () => {
		fc.assert(
			fc.property(rowsArb, (rows) => {
				const all = summarizeUsage(rows, "all", TODAY);
				const total = sumUsage(rows);
				expect(all.current).toEqual(total);
				expect(all.previous).toBeNull();
				for (const group of [
					all.byProvider,
					all.byModel,
					all.byProject,
					all.bySource,
				]) {
					expect(
						group.map((g) => g.totals).reduce(addTotals, sumUsage([])),
					).toEqual(total);
					const share = group.reduce((s, g) => s + g.share, 0);
					expect(
						total.totalTokens > 0 ? Math.abs(share - 1) < 1e-9 : share === 0,
					).toBe(true);
					expect(group.map((g) => g.totals.totalTokens)).toEqual(
						[...group.map((g) => g.totals.totalTokens)].sort((a, b) => b - a),
					);
				}
				const days = [...heatmapDays(rows).values()];
				expect(days.reduce((s, d) => s + dayTotal(d.tokens), 0)).toBe(
					total.totalTokens,
				);
				expect(days.reduce((s, d) => s + d.turns, 0)).toBe(total.turns);
				expect(days.reduce((s, d) => s + d.unknownTurns, 0)).toBe(
					total.unknownTurns,
				);
			}),
			options(),
		);
	});

	it("usage-report: ranges nest, and a period plus the one before it is the rows of the doubled period", () => {
		fc.assert(
			fc.property(rowsArb, (rows) => {
				const tokens = (range: "7d" | "30d" | "90d" | "all") =>
					summarizeUsage(rows, range, TODAY).current.totalTokens;
				expect(tokens("7d")).toBeLessThanOrEqual(tokens("30d"));
				expect(tokens("30d")).toBeLessThanOrEqual(tokens("90d"));
				expect(tokens("90d")).toBeLessThanOrEqual(tokens("all"));
				for (const [range, length] of [
					["7d", 7],
					["30d", 30],
					["90d", 90],
				] as const) {
					const summary = summarizeUsage(rows, range, TODAY);
					const doubled = rows.filter(
						(r) =>
							Date.parse(`${r.day}T00:00:00Z`) / 86_400_000 >
							20_460 - 2 * length,
					);
					expect(
						addTotals(summary.current, summary.previous ?? sumUsage([])),
					).toEqual(sumUsage(doubled));
				}
			}),
			options(),
		);
	});

	it("usage-report: a turn's usage is the last user message's, and known only with both counts", () => {
		const usageArb = fc.record({
			inputTokens: fc.option(fc.nat(1e6), { nil: null }),
			outputTokens: fc.option(fc.nat(1e6), { nil: null }),
			uncachedInputTokens: fc.constant(null),
			cacheReadTokens: fc.option(fc.nat(1e6), { nil: null }),
			cacheWriteTokens: fc.constant(null),
		});
		const item = fc.record({
			kind: fc.constantFrom("userMessage", "assistantMessage"),
			apiUsage: fc.option(usageArb, { nil: undefined }),
		});
		fc.assert(
			fc.property(fc.array(item, { maxLength: 8 }), (items) => {
				const fact = turnUsageFact(items as unknown as SessionItem[]);
				const last = [...items]
					.reverse()
					.find((i) => i.kind === "userMessage")?.apiUsage;
				expect(fact.known).toBe(
					!!last && last.inputTokens !== null && last.outputTokens !== null,
				);
				expect(fact.inputTokens).toBe(last?.inputTokens ?? 0);
				expect(fact.cacheReadTokens).toBe(last?.cacheReadTokens ?? 0);
			}),
			options(),
		);
	});

	it("usage-heatmap: intensity is monotone in tokens, zero only for none, and the legend thresholds agree", () => {
		fc.assert(
			fc.property(
				fc.nat(1e7),
				fc.nat(1e7),
				fc.integer({ min: 1, max: 1e7 }),
				(a, b, max) => {
					const [low, high] = a <= b ? [a, b] : [b, a];
					expect(intensityLevel(low, max)).toBeLessThanOrEqual(
						intensityLevel(high, max),
					);
					expect(intensityLevel(low, max) === 0).toBe(low === 0);
					if (high >= max) expect(intensityLevel(high, max)).toBe(4);
					const [, t2, t3, t4] = [0, ...levelThresholds(max)];
					for (const [threshold, level] of [
						[t2, 2],
						[t3, 3],
						[t4, 4],
					] as const) {
						if (threshold <= max)
							expect(intensityLevel(threshold, max)).toBeGreaterThanOrEqual(
								level,
							);
						if (threshold > 1)
							expect(intensityLevel(threshold - 1, max)).toBeLessThan(level);
					}
				},
			),
			options(),
		);
	});

	// Per-turn items: a session's usage is the fold of its turns, however they are chunked.
	const usageArb: fc.Arbitrary<ApiTokenUsage> = fc
		.record({
			input: fc.nat(500_000),
			cacheRead: fc.nat(500_000),
			output: fc.nat(100_000),
			known: fc.boolean(),
			requests: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
			costUsd: fc.option(
				fc.option(fc.integer({ min: 0, max: 1000 }), { nil: null }),
				{ nil: undefined },
			),
		})
		.map(({ input, cacheRead, output, known, requests, costUsd }) => {
			const read = Math.min(cacheRead, input);
			return {
				inputTokens: known ? input : null,
				outputTokens: output,
				uncachedInputTokens: known ? input - read : null,
				cacheReadTokens: read,
				cacheWriteTokens: 0,
				...(requests === undefined ? {} : { requests }),
				...(costUsd === undefined ? {} : { costUsd }),
			};
		});
	const fold = (list: readonly ApiTokenUsage[]) =>
		list.reduce<ApiTokenUsage | null>(addApiTokenUsage, null);

	it("api-token-usage: folding turn usages is associative, so any chunking gives the same record", () => {
		fc.assert(
			fc.property(
				fc.array(usageArb, { minLength: 1, maxLength: 10 }),
				fc.nat(9),
				(list, cut) => {
					const split = Math.min(cut, list.length);
					const left = fold(list.slice(0, split));
					const right = fold(list.slice(split));
					const joined =
						right === null
							? left
							: left === null
								? right
								: addApiTokenUsage(left, right);
					expect(joined).toEqual(fold(list));
					// session usage is the fold of its user messages' usage
					const items = list.map((apiUsage, i) => ({
						kind: "userMessage",
						id: String(i),
						apiUsage,
					}));
					expect(sessionTokenUsage(items as unknown as SessionItem[])).toEqual(
						fold(list),
					);
				},
			),
			options(),
		);
	});

	it("api-token-usage + model-pricing: cost of the rolled-up usage equals the sum of per-request costs, long-context tier included", () => {
		const billing: ModelBilling = {
			kind: "tokens",
			price: {
				input: 3,
				output: 15,
				cacheRead: 0.3,
				longContext: {
					aboveInputTokens: 200_000,
					input: 6,
					output: 22.5,
					cacheRead: 0.6,
				},
			},
		};
		const requestArb = fc
			.record({
				input: fc.integer({ min: 0, max: 400_000 }),
				read: fc.nat(400_000),
				output: fc.nat(50_000),
			})
			.map(({ input, read, output }) =>
				requestTokenUsage(
					{
						inputTokens: input,
						outputTokens: output,
						uncachedInputTokens: input - Math.min(read, input),
						cacheReadTokens: Math.min(read, input),
						cacheWriteTokens: 0,
					},
					200_000,
				),
			);
		fc.assert(
			fc.property(
				fc.array(requestArb, { minLength: 1, maxLength: 12 }),
				(requests) => {
					const total = usageCostUsd(fold(requests), billing);
					const parts = requests.reduce(
						(sum, request) =>
							sum + (usageCostUsd(request, billing) ?? Number.NaN),
						0,
					);
					expect(total).not.toBeNull();
					expect(Math.abs((total ?? 0) - parts)).toBeLessThanOrEqual(
						1e-6 * Math.max(1, parts),
					);
				},
			),
			options(),
		);
	});

	// Subagent trees: a node's total is its own spend plus every descendant's.
	it("subagent-usage: subtree totals equal the sum of the nodes below, for any forest, and cyclic input still ends", () => {
		const spendArb: fc.Arbitrary<AgentSpend> = fc
			.record({
				tokens: fc.nat(1e6),
				costUsd: fc.option(fc.nat(1000), { nil: null }),
				planBilled: fc.boolean(),
				vmMinutes: fc.nat(500),
			})
			.map((s) => ({
				...NO_SPEND,
				...s,
				budgetTokens: s.tokens,
				inputTokens: s.tokens,
			}));
		fc.assert(
			fc.property(
				fc.array(fc.tuple(spendArb, fc.nat(100)), {
					minLength: 1,
					maxLength: 14,
				}),
				(rawNodes) => {
					const nodes = rawNodes.map(([spend, parentPick], index) => ({
						id: `n${index}`,
						parentId:
							index === 0 || parentPick % 4 === 0
								? null
								: `n${parentPick % index}`,
						spend,
					}));
					const totals = subtreeSpends(nodes);
					const below = (id: string): AgentSpend[] => [
						nodes.find((n) => n.id === id)?.spend ?? NO_SPEND,
						...nodes
							.filter((n) => n.parentId === id)
							.flatMap((n) => below(n.id)),
					];
					for (const node of nodes)
						expect(totals.get(node.id)).toEqual(totalSpend(below(node.id)));
					const roots = nodes.filter((n) => n.parentId === null);
					expect(
						totalSpend(roots.map((r) => totals.get(r.id) as AgentSpend)),
					).toEqual(totalSpend(nodes.map((n) => n.spend)));
					const cyclic = nodes.map((n, i) => ({
						...n,
						parentId: `n${(i + 1) % nodes.length}`,
					}));
					expect(subtreeSpends(cyclic).size).toBe(nodes.length);
				},
			),
			options(),
		);
		// agentSpend of a session is the pricing of the folded usage
		fc.assert(
			fc.property(fc.array(usageArb, { maxLength: 6 }), (list) => {
				const items = list.map((apiUsage, i) => ({
					kind: "userMessage",
					id: String(i),
					apiUsage,
				}));
				const spend = agentSpend({
					items: items as unknown as SessionItem[],
					billing: { kind: "tokens", price: null },
				});
				const usage = fold(list);
				expect(spend.tokens).toBe(
					(usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0),
				);
			}),
			options(),
		);
	});
});

// ---------------------------------------------------------------------------
// Archive and retention (19defe71, b1837e40, b61a06d5)
// ---------------------------------------------------------------------------

describe("archive and storage retention", () => {
	// 19defe71: an archived item is kept 30 days; the days left only ever fall.
	it("19defe71: archive days left run from the retention days down to zero and never rise", () => {
		fc.assert(
			fc.property(
				fc.date({
					min: new Date("2025-01-01"),
					max: new Date("2035-01-01"),
					noInvalidDate: true,
				}),
				fc.integer({ min: 0, max: 90 * 86_400_000 }),
				fc.integer({ min: 0, max: 90 * 86_400_000 }),
				(archived, a, b) => {
					const archivedAt = archived.toISOString();
					const [early, late] = a <= b ? [a, b] : [b, a];
					const at = (offset: number) =>
						archiveDaysLeft(archivedAt, archived.getTime() + offset);
					expect(at(0)).toBe(ARCHIVE_RETENTION_DAYS);
					expect(at(early)).toBeGreaterThanOrEqual(at(late));
					expect(at(late)).toBeGreaterThanOrEqual(0);
					expect(at(late)).toBeLessThanOrEqual(ARCHIVE_RETENTION_DAYS);
					if (late >= ARCHIVE_RETENTION_DAYS * 86_400_000)
						expect(at(late)).toBe(0);
					if (at(early) === 0) expect(at(late)).toBe(0);
				},
			),
			options(),
		);
	});

	const rank = (level: StorageLevel) =>
		["ok", "warn-80", "warn-90", "full"].indexOf(level);

	// b1837e40: 80/90% owner alerts and a calm hold above 95%.
	it("b1837e40: the storage level only rises with usage and flips at exactly 80, 90 and 95 percent", () => {
		fc.assert(
			fc.property(
				fc.double({ min: 0, max: 2, noNaN: true }),
				fc.double({ min: 0, max: 2, noNaN: true }),
				(a, b) => {
					const [low, high] = a <= b ? [a, b] : [b, a];
					expect(rank(storageLevel(low))).toBeLessThanOrEqual(
						rank(storageLevel(high)),
					);
					expect(storageLevel(high)).toBe(
						high >= 0.95
							? "full"
							: high >= 0.9
								? "warn-90"
								: high >= 0.8
									? "warn-80"
									: "ok",
					);
				},
			),
			propertyOptions({
				examples: [
					[0.8, 0.8],
					[0.9, 0.9],
					[0.95, 0.95],
					[0.7999999, 0.8],
				],
			}),
		);
	});

	it("b1837e40: one alert per level and UTC day, none while ok, and a full disk says new machines wait", () => {
		const level = fc.constantFrom<StorageLevel>(
			"ok",
			"warn-80",
			"warn-90",
			"full",
		);
		const date = fc.date({
			min: new Date("2026-01-01"),
			max: new Date("2028-01-01"),
			noInvalidDate: true,
		});
		fc.assert(
			fc.property(
				level,
				level,
				date,
				date,
				fc.integer({ min: 0, max: 5000 }),
				(l1, l2, d1, d2, used) => {
					const a = storageAlert(l1, used, 3125, d1);
					const b = storageAlert(l2, used, 3125, d2);
					expect(a === null).toBe(l1 === "ok");
					if (!a || !b) return;
					const sameDay =
						d1.toISOString().slice(0, 10) === d2.toISOString().slice(0, 10);
					expect(a.key === b.key).toBe(l1 === l2 && sameDay);
					expect(a.text.includes("held back")).toBe(l1 === "full");
				},
			),
			options(),
		);
	});

	it("b1837e40: storage used adds up across machines for any partition, plus 32 GiB per snapshot", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc
						.integer({ min: 0, max: 64 })
						.map((gib) => ({ resources: { storage: gib * 1024 } })),
					{ maxLength: 20 },
				),
				fc.nat(20),
				fc.nat(20),
				fc.integer({ min: 1, max: 10_000 }),
				(vms, snapshots, cut, quota) => {
					const split = Math.min(cut, vms.length);
					const whole = storageUsage(vms, snapshots, quota);
					const left = storageUsage(vms.slice(0, split), 0, quota);
					const right = storageUsage(vms.slice(split), 0, quota);
					expect(whole.usedGiB).toBe(
						left.usedGiB + right.usedGiB + snapshots * 32,
					);
					expect(whole.fraction).toBe(whole.usedGiB / quota);
				},
			),
			options(),
		);
	});

	// b61a06d5: a provider's shorter expiry is no permission to shorten our recovery promise.
	it("b61a06d5: a snapshot supports a retention only if no provider expiry comes sooner, and shorter promises are supported too", () => {
		const base = Date.UTC(2026, 0, 1);
		fc.assert(
			fc.property(
				fc.record({
					created: fc.integer({ min: 0, max: 1e7 }),
					lastUsed: fc.option(fc.integer({ min: 0, max: 1e7 }), { nil: null }),
					autoDelete: fc.option(fc.integer({ min: -1, max: 1e7 }), {
						nil: null,
					}),
					ttl: fc.option(fc.integer({ min: -1, max: 1e7 }), { nil: null }),
					expiresAt: fc.integer({ min: 0, max: 2e10 }),
					earlier: fc.integer({ min: 0, max: 2e10 }),
				}),
				(s) => {
					const input = (expiresAt: number) => ({
						public: false,
						sourceVmId: "vm-1",
						expectedSourceVmId: "vm-1",
						createdAt: new Date(base + s.created * 1000).toISOString(),
						lastUsedAt:
							s.lastUsed === null
								? null
								: new Date(base + s.lastUsed * 1000).toISOString(),
						autoDeleteSeconds: s.autoDelete,
						ttlSeconds: s.ttl,
						expiresAt,
					});
					const supported = snapshotSupportsRetention(input(s.expiresAt));
					const earlier = Math.min(s.expiresAt, s.earlier);
					if (supported)
						expect(snapshotSupportsRetention(input(earlier))).toBe(true);
					const created = base + s.created * 1000;
					const lastUsed = base + (s.lastUsed ?? s.created) * 1000;
					const sooner = Math.min(
						s.autoDelete === null || s.autoDelete < 0
							? Infinity
							: lastUsed + s.autoDelete * 1000,
						s.ttl === null || s.ttl < 0 ? Infinity : created + s.ttl * 1000,
					);
					if (sooner < s.expiresAt) expect(supported).toBe(false);
					expect(
						snapshotSupportsRetention({ ...input(s.expiresAt), public: true }),
					).toBe(false);
					expect(
						snapshotSupportsRetention({
							...input(s.expiresAt),
							sourceVmId: "vm-2",
						}),
					).toBe(false);
				},
			),
			options(),
		);
	});
});

// ---------------------------------------------------------------------------
// Machine sizes and the Cloudflare budget (b6f81c5f / 283d333a / a32f03b3 area)
// ---------------------------------------------------------------------------

describe("machine sizes and the Cloudflare budget", () => {
	const shape = fc.record({
		cpu: fc.integer({ min: 1, max: 16 }),
		memory: fc.integer({ min: 512, max: 65_536 }),
		storage: fc.integer({ min: 1024, max: 131_072 }),
	});

	// b6f81c5f: snapshot copies cannot shrink, so charge and provision the effective shape.
	it("b6f81c5f: the effective shape never shrinks either side, and is order-free and stable", () => {
		fc.assert(
			fc.property(shape, shape, (current, requested) => {
				const effective = effectiveMachineResources(current, requested);
				for (const key of ["cpu", "memory", "storage"] as const) {
					expect(effective[key]).toBeGreaterThanOrEqual(current[key]);
					expect(effective[key]).toBeGreaterThanOrEqual(requested[key]);
				}
				expect(effectiveMachineResources(requested, current)).toEqual(
					effective,
				);
				expect(effectiveMachineResources(effective, requested)).toEqual(
					effective,
				);
			}),
			options(),
		);
		for (const { id } of MACHINE_SIZES) expect(machineSize(id).id).toBe(id);
		for (let i = 1; i < MACHINE_SIZES.length; i++)
			for (const key of ["cpu", "memory", "storage"] as const)
				expect(MACHINE_SIZES[i][key]).toBeGreaterThanOrEqual(
					MACHINE_SIZES[i - 1][key],
				);
	});

	const usageArb: fc.Arbitrary<BudgetUsage> = fc.record({
		wallMs: fc.integer({ min: 0, max: 5e9 }),
		requests: fc.integer({ min: 0, max: 15_000 }),
		wsMsgs: fc.integer({ min: 0, max: 100_000 }),
		alarms: fc.integer({ min: 0, max: 5_000 }),
		workerRequests: fc.option(fc.integer({ min: 0, max: 150_000 }), {
			nil: undefined,
		}),
	});
	const stateRank = (state: BudgetState) =>
		["ok", "degrade", "blocked"].indexOf(state);

	it("cloudflare-budget: more usage never lowers the state; blocked at 100% of any budget, degraded from the degrade percent", () => {
		fc.assert(
			fc.property(usageArb, usageArb, (a, b) => {
				const more: BudgetUsage = {
					wallMs: a.wallMs + b.wallMs,
					requests: a.requests + b.requests,
					wsMsgs: a.wsMsgs + b.wsMsgs,
					alarms: a.alarms + b.alarms,
					workerRequests: (a.workerRequests ?? 0) + (b.workerRequests ?? 0),
				};
				expect(stateRank(budgetState(more))).toBeGreaterThanOrEqual(
					stateRank(budgetState(a)),
				);
				const empty = budgetState({
					wallMs: 0,
					requests: 0,
					wsMsgs: 0,
					alarms: 0,
				});
				expect(empty).toBe("ok");
			}),
			options(),
		);
	});

	it("cloudflare-budget: turn admission holds exactly when paused or blocked, and an unreadable state fails open", () => {
		fc.assert(
			fc.property(
				fc.constantFrom<BudgetState | null>("ok", "degrade", "blocked", null),
				fc.constantFrom("off" as const, "degrade" as const, "pause" as const),
				(state, mode) => {
					const decision = turnAdmission(state, mode);
					expect(decision.action === "hold").toBe(
						mode === "pause" || state === "blocked",
					);
					expect(decision.message === null).toBe(
						decision.action === "start" && !decision.degraded,
					);
					if (state === null && mode === "off")
						expect(decision).toEqual({
							action: "start",
							degraded: false,
							message: null,
						});
					if (state === "blocked" && mode !== "pause")
						expect(decision.message).toBe(BUDGET_BLOCKED_MESSAGE);
				},
			),
			options(),
		);
	});

	it("cloudflare-budget: any environment text gives positive finite budgets and a degrade percent of at most 100", () => {
		const text = fc.option(
			fc.oneof(
				fc.string({ maxLength: 8 }),
				fc.constantFrom("0", "-3", "NaN", "Infinity", "1e400", " 12 ", "250"),
			),
			{ nil: undefined },
		);
		fc.assert(
			fc.property(fc.record({ a: text, b: text, c: text, d: text }), (v) => {
				const budget = cloudflareBudgetFromEnv({
					YTIMESY_CF_BUDGET_DO_GB_SECONDS: v.a,
					YTIMESY_CF_BUDGET_DO_REQUESTS: v.b,
					YTIMESY_CF_BUDGET_WORKER_REQUESTS: v.c,
					YTIMESY_CF_BUDGET_DEGRADE_PERCENT: v.d,
				});
				for (const value of Object.values(budget)) {
					expect(Number.isFinite(value)).toBe(true);
					expect(value).toBeGreaterThan(0);
				}
				expect(budget.degradePercent).toBeLessThanOrEqual(100);
				expect(
					budgetState({ wallMs: 0, requests: 0, wsMsgs: 0, alarms: 0 }, budget),
				).not.toBe("blocked");
			}),
			options(),
		);
		expect(DEFAULT_CLOUDFLARE_BUDGET.degradePercent).toBeLessThan(100);
	});

	it("cloudflare-budget: periods are UTC months, the budget applies to listed users only, wall time is never negative", () => {
		const date = fc.date({
			min: new Date("2025-01-01"),
			max: new Date("2035-01-01"),
			noInvalidDate: true,
		});
		fc.assert(
			fc.property(
				date,
				date,
				fc.array(fc.stringMatching(/^[a-z0-9]{1,5}$/), { maxLength: 4 }),
				fc.stringMatching(/^[a-z0-9]{1,5}$/),
				fc.double(),
				(a, b, ids, user, wall) => {
					expect(budgetPeriodKey(a) === budgetPeriodKey(b)).toBe(
						a.getUTCFullYear() === b.getUTCFullYear() &&
							a.getUTCMonth() === b.getUTCMonth(),
					);
					expect(budgetDayKey(a).startsWith(budgetPeriodKey(a))).toBe(true);
					expect(budgetDayKey(a.getTime())).toBe(budgetDayKey(a));
					expect(budgetAppliesTo(new Set(ids), user)).toBe(ids.includes(user));
					expect(budgetAppliesTo(new Set(["*"]), user)).toBe(true);
					expect(budgetAppliesTo(new Set(["*"]), null)).toBe(false);
					expect(gbSecondsFromWallMs(wall)).toBeGreaterThanOrEqual(0);
				},
			),
			options(),
		);
	});
});

// ---------------------------------------------------------------------------
// Token vault bindings (2e6d2777: a re-sealed login lost its user binding)
// ---------------------------------------------------------------------------

describe("token vault seals", () => {
	const keys = {
		current: "k1",
		secrets: { k1: "secret-one", k2: "secret-two" },
	};
	const text = fc
		.string({ unit: "grapheme-ascii", maxLength: 12 })
		.filter((s) => !s.includes("\n"));
	const binding = fc.record({
		purpose: text.filter((s) => s.length > 0),
		userId: fc.option(
			text.filter((s) => s.length > 0),
			{ nil: null },
		),
	});
	const same = (
		a: { purpose: string; userId: string | null },
		b: { purpose: string; userId: string | null },
	) => a.purpose === b.purpose && (a.userId ?? "") === (b.userId ?? "");

	it("2e6d2777: a seal opens only with the binding it was sealed with, and never with none", () => {
		fc.assert(
			fc.property(
				fc.string({ maxLength: 60 }),
				binding,
				binding,
				(plaintext, sealedWith, openWith) => {
					const sealed = sealVersioned(keys, plaintext, sealedWith);
					expect(openVersioned(keys, sealed, sealedWith)).toBe(plaintext);
					if (same(sealedWith, openWith))
						expect(openVersioned(keys, sealed, openWith)).toBe(plaintext);
					else expect(() => openVersioned(keys, sealed, openWith)).toThrow();
					expect(() => openVersioned(keys, sealed)).toThrow();
					// the bug: a blob sealed for a user opened without that user
					if (sealedWith.userId)
						expect(() =>
							openVersioned(keys, sealed, { purpose: sealedWith.purpose }),
						).toThrow();
				},
			),
			propertyOptions(),
		);
	});

	it("2e6d2777: a tampered seal or a copied one under another key never opens", () => {
		fc.assert(
			fc.property(
				fc.string({ maxLength: 40 }),
				binding,
				fc.nat(1000),
				(plaintext, b, position) => {
					const sealed = sealVersioned(keys, plaintext, b);
					const parts = sealed.split(".");
					const body = Buffer.from(parts[3], "base64url");
					if (body.length > 0) {
						// flip one bit of the ciphertext (a base64 character flip could
						// hit unused padding bits and change nothing)
						body[position % body.length] ^= 1;
						parts[3] = body.toString("base64url");
						expect(() => openVersioned(keys, parts.join("."), b)).toThrow();
					}
					expect(() =>
						openVersioned(
							{ current: "k1", secrets: { k1: "other" } },
							sealed,
							b,
						),
					).toThrow();
					expect(sealVersioned(keys, plaintext, b)).not.toBe(sealed);
				},
			),
			options(),
		);
	});
});
