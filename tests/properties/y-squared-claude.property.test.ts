// Property tests for Y² wake scheduling, image bytes in transcripts and the
// Claude Code route rule.
//
// Fix commits: 9c480f39 (a wake that fails to send is kept and retried),
// c06f856e (a viewed image's bytes never reach the card or stored transcript),
// 1b1b0e5a (Y² never starts on the Claude Code route).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { withoutImageBytes } from "../../src/domain/api-progress";
import {
	CLAUDE_CODE_MODELS,
	claudeCodeRouteId,
	isClaudeCodeRoute,
} from "../../src/domain/claude-code-route";
import { withoutClaudeCodeModels } from "../../src/domain/y-squared";
import {
	CREW_BURST_GAP_MS,
	CREW_HEARTBEAT_AFTER_MS,
	CREW_HEARTBEAT_EVERY_MS,
	CREW_WAKE_RETRIES,
	CREW_WORKING_MAX_MS,
	crewWakeDueAt,
	heartbeatDueAt,
	wakeRetryDelayMs,
} from "../../src/domain/y-squared-crew";
import { propertyOptions } from "./support";

describe("wake retries (9c480f39)", () => {
	it("the wait before each retry is positive, never shrinks and never exceeds five minutes", () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 60 }), (failures) => {
				const wait = wakeRetryDelayMs(failures);
				expect(wait).toBeGreaterThan(0);
				expect(wait).toBeLessThanOrEqual(5 * 60_000);
				expect(wakeRetryDelayMs(failures + 1)).toBeGreaterThanOrEqual(wait);
			}),
			propertyOptions(),
		);
	});

	it("the whole retry ladder is bounded, so a wake is retried a limited number of times over a limited time", () => {
		let total = 0;
		for (let failures = 1; failures < CREW_WAKE_RETRIES; failures++)
			total += wakeRetryDelayMs(failures);
		expect(CREW_WAKE_RETRIES).toBeGreaterThan(1);
		expect(total).toBeLessThanOrEqual(CREW_WAKE_RETRIES * 5 * 60_000);
	});
});

describe("wake timing (9c480f39)", () => {
	it("a wake is due no earlier than its delay and no earlier than one burst gap after the previous wake", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 1e12 }),
				fc.integer({ min: 0, max: 1e12 }),
				fc.integer({ min: 0, max: 600_000 }),
				(lastWakeAt, now, delay) => {
					const due = crewWakeDueAt(lastWakeAt, now, delay);
					expect(due).toBeGreaterThanOrEqual(now + delay);
					expect(due).toBeGreaterThanOrEqual(lastWakeAt + CREW_BURST_GAP_MS);
					expect(
						due === now + delay || due === lastWakeAt + CREW_BURST_GAP_MS,
					).toBe(true);
				},
			),
			propertyOptions(),
		);
	});

	it("heartbeats: none without live working threads; otherwise never sooner than the quiet period or the spacing from the last heartbeat; stale rows are ignored", () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 0, max: 1e10 }), { maxLength: 5 }),
				fc.integer({ min: 0, max: 1e10 }),
				fc.integer({ min: 0, max: 1e10 }),
				fc.integer({ min: 0, max: 1e11 }),
				(workingSince, lastWakeAt, lastHeartbeatAt, now) => {
					const due = heartbeatDueAt({
						workingSince,
						lastWakeAt,
						lastHeartbeatAt,
						now,
					});
					const live = workingSince.filter(
						(since) => now - since < CREW_WORKING_MAX_MS,
					);
					if (!live.length) {
						expect(due).toBeNull();
						return;
					}
					expect(due).not.toBeNull();
					expect(due as number).toBeGreaterThanOrEqual(
						lastHeartbeatAt + CREW_HEARTBEAT_EVERY_MS,
					);
					expect(due as number).toBeGreaterThanOrEqual(
						Math.min(...live) + CREW_HEARTBEAT_AFTER_MS,
					);
					expect(due as number).toBeGreaterThanOrEqual(
						lastWakeAt + CREW_HEARTBEAT_AFTER_MS,
					);
				},
			),
			propertyOptions(),
		);
	});
});

describe("image bytes never reach the card or transcript (c06f856e)", () => {
	it("a result carrying base64 loses it, keeps its other fields, and says how big it was", () => {
		fc.assert(
			fc.property(
				fc.base64String({ minLength: 4, maxLength: 4000 }),
				fc.dictionary(
					fc.stringMatching(/^[a-z]{1,6}$/),
					fc.string({ maxLength: 8 }),
					{ maxKeys: 4 },
				),
				(base64, other) => {
					fc.pre(!("base64" in other) && !("image" in other));
					const out = withoutImageBytes({ ...other, base64 }) as Record<
						string,
						unknown
					>;
					expect(JSON.stringify(out)).not.toContain(base64);
					expect("base64" in out).toBe(false);
					for (const [key, value] of Object.entries(other))
						expect(out[key]).toBe(value);
					expect(String(out.image)).toMatch(/^\[\d+ KB, not stored\]$/);
				},
			),
			propertyOptions(),
		);
	});

	it("anything without a string base64 field comes back untouched, and nothing throws", () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				const hasBase64 =
					typeof value === "object" &&
					value !== null &&
					!Array.isArray(value) &&
					typeof (value as { base64?: unknown }).base64 === "string";
				fc.pre(!hasBase64);
				expect(withoutImageBytes(value)).toBe(value);
			}),
			propertyOptions(),
		);
	});
});

describe("Y² never uses the Claude Code route (1b1b0e5a)", () => {
	it("filters every Claude Code model and keeps the others in order", () => {
		const claude = CLAUDE_CODE_MODELS.map((model) => ({
			id: claudeCodeRouteId(model.id),
		}));
		fc.assert(
			fc.property(
				fc.array(
					fc.oneof(
						fc.constantFrom(...claude),
						fc.stringMatching(/^[a-z0-9/_.-]{1,16}$/).map((id) => ({ id })),
					),
					{ maxLength: 12 },
				),
				(models) => {
					const out = withoutClaudeCodeModels(models);
					expect(out.some((model) => isClaudeCodeRoute(model.id))).toBe(false);
					expect(out).toEqual(
						models.filter((model) => !isClaudeCodeRoute(model.id)),
					);
				},
			),
			propertyOptions(),
		);
	});
});
