import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { persistAuthEmail } from "../src/server/adapters/email";
import {
	trackInvocationTask,
	withInvocationTasks,
} from "../src/server/adapters/invocation-tasks";
import { authOptions } from "../src/server/auth/auth";
import {
	recordCodeSendFailure,
	takeCodeSendFailure,
} from "../src/server/auth/code-send-failures";

let db: PGlite;
vi.mock("../src/server/adapters/database", () => ({
	database: () => ({
		query: async (sql: string, params?: unknown[]) => {
			const result = await db.query(sql, params);
			return { ...result, rowCount: result.affectedRows ?? result.rows.length };
		},
	}),
}));
vi.mock("../src/server/config", () => {
	const serverConfig = () => ({
		APP_URL: "https://app.example.test",
		GITHUB_OAUTH_CLIENT_ID: "id",
		GITHUB_OAUTH_CLIENT_SECRET: "secret",
		BETTER_AUTH_SECRET: "test-only-secret-longer-than-thirty-two-characters",
	});
	return {
		serverConfig,
		databaseConfig: serverConfig,
		vaultConfig: serverConfig,
	};
});

beforeAll(async () => {
	db = new PGlite();
	await db.exec("create role anon; create role authenticated;");
	for (const file of [
		"20260913010000_enable_automatic_rls.sql",
		"20260913193000_identity_and_projects.sql",
		"20260913221500_workspaces_jobs_agent_accounts.sql",
		"20260913234500_auth_email_outbox.sql",
		"20260914010000_auth_email_reset_password.sql",
		"20261014040000_auth_email_delivery.sql",
		"20261119120000_auth_email_account_exists.sql",
		"20260915053000_agent_sessions_and_snapshots.sql",
		"20260915060000_agent_session_parent.sql",
		"20260915083000_product_setting.sql",
		"20260915103000_agent_session_listed_model.sql",
		"20260915110000_agent_session_turn_status.sql",
		"20260920010000_agent_account_per_provider.sql",
		"20260921230000_agent_task_lifecycle.sql",
		"20260921231000_agent_task_events.sql",
		"20260927210000_project_environments.sql",
	])
		await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
});
afterAll(() => db.close());

const queue = (send: () => Promise<void>) =>
	persistAuthEmail({
		to: "visitor@example.com",
		subject: "123456 is your ytimesy code",
		purpose: "verify-email",
		actionUrl: "123456",
		send,
	});

it("writes the outbox row before it sends", async () => {
	await db.exec("delete from auth_email_outbox");
	let rowsAtSend = -1;
	await queue(async () => {
		rowsAtSend = (await db.query("select 1 from auth_email_outbox")).rows
			.length;
	});
	expect(rowsAtSend).toBe(1);
});

it("finishes a send the request did not wait for", async () => {
	await db.exec("delete from auth_email_outbox");
	let delivered = false;
	await withInvocationTasks(async () => {
		// The caller answers at once without awaiting, as the reset path does.
		void trackInvocationTask(
			queue(async () => {
				await new Promise((resolve) => setTimeout(resolve, 30));
				delivered = true;
			}),
		);
	});
	expect(delivered).toBe(true);
	const [row] = (
		await db.query<{ sent_at: Date | null }>(
			"select sent_at from auth_email_outbox",
		)
	).rows;
	expect(row.sent_at).not.toBeNull();
});

it("leaves a failed send queued for the retry, and says so", async () => {
	await db.exec("delete from auth_email_outbox");
	await queue(async () => {
		throw new Error("down");
	});
	const [row] = (
		await db.query<{ sent_at: Date | null; attempts: number }>(
			"select sent_at, attempts from auth_email_outbox",
		)
	).rows;
	expect(row.sent_at).toBeNull();
	expect(row.attempts).toBe(1);
});

it("records a failed queueing so the request can report it", () => {
	recordCodeSendFailure("Visitor@Example.com");
	expect(takeCodeSendFailure("visitor@example.com")).toBe(true);
	expect(takeCodeSendFailure("visitor@example.com")).toBe(false);
	recordCodeSendFailure("old@example.com", 0);
	expect(takeCodeSendFailure("old@example.com", 120_000)).toBe(false);
});

it("allows one code request per 30 seconds", () => {
	expect(authOptions().rateLimit.customRules).toEqual({
		"/email-otp/send-verification-otp": { window: 30, max: 1 },
	});
});
