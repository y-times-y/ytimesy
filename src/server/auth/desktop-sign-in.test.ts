import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it, vi } from "vitest";
import {
	APP_EXCHANGE_HEADER,
	APP_HAND_BACK,
	DESKTOP_EXCHANGE_HEADER,
	DESKTOP_SIGN_IN_CALLBACK_PATH,
	desktopSignInChallenge,
	randomDesktopSignInToken,
} from "#/domain/desktop-sign-in";
import {
	desktopSignIn,
	parseStartQuery,
	pendingCookieValue,
	readPendingCookie,
	startDesktopSignIn,
} from "./desktop-sign-in";

vi.mock("../adapters/database", () => ({ database: () => ({}) }));

const appUrl = "http://localhost:3000";
const SECRET = "test-secret-with-at-least-32-characters-long";
const PORT = 53_682;

function testAuth() {
	return betterAuth({
		database: memoryAdapter({
			user: [],
			session: [],
			account: [],
			verification: [],
		}),
		baseURL: appUrl,
		secret: SECRET,
		emailAndPassword: { enabled: true },
		socialProviders: {
			github: { clientId: "client", clientSecret: "secret" },
		},
		plugins: [desktopSignIn()],
		onAPIError: { errorURL: `${appUrl}/auth/sign-in` },
	});
}

const cookiesOf = (response: Response) =>
	(response.headers.getSetCookie?.() ?? []).map((value) => value.split(";")[0]);

/** A browser that signed in by email: its session cookie. */
async function browserSession(auth: ReturnType<typeof testAuth>) {
	const response = await auth.handler(
		new Request(`${appUrl}/api/auth/sign-up/email`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: appUrl },
			body: JSON.stringify({
				email: "ada@example.com",
				password: "correct horse battery",
				name: "Ada",
			}),
		}),
	);
	expect(response.status).toBe(200);
	return cookiesOf(response).join("; ");
}

/** The app's half: a verifier and the browser's start link. */
async function appStarts(returnTo = "/projects/p1") {
	const verifier = randomDesktopSignInToken();
	const challenge = await desktopSignInChallenge(verifier);
	const start = new URL("/api/desktop/sign-in", appUrl);
	start.search = new URLSearchParams({
		provider: "github",
		challenge,
		port: String(PORT),
		returnTo,
	}).toString();
	return { verifier, challenge, start };
}

async function finishInBrowser(
	auth: ReturnType<typeof testAuth>,
	cookie: string,
	query = "",
) {
	return auth.handler(
		new Request(`${appUrl}/api/auth/desktop/finish${query}`, {
			headers: { cookie },
		}),
	);
}

function exchange(
	auth: ReturnType<typeof testAuth>,
	headers: Record<string, string>,
) {
	return auth.handler(
		new Request(`${appUrl}/api/auth/desktop/exchange`, { headers }),
	);
}

describe("signing in to the desktop app in the browser", () => {
	it("starts the provider's sign-in and remembers the app's challenge", async () => {
		const auth = testAuth();
		const { start, challenge } = await appStarts();
		const response = await startDesktopSignIn(
			new Request(start),
			appUrl,
			(input) => auth.api.signInSocial(input),
			SECRET,
		);
		expect(response.status).toBe(302);
		const location = new URL(response.headers.get("location") ?? "");
		expect(location.host).toBe("github.com");
		// The provider comes back to the finish step.
		expect(location.searchParams.get("redirect_uri")).toBe(
			`${appUrl}/api/auth/callback/github`,
		);
		const cookies = cookiesOf(response);
		// Better Auth's own state cookie, and the app's challenge.
		expect(cookies.some((c) => c.includes("state"))).toBe(true);
		const pending = await readPendingCookie(cookies.join("; "), SECRET);
		expect(pending).toEqual({
			challenge,
			port: PORT,
			returnTo: "/projects/p1",
		});
	});

	it("a provider the server has not set up is a page, not a crash", async () => {
		const { start } = await appStarts();
		const response = await startDesktopSignIn(
			new Request(start),
			appUrl,
			async () => {
				throw new Error("Provider not found");
			},
			SECRET,
		);
		expect(response.status).toBe(503);
		expect(await response.text()).toContain("not available");
	});

	it("hands the app a code it spends with its verifier for a session of its own", async () => {
		const auth = testAuth();
		const browser = await browserSession(auth);
		const { start, verifier } = await appStarts();
		const started = await startDesktopSignIn(
			new Request(start),
			appUrl,
			(input) => auth.api.signInSocial(input),
			SECRET,
		);
		const pending = cookiesOf(started).find((c) =>
			c.startsWith("ytimesy_desktop_sign_in="),
		);
		// After the provider: the browser holds its session and the pending sign-in.
		const finished = await finishInBrowser(auth, `${browser}; ${pending}`);
		expect(finished.status).toBe(302);
		const loopback = new URL(finished.headers.get("location") ?? "");
		expect(loopback.origin).toBe(`http://127.0.0.1:${PORT}`);
		expect(loopback.pathname).toBe(DESKTOP_SIGN_IN_CALLBACK_PATH);
		const code = loopback.searchParams.get("code") ?? "";
		expect(code).toHaveLength(43);
		// The pending sign-in is spent in the browser.
		expect(
			finished.headers
				.getSetCookie()
				.some(
					(c) =>
						c.startsWith("ytimesy_desktop_sign_in=;") && /Max-Age=0/i.test(c),
				),
		).toBe(true);

		const spent = await exchange(auth, {
			[DESKTOP_EXCHANGE_HEADER.code]: code,
			[DESKTOP_EXCHANGE_HEADER.verifier]: verifier,
		});
		expect(spent.status).toBe(302);
		expect(spent.headers.get("location")).toBe(`${appUrl}/projects/p1`);
		const appCookie = cookiesOf(spent).join("; ");
		const session = await auth.api.getSession({
			headers: new Headers({ cookie: appCookie }),
		});
		expect(session?.user.email).toBe("ada@example.com");
		// Its own session, not the browser's.
		const browserSessionRow = await auth.api.getSession({
			headers: new Headers({ cookie: browser }),
		});
		expect(session?.session.token).not.toBe(browserSessionRow?.session.token);

		// Once only.
		const again = await exchange(auth, {
			[DESKTOP_EXCHANGE_HEADER.code]: code,
			[DESKTOP_EXCHANGE_HEADER.verifier]: verifier,
		});
		expect(again.headers.get("location")).toBe(`${appUrl}/auth/sign-in`);
		expect(cookiesOf(again).some((c) => c.includes("session_token"))).toBe(
			false,
		);
	});

	it("refuses a code without the app's verifier or headers", async () => {
		const auth = testAuth();
		const browser = await browserSession(auth);
		const { challenge } = await appStarts();
		const pending = `ytimesy_desktop_sign_in=${await pendingCookieValue(
			{ challenge, port: PORT, returnTo: "/" },
			SECRET,
		)}`;
		const finished = await finishInBrowser(auth, `${browser}; ${pending}`);
		const code =
			new URL(finished.headers.get("location") ?? "").searchParams.get(
				"code",
			) ?? "";
		// Someone else's verifier (an attacker who saw the code).
		const stolen = await exchange(auth, {
			[DESKTOP_EXCHANGE_HEADER.code]: code,
			[DESKTOP_EXCHANGE_HEADER.verifier]: randomDesktopSignInToken(),
		});
		expect(stolen.headers.get("location")).toBe(`${appUrl}/auth/sign-in`);
		expect(cookiesOf(stolen).some((c) => c.includes("session_token"))).toBe(
			false,
		);
		// A plain link (no headers) never signs a browser in.
		const linked = await auth.handler(
			new Request(`${appUrl}/api/auth/desktop/exchange?code=${code}`),
		);
		expect(cookiesOf(linked).some((c) => c.includes("session_token"))).toBe(
			false,
		);
	});

	it("tells the app when the browser's sign-in failed, and a stale page when nothing is pending", async () => {
		const auth = testAuth();
		const { challenge } = await appStarts();
		const pending = `ytimesy_desktop_sign_in=${await pendingCookieValue(
			{ challenge, port: PORT, returnTo: "/" },
			SECRET,
		)}`;
		const failed = await finishInBrowser(auth, pending, "?failed=1");
		const loopback = new URL(failed.headers.get("location") ?? "");
		expect(loopback.searchParams.get("error")).toBe("sign_in_failed");
		expect(loopback.searchParams.get("code")).toBeNull();
		// Signed out in the browser: the same.
		const signedOut = await finishInBrowser(auth, pending);
		expect(
			new URL(signedOut.headers.get("location") ?? "").searchParams.get(
				"error",
			),
		).toBe("sign_in_failed");
		const stale = await finishInBrowser(auth, "");
		expect(stale.status).toBe(400);
		expect(await stale.text()).toContain("This sign-in has expired");
	});

	it("refuses a pending cookie that is unsigned, altered, signed with another key or too old", async () => {
		const { challenge } = await appStarts();
		const pending = { challenge, port: PORT, returnTo: "/" };
		const now = 1_000_000;
		const read = (value: string, at = now, secret = SECRET) =>
			readPendingCookie(`ytimesy_desktop_sign_in=${value}`, secret, at);
		const signed = await pendingCookieValue(pending, SECRET, now);
		expect(await read(signed)).toEqual(pending);
		// The old plain JSON form, as another tab or a sibling subdomain could set it.
		expect(await read(encodeURIComponent(JSON.stringify(pending)))).toBeNull();
		// Another port under the same signature.
		const [payload, signature] = signed.split(".");
		const other = Buffer.from(
			JSON.stringify({ ...pending, port: PORT + 1, exp: now + 60_000 }),
		).toString("base64url");
		expect(await read(`${other}.${signature}`)).toBeNull();
		expect(await read(`${payload}.${"A".repeat(43)}`)).toBeNull();
		expect(await read(`${payload}`)).toBeNull();
		// Another server's key.
		expect(
			await read(
				await pendingCookieValue(
					pending,
					"another-secret-of-32-characters-xx",
					now,
				),
			),
		).toBeNull();
		// Past its ten minutes.
		expect(await read(signed, now + 11 * 60_000)).toBeNull();
	});

	it("hands the phone app its code through the app's scheme, and answers its exchange with a cookie it can read", async () => {
		const auth = testAuth();
		const browser = await browserSession(auth);
		const verifier = randomDesktopSignInToken();
		const start = new URL("/api/desktop/sign-in", appUrl);
		start.search = new URLSearchParams({
			provider: "email",
			challenge: await desktopSignInChallenge(verifier),
			handBack: APP_HAND_BACK,
		}).toString();
		const started = await startDesktopSignIn(
			new Request(start),
			appUrl,
			async () => {
				throw new Error("Email never asks a provider");
			},
			SECRET,
		);
		expect(started.headers.get("location")).toBe(
			`${appUrl}/auth/sign-in?redirectTo=%2Fapp-sign-in`,
		);
		const finished = await finishInBrowser(
			auth,
			`${browser}; ${cookiesOf(started).join("; ")}`,
		);
		const back = new URL(finished.headers.get("location") ?? "");
		expect(back.href).toMatch(/^ytimesy:\/\/sign-in\?code=/);
		const headers = {
			[DESKTOP_EXCHANGE_HEADER.code]: back.searchParams.get("code") ?? "",
			[APP_EXCHANGE_HEADER]: "1",
		};
		const spent = await exchange(auth, {
			...headers,
			[DESKTOP_EXCHANGE_HEADER.verifier]: verifier,
		});
		expect(spent.status).toBe(200);
		const session = await auth.api.getSession({
			headers: new Headers({ cookie: cookiesOf(spent).join("; ") }),
		});
		expect(session?.user.email).toBe("ada@example.com");
		// Spent: a second try is refused as JSON, with no session.
		const again = await exchange(auth, {
			...headers,
			[DESKTOP_EXCHANGE_HEADER.verifier]: verifier,
		});
		expect(again.status).toBe(401);
		expect(cookiesOf(again).some((c) => c.includes("session_token"))).toBe(
			false,
		);
	});

	it("another app that takes the scheme cannot spend the phone's code", async () => {
		const auth = testAuth();
		const browser = await browserSession(auth);
		const { challenge } = await appStarts();
		const pending = `ytimesy_desktop_sign_in=${await pendingCookieValue(
			{ challenge, port: APP_HAND_BACK, returnTo: "/" },
			SECRET,
		)}`;
		const finished = await finishInBrowser(auth, `${browser}; ${pending}`);
		const code = new URL(
			finished.headers.get("location") ?? "",
		).searchParams.get("code");
		const stolen = await exchange(auth, {
			[DESKTOP_EXCHANGE_HEADER.code]: code ?? "",
			[DESKTOP_EXCHANGE_HEADER.verifier]: randomDesktopSignInToken(),
			[APP_EXCHANGE_HEADER]: "1",
		});
		expect(stolen.status).toBe(401);
	});

	it("refuses unusable start links", () => {
		const link = (query: string) =>
			parseStartQuery(new URL(`${appUrl}/api/desktop/sign-in?${query}`));
		const challenge = "a".repeat(43);
		expect(
			link(`provider=github&challenge=${challenge}&port=5000`),
		).not.toBeNull();
		expect(
			link(`provider=twitter&challenge=${challenge}&port=5000`),
		).toBeNull();
		// Email starts only from the phone app; the desktop app has its own form.
		expect(link(`provider=email&challenge=${challenge}&port=5000`)).toBeNull();
		expect(
			link(`provider=email&challenge=${challenge}&handBack=app`),
		).not.toBeNull();
		expect(
			link(`provider=github&challenge=${challenge}&handBack=other`),
		).toBeNull();
		expect(link(`provider=github&challenge=short&port=5000`)).toBeNull();
		expect(link(`provider=github&challenge=${challenge}&port=80`)).toBeNull();
		// A return path elsewhere is replaced by home.
		expect(
			link(
				`provider=google&challenge=${challenge}&port=5000&returnTo=https://evil.example`,
			)?.pending.returnTo,
		).toBe("/");
	});
});
