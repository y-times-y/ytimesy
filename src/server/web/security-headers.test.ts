import { expect, it } from "vitest";
import { BUILD_ID, BUILD_ID_HEADER } from "../../lib/build-id";
import { SECURITY_HEADERS, withSecurityHeaders } from "./security-headers";

it("adds the baseline headers and keeps the body and status", async () => {
	const response = withSecurityHeaders(
		new Response("hello", { status: 201, headers: { "x-app": "1" } }),
	);
	expect(response.status).toBe(201);
	expect(await response.text()).toBe("hello");
	expect(response.headers.get("x-app")).toBe("1");
	for (const [name, value] of Object.entries(SECURITY_HEADERS))
		expect(response.headers.get(name)).toBe(value);
});

it("keeps a route's own policy", () => {
	const response = withSecurityHeaders(
		new Response(null, { headers: { "Referrer-Policy": "no-referrer" } }),
	);
	expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
});

it("names the build that answered", () => {
	expect(
		withSecurityHeaders(new Response(null)).headers.get(BUILD_ID_HEADER),
	).toBe(BUILD_ID);
});

it("keeps /training and chat threads out of search results with a header, and nothing else", () => {
	const ask = (path: string) =>
		withSecurityHeaders(
			new Response(null),
			new Request(`https://ytimesy.com${path}`),
		);
	expect(ask("/training").headers.get("X-Robots-Tag")).toBe("noindex");
	expect(ask("/training/").headers.get("X-Robots-Tag")).toBe("noindex");
	expect(ask("/thread/9e0d8aef-8da6").headers.get("X-Robots-Tag")).toBe(
		"noindex",
	);
	expect(ask("/threads").headers.get("X-Robots-Tag")).toBeNull();
	expect(ask("/").headers.get("X-Robots-Tag")).toBeNull();
	expect(ask("/terms").headers.get("X-Robots-Tag")).toBeNull();
	expect(
		withSecurityHeaders(new Response(null)).headers.get("X-Robots-Tag"),
	).toBeNull();
});

it("does not override a route's own robots header", () => {
	const response = withSecurityHeaders(
		new Response(null, { headers: { "X-Robots-Tag": "noindex, nofollow" } }),
		new Request("https://ytimesy.com/training"),
	);
	expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
});

it("forbids plugins and a rewritten base URL on every page", () => {
	const policy = withSecurityHeaders(new Response(null)).headers.get(
		"Content-Security-Policy",
	);
	expect(policy).toContain("frame-ancestors 'self'");
	expect(policy).toContain("object-src 'none'");
	expect(policy).toContain("base-uri 'none'");
	// Not yet: a nonce policy would also bind the canvas frame (srcdoc inherits it).
	expect(policy).not.toContain("script-src");
});

it("also pins form targets to the app when the desktop app asks", () => {
	const ask = (userAgent: string) =>
		withSecurityHeaders(
			new Response(null),
			new Request("https://ytimesy.com/", {
				headers: { "user-agent": userAgent },
			}),
		).headers.get("Content-Security-Policy");
	expect(ask("Mozilla/5.0 Electron/40 ytimesy-desktop/1.2.3")).toContain(
		"form-action 'self'",
	);
	expect(ask("Mozilla/5.0 Chrome/140")).not.toContain("form-action");
});

it("leaves a route's own policy alone, desktop or not", () => {
	const response = withSecurityHeaders(
		new Response(null, {
			headers: { "Content-Security-Policy": "default-src 'none'; sandbox" },
		}),
		new Request("https://ytimesy.com/", {
			headers: { "user-agent": "ytimesy-desktop/1" },
		}),
	);
	expect(response.headers.get("Content-Security-Policy")).toBe(
		"default-src 'none'; sandbox",
	);
});
