import { beforeEach, expect, it, vi } from "vitest";
import { routeWithoutBindings } from "./unbound-routes";

beforeEach(() => {
	// The handler checks the request's origin against the app's own before
	// anything else; the rest of the server configuration only has to parse.
	for (const [name, value] of Object.entries({
		APP_URL: "https://ytimesy.com",
		BETTER_AUTH_SECRET: "x".repeat(32),
		DATABASE_URL: "postgres://u:p@127.0.0.1:1/db?sslmode=verify-full",
		GITHUB_OAUTH_CLIENT_ID: "id",
		GITHUB_OAUTH_CLIENT_SECRET: "secret",
		GITHUB_APP_CLIENT_ID: "id",
		GITHUB_APP_CLIENT_SECRET: "secret",
		GITHUB_APP_SLUG: "app",
	}))
		vi.stubEnv(name, value);
	return () => vi.unstubAllEnvs();
});

it("the website servers answer the live read of a computer's chats, not with a page", async () => {
	// The AWS origin runs the app without Cloudflare bindings; this path used to
	// fall through to the page renderer and answer 404 HTML ("Not available yet").
	const render = vi.fn(async () => new Response("<html>", { status: 404 }));
	for (const path of [
		"/api/local-live/read",
		"/api/local-live/send",
		"/api/local-live/computer",
		"/api/local-live/channel",
	]) {
		const response = await routeWithoutBindings(
			new Request(`https://ytimesy.com${path}`, {
				method: "POST",
				body: "{}",
				headers: { "content-type": "application/json" },
			}),
			render,
		);
		// The live-read handler's own refusal (no trusted origin): JSON, not the page.
		expect(response.headers.get("content-type"), path).toContain("json");
		expect(response.status, path).not.toBe(404);
	}
	expect(render).not.toHaveBeenCalled();
});

it("leaves every other request to the page renderer", async () => {
	const render = vi.fn(async () => new Response("page"));
	const response = await routeWithoutBindings(
		new Request("https://ytimesy.com/thread/abc"),
		render,
	);
	expect(await response.text()).toBe("page");
	expect(render).toHaveBeenCalledOnce();
});

it("is what the app entry runs when it has no bindings (the AWS origin)", async () => {
	const { readFileSync } = await import("node:fs");
	const entry = readFileSync(
		new URL("../../server.ts", import.meta.url),
		"utf8",
	);
	const unbound = entry.slice(
		entry.indexOf("if (!env?.HYPERDRIVE || !context)"),
		entry.indexOf("registerAuthEmailBinding("),
	);
	expect(unbound).toContain("routeWithoutBindings(request, renderPage)");
});
