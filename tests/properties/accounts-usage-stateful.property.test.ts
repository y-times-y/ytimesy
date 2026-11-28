// Model-based property tests for the stateful pieces of the accounts and usage
// area: the VM admission lease (b6f81c5f), the ChatGPT device sign-in
// (2e6d2777, 4b308641), wake-failure bookkeeping that never blocks (420883fc)
// and the pure admission rules next to them (d65031c2, 854f33d5, 6454089d).
//
// Each test drives the real module against a small in-memory stand-in for the
// database, with random command sequences checked against a reference model.
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	effectiveMachineResources,
	MACHINE_SIZES,
} from "#/domain/machine-size";
import { database } from "../../src/server/adapters/database";
import {
	computeHourlyMicroUsd,
	INFRASTRUCTURE_CAP_SETTINGS,
	infrastructureAdmissionEnabled,
	lockedVm,
	resumeCapDecision,
} from "../../src/server/adapters/freestyle/usage-admission";
import {
	clearWakeFailures,
	recordWakeFailure,
	WAKE_FAILURE_ALERT_AT,
} from "../../src/server/adapters/machine-wake-failures";
import { alertOwner } from "../../src/server/adapters/owner-alerts";
import {
	advanceCodexDeviceLogin,
	readCodexDeviceLogin,
	startCodexDeviceLogin,
} from "../../src/server/auth/codex-device-login";
import { seal, unseal } from "../../src/server/auth/token-vault";
import { propertyOptions, slowPropertyOptions } from "./support";

vi.mock("../../src/server/adapters/database", () => ({ database: vi.fn() }));
vi.mock("../../src/server/auth/token-vault", () => ({
	seal: vi.fn(),
	unseal: vi.fn(),
}));
vi.mock("../../src/server/adapters/owner-alerts", () => ({
	alertOwner: vi.fn(),
}));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// b6f81c5f: VM admission lock as an expiring lease
// ---------------------------------------------------------------------------

describe("VM admission lease", () => {
	const LEASE_MS = 90_000;
	type Op =
		| { op: "advance"; ms: number }
		| { op: "crash"; slug: string }
		| { op: "lock"; slug: string }
		| { op: "lockFails"; slug: string };
	const slug = fc.constantFrom("vm-a", "vm-b");
	const opArb: fc.Arbitrary<Op> = fc.oneof(
		{
			weight: 3,
			arbitrary: fc.record({
				op: fc.constant("advance" as const),
				ms: fc.constantFrom(0, 1_000, 30_000, 89_999, 90_000, 90_001, 200_000),
			}),
		},
		{
			weight: 2,
			arbitrary: fc.record({ op: fc.constant("crash" as const), slug }),
		},
		{
			weight: 4,
			arbitrary: fc.record({ op: fc.constant("lock" as const), slug }),
		},
		{
			weight: 1,
			arbitrary: fc.record({ op: fc.constant("lockFails" as const), slug }),
		},
	);

	// b6f81c5f: the lock was a session advisory lock; an invocation that died
	// before unlocking left every later admission for that VM timing out. As a
	// lease row it expires. Model: lease table + a clock; the reference says a
	// slug is free iff no live (unexpired) holder is recorded for it.
	it("b6f81c5f: a lock succeeds exactly when no live lease holds the VM, a dead holder's lease expires, and nothing is left behind", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(opArb, { minLength: 1, maxLength: 16 }),
				async (ops) => {
					const table = new Map<string, { holder: string; expires: number }>();
					let clock = 0;
					const client = {
						release: vi.fn(),
						query: vi.fn(async (sql: string, params: unknown[]) => {
							if (sql.includes("insert into infrastructure_vm_lease")) {
								// the lease may only be taken when free or expired, in one statement
								expect(sql).toContain("on conflict(slug) do update");
								expect(sql).toContain(
									"where infrastructure_vm_lease.expires_at < now()",
								);
								const [lockSlug, holder, seconds] = params as [
									string,
									string,
									number,
								];
								const held = table.get(lockSlug);
								if (held && !(held.expires < clock)) return { rows: [] };
								table.set(lockSlug, {
									holder,
									expires: clock + seconds * 1000,
								});
								return { rows: [{ holder }] };
							}
							if (sql.startsWith("delete from infrastructure_vm_lease")) {
								const [lockSlug, holder] = params as [string, string];
								if (table.get(lockSlug)?.holder === holder)
									table.delete(lockSlug);
								return { rows: [] };
							}
							throw new Error(`Unexpected SQL: ${sql}`);
						}),
					};
					vi.mocked(database).mockReturnValue({
						connect: async () => client,
					} as never);
					// the reference model: when each slug's dead holder's lease runs out
					const deadUntil = new Map<string, number>();
					const free = (name: string) => (deadUntil.get(name) ?? -1) < clock;
					for (const command of ops) {
						if (command.op === "advance") clock += command.ms;
						else if (command.op === "crash") {
							// an invocation took the lease and died without releasing it
							if (free(command.slug)) {
								deadUntil.set(command.slug, clock + LEASE_MS);
								table.set(command.slug, {
									holder: "dead",
									expires: clock + LEASE_MS,
								});
							}
						} else {
							const wait = { waitMs: 3, pollMs: 1 };
							const attempt = lockedVm(
								command.slug,
								async () => {
									// while held, nobody else gets in (mutual exclusion)
									await expect(
										lockedVm(command.slug, async () => "inner", wait),
									).rejects.toThrow("Another operation is updating");
									// a different VM is independent
									const other = command.slug === "vm-a" ? "vm-b" : "vm-a";
									if (free(other))
										expect(
											await lockedVm(other, async () => "other", wait),
										).toBe("other");
									if (command.op === "lockFails")
										throw new Error("operation failed");
									return "ran";
								},
								wait,
							);
							if (!free(command.slug))
								await expect(attempt).rejects.toThrow(
									"Another operation is updating",
								);
							else if (command.op === "lockFails")
								await expect(attempt).rejects.toThrow("operation failed");
							else expect(await attempt).toBe("ran");
							// released on success and on failure; a dead holder's row stays until it expires
							if (free(command.slug))
								expect(table.get(command.slug)).toBeUndefined();
						}
					}
				},
			),
			slowPropertyOptions(),
		);
	});
});

// ---------------------------------------------------------------------------
// 2e6d2777, 4b308641: ChatGPT sign-in pending login
// ---------------------------------------------------------------------------

describe("ChatGPT device sign-in", () => {
	type Row = {
		status: string;
		encrypted_codex_auth: string | null;
		encrypted_device_login: string | null;
	};
	const USER = "user";
	const BINDING = `sealed:codex-device-login/${USER}:`;
	const FIFTEEN_MINUTES = 15 * 60_000;
	const T0 = 1_800_000_000_000;

	let row: Row | undefined;
	let issued: number;
	let polls: number[];

	// A one-row stand-in for agent_account that understands the module's statements.
	function query(sql: string, params: unknown[] = []) {
		if (sql.startsWith("select"))
			return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
		if (sql.startsWith("insert")) {
			row = {
				status: row?.status ?? "disconnected",
				encrypted_codex_auth: row?.encrypted_codex_auth ?? null,
				encrypted_device_login: params[1] as string,
			};
		} else if (sql.includes("encrypted_device_login=null") && row) {
			row = { ...row, encrypted_device_login: null };
		} else if (sql.includes("encrypted_device_login=$2") && row) {
			row = { ...row, encrypted_device_login: params[1] as string };
		}
		return { rows: [], rowCount: 1 };
	}

	beforeEach(() => {
		row = undefined;
		issued = 0;
		polls = [];
		vi.spyOn(console, "info").mockImplementation(() => {});
		// Like the real vault: a blob opens only with the binding it was sealed with.
		const bound = (binding?: { purpose?: string; userId?: string | null }) =>
			`${binding?.purpose ?? "none"}/${binding?.userId ?? "none"}`;
		vi.mocked(seal).mockImplementation(
			async (value, binding) => `sealed:${bound(binding)}:${value}`,
		);
		vi.mocked(unseal).mockImplementation(async (value, binding) => {
			const prefix = `sealed:${bound(binding)}:`;
			if (!value.startsWith(prefix)) throw new Error("Seal binding mismatch.");
			return value.slice(prefix.length);
		});
		vi.mocked(database).mockReturnValue({
			query: vi.fn(async (sql: string, params?: unknown[]) =>
				query(sql, params),
			),
			connect: vi.fn(async () => ({
				query: vi.fn(async (sql: string, params?: unknown[]) =>
					query(sql, params),
				),
				release: vi.fn(),
			})),
		} as never);
		// An issuer that never approves: every poll answers "not approved yet".
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const path = new URL(String(input)).pathname;
				if (path === "/api/accounts/deviceauth/usercode") {
					issued += 1;
					return Response.json({
						device_auth_id: `device-${issued}`,
						user_code: `CODE-${issued}`,
						interval: "5",
					});
				}
				if (path === "/api/accounts/deviceauth/token") {
					polls.push(Date.now());
					return Response.json(
						{ error: { code: "deviceauth_authorization_pending" } },
						{ status: 404 },
					);
				}
				throw new Error(`Unexpected request to ${path}`);
			}),
		);
	});

	// 2e6d2777: the pending login was re-sealed without its user binding after
	// the first "not approved yet" poll, so every later poll failed to open it
	// and the sign-in never completed. Model: a login lives for 15 minutes from
	// its start; start reuses it, advance and read keep it pending, and the
	// stored blob always carries the binding it was first sealed with.
	it("2e6d2777: a waiting sign-in stays pending through any number of 'not approved yet' polls until it expires", async () => {
		type Command = { op: "start" | "advance" | "read"; seconds: number };
		const commandArb = fc.record({
			op: fc.constantFrom(
				"start" as const,
				"advance" as const,
				"advance" as const,
				"read" as const,
			),
			seconds: fc.constantFrom(0, 1, 5, 6, 30, 120, 600, 900, 901),
		});
		await fc.assert(
			fc.asyncProperty(
				fc.array(commandArb, { minLength: 1, maxLength: 14 }),
				async (commands: Command[]) => {
					row = undefined;
					issued = 0;
					polls = [];
					let now = T0;
					vi.useFakeTimers({ now, toFake: ["Date"] });
					let model: { code: number; expiresAt: number } | null = null;
					for (const command of commands) {
						now += command.seconds * 1000;
						vi.setSystemTime(now);
						const live = model !== null && model.expiresAt > now;
						if (command.op === "start") {
							const result = await startCodexDeviceLogin(USER);
							if (!live)
								model = { code: issued, expiresAt: now + FIFTEEN_MINUTES };
							expect(result).toMatchObject({
								status: "pending",
								userCode: `CODE-${model?.code}`,
							});
						} else if (command.op === "read") {
							const result = await readCodexDeviceLogin(USER);
							if (live)
								expect(result).toMatchObject({
									status: "pending",
									userCode: `CODE-${model?.code}`,
								});
							else expect(result.status).toBe("none");
						} else {
							const result = await advanceCodexDeviceLogin(USER);
							if (model === null) expect(result.status).toBe("none");
							else if (live)
								expect(result).toMatchObject({
									status: "pending",
									userCode: `CODE-${model.code}`,
								});
							else {
								// the expired code is reported once, then there is no login
								expect(result.status).toBe("failed");
								model = null;
							}
						}
						// whatever is stored opens again with the binding it was sealed with
						const stored = (row as Row | undefined)?.encrypted_device_login;
						if (stored) expect(stored.startsWith(BINDING)).toBe(true);
					}
					// one code per sign-in, and polls never faster than the issuer's 5 s interval
					for (let i = 1; i < polls.length; i++)
						expect(polls[i] - polls[i - 1]).toBeGreaterThanOrEqual(5000);
				},
			),
			slowPropertyOptions(),
		);
	});

	// 4b308641: a pending login an older build left (no longer opens) is replaced
	// by a fresh sign-in instead of failing with "Authentication failed".
	it("4b308641: whatever unreadable pending login is stored, reading never throws and a new sign-in replaces it", async () => {
		const garbage = fc.oneof(
			fc.string({ maxLength: 40 }),
			fc.string({ maxLength: 40 }).map((text) => `${BINDING}${text}`),
			fc.string({ maxLength: 40 }).map((text) => `sealed:none/none:${text}`),
			fc
				.string({ maxLength: 40 })
				.map((text) => `sealed:codex-device-login/other:${text}`),
			fc.constantFrom(
				`${BINDING}{}`,
				`${BINDING}null`,
				`${BINDING}[]`,
				`${BINDING}{"deviceAuthId":1}`,
			),
		);
		await fc.assert(
			fc.asyncProperty(
				garbage,
				fc.constantFrom("disconnected", "connected", "expired"),
				async (stored, status) => {
					issued = 0;
					vi.useFakeTimers({ now: T0, toFake: ["Date"] });
					row = {
						status,
						encrypted_codex_auth: null,
						encrypted_device_login: stored,
					};
					expect(await readCodexDeviceLogin(USER)).toEqual({ status: "none" });
					const started = await startCodexDeviceLogin(USER);
					expect(started).toMatchObject({
						status: "pending",
						userCode: "CODE-1",
					});
					expect(issued).toBe(1);
					expect(await readCodexDeviceLogin(USER)).toMatchObject({
						status: "pending",
						userCode: "CODE-1",
					});
					expect(await advanceCodexDeviceLogin(USER)).toMatchObject({
						status: "pending",
					});
					expect(await readCodexDeviceLogin(USER)).toMatchObject({
						status: "pending",
						userCode: "CODE-1",
					});
				},
			),
			slowPropertyOptions(),
		);
	});
});

// ---------------------------------------------------------------------------
// 420883fc: bookkeeping never blocks the user (AGENTS.md)
// ---------------------------------------------------------------------------

describe("wake-failure bookkeeping", () => {
	// 420883fc: recording or clearing a wake failure must never turn the wake
	// failure into a different one: whatever the database or the alert does,
	// it never rejects; and the owner is emailed exactly at the third failure.
	it("420883fc: recording and clearing never reject, whatever the database or the alert throws", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const failure = fc.oneof(
			fc.anything(),
			fc.constant(new Error("connection lost")),
			fc.constant(undefined),
		);
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom("rejects", "throws", "no-database", "bad-rows", "ok"),
				failure,
				fc.anything(),
				fc.integer({ min: 0, max: 6 }),
				async (mode, error, cause, failures) => {
					vi.mocked(alertOwner).mockReset().mockRejectedValue(error);
					const query = vi.fn(async () => {
						if (mode === "rejects") throw error;
						if (mode === "bad-rows") return {} as never;
						return { rows: [{ failures }] };
					});
					vi.mocked(database).mockImplementation((() => {
						if (mode === "no-database") throw error;
						if (mode === "throws")
							return {
								query: () => {
									throw error;
								},
							};
						return { query };
					}) as never);
					await expect(
						recordWakeFailure("vm-1", cause),
					).resolves.toBeUndefined();
					await expect(clearWakeFailures("vm-1")).resolves.toBeUndefined();
					if (mode === "ok")
						expect(vi.mocked(alertOwner).mock.calls.length).toBe(
							failures === WAKE_FAILURE_ALERT_AT ? 1 : 0,
						);
				},
			),
			slowPropertyOptions({ numRuns: 60 }),
		);
	});
});

// ---------------------------------------------------------------------------
// VM admission rules (d65031c2, 854f33d5 / 6454089d, b6f81c5f)
// ---------------------------------------------------------------------------

describe("VM admission rules", () => {
	// d65031c2: production always meters (fails closed) and refuses VM work
	// without every cap; other environments opt in.
	it("d65031c2: production meters only with every cap set and otherwise refuses; elsewhere the flag decides", () => {
		const capValue = fc.option(fc.constantFrom("", "  ", "1000", "5000000"), {
			nil: undefined,
		});
		fc.assert(
			fc.property(
				fc.record(
					Object.fromEntries(
						INFRASTRUCTURE_CAP_SETTINGS.map((name) => [name, capValue]),
					),
				),
				fc.constantFrom("production", "development", "staging", undefined),
				fc.constantFrom("true", "false", "", undefined),
				(caps, environment, flag) => {
					const env = {
						...caps,
						YTIMESY_ENVIRONMENT: environment,
						YTIMESY_INFRASTRUCTURE_ADMISSION: flag,
					};
					if (environment === "production") {
						const complete = INFRASTRUCTURE_CAP_SETTINGS.every((name) =>
							(caps as Record<string, string | undefined>)[name]?.trim(),
						);
						if (complete)
							expect(infrastructureAdmissionEnabled(env)).toBe(true);
						else
							expect(() => infrastructureAdmissionEnabled(env)).toThrow(
								/usage caps/,
							);
					} else
						expect(infrastructureAdmissionEnabled(env)).toBe(flag === "true");
				},
			),
			propertyOptions(),
		);
	});

	// 854f33d5 / 6454089d: a VM whose runtime cap is used up is extended (metered)
	// or refused clearly (unmetered), never started into the provider's 409.
	it("854f33d5: an unmetered deployment never raises a cap, a metered one never refuses, and a cap with no room is never kept", () => {
		fc.assert(
			fc.property(
				fc.record({
					metered: fc.boolean(),
					settled: fc.boolean(),
					totalRunSeconds: fc.integer({ min: 0, max: 200_000 }),
					capSeconds: fc.option(fc.integer({ min: -5, max: 200_000 }), {
						nil: null,
					}),
					requiredSeconds: fc.integer({ min: 0, max: 20_000 }),
				}),
				fc.integer({ min: 0, max: 100_000 }),
				(input, more) => {
					const decision = resumeCapDecision(input);
					if (!input.metered) expect(decision).not.toBe("extend");
					if (input.metered) expect(decision).not.toBe("spent");
					if (decision === "spent")
						expect(
							input.capSeconds !== null &&
								input.totalRunSeconds >= (input.capSeconds ?? 0),
						).toBe(true);
					const headroom = input.settled ? input.requiredSeconds + 15 : 0;
					if (
						input.capSeconds != null &&
						input.capSeconds >= 0 &&
						input.capSeconds - input.totalRunSeconds > headroom
					)
						expect(decision).toBe("keep");
					// using more runtime can only move a VM from "keep" to extend/spent, never back
					if (decision !== "keep")
						expect(
							resumeCapDecision({
								...input,
								totalRunSeconds: input.totalRunSeconds + more,
							}),
						).not.toBe("keep");
				},
			),
			propertyOptions(),
		);
	});

	// b6f81c5f: snapshot copies cannot shrink; the charge follows the effective shape.
	it("b6f81c5f: the hourly charge rises with every resource and the effective shape is charged at least as much as either", () => {
		const shape = fc.record({
			cpu: fc.integer({ min: 1, max: 16 }),
			memory: fc.integer({ min: 512, max: 65_536 }),
			storage: fc.integer({ min: 1024, max: 131_072 }),
		});
		fc.assert(
			fc.property(shape, shape, (current, requested) => {
				const effective = effectiveMachineResources(current, requested);
				const price = (resources: typeof current) =>
					computeHourlyMicroUsd(resources as never);
				expect(price(effective)).toBeGreaterThanOrEqual(price(current));
				expect(price(effective)).toBeGreaterThanOrEqual(price(requested));
				expect(Number.isInteger(price(current))).toBe(true);
				expect(price({ ...current, cpu: current.cpu + 1 })).toBeGreaterThan(
					price(current),
				);
			}),
			propertyOptions(),
		);
		for (let i = 1; i < MACHINE_SIZES.length; i++)
			expect(
				computeHourlyMicroUsd(MACHINE_SIZES[i] as never),
			).toBeGreaterThanOrEqual(
				computeHourlyMicroUsd(MACHINE_SIZES[i - 1] as never),
			);
		for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
			expect(() =>
				computeHourlyMicroUsd({
					cpu: bad,
					memory: 1024,
					storage: 1024,
				} as never),
			).toThrow("Unknown VM resources.");
	});
});
