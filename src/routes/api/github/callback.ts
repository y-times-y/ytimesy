import { randomUUID } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
	appGithubHandBack,
	type GithubConnectionFailureReason,
	githubConnectionFailureMessage,
	isAppGithubState,
} from "../../../domain/github-connection-callback";
import {
	installAddress,
	installedAddress,
	isInstallReturn,
} from "../../../domain/github-install";
import { captureServerAnalytics } from "../../../server/adapters/analytics";
import {
	githubAppInstalled,
	githubInstallationUrl,
} from "../../../server/adapters/github";
import { requireUser } from "../../../server/auth/auth";
import {
	finishGithubConnection,
	GithubConnectionFailure,
	githubAccessToken,
} from "../../../server/auth/github-connection";
import { serverConfig } from "../../../server/config";
import { endpoint, requireSameOrigin } from "../../../server/http";

const redirectTo = (location: string) =>
	new Response(null, {
		status: 303,
		headers: {
			Location: location,
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
		},
	});

/** The account is linked; the app may still have to be installed. Null when it is. */
async function installNext(userId: string, from: "web" | "app") {
	const installed = await githubAccessToken(userId)
		.then(githubAppInstalled)
		// Not known: the app says so, and offers the step again.
		.catch(() => true);
	return installed ? null : installAddress(githubInstallationUrl(), from);
}

const recordFinished = (
	userId: string,
	outcome: "connected" | GithubConnectionFailureReason,
) =>
	void captureServerAnalytics(
		userId,
		"github_connect_finished",
		{ outcome },
		{ key: randomUUID(), timestamp: new Date() },
	);

/** GitHub's answer, as the phone app got it back. */
const appAnswer = z
	.object({
		state: z.string().refine(isAppGithubState),
		code: z.string().min(1).max(256),
	})
	.strict();

export const Route = createFileRoute("/api/github/callback")({
	server: {
		handlers: {
			GET: async ({ request }) => {
				const target = new URL("/", serverConfig().APP_URL);
				target.searchParams.set("addProject", "1");
				const query = new URL(request.url).searchParams;
				const app = appGithubHandBack(query);
				if (app) return redirectTo(app);
				// An installation that GitHub sent here instead of the Setup URL.
				if (isInstallReturn(query))
					return redirectTo(
						new URL(installedAddress(query), serverConfig().APP_URL).toString(),
					);
				const userId = await requireUser(request.headers).then(
					(user) => user.id,
					() => undefined,
				);
				let outcome: "connected" | GithubConnectionFailureReason = "connected";
				try {
					// GitHub redirects back with error=access_denied when the user cancels.
					if (query.get("error"))
						throw new GithubConnectionFailure(
							query.get("error") === "access_denied" ? "denied" : "failed",
						);
					if (!userId) throw new Error("Not signed in");
					const state = query.get("state");
					const code = query.get("code");
					if (!state || !code || state.length > 256 || code.length > 256)
						throw new Error("Invalid callback");
					await finishGithubConnection(userId, state, code);
				} catch (error) {
					outcome =
						error instanceof GithubConnectionFailure ? error.reason : "failed";
					target.searchParams.set("connection", outcome);
				}
				if (userId) recordFinished(userId, outcome);
				const next =
					userId && outcome === "connected"
						? await installNext(userId, "web")
						: null;
				return redirectTo(next ?? target.toString());
			},
			/** The phone app finishes the connection it started, as itself. */
			POST: ({ request }) =>
				endpoint(async () => {
					requireSameOrigin(request);
					const user = await requireUser(request.headers);
					const { state, code } = appAnswer.parse(await request.json());
					try {
						await finishGithubConnection(user.id, state, code);
					} catch (error) {
						const reason =
							error instanceof GithubConnectionFailure
								? error.reason
								: "failed";
						recordFinished(user.id, reason);
						throw Response.json(
							{ error: githubConnectionFailureMessage(reason) },
							{ status: 409, headers: { "Cache-Control": "no-store" } },
						);
					}
					recordFinished(user.id, "connected");
					return {
						connected: true,
						/** The page that comes next, when the app is not installed yet. */
						installUrl: await installNext(user.id, "app"),
					};
				}),
		},
	},
});
