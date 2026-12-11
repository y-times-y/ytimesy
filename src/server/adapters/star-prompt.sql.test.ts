import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The star card's server side, on PGlite with the migration as written
 * (supabase/migrations/20261211000000_star_prompt.sql) and a fake GitHub.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

const { readStarPrompt, dismissStarPrompt, openedStarPage, starRepository } =
	await import("./star-prompt");

let db: PGlite;
beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	insert into auth_user values ('alice'),('bob');
	create role anon; create role authenticated;`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261211000000_star_prompt.sql",
			"utf8",
		),
	);
});
afterEach(() => db.close());

function github(statuses: { get?: number; put?: number }, token = "t") {
	const calls: string[] = [];
	return {
		calls,
		deps: {
			token: async () => token as string | null,
			status: async (_token: string, method: "GET" | "PUT") => {
				calls.push(method);
				const status = method === "GET" ? statuses.get : statuses.put;
				if (status === undefined) throw new Error("network");
				return status;
			},
		},
	};
}

const decision = async (user = "alice") =>
	(
		await db.query<{ decision: string }>(
			"select decision from star_prompt where user_id=$1",
			[user],
		)
	).rows[0]?.decision ?? null;

describe("whether the card is due", () => {
	it("is due for an account that never starred or dismissed it", async () => {
		const fake = github({ get: 404 });
		expect(await readStarPrompt("alice", fake.deps)).toEqual({
			due: true,
			canStar: true,
		});
		expect(await decision()).toBeNull();
	});
	it("is never due once GitHub says the repository is already starred", async () => {
		const fake = github({ get: 204 });
		expect(await readStarPrompt("alice", fake.deps)).toMatchObject({
			due: false,
		});
		expect(await decision()).toBe("already-starred");
		// Not asked again, and GitHub is not asked again either.
		expect(await readStarPrompt("alice", fake.deps)).toMatchObject({
			due: false,
		});
		expect(fake.calls).toEqual(["GET"]);
	});
	it("is due without a GitHub login, and when GitHub cannot say, as a link to the page", async () => {
		const due = { due: true, canStar: false };
		expect(
			await readStarPrompt("alice", github({}, null as never).deps),
		).toEqual(due);
		expect(await readStarPrompt("alice", github({}).deps)).toEqual(due);
		expect(await readStarPrompt("alice", github({ get: 403 }).deps)).toEqual(
			due,
		);
	});
	it("records a visit to the repository page as done", async () => {
		await openedStarPage("alice");
		expect(await decision()).toBe("opened");
		expect((await readStarPrompt("alice", github({ get: 404 }).deps)).due).toBe(
			false,
		);
	});
	it("is never due after a dismissal, for that account only", async () => {
		await dismissStarPrompt("alice");
		expect((await readStarPrompt("alice", github({ get: 404 }).deps)).due).toBe(
			false,
		);
		expect(await decision()).toBe("dismissed");
		expect((await readStarPrompt("bob", github({ get: 404 }).deps)).due).toBe(
			true,
		);
	});
});

describe("Star on GitHub", () => {
	it("stars with the person's GitHub login and is never due again", async () => {
		const fake = github({ get: 404, put: 204 });
		expect(await starRepository("alice", fake.deps)).toBe("starred");
		expect(await decision()).toBe("starred");
		expect(await readStarPrompt("alice", fake.deps)).toMatchObject({
			due: false,
		});
	});
	it.each([403, 404])(
		"opens the repository page when the token may not star (%i), and counts it as done",
		async (status) => {
			expect(await starRepository("alice", github({ put: status }).deps)).toBe(
				"open-page",
			);
			expect(await decision()).toBe("opened");
		},
	);
	it("opens the repository page without a GitHub login", async () => {
		const fake = github({}, null as never);
		expect(await starRepository("alice", fake.deps)).toBe("open-page");
		expect(fake.calls).toEqual([]);
		expect(await decision()).toBe("opened");
	});
	it("opens the repository page when GitHub fails", async () => {
		expect(await starRepository("alice", github({ put: 502 }).deps)).toBe(
			"open-page",
		);
		expect(await starRepository("bob", github({}).deps)).toBe("open-page");
	});
	it("keeps the first decision", async () => {
		await dismissStarPrompt("alice");
		await starRepository("alice", github({ put: 204 }).deps);
		expect(await decision()).toBe("dismissed");
	});
});
