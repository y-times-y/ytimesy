import http from "node:http";
import { describe, expect, it } from "vitest";
import { desktopSignInChallenge } from "../../../src/domain/desktop-sign-in.ts";
import {
	type BrowserSignInResult,
	browserSignInProvider,
	exchangeRequest,
	isBrowserSignInStart,
	returnToOf,
	startBrowserSignIn,
} from "./browser-sign-in.ts";

const APP = "https://ytimesy.com";
const SIGN_IN = `${APP}/auth/sign-in`;
const callback = (provider: string) =>
	encodeURIComponent(`${APP}/api/auth/callback/${provider}`);

// The navigations the production sign-in page makes (2026-11-29).
const GITHUB_AUTHORIZE = `https://github.com/login/oauth/authorize?client_id=x&code_challenge=c&code_challenge_method=S256&redirect_uri=${callback("github")}&response_type=code&scope=user%3Aemail&state=s`;
const GITHUB_LOGIN = `https://github.com/login?client_id=x&return_to=${encodeURIComponent(`/login/oauth/authorize?client_id=x&redirect_uri=${callback("github")}&state=s`)}`;
const GOOGLE = `https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=${callback("google")}&response_type=code&scope=email+profile+openid&state=s`;

describe("which navigations sign in in the browser", () => {
	it("GitHub and Google sign-in from the sign-in and sign-up pages", () => {
		expect(browserSignInProvider(GITHUB_AUTHORIZE, SIGN_IN, APP)).toBe(
			"github",
		);
		expect(browserSignInProvider(GITHUB_LOGIN, SIGN_IN, APP)).toBe("github");
		expect(browserSignInProvider(GOOGLE, `${APP}/auth/sign-up`, APP)).toBe(
			"google",
		);
	});

	it("not linking an account from settings, an app install, or another server's sign-in", () => {
		expect(
			browserSignInProvider(GITHUB_AUTHORIZE, `${APP}/?settings=account`, APP),
		).toBeNull();
		expect(
			browserSignInProvider(
				"https://github.com/apps/ytimesy/installations/new",
				SIGN_IN,
				APP,
			),
		).toBeNull();
		expect(
			browserSignInProvider(
				GITHUB_AUTHORIZE,
				"http://localhost:3000/auth/sign-in",
				"http://localhost:3000",
			),
		).toBeNull();
		expect(browserSignInProvider("not a url", SIGN_IN, APP)).toBeNull();
	});

	it("knows its own start link and the return path", () => {
		expect(isBrowserSignInStart(`${APP}/api/desktop/sign-in?x=1`, APP)).toBe(
			true,
		);
		expect(isBrowserSignInStart(`${APP}/api/desktop/sign-in/other`, APP)).toBe(
			false,
		);
		expect(
			isBrowserSignInStart("https://evil.example/api/desktop/sign-in", APP),
		).toBe(false);
		expect(returnToOf(`${SIGN_IN}?redirectTo=%2Fprojects%2Fp1`)).toBe(
			"/projects/p1",
		);
		expect(returnToOf(`${SIGN_IN}?redirectTo=//evil.example`)).toBe("/");
		expect(returnToOf(SIGN_IN)).toBe("/");
	});
});

function get(url: string, host?: string) {
	return new Promise<number>((resolve, reject) => {
		const target = new URL(url);
		http
			.get(
				{
					hostname: target.hostname,
					port: target.port,
					path: `${target.pathname}${target.search}`,
					headers: host ? { host } : {},
				},
				(response) => {
					response.resume();
					resolve(response.statusCode ?? 0);
				},
			)
			.on("error", reject);
	});
}

async function begin(timeoutMs?: number) {
	let opened = "";
	let settle: (result: BrowserSignInResult) => void = () => undefined;
	const result = new Promise<BrowserSignInResult>((resolve) => {
		settle = resolve;
	});
	const started = await startBrowserSignIn({
		appOrigin: APP,
		provider: "github",
		returnTo: "/projects/p1",
		openExternal: (url) => {
			opened = url;
		},
		onResult: (value) => settle(value),
		...(timeoutMs ? { timeoutMs } : {}),
	});
	const start = new URL(opened);
	const port = Number(start.searchParams.get("port"));
	return { started, start, port, result };
}

describe("the loopback hand-back", () => {
	it("opens the browser with the challenge and takes the code back on 127.0.0.1", async () => {
		const { start, port, result, started } = await begin();
		expect(started.startUrl).toBe(start.toString());
		expect(start.pathname).toBe("/api/desktop/sign-in");
		expect(start.searchParams.get("provider")).toBe("github");
		expect(start.searchParams.get("returnTo")).toBe("/projects/p1");
		const code = "c".repeat(43);
		// Another host name for the same port is refused (DNS rebinding).
		expect(
			await get(
				`http://127.0.0.1:${port}/ytimesy-sign-in?code=${code}`,
				`evil.example:${port}`,
			),
		).toBe(404);
		expect(await get(`http://127.0.0.1:${port}/other`)).toBe(404);
		expect(
			await get(`http://127.0.0.1:${port}/ytimesy-sign-in?code=${code}`),
		).toBe(200);
		const settled = await result;
		expect(settled.kind).toBe("code");
		if (settled.kind !== "code") return;
		expect(settled.code).toBe(code);
		// The verifier is the one the challenge was made from.
		expect(await desktopSignInChallenge(settled.verifier)).toBe(
			start.searchParams.get("challenge"),
		);
		// The server is gone once the code arrived.
		expect(
			await get(`http://127.0.0.1:${port}/ytimesy-sign-in?code=${code}`).catch(
				() => "closed",
			),
		).not.toBe(200);
		const exchange = exchangeRequest(APP, settled);
		expect(exchange.url).toBe(`${APP}/api/auth/desktop/exchange`);
		expect(exchange.extraHeaders).toContain(`x-ytimesy-desktop-code: ${code}`);
	});

	it("reports a failed browser sign-in, a timeout and a cancel", async () => {
		const failed = await begin();
		// A request without a code or an error is ignored.
		expect(await get(`http://127.0.0.1:${failed.port}/ytimesy-sign-in`)).toBe(
			404,
		);
		await get(
			`http://127.0.0.1:${failed.port}/ytimesy-sign-in?error=sign_in_failed`,
		);
		expect(await failed.result).toEqual({
			kind: "failed",
			reason: "sign_in_failed",
		});
		failed.started.cancel();
		// An error (from anyone) does not end it: a real code still arrives.
		const kinds: string[] = [];
		const late = await startBrowserSignIn({
			appOrigin: APP,
			provider: "google",
			returnTo: "/",
			openExternal: () => undefined,
			onResult: (value) => kinds.push(value.kind),
		});
		const port = new URL(late.startUrl).searchParams.get("port");
		await get(`http://127.0.0.1:${port}/ytimesy-sign-in?error=x`);
		expect(
			await get(
				`http://127.0.0.1:${port}/ytimesy-sign-in?code=${"d".repeat(43)}`,
			),
		).toBe(200);
		expect(kinds).toEqual(["failed", "code"]);
		const slow = await begin(50);
		expect(await slow.result).toEqual({ kind: "failed", reason: "timeout" });
		const replaced = await begin();
		replaced.started.cancel();
		expect(await replaced.result).toEqual({
			kind: "failed",
			reason: "cancelled",
		});
	});
});
