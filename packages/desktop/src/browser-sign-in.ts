/**
 * GitHub and Google sign-in in the user's own browser
 * (src/domain/desktop-sign-in.ts has the flow and why it is safe). Google
 * refuses sign-in in embedded app windows, and the browser has the person's
 * passkeys, password manager and provider session; the window keeps email
 * sign-in, and linking GitHub from settings (already signed in) as before.
 *
 * No Electron here: main.ts wires it to the window and the browser.
 */
import http from "node:http";
import {
	DESKTOP_EXCHANGE_HEADER,
	DESKTOP_SIGN_IN_CALLBACK_PATH,
	DESKTOP_SIGN_IN_EXCHANGE,
	DESKTOP_SIGN_IN_START,
	DESKTOP_SIGN_IN_WINDOW_MS,
	type DesktopSignInProvider,
	desktopSignInChallenge,
	isDesktopSignInToken,
	randomDesktopSignInToken,
} from "../../../src/domain/desktop-sign-in.ts";

/**
 * A web sign-in page (/auth/…) heading for GitHub's or Google's own pages.
 * Those never run in this window (Google refuses embedded windows, and the
 * browser has the person's passkeys): the welcome screen starts them in the
 * browser instead. Linking GitHub from settings, an app install and every
 * other page are not this.
 */
export function isSocialSignInPage(
	target: string,
	fromPage: string,
	appOrigin: string,
) {
	try {
		const from = new URL(fromPage);
		const url = new URL(target);
		return (
			from.origin === appOrigin &&
			from.pathname.startsWith("/auth/") &&
			url.protocol === "https:" &&
			(url.hostname === "github.com" || url.hostname === "accounts.google.com")
		);
	} catch {
		return false;
	}
}

/** The browser link that starts a sign-in for this app (opened outside the window). */
export function isBrowserSignInStart(target: string, appOrigin: string) {
	try {
		const url = new URL(target);
		return url.origin === appOrigin && url.pathname === DESKTOP_SIGN_IN_START;
	} catch {
		return false;
	}
}

export type BrowserSignInResult =
	| { readonly kind: "code"; readonly code: string; readonly verifier: string }
	| { readonly kind: "failed"; readonly reason: string };

const DONE_PAGE = (signedIn: boolean) =>
	`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ytimesy</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0c;color:#ededed;font:15px/1.5 system-ui,sans-serif}main{max-width:380px;padding:24px;text-align:center}h1{font-size:18px;font-weight:600;margin:0 0 8px}p{opacity:.7;margin:0}</style></head><body><main><h1>${
		signedIn ? "You're signed in" : "Sign-in didn't finish"
	}</h1><p>${
		signedIn
			? "Go back to the ytimesy app. You can close this tab."
			: "Go back to the ytimesy app and try again."
	}</p></main></body></html>`;

/**
 * One sign-in: listens on 127.0.0.1 (a free port), opens the browser at the
 * start link, and settles with the code (and this run's verifier), a
 * failure, or nothing after DESKTOP_SIGN_IN_WINDOW_MS.
 */
export async function startBrowserSignIn(input: {
	readonly appOrigin: string;
	readonly provider: DesktopSignInProvider;
	readonly returnTo: string;
	readonly openExternal: (url: string) => Promise<void> | void;
	readonly onResult: (result: BrowserSignInResult) => void;
	readonly timeoutMs?: number;
}) {
	const verifier = randomDesktopSignInToken();
	const challenge = await desktopSignInChallenge(verifier);
	let settled = false;
	let timer: NodeJS.Timeout | undefined;
	const server = http.createServer();
	const finish = (result: BrowserSignInResult) => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		server.close();
		server.closeIdleConnections();
		input.onResult(result);
	};
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const { port } = server.address() as { port: number };
	server.on("request", (request, response) => {
		const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
		// Only the browser's redirect to this exact address (no other host
		// name: a page cannot rebind its own name to this port).
		if (
			settled ||
			request.method !== "GET" ||
			request.headers.host !== `127.0.0.1:${port}` ||
			url.pathname !== DESKTOP_SIGN_IN_CALLBACK_PATH
		) {
			response.writeHead(404).end();
			return;
		}
		const code = url.searchParams.get("code");
		const signedIn = isDesktopSignInToken(code);
		const error = url.searchParams.get("error");
		// Anything but a code or the server's error is ignored, and an error
		// does not end the sign-in: a page that guessed the port can show a
		// message at most, never stop a real code from arriving.
		if (!signedIn && !error) {
			response.writeHead(404).end();
			return;
		}
		response
			.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				Connection: "close",
				"Content-Security-Policy":
					"default-src 'none'; style-src 'unsafe-inline'",
			})
			.end(DONE_PAGE(signedIn));
		if (signedIn) finish({ kind: "code", code, verifier });
		else
			input.onResult({
				kind: "failed",
				reason: (error ?? "sign_in_failed").slice(0, 64),
			});
	});
	timer = setTimeout(
		() => finish({ kind: "failed", reason: "timeout" }),
		input.timeoutMs ?? DESKTOP_SIGN_IN_WINDOW_MS,
	);
	timer.unref?.();
	const start = new URL(DESKTOP_SIGN_IN_START, input.appOrigin);
	start.search = new URLSearchParams({
		provider: input.provider,
		challenge,
		port: String(port),
		returnTo: input.returnTo,
	}).toString();
	// Not awaited: a browser that is slow to start never holds the window;
	// one that cannot open at all ends this sign-in with a message.
	void Promise.resolve()
		.then(() => input.openExternal(start.toString()))
		.catch(() => finish({ kind: "failed", reason: "no_browser" }));
	return {
		startUrl: start.toString(),
		/** A newer sign-in replaced this one, or the person went back. */
		cancel: () => finish({ kind: "failed", reason: "cancelled" }),
	};
}

/** How the window spends a code: the exchange URL and its headers. */
export function exchangeRequest(
	appOrigin: string,
	result: { readonly code: string; readonly verifier: string },
) {
	return {
		url: new URL(DESKTOP_SIGN_IN_EXCHANGE, appOrigin).toString(),
		extraHeaders: `${DESKTOP_EXCHANGE_HEADER.code}: ${result.code}\n${DESKTOP_EXCHANGE_HEADER.verifier}: ${result.verifier}\n`,
	};
}
