// Model-based property tests for machine ownership: a chat is owned by at
// most one machine, whatever the interleaving of racing replacements, and the
// shared replacement slots never exceed their limit.
//
// Fix commits: 6b4c8cfb (replacement under a shared slot limit and an atomic
// machine swap), 97958bc9 (old VM keeps retrying while the copy is made: no
// double owner), 7e0aa5cd (a VM that will not start is replaced after a
// window of failures), 2e6abe18 (snapshot copies retry while the VM cap holds).
import { PGlite } from "@electric-sql/pglite";
import fc from "fast-check";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	MACHINE_START_ABANDON_MIN_FAILURES,
	MACHINE_START_ABANDON_WINDOW_MS,
	machineStartAbandoned,
} from "../../src/domain/machine-replacement";
import { propertyOptions, slowPropertyOptions } from "./support";

let db: PGlite;
vi.mock("../../src/server/adapters/database", () => ({
	database: () => ({
		query: async (sql: string, params: unknown[]) => db.query(sql, params),
	}),
}));

const { swapAgentSessionProviderRef } = await import(
	"../../src/server/adapters/agent-sessions"
);
const { acquireReplacementSlot, releaseReplacementSlot } = await import(
	"../../src/server/adapters/machine-replacement-slots"
);

const SESSION = "11111111-2222-3333-4444-555555555555";

beforeAll(async () => {
	db = new PGlite();
	await db.exec(
		`create table agent_session(id uuid primary key, provider_ref text, status text, updated_at timestamptz);
		 create table machine_replacement_slot(slot int primary key check (slot >= 1), holder text not null, expires_at timestamptz not null)`,
	);
});
afterAll(async () => {
	await db.close();
});
beforeEach(async () => {
	await db.exec(
		"delete from agent_session; delete from machine_replacement_slot",
	);
});

type Swap = {
	readonly kind: "swap";
	readonly from: "current" | "stale";
	readonly staleIndex: number;
};
type Race = { readonly kind: "race"; readonly width: number };

describe("machine ownership swap (6b4c8cfb, 97958bc9)", () => {
	// Model: the owner is the last successful swap's target. A swap succeeds
	// iff its `from` is the current owner (compare and swap).
	it("matches a compare-and-swap model under any sequence of single and racing swaps", async () => {
		const command = fc.oneof(
			fc.record({
				kind: fc.constant("swap" as const),
				from: fc.constantFrom("current" as const, "stale" as const),
				staleIndex: fc.nat(8),
			}),
			fc.record({
				kind: fc.constant("race" as const),
				width: fc.integer({ min: 2, max: 5 }),
			}),
		);
		await fc.assert(
			fc.asyncProperty(
				fc.array(command as fc.Arbitrary<Swap | Race>, { maxLength: 14 }),
				async (commands) => {
					await db.exec("delete from agent_session");
					await db.query(
						"insert into agent_session values($1,'vm-0','ready',now())",
						[SESSION],
					);
					const history = ["vm-0"]; // every owner so far, newest last
					let counter = 0;
					const owner = async () =>
						(
							await db.query<{ provider_ref: string }>(
								"select provider_ref from agent_session where id=$1",
								[SESSION],
							)
						).rows;
					for (const c of commands) {
						const current = history[history.length - 1] as string;
						if (c.kind === "swap") {
							const from =
								c.from === "current"
									? current
									: (history[c.staleIndex % history.length] as string);
							const to = `vm-${++counter}`;
							const won = await swapAgentSessionProviderRef(SESSION, from, to);
							expect(won).toBe(from === current);
							if (won) history.push(to);
						} else {
							const targets = Array.from(
								{ length: c.width },
								() => `vm-${++counter}`,
							);
							const results = await Promise.all(
								targets.map((to) =>
									swapAgentSessionProviderRef(SESSION, current, to),
								),
							);
							expect(results.filter(Boolean)).toHaveLength(1);
							const winner = targets[results.indexOf(true)] as string;
							history.push(winner);
						}
						const rows = await owner();
						expect(rows).toHaveLength(1);
						expect(rows[0]?.provider_ref).toBe(history[history.length - 1]);
					}
				},
			),
			slowPropertyOptions(),
		);
	});
});

type SlotCommand =
	| { readonly kind: "acquire"; readonly holder: number }
	| { readonly kind: "release"; readonly slot: number; readonly holder: number }
	| { readonly kind: "expire"; readonly slot: number };

describe("shared replacement slots (6b4c8cfb)", () => {
	it("matches a slot-table model: never more holders than slots, only the holder releases, expired slots are taken over", async () => {
		const max = 3;
		const command = fc.oneof(
			fc.record({ kind: fc.constant("acquire" as const), holder: fc.nat(4) }),
			fc.record({
				kind: fc.constant("release" as const),
				slot: fc.integer({ min: 1, max }),
				holder: fc.nat(4),
			}),
			fc.record({
				kind: fc.constant("expire" as const),
				slot: fc.integer({ min: 1, max }),
			}),
		);
		await fc.assert(
			fc.asyncProperty(
				fc.array(command as fc.Arbitrary<SlotCommand>, { maxLength: 25 }),
				async (commands) => {
					await db.exec("delete from machine_replacement_slot");
					const model = new Map<number, { holder: string; expired: boolean }>();
					for (const c of commands) {
						if (c.kind === "acquire") {
							const holder = `h${c.holder}`;
							let expected: number | null = null;
							for (let slot = 1; slot <= max && expected === null; slot++) {
								const row = model.get(slot);
								if (!row || row.expired) expected = slot;
							}
							const got = await acquireReplacementSlot(holder, max);
							expect(got).toBe(expected);
							if (expected !== null)
								model.set(expected, { holder, expired: false });
						} else if (c.kind === "release") {
							await releaseReplacementSlot(c.slot, `h${c.holder}`);
							if (model.get(c.slot)?.holder === `h${c.holder}`)
								model.delete(c.slot);
						} else {
							await db.query(
								"update machine_replacement_slot set expires_at = now() - interval '1 second' where slot=$1",
								[c.slot],
							);
							const row = model.get(c.slot);
							if (row) row.expired = true;
						}
						const live = await db.query<{ n: number }>(
							"select count(*)::int n from machine_replacement_slot where expires_at >= now()",
						);
						expect(live.rows[0]?.n).toBeLessThanOrEqual(max);
						expect(
							[...model.values()].filter((r) => !r.expired).length,
						).toBeLessThanOrEqual(max);
					}
				},
			),
			slowPropertyOptions(),
		);
	});

	it("simultaneous askers never share a slot and never exceed the limit", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: 4 }),
				fc.integer({ min: 1, max: 9 }),
				async (max, askers) => {
					await db.exec("delete from machine_replacement_slot");
					const got = await Promise.all(
						Array.from({ length: askers }, (_, i) =>
							acquireReplacementSlot(`h${i}`, max),
						),
					);
					const granted = got.filter((slot): slot is number => slot !== null);
					expect(granted).toHaveLength(Math.min(max, askers));
					expect(new Set(granted).size).toBe(granted.length);
				},
			),
			slowPropertyOptions(),
		);
	});
});

// 7e0aa5cd / 6b4c8cfb: when a VM that will not start is given up on.
describe("machine start abandonment (7e0aa5cd, 6b4c8cfb)", () => {
	const at = fc
		.integer({ min: 0, max: 10_000_000 })
		.map((ms) => new Date(1_800_000_000_000 + ms));

	it("never abandons without a recorded failure or below the minimum failure count", () => {
		fc.assert(
			fc.property(
				at,
				fc.integer({ min: 0, max: MACHINE_START_ABANDON_MIN_FAILURES - 1 }),
				fc.integer({ min: 0, max: 1e9 }),
				(first, failures, later) => {
					const now = new Date(first.getTime() + later);
					expect(machineStartAbandoned({ firstFailureAt: null, now })).toBe(
						false,
					);
					expect(
						machineStartAbandoned({ firstFailureAt: first, now, failures }),
					).toBe(false);
				},
			),
			propertyOptions(),
		);
	});

	it("is monotone in time: once abandoned, later is abandoned too; a failure streak shorter than the window never is", () => {
		fc.assert(
			fc.property(
				at,
				fc.integer({ min: 0, max: 1e7 }),
				fc.integer({ min: 0, max: 1e7 }),
				fc.integer({ min: 1, max: 1e6 }),
				(first, a, b, windowMs) => {
					const [early, late] = a <= b ? [a, b] : [b, a];
					const f = (delta: number) =>
						machineStartAbandoned({
							firstFailureAt: first,
							now: new Date(first.getTime() + delta),
							windowMs,
							failures: 99,
						});
					if (f(early)) expect(f(late)).toBe(true);
					expect(f(windowMs - 1)).toBe(false);
					expect(f(windowMs)).toBe(true);
					expect(
						machineStartAbandoned({
							firstFailureAt: first,
							now: new Date(
								first.getTime() + MACHINE_START_ABANDON_WINDOW_MS - 1,
							),
							failures: 99,
						}),
					).toBe(false);
				},
			),
			propertyOptions(),
		);
	});
});
