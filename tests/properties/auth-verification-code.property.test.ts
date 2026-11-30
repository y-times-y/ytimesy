// 7907a067: a verification email sent a link again because a link sender in
// the auth options overrode the email-otp plugin's code sender.
//
// The general property: for any new sign-up, the one verification message is a
// six-digit code (never a link), and that code, and only that code, signs the
// person in. Runs the real auth options against an in-memory store, as
// tests/auth-verification-code.test.ts does, over random sign-ups.
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import fc from "fast-check";
import { expect, it, vi } from "vitest";
import {
	authEmailContent,
	isVerificationCode,
} from "../../src/domain/auth-email";
import { propertyOptions, slowPropertyOptions } from "./support";

const sent = vi.hoisted(() => [] as { subject: string; actionUrl: string }[]);

vi.mock("../../src/server/config", () => {
	const serverConfig = () => ({
		APP_URL: "https://app.example.test",
		BETTER_AUTH_SECRET: "x".repeat(32),
		GITHUB_OAUTH_CLIENT_ID: "id",
		GITHUB_OAUTH_CLIENT_SECRET: "secret",
	});
	return {
		serverConfig,
		databaseConfig: serverConfig,
		vaultConfig: serverConfig,
	};
});
vi.mock("../../src/server/adapters/database", () => ({ database: () => ({}) }));
vi.mock("../../src/server/adapters/email", async (importOriginal) => ({
	...(await importOriginal<object>()),
	persistAuthEmail: async (input: { subject: string; actionUrl: string }) => {
		sent.push(input);
	},
	authEmailDeliveryConfigured: () => true,
}));

import { authOptions } from "../../src/server/auth/auth";

// The slice of the Better Auth API this test uses (the email-otp plugin's
// endpoints are not in the inferred type of the filtered plugin list).
type TestAuth = {
	api: {
		signUpEmail(input: { body: Record<string, string> }): Promise<unknown>;
		verifyEmailOTP(input: {
			body: { email: string; otp: string };
			asResponse: true;
		}): Promise<Response>;
		getSession(input: {
			headers: Headers;
		}): Promise<{ user: { email: string } } | null>;
	};
};

function newAuth(): TestAuth {
	const db: Record<string, unknown[]> = {
		auth_user: [],
		auth_session: [],
		auth_account: [],
		auth_verification: [],
	};
	// The real options, with an in-memory store and without the hooks that
	// write to the production database.
	return betterAuth({
		...authOptions(),
		database: memoryAdapter(db),
		databaseHooks: {},
		rateLimit: { enabled: false },
		plugins: authOptions().plugins.filter(
			(plugin: { id: string }) => plugin.id === "email-otp",
		),
		advanced: {},
	} as never) as unknown as TestAuth;
}

it("7907a067: every sign-up gets one six-digit code, never a link, and the code signs the person in", async () => {
	await fc.assert(
		fc.asyncProperty(
			fc.stringMatching(/^[a-z][a-z0-9]{2,10}$/),
			fc.stringMatching(/^[a-zA-Z0-9]{8,16}$/),
			fc.stringMatching(/^[A-Z][a-z]{1,8}$/),
			async (local, password, name) => {
				sent.length = 0;
				const email = `${local}@example.test`;
				const auth = newAuth();
				await auth.api.signUpEmail({ body: { email, password, name } });
				expect(sent).toHaveLength(1);
				const [message] = sent;
				expect(isVerificationCode(message.actionUrl)).toBe(true);
				expect(message.subject).toBe(
					`${message.actionUrl} is your ytimesy code`,
				);
				expect(message.actionUrl).not.toContain("http");
				// a wrong code never signs in; the right one does
				const wrong = String(
					(Number(message.actionUrl) + 1) % 1_000_000,
				).padStart(6, "0");
				const refused = await auth.api
					.verifyEmailOTP({ body: { email, otp: wrong }, asResponse: true })
					.catch(() => null);
				expect(refused === null || refused.status !== 200).toBe(true);
				const response = await auth.api.verifyEmailOTP({
					body: { email, otp: message.actionUrl },
					asResponse: true,
				});
				expect(response.status).toBe(200);
				const cookie = response.headers
					.getSetCookie()
					.map((value) => value.split(";")[0])
					.join("; ");
				const session = await auth.api.getSession({
					headers: new Headers({ cookie }),
				});
				expect(session?.user.email).toBe(email);
			},
		),
		slowPropertyOptions({ numRuns: 6 }),
	);
}, 60_000);

// 7907a067: the message body follows the value: a code renders as a code,
// anything else as a link, and the code email carries no link at all.
it("7907a067: a code is rendered as a code with no link, a URL as a link", () => {
	fc.assert(
		fc.property(fc.stringMatching(/^[0-9]{6}$/), fc.webUrl(), (code, url) => {
			const withCode = authEmailContent("verify-email", code);
			expect(withCode.text).toContain(code);
			expect(withCode.text).not.toMatch(/https?:/);
			expect(withCode.html).not.toMatch(/href=/);
			const withLink = authEmailContent("verify-email", url);
			expect(withLink.text).toContain(url);
			expect(isVerificationCode(url)).toBe(false);
		}),
		propertyOptions(),
	);
});
