import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	APPLE_APP_BUNDLE_ID,
	appleSignInBody,
	SOCIAL_SIGN_IN,
} from "#/domain/apple-sign-in";
import app from "../../../packages/mobile/app.json";
import {
	appleClientSecret,
	appleSettings,
	appleSignIn,
	revokeAppleAccess,
} from "./apple-sign-in";

const appUrl = "http://localhost:3000";
const ES256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const RS256 = {
	name: "RSASSA-PKCS1-v1_5",
	modulusLength: 2048,
	publicExponent: new Uint8Array([1, 0, 1]),
	hash: "SHA-256",
} as const;
const json = (value: unknown) =>
	Buffer.from(JSON.stringify(value)).toString("base64url");
const readPart = (token: string, part: number) =>
	JSON.parse(Buffer.from(token.split(".")[part], "base64url").toString());

const ours = await crypto.subtle.generateKey(ES256, true, ["sign", "verify"]);
const apples = await crypto.subtle.generateKey(RS256, true, ["sign", "verify"]);
const pem = `-----BEGIN PRIVATE KEY-----\\n${Buffer.from(
	await crypto.subtle.exportKey("pkcs8", ours.privateKey),
).toString("base64")}\\n-----END PRIVATE KEY-----`;
const settings = { teamId: "TEAM123456", keyId: "KEY1234567", privateKey: pem };

async function identityToken(claims: Record<string, unknown> = {}) {
	const now = Math.floor(Date.now() / 1000);
	const unsigned = `${json({ alg: "RS256", kid: "apple-1" })}.${json({
		iss: "https://appleid.apple.com",
		aud: APPLE_APP_BUNDLE_ID,
		sub: "apple-user-1",
		iat: now,
		exp: now + 600,
		nonce: "nonce-1",
		email: "ada@example.com",
		email_verified: "true",
		...claims,
	})}`;
	const signature = await crypto.subtle.sign(
		RS256.name,
		apples.privateKey,
		new TextEncoder().encode(unsigned),
	);
	return `${unsigned}.${Buffer.from(signature).toString("base64url")}`;
}

let asked: { path: string; body: URLSearchParams }[] = [];
let tokenStatus = 200;

beforeEach(() => {
	asked = [];
	tokenStatus = 200;
	vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
		const url = new URL(String(input));
		expect(url.origin).toBe("https://appleid.apple.com");
		if (url.pathname === "/auth/keys")
			return Response.json({
				keys: [
					{
						...(await crypto.subtle.exportKey("jwk", apples.publicKey)),
						kid: "apple-1",
						alg: "RS256",
					},
				],
			});
		asked.push({
			path: url.pathname,
			body: new URLSearchParams(String(init?.body)),
		});
		if (url.pathname === "/auth/revoke") return new Response(null);
		return Response.json(
			tokenStatus === 200
				? { refresh_token: "apple-refresh" }
				: { error: "invalid_grant" },
			{ status: tokenStatus },
		);
	});
});
afterEach(() => vi.unstubAllGlobals());

function testAuth() {
	const tables = {
		user: [] as Record<string, unknown>[],
		session: [],
		account: [] as Record<string, unknown>[],
		verification: [],
	};
	const auth = betterAuth({
		database: memoryAdapter(tables),
		baseURL: appUrl,
		secret: "test-secret-with-at-least-32-characters-long",
		account: { encryptOAuthTokens: true },
		socialProviders: {
			apple: {
				clientId: APPLE_APP_BUNDLE_ID,
				appBundleIdentifier: APPLE_APP_BUNDLE_ID,
			},
		},
		plugins: [appleSignIn(settings)],
	});
	const post = (body: unknown) =>
		auth.handler(
			new Request(`${appUrl}${SOCIAL_SIGN_IN}`, {
				method: "POST",
				headers: { "content-type": "application/json", origin: appUrl },
				body: JSON.stringify(body),
			}),
		);
	return { tables, post };
}

const credential = async (claims?: Record<string, unknown>) => ({
	identityToken: await identityToken(claims),
	authorizationCode: "one-time-code",
	firstName: "Ada",
	lastName: "Lovelace",
});

describe("Sign in with Apple", () => {
	it("is made out to the phone app's bundle id", () => {
		expect(app.expo.ios.bundleIdentifier).toBe(APPLE_APP_BUNDLE_ID);
	});

	it("is off unless every setting is there", () => {
		const all = {
			APPLE_TEAM_ID: "t",
			APPLE_SIGN_IN_KEY_ID: "k",
			APPLE_SIGN_IN_PRIVATE_KEY: "p",
		};
		expect(appleSettings(all)).not.toBeNull();
		for (const name of Object.keys(all))
			expect(appleSettings({ ...all, [name]: undefined })).toBeNull();
	});

	it("signs in, and keeps Apple's refresh token encrypted", async () => {
		const { tables, post } = testAuth();
		const response = await post(appleSignInBody(await credential(), "nonce-1"));
		expect(response.status).toBe(200);
		expect(response.headers.get("set-cookie")).toContain("session_token=");
		expect(tables.user[0]).toMatchObject({
			email: "ada@example.com",
			emailVerified: true,
			name: "Ada Lovelace",
		});
		expect(asked).toHaveLength(1);
		expect(asked[0].path).toBe("/auth/token");
		expect(asked[0].body.get("code")).toBe("one-time-code");
		expect(asked[0].body.get("client_id")).toBe(APPLE_APP_BUNDLE_ID);
		const kept = tables.account[0].refreshToken;
		expect(kept).toEqual(expect.any(String));
		expect(kept).not.toContain("apple-refresh");
	});

	it("still signs in when Apple does not take the code", async () => {
		tokenStatus = 400;
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { tables, post } = testAuth();
		const response = await post(appleSignInBody(await credential(), "nonce-1"));
		expect(response.status).toBe(200);
		expect(tables.account[0].refreshToken ?? null).toBeNull();
		expect(logged).toHaveBeenCalledOnce();
		logged.mockRestore();
	});

	it.each([
		["another app", { aud: "com.someone.else" }, "nonce-1"],
		["another sign-in", {}, "nonce-2"],
		["nobody at Apple", { iss: "https://example.com" }, "nonce-1"],
	])("refuses a token made out to %s", async (_, claims, nonce) => {
		const { tables, post } = testAuth();
		const response = await post(
			appleSignInBody(await credential(claims), nonce),
		);
		expect(response.status).toBe(401);
		expect(tables.user).toHaveLength(0);
		expect(asked).toHaveLength(0);
	});

	it("signs Apple's client secret with our key", async () => {
		const token = await appleClientSecret(settings, 1_000_000);
		expect(readPart(token, 0)).toMatchObject({
			alg: "ES256",
			kid: "KEY1234567",
		});
		expect(readPart(token, 1)).toEqual({
			iss: "TEAM123456",
			iat: 1000,
			exp: 1300,
			aud: "https://appleid.apple.com",
			sub: APPLE_APP_BUNDLE_ID,
		});
		const [header, payload, signature] = token.split(".");
		expect(
			await crypto.subtle.verify(
				{ name: "ECDSA", hash: "SHA-256" },
				ours.publicKey,
				Buffer.from(signature, "base64url"),
				new TextEncoder().encode(`${header}.${payload}`),
			),
		).toBe(true);
	});

	it("ends the app's access with the refresh token", async () => {
		await revokeAppleAccess(settings, "apple-refresh");
		expect(asked[0].path).toBe("/auth/revoke");
		expect(asked[0].body.get("token")).toBe("apple-refresh");
		expect(asked[0].body.get("token_type_hint")).toBe("refresh_token");
	});
});
