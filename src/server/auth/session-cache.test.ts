import { beforeEach, describe, expect, it } from "vitest";
import {
	cachedGetSessionResponse,
	forgetAllSessions,
	forgetSession,
	rememberSession,
	SESSION_CACHE_TTL_MS,
	sessionCacheKey,
} from "./session-cache";

const COOKIE = "better-auth.session_token=abc.sig";
const session = (expiresAt = new Date(Date.now() + 3_600_000)) => ({
	session: { token: "abc", expiresAt },
	user: { id: "u1" },
});
const get = (path = "/api/auth/get-session", cookie: string | null = COOKIE) =>
	new Request(`https://x.test${path}`, {
		headers: cookie ? { cookie } : {},
	});

describe("cachedGetSessionResponse", () => {
	beforeEach(() => forgetAllSessions());

	it("answers get-session from the cache with no handler call", async () => {
		const now = Date.now();
		rememberSession(sessionCacheKey(get().headers) as string, session(), now);
		const response = cachedGetSessionResponse(get(), now + 1_000);
		expect(response?.status).toBe(200);
		const body = (await response?.json()) as { user: { id: string } };
		expect(body.user.id).toBe("u1");
		expect(response?.headers.get("cache-control")).toBe("no-store");
	});

	it("misses without a cookie, another cookie, a query, other paths and methods", () => {
		const now = Date.now();
		rememberSession(sessionCacheKey(get().headers) as string, session(), now);
		expect(cachedGetSessionResponse(get(undefined, null), now)).toBeNull();
		expect(
			cachedGetSessionResponse(
				get(undefined, "better-auth.session_token=other.sig"),
				now,
			),
		).toBeNull();
		expect(
			cachedGetSessionResponse(
				get("/api/auth/get-session?disableCookieCache=true"),
				now,
			),
		).toBeNull();
		expect(cachedGetSessionResponse(get("/api/auth/sign-out"), now)).toBeNull();
		expect(
			cachedGetSessionResponse(
				new Request("https://x.test/api/auth/get-session", {
					method: "POST",
					headers: { cookie: COOKIE },
				}),
				now,
			),
		).toBeNull();
	});

	it("never serves past the TTL or after the session ended", () => {
		const now = Date.now();
		const key = sessionCacheKey(get().headers) as string;
		rememberSession(key, session(), now);
		expect(
			cachedGetSessionResponse(get(), now + SESSION_CACHE_TTL_MS + 1),
		).toBeNull();
		rememberSession(key, session(), now);
		forgetSession("abc");
		expect(cachedGetSessionResponse(get(), now)).toBeNull();
	});
});
