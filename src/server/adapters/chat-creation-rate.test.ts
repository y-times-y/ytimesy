import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NewChatRateLimitError,
	newChatLimits,
	takeNewChatSlot,
} from "./chat-creation-rate";

const holder = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./database", () => ({ database: () => holder }));

let db: PGlite;
const T0 = new Date("2026-12-05T10:00:10.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const refusal = async (userId: string, now: Date) =>
	takeNewChatSlot(userId, now).then(
		() => null,
		(error) => error as NewChatRateLimitError,
	);

beforeEach(async () => {
	db = new PGlite();
	await db.exec("create role anon; create role authenticated;");
	await db.exec(
		readFileSync(
			"supabase/migrations/20261205020000_chat_creation_rate.sql",
			"utf8",
		),
	);
	holder.query.mockImplementation(async (sql: string, values: unknown[]) =>
		db.query(sql, values),
	);
	vi.unstubAllEnvs();
});
afterEach(async () => {
	await db.close();
});

describe("new chats per user", () => {
	it("allows 6 in a minute and refuses the 7th with the seconds to wait", async () => {
		for (let i = 0; i < 6; i += 1) await takeNewChatSlot("u1", at(i * 100));
		const error = await refusal("u1", at(1_000));
		expect(error).toBeInstanceOf(NewChatRateLimitError);
		// The minute started at :00 and ends at :60; the call is at :11.
		expect(error?.retryAfterSeconds).toBe(49);
		expect(error?.message).toBe("Too many new chats. Try again in 49 seconds.");
	});

	it("does not count a refused chat", async () => {
		for (let i = 0; i < 6; i += 1) await takeNewChatSlot("u1", at(0));
		await refusal("u1", at(0));
		await refusal("u1", at(0));
		// The next minute starts clean: all 6 fit again.
		for (let i = 0; i < 6; i += 1) await takeNewChatSlot("u1", at(60_000));
	});

	it("rolls over to the next minute", async () => {
		for (let i = 0; i < 6; i += 1) await takeNewChatSlot("u1", at(0));
		expect(await refusal("u1", at(49_000))).toBeInstanceOf(
			NewChatRateLimitError,
		);
		await takeNewChatSlot("u1", at(50_000));
	});

	it("allows 40 in an hour and refuses the 41st until the hour ends", async () => {
		// 7 chats in each of 6 minutes would exceed the minute limit, so use 6 per minute.
		let taken = 0;
		for (let minute = 0; taken < 40; minute += 1)
			for (let i = 0; i < 6 && taken < 40; i += 1) {
				await takeNewChatSlot("u1", at(minute * 60_000 - 10_000));
				taken += 1;
			}
		// Minute 7 of the hour (10:07:00 is inside the same hour).
		const error = await refusal("u1", at(8 * 60_000));
		expect(error).toBeInstanceOf(NewChatRateLimitError);
		// Now 10:08:10; the hour ends 11:00:00 = 3110 seconds.
		expect(error?.retryAfterSeconds).toBe(3_110);
		await takeNewChatSlot("u1", new Date("2026-12-05T11:00:00.000Z"));
	});

	it("does not limit other users", async () => {
		for (let i = 0; i < 6; i += 1) await takeNewChatSlot("u1", at(0));
		expect(await refusal("u1", at(0))).toBeInstanceOf(NewChatRateLimitError);
		await takeNewChatSlot("u2", at(0));
	});

	it("applies the same limit to flagged load users and the test account", async () => {
		for (const id of ["ytimesy-load-001", "ytimesy-test-account"]) {
			for (let i = 0; i < 6; i += 1) await takeNewChatSlot(id, at(0));
			expect(await refusal(id, at(0))).toBeInstanceOf(NewChatRateLimitError);
		}
	});

	it("reads the two limits from settings so a load test can raise them", async () => {
		expect(newChatLimits()).toEqual({ perMinute: 6, perHour: 40 });
		vi.stubEnv("YTIMESY_USER_NEW_CHATS_PER_MINUTE", "20");
		vi.stubEnv("YTIMESY_USER_NEW_CHATS_PER_HOUR", "500");
		expect(newChatLimits()).toEqual({ perMinute: 20, perHour: 500 });
		for (let i = 0; i < 20; i += 1) await takeNewChatSlot("u1", at(0));
		expect(await refusal("u1", at(0))).toBeInstanceOf(NewChatRateLimitError);
	});

	it("rejects a setting that is not a positive whole number", () => {
		vi.stubEnv("YTIMESY_USER_NEW_CHATS_PER_MINUTE", "0");
		expect(() => newChatLimits()).toThrow(/new chats per minute/i);
	});
});
