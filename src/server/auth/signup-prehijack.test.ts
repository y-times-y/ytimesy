import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { beforeEach, expect, it, vi } from "vitest";

const sent: { to: string; purpose: string; actionUrl: string }[] = [];
vi.mock("../adapters/database", () => ({ database: () => ({}) }));
vi.mock("../adapters/email", () => ({
	authEmailDeliveryConfigured: () => true,
	persistAuthEmail: async (input: {
		to: string;
		purpose: string;
		actionUrl: string;
	}) => {
		sent.push(input);
	},
}));
vi.mock("../adapters/invocation-tasks", () => ({
	trackInvocationTask: (work: Promise<unknown>) => work,
}));
vi.mock("../adapters/legal-acceptance", () => ({
	recordLegalAcceptance: async () => undefined,
	recordLegalAcceptanceAtSignIn: async () => undefined,
}));
vi.mock("../adapters/user-attribution", () => ({
	recordUserAttribution: async () => undefined,
}));
vi.mock("../adapters/referral", () => ({
	attributeReferral: async () => undefined,
}));
vi.mock("../adapters/analytics", () => ({
	captureServerAnalytics: async () => undefined,
}));
vi.mock("../config", () => ({
	serverConfig: () => ({
		APP_URL: "http://localhost:3000",
		BETTER_AUTH_SECRET: "test-secret-with-at-least-32-characters-long",
		GITHUB_OAUTH_CLIENT_ID: "id",
		GITHUB_OAUTH_CLIENT_SECRET: "secret",
	}),
}));

import { authOptions, type CodeSender } from "./auth";

const appUrl = "http://localhost:3000";
const victim = "victim@example.com";

function instance() {
	let created: CodeSender | undefined;
	const options = authOptions(() => created);
	const auth = betterAuth({
		...options,
		plugins: options.plugins.filter(
			(plugin: { id?: string }) => plugin.id !== "captcha",
		),
		database: memoryAdapter({
			auth_user: [],
			auth_session: [],
			auth_account: [],
			auth_verification: [],
			auth_rate_limit: [],
		}),
		rateLimit: { enabled: false },
		advanced: { ...options.advanced, database: { validateSchema: false } },
	} as never);
	created = auth as unknown as CodeSender;
	return auth;
}
type Auth = ReturnType<typeof instance>;

function post(auth: Auth, path: string, body: unknown) {
	return auth.handler(
		new Request(`${appUrl}/api/auth${path}`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: appUrl },
			body: JSON.stringify(body),
		}),
	);
}
const signUp = (auth: Auth, password: string) =>
	post(auth, "/sign-up/email", { email: victim, password, name: "x" });
const signIn = (auth: Auth, password: string) =>
	post(auth, "/sign-in/email", { email: victim, password });
const verify = (auth: Auth, otp: string) =>
	post(auth, "/email-otp/verify-email", { email: victim, otp });
const lastCode = () =>
	[...sent].reverse().find((mail) => mail.purpose === "verify-email")
		?.actionUrl;

beforeEach(() => {
	sent.length = 0;
});

it("an attacker's password does not survive the victim verifying the address", async () => {
	const auth = instance();
	// The attacker registers the victim's address with the attacker's password.
	expect((await signUp(auth, "attacker-password-1")).status).toBe(200);
	// The attacker cannot sign in: the address is not verified.
	expect((await signIn(auth, "attacker-password-1")).status).toBe(403);
	// The victim, who reads the mail, signs up again and verifies the code.
	sent.length = 0;
	await signUp(auth, "victim-password-2");
	const code = lastCode();
	expect(code).toMatch(/^\d{6}$/);
	const verified = await verify(auth, code as string);
	expect(verified.status).toBe(200);
	// Now the attacker tries the password they registered with.
	const attacker = await signIn(auth, "attacker-password-1");
	expect(attacker.status).not.toBe(200);
});

it("a code is single-use and only mailed to the address", async () => {
	const auth = instance();
	await signUp(auth, "some-password-123");
	expect(sent.every((mail) => mail.to === victim)).toBe(true);
	const code = lastCode() as string;
	expect((await verify(auth, "000000")).status).not.toBe(200);
	expect((await verify(auth, code)).status).toBe(200);
	expect((await verify(auth, code)).status).not.toBe(200);
});

it("five wrong codes burn the code", async () => {
	const auth = instance();
	await signUp(auth, "some-password-123");
	const code = lastCode() as string;
	for (let i = 0; i < 5; i++)
		await verify(auth, i === 0 ? "000001" : `00000${i + 1}`);
	expect((await verify(auth, code)).status).not.toBe(200);
});

it("a person who signs up once and verifies keeps the password they chose", async () => {
	const auth = instance();
	await signUp(auth, "my-own-password-1");
	expect((await verify(auth, lastCode() as string)).status).toBe(200);
	expect((await signIn(auth, "my-own-password-1")).status).toBe(200);
});

it("an attacker who signs up after the victim cannot sign in with the attacker's password", async () => {
	const auth = instance();
	await signUp(auth, "victim-password-2");
	await signUp(auth, "attacker-password-1");
	expect((await verify(auth, lastCode() as string)).status).toBe(200);
	expect((await signIn(auth, "attacker-password-1")).status).not.toBe(200);
});
