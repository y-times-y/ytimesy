import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	deriveTestSessionToken,
	hashTestSessionToken,
	LOAD_USERS_MAX,
	TEST_ACCOUNT_ID,
} from "#/domain/test-account";
import {
	mintLoadSessions,
	type LoadSeedPorts,
	runLoadAction,
	seedLoadUsers,
} from "./test-account-load";
import { type TestAccountDb, TestSessionRefused } from "./test-account";

const token = deriveTestSessionToken("r".repeat(40), "1");
const settings = {
	expectedHash: hashTestSessionToken(token),
	authSecret: "s".repeat(40),
	secureCookie: true,
	now: () => new Date("2026-12-03T12:00:00Z"),
};

/** A tiny fake of the rows these queries touch. */
function fakeDb(opts: { flagged?: (id: string) => boolean } = {}) {
	const users = new Set<string>();
	const sessions: { userId: string }[] = [];
	const db = {
		async query(sql: string, params: unknown[] = []) {
			if (sql.startsWith("insert into auth_user")) {
				users.add(String(params[0]));
				return { rows: [] };
			}
			if (sql.includes("from auth_user where id=$1"))
				return {
					rows:
						users.has(String(params[0])) &&
						(opts.flagged?.(String(params[0])) ?? true)
							? [{ id: params[0] }]
							: [],
				};
			if (sql.startsWith("insert into auth_session"))
				sessions.push({ userId: String(params[4]) });
			return { rows: [] };
		},
	};
	return { db: db as unknown as TestAccountDb, users, sessions };
}

function fakePorts() {
	const projects = new Map<string, string>();
	const connected = new Set<string>();
	/** Each connected user's endpoint; null is the provider's own. */
	const endpoints = new Map<string, string | null>();
	const connects: { userId: string; baseUrl: string | undefined }[] = [];
	const ready: string[] = [];
	const ports: LoadSeedPorts = {
		sourceProject: async () => ({
			repositoryId: 7,
			installationId: 9,
			fullName: "y-times-y/ytimesy",
			defaultBranch: "main",
			private: true,
			templateSnapshotId: "snap-1",
		}),
		hasProject: async (userId) => projects.has(userId),
		saveProject: async (userId) => {
			projects.set(userId, `project-${userId}`);
			return { id: `project-${userId}` };
		},
		readyWorkspace: async (userId) => {
			ready.push(userId);
		},
		hasModel: async (userId) => connected.has(userId),
		modelBaseUrl: async (userId) => endpoints.get(userId) ?? null,
		connectModel: async (userId, _apiKey, baseUrl) => {
			connected.add(userId);
			endpoints.set(userId, baseUrl ?? null);
			connects.push({ userId, baseUrl });
		},
	};
	return { ports, projects, connected, ready, endpoints, connects };
}

describe("seedLoadUsers", () => {
	it("makes flagged load users with a project, a ready workspace and a model connection, once each", async () => {
		const { db, users } = fakeDb();
		const { ports, projects, connected, ready } = fakePorts();
		const first = await seedLoadUsers(db, { count: 3, apiKey: "k" }, ports);
		expect(first).toEqual({ users: 3, projectsCreated: 3, modelsConnected: 3 });
		expect([...users].sort()).toEqual([
			"ytimesy-load-001",
			"ytimesy-load-002",
			"ytimesy-load-003",
		]);
		expect(projects.size).toBe(3);
		expect(connected.size).toBe(3);
		expect(ready).toHaveLength(3);
		// Running it again changes nothing.
		const again = await seedLoadUsers(db, { count: 3, apiKey: "k" }, ports);
		expect(again).toEqual({ users: 3, projectsCreated: 0, modelsConnected: 0 });
	});

	it("refuses a count outside 1 to the maximum, an unflagged row with a load id, and no source project", async () => {
		const { db } = fakeDb();
		const { ports } = fakePorts();
		await expect(
			seedLoadUsers(db, { count: 0, apiKey: "k" }, ports),
		).rejects.toThrow();
		await expect(
			seedLoadUsers(db, { count: LOAD_USERS_MAX + 1, apiKey: "k" }, ports),
		).rejects.toThrow();
		const unflagged = fakeDb({ flagged: () => false });
		await expect(
			seedLoadUsers(unflagged.db, { count: 1, apiKey: "k" }, ports),
		).rejects.toThrow("not-a-test-account");
		await expect(
			seedLoadUsers(
				db,
				{ count: 1, apiKey: "k" },
				{ ...ports, sourceProject: async () => null },
			),
		).rejects.toThrow("source project");
	});
});

describe("seedLoadUsers with a base URL", () => {
	const fake = "https://ytimesy-fake-model.example.workers.dev/v1";

	it("connects every new user to that endpoint, and does nothing different without one", async () => {
		const { db } = fakeDb();
		const { ports, connects } = fakePorts();
		const seeded = await seedLoadUsers(
			db,
			{ count: 2, apiKey: "k", baseUrl: `${fake}/` },
			ports,
		);
		expect(seeded).toEqual({
			users: 2,
			projectsCreated: 2,
			modelsConnected: 2,
		});
		expect(connects.map((row) => row.baseUrl)).toEqual([fake, fake]);
		const plain = fakePorts();
		await seedLoadUsers(db, { count: 1, apiKey: "k" }, plain.ports);
		expect(plain.connects).toEqual([
			{ userId: "ytimesy-load-001", baseUrl: undefined },
		]);
	});

	it("is idempotent: the same endpoint again changes nothing; another endpoint re-points an existing connection once", async () => {
		const { db } = fakeDb();
		const { ports, connects, endpoints } = fakePorts();
		// Seeded earlier against the real provider.
		await seedLoadUsers(db, { count: 2, apiKey: "k" }, ports);
		expect(connects).toHaveLength(2);
		const input = { count: 2, apiKey: "k", baseUrl: fake };
		expect(await seedLoadUsers(db, input, ports)).toEqual({
			users: 2,
			projectsCreated: 0,
			modelsConnected: 2,
		});
		expect([...endpoints.values()]).toEqual([fake, fake]);
		expect(await seedLoadUsers(db, input, ports)).toEqual({
			users: 2,
			projectsCreated: 0,
			modelsConnected: 0,
		});
		// Without a base URL an existing connection is left as it is, even a fake one.
		await seedLoadUsers(db, { count: 2, apiKey: "k" }, ports);
		expect([...endpoints.values()]).toEqual([fake, fake]);
	});

	it("refuses an endpoint that is not a public https URL without credentials, before it creates anything", async () => {
		const { db, users } = fakeDb();
		const { ports, connects } = fakePorts();
		for (const baseUrl of [
			"http://fake.example.com/v1",
			"https://user:pass@fake.example.com/v1",
			"https://fake.example.com/v1?key=1",
			"https://fake.example.com:8443/v1",
			"https://fake.example.com/v1#x",
			"not a url",
			"",
		])
			await expect(
				seedLoadUsers(db, { count: 1, apiKey: "k", baseUrl }, ports),
			).rejects.toThrow(/base.?url/i);
		expect(users.size).toBe(0);
		expect(connects).toHaveLength(0);
	});
});

describe("mintLoadSessions", () => {
	it("needs the capability token and signs one cookie per load user, never for the test account", async () => {
		const { db, sessions } = fakeDb();
		await expect(
			mintLoadSessions(db, settings, "wrong", { count: 2, caller: "load" }),
		).rejects.toBeInstanceOf(TestSessionRefused);
		const seeded = fakeDb();
		await seedLoadUsers(
			seeded.db,
			{ count: 3, apiKey: "k" },
			fakePorts().ports,
		);
		const minted = await mintLoadSessions(seeded.db, settings, token, {
			count: 3,
			caller: "load",
		});
		expect(minted.map((row) => row.userId)).toEqual([
			"ytimesy-load-001",
			"ytimesy-load-002",
			"ytimesy-load-003",
		]);
		for (const row of minted) {
			expect(row.cookie.name).toBe("__Secure-better-auth.session_token");
			expect(row.cookie.value.length).toBeGreaterThan(40);
		}
		expect(seeded.sessions.map((row) => row.userId)).toEqual(
			minted.map((row) => row.userId),
		);
		expect(seeded.sessions.some((row) => row.userId === TEST_ACCOUNT_ID)).toBe(
			false,
		);
		expect(sessions).toHaveLength(0);
	});

	it("mints just a range when asked: users from+1 to from+count, not every user from 1", async () => {
		const seeded = fakeDb();
		await seedLoadUsers(
			seeded.db,
			{ count: 5, apiKey: "k" },
			fakePorts().ports,
		);
		const minted = await mintLoadSessions(seeded.db, settings, token, {
			count: 2,
			from: 3,
			caller: "load",
		});
		expect(minted.map((row) => row.userId)).toEqual([
			"ytimesy-load-004",
			"ytimesy-load-005",
		]);
		expect(seeded.sessions).toHaveLength(2);
		// A range past the last user, a negative or fractional start are refused.
		for (const from of [-1, 1.5, LOAD_USERS_MAX, "3"])
			await expect(
				mintLoadSessions(seeded.db, settings, token, {
					count: 1,
					from,
					caller: "load",
				}),
			).rejects.toThrow();
	});

	it("refuses a count outside 1 to the maximum and a user that was never seeded", async () => {
		const { db } = fakeDb();
		await expect(
			mintLoadSessions(db, settings, token, { count: 0, caller: "load" }),
		).rejects.toThrow();
		await expect(
			mintLoadSessions(db, settings, token, {
				count: LOAD_USERS_MAX + 1,
				caller: "load",
			}),
		).rejects.toThrow();
		await expect(
			mintLoadSessions(db, settings, token, { count: 1, caller: "load" }),
		).rejects.toThrow("not-a-test-account");
	});
});

describe("runLoadAction", () => {
	it("needs the capability token for seeding too, and answers only the two load actions", async () => {
		const { db } = fakeDb();
		await expect(
			runLoadAction(
				db,
				settings,
				"wrong",
				{ action: "seed-load-users", caller: "load", count: 1, apiKey: "k" },
				fakePorts().ports,
			),
		).rejects.toBeInstanceOf(TestSessionRefused);
		const seeded = await runLoadAction(
			db,
			settings,
			token,
			{ action: "seed-load-users", caller: "load", count: 2, apiKey: "k" },
			fakePorts().ports,
		);
		expect(seeded).toEqual({
			users: 2,
			projectsCreated: 2,
			modelsConnected: 2,
		});
		const minted = await runLoadAction(db, settings, token, {
			action: "mint-load-sessions",
			caller: "load",
			count: 2,
		});
		expect(Array.isArray(minted) && minted.length).toBe(2);
		// Seeding needs a key.
		await expect(
			runLoadAction(
				db,
				settings,
				token,
				{ action: "seed-load-users", caller: "load", count: 1 },
				fakePorts().ports,
			),
		).rejects.toThrow("apiKey");
	});
});

describe("runLoadAction with a base URL", () => {
	const input = {
		action: "seed-load-users",
		caller: "load",
		count: 1,
		apiKey: "k",
	} as const;

	it("passes a valid endpoint to the seed", async () => {
		const { db } = fakeDb();
		const { ports, connects } = fakePorts();
		await runLoadAction(
			db,
			settings,
			token,
			{ ...input, baseUrl: "https://fake.example.com/v1" },
			ports,
		);
		expect(connects[0]?.baseUrl).toBe("https://fake.example.com/v1");
	});

	it("answers a bad endpoint as a refusal the route turns into a 400, never a 500", async () => {
		const { db } = fakeDb();
		for (const baseUrl of ["http://fake.example.com/v1", 5, {}, ""]) {
			const failure = await runLoadAction(
				db,
				settings,
				token,
				{ ...input, baseUrl },
				fakePorts().ports,
			).catch((error) => error);
			expect(failure).toBeInstanceOf(TestSessionRefused);
			expect(failure.reason).toBe("invalid-base-url");
		}
		// Absent or null is the default: the provider's own endpoint.
		for (const baseUrl of [undefined, null]) {
			const { ports, connects } = fakePorts();
			await runLoadAction(db, settings, token, { ...input, baseUrl }, ports);
			expect(connects[0]?.baseUrl).toBeUndefined();
		}
	});

	it("is only reachable through the capability token, and the route forwards the field", async () => {
		await expect(
			runLoadAction(
				fakeDb().db,
				settings,
				"wrong",
				{ ...input, baseUrl: "https://fake.example.com/v1" },
				fakePorts().ports,
			),
		).rejects.toBeInstanceOf(TestSessionRefused);
		const route = readFileSync(
			"src/routes/api/internal/test-session.ts",
			"utf8",
		);
		expect(route).toContain("baseUrl: body.baseUrl");
	});
});

it("reads the source project with the project table's real columns (its branch column is `branch`; it has no default_branch or private column)", () => {
	const source = readFileSync(
		"src/server/services/test-account-load.ts",
		"utf8",
	);
	expect(source).toContain("p.branch");
	expect(source).not.toMatch(/p\.default_branch|p\.private/);
});

it("makes a load user's workspace ready in the insert itself, so no setup build is ever queued (queueing it first started a real Freestyle build for each of 40 users, about 640 GiB)", () => {
	const source = readFileSync(
		"src/server/services/test-account-load.ts",
		"utf8",
	);
	expect(source).not.toContain("insertQueuedWorkspace");
	expect(source).not.toContain("saveWorkspaceStatus");
	expect(source).toMatch(
		/insert into workspace\([^)]*\)\s*values\([^)]*'ready'/s,
	);
});
