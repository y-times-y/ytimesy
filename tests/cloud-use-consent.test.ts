import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
	answerCloudConsent,
	assertCloudConsent,
	cloudConsentAnswered,
	dismissTrainingPrompt,
	setTrainingConsent,
	trainingConsentFor,
} from "../src/server/adapters/training-consent";
import { applyAllMigrations } from "./support/apply-migrations";

let db: PGlite;
const query = async (sql: string, params?: unknown[]) => {
	const result = await db.query(sql, params);
	return { ...result, rowCount: result.affectedRows ?? result.rows.length };
};
vi.mock("../src/server/adapters/database", () => ({
	database: () => ({ query, connect: async () => ({ query, release() {} }) }),
}));

beforeAll(async () => {
	db = new PGlite();
	await db.exec("create role anon; create role authenticated;");
	await applyAllMigrations(db);
});
afterAll(() => db.close());
beforeEach(async () => {
	await db.exec(`
		delete from auth_user;
		insert into auth_user(id,name,email,"emailVerified") values('alice','Alice','alice@example.test',true),('bob','Bob','bob@example.test',true);
	`);
});

async function refusal(input: { desktop: boolean; toCloud: boolean }) {
	try {
		await assertCloudConsent({ userId: "alice", ...input });
		return null;
	} catch (error) {
		return error instanceof Response ? error.status : "other";
	}
}

it("refuses a desktop cloud send until the account answers", async () => {
	expect(await refusal({ desktop: true, toCloud: true })).toBe(403);
	// A chat on the computer, and the web, are never gated here.
	expect(await refusal({ desktop: true, toCloud: false })).toBeNull();
	expect(await refusal({ desktop: false, toCloud: true })).toBeNull();
});

it("records an off answer, keeps training off, and stops refusing", async () => {
	expect((await answerCloudConsent("alice", false)).enabled).toBe(false);
	expect(await cloudConsentAnswered("alice")).toBe(true);
	expect(await refusal({ desktop: true, toCloud: true })).toBeNull();
});

it("records an on answer for another account, with its audit event", async () => {
	expect((await answerCloudConsent("bob", true)).enabled).toBe(true);
	const events = await db.query<{ source: string; enabled: boolean }>(
		"select source,enabled from training_consent_event where user_id='bob'",
	);
	expect(events.rows).toEqual([{ source: "cloud-first-use", enabled: true }]);
	expect(await cloudConsentAnswered("alice")).toBe(false);
});

it("keeps an answer given earlier on the web and never overwrites it", async () => {
	await setTrainingConsent("alice", true, "onboarding");
	expect(await cloudConsentAnswered("alice")).toBe(true);
	expect((await answerCloudConsent("alice", false)).enabled).toBe(true);
	expect(await refusal({ desktop: true, toCloud: true })).toBeNull();
});

it("counts a web card closed unanswered as answered, training stays off", async () => {
	await dismissTrainingPrompt("alice");
	expect(await cloudConsentAnswered("alice")).toBe(true);
	expect((await trainingConsentFor("alice")).enabled).toBe(false);
});

it("gates every user entry that first sends content to the cloud", () => {
	// The composer send (desktop, not a computer chat) and the move to the cloud.
	const send = readFileSync(
		"src/features/sessions/codex-session.fn.ts",
		"utf8",
	);
	expect(send).toMatch(
		/assertCloudConsent\(\{[^}]*desktop: isDesktopUserAgent/s,
	);
	const move = readFileSync(
		"src/server/adapters/turn-box-port-handlers.ts",
		"utf8",
	);
	expect(move).toMatch(/deviceMoveAbort"\)\s*await assertCloudConsent/);
});
