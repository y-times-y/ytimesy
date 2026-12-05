import { createFileRoute } from "@tanstack/react-router";
import { database } from "../../../server/adapters/database";
import { serverConfig } from "../../../server/config";
import {
	mintTestSession,
	resetTestAccount,
	runTestAccountAction,
	seedTestUsage,
	TestSessionRefused,
} from "../../../server/services/test-account";

/**
 * Capability endpoint for the synthetic test account (docs/testing-live.md).
 * Takes no user id or email: the target is fixed in code. Without the
 * capability token it answers 404, like a route that does not exist.
 */
export const Route = createFileRoute("/api/internal/test-session")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const body = (await request.json().catch(() => ({}))) as {
					action?: string;
					apiKey?: unknown;
					baseUrl?: unknown;
					slugs?: unknown;
					caller?: unknown;
					count?: unknown;
					from?: unknown;
				};
				const token = request.headers
					.get("authorization")
					?.replace(/^Bearer\s+/i, "");
				const config = serverConfig();
				const settings = {
					expectedHash: process.env.YTIMESY_TEST_SESSION_TOKEN_SHA256,
					authSecret: config.BETTER_AUTH_SECRET,
					secureCookie: new URL(config.APP_URL).protocol === "https:",
				};
				try {
					if (
						body.action === "seed-load-users" ||
						body.action === "mint-load-sessions"
					) {
						const { runLoadAction } = await import(
							"../../../server/services/test-account-load"
						);
						return Response.json(
							await runLoadAction(database(), settings, token, {
								action: body.action,
								caller: body.caller,
								count: body.count,
								from: body.from,
								apiKey:
									typeof body.apiKey === "string" ? body.apiKey : undefined,
								baseUrl: body.baseUrl,
							}),
							{ headers: { "Cache-Control": "no-store" } },
						);
					}
					const run =
						body.action === "reset"
							? resetTestAccount
							: body.action === "seed-usage"
								? seedTestUsage
								: mintTestSession;
					if (
						body.action === "seed" ||
						body.action === "vm-map" ||
						body.action === "seed-github-unlinked" ||
						body.action === "seed-setup-building" ||
						body.action === "seed-setup-failed" ||
						body.action === "seed-setup-ready" ||
						body.action === "seed-thread-start" ||
						body.action === "seed-thread-settle" ||
						body.action === "seed-accounts" ||
						body.action === "simulate-limit" ||
						body.action === "seed-grok-accounts" ||
						body.action === "simulate-grok-limit" ||
						body.action === "y-counts" ||
						body.action === "repo-ids"
					)
						return Response.json(
							await runTestAccountAction(database(), settings, token, {
								caller: body.caller,
								action: body.action,
								apiKey:
									typeof body.apiKey === "string" ? body.apiKey : undefined,
								slugs: Array.isArray(body.slugs)
									? body.slugs.filter((s): s is string => typeof s === "string")
									: undefined,
							}),
							{ headers: { "Cache-Control": "no-store" } },
						);
					return Response.json(
						await run(database(), settings, token, body.caller),
						{ headers: { "Cache-Control": "no-store" } },
					);
				} catch (error) {
					if (error instanceof TestSessionRefused) {
						const hidden =
							error.reason === "not-configured" || error.reason === "bad-token";
						return Response.json(
							{ error: hidden ? "Not found" : error.reason },
							{
								status: hidden
									? 404
									: error.reason === "rate-limited"
										? 429
										: 400,
							},
						);
					}
					console.error(
						"test-session failed",
						error instanceof Error ? error.message : error,
					);
					// Past the capability check the caller holds the test token: say why usage seeding failed.
					return Response.json(
						{
							error: "failed",
							...(body.action === "seed-usage" && error instanceof Error
								? { reason: error.message.slice(0, 300) }
								: {}),
						},
						{ status: 500 },
					);
				}
			},
		},
	},
});
