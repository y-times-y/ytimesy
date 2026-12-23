import { resolve } from "node:path";
import { z } from "zod";
import { BUILD_ID } from "#/lib/build-id";
import { ORIGIN, ORIGIN_REGION } from "../../../infra/alchemy/src/origin-fleet";
import { instanceRoleCredentials } from "../../../infra/workspace-host/scaler.mjs";
import { withAfterResponse } from "../adapters/after-response";
import { deleteExpiredJobs } from "../adapters/background-job-store";
import { closeDatabase } from "../adapters/database";
import { liveWorkspaceHostScaler } from "../adapters/ec2-workspace/host-scaling-live";
import { registerAuthEmailForwarder } from "../adapters/email";
import { registerMemoryRepos } from "../adapters/memory-repos";
import { artifactsOverShim } from "./artifacts-shim";
import { claimCronTick, startMinuteCron } from "./cron";
import { createOriginShimClient, type OriginShimClient } from "./do-client";
import { createOriginHttpServer } from "./http-server";
import { releasedAssetReader } from "./released-assets";
import { createTaskRunner } from "./tasks";
import { createUpgradeRouter } from "./upgrade";

const flag = z
	.enum(["0", "1", ""])
	.optional()
	.transform((value) => value === "1");

/**
 * Environment of the Node origin, on top of what the web app already reads
 * (DATABASE_URL, APP_URL, BETTER_AUTH_SECRET, R2_*, CLOUDFLARE_EMAIL_*, ...).
 */
export const originSettings = z.object({
	PORT: z.coerce.number().int().min(0).max(65535).default(3000),
	HOST: z.string().default("0.0.0.0"),
	/** Built client files, served with long cache headers. */
	YTIMESY_PUBLIC_DIR: z.string().optional(),
	/** Colon-separated client folders of earlier releases (the update script sets it). */
	YTIMESY_PUBLIC_FALLBACK_DIRS: z.string().optional(),
	/** The edge Worker that holds the Durable Objects (its public base URL). */
	YTIMESY_ORIGIN_SHIM_URL: z.url().optional(),
	/** HMAC secret shared with that Worker's shim route (32+ characters). */
	YTIMESY_ORIGIN_SIGNING_SECRET: z.string().min(32).optional(),
	/** 1: this node takes part in the minute cron election. */
	YTIMESY_ORIGIN_CRON: flag,
	/** How long a shutdown waits for requests and background work. */
	YTIMESY_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).default(10_000),
});
export type OriginSettings = z.infer<typeof originSettings>;

export type StartedOrigin = {
	port: number;
	close(): Promise<void>;
};

/**
 * Starts the origin around the built web handler: HTTP + sockets, static
 * files, background-task runner, Durable Object shim client, minute cron.
 * `webFetch` is the app's own entry; it must come from the same bundle as
 * this module so request-scoped state (after-response work) is shared.
 */
export async function startOrigin(options: {
	env: Record<string, string | undefined>;
	webFetch(request: Request): Promise<Response>;
	shim?: OriginShimClient;
}): Promise<StartedOrigin> {
	const settings = originSettings.parse(options.env);
	const runner = createTaskRunner();
	const shim =
		options.shim ??
		(settings.YTIMESY_ORIGIN_SHIM_URL && settings.YTIMESY_ORIGIN_SIGNING_SECRET
			? createOriginShimClient({
					baseUrl: settings.YTIMESY_ORIGIN_SHIM_URL,
					secret: settings.YTIMESY_ORIGIN_SIGNING_SECRET,
				})
			: undefined);
	if (shim) {
		registerMemoryRepos(artifactsOverShim(shim));
		// No send_email binding on Node: auth email and owner alerts go through the edge Worker's.
		registerAuthEmailForwarder(async (message) => {
			await shim.call({
				class: "email",
				id: "auth",
				method: "send",
				body: message,
			});
		});
	}

	const app = {
		fetch: (request: Request) =>
			withAfterResponse(
				(work) => runner.track(work),
				() => options.webFetch(request),
			),
		upgrade: createUpgradeRouter(runner),
	};
	const http = createOriginHttpServer({
		app,
		build: BUILD_ID,
		...(settings.YTIMESY_PUBLIC_DIR
			? { publicDir: resolve(settings.YTIMESY_PUBLIC_DIR) }
			: {}),
		...(settings.YTIMESY_PUBLIC_FALLBACK_DIRS
			? {
					publicFallbackDirs: settings.YTIMESY_PUBLIC_FALLBACK_DIRS.split(":")
						.filter(Boolean)
						.map((directory) => resolve(directory)),
				}
			: {}),
		// Set (even when empty) only by the update script on the AWS servers,
		// whose role can read the release bucket; anywhere else there is none.
		...(settings.YTIMESY_PUBLIC_FALLBACK_DIRS !== undefined
			? {
					releasedAsset: releasedAssetReader({
						bucket: ORIGIN.bucket,
						region: ORIGIN_REGION,
						credentials: instanceRoleCredentials(),
					}),
				}
			: {}),
	});
	const address = await http.listen(settings.PORT, settings.HOST);

	// EC2 workspace hosts on demand: off unless YTIMESY_EC2_HOST_SCALING=on (null here). The pass never
	// throws and runs beside the edge tick, so neither waits for or fails the other.
	let hostScaling: ReturnType<typeof liveWorkspaceHostScaler> = null;
	try {
		hostScaling = liveWorkspaceHostScaler();
	} catch (error) {
		console.warn("EC2 host scaling is off: it could not start.", {
			error: String(error),
		});
	}
	const cron =
		settings.YTIMESY_ORIGIN_CRON && shim
			? startMinuteCron({
					run: async (minute) => {
						const scaling = hostScaling?.();
						try {
							await shim.call({
								class: "cron",
								id: "minute",
								method: "tick",
								body: { minute, scheduledTime: minute * 60_000 },
							});
						} finally {
							await scaling;
						}
					},
					hourly: async () => {
						await deleteExpiredJobs();
					},
				})
			: null;

	// When the origin does not run the Worker's cron (YTIMESY_ORIGIN_CRON off, as in
	// production), the scaling pass has its own leader-locked minute timer: one node a
	// minute wins its own claim row. With the origin cron on, the pass rides that tick.
	const scalingCron =
		hostScaling && !settings.YTIMESY_ORIGIN_CRON
			? startMinuteCron({
					run: async () => {
						await hostScaling?.();
					},
					claim: (minute) => claimCronTick(minute, new Date(), "host-scaling"),
				})
			: null;

	let closing: Promise<void> | null = null;
	return {
		port: address.port,
		close() {
			closing ??= (async () => {
				const grace = settings.YTIMESY_SHUTDOWN_GRACE_MS;
				await http.close(grace);
				await cron?.stop();
				await scalingCron?.stop();
				const left = await runner.drain(grace);
				if (left) console.warn("Shutdown left background tasks.", { left });
				await closeDatabase();
			})();
			return closing;
		},
	};
}
