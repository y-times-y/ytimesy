/**
 * Models on the person's own hardware, for the app: Ollama and LM Studio are
 * found where they listen, and one more server can be named. Addresses and
 * the key stay in this app; only model names are reported.
 */

import type { LocalModelServerState } from "../../../../src/domain/desktop-bridge.ts";
import {
	isLocalServer,
	LOCAL_SERVER_URLS,
	LOCAL_SERVERS,
	type LocalServer,
	type LocalServerLogin,
	localServerAddress,
	localServerLogin,
	parseLocalServerLogin,
} from "../../../../src/domain/local-model-server.ts";
import {
	type LocalPlanModel,
	parseLocalRouteId,
} from "../../../../src/domain/local-route.ts";
import {
	LocalModelProblem,
	localServerModels,
	testLocalModel,
} from "../../../../src/server/jobs/device-local-models.ts";
import type { LocalChatsStore } from "./store.ts";

const LOOK_AGAIN_MS = 15_000;
const NAMED = "local-server";

export function createModelServers(deps: {
	readonly store: Pick<
		LocalChatsStore,
		"keys" | "setKey" | "setPlanModels" | "state"
	>;
	/** Where to look instead of the usual places (development). */
	readonly found?: Partial<Record<"ollama" | "lm-studio", string>>;
	readonly fetch?: typeof globalThis.fetch;
	readonly now?: () => number;
}) {
	const now = deps.now ?? Date.now;
	const addresses: Partial<Record<LocalServer, string>> =
		deps.found ?? LOCAL_SERVER_URLS;
	/** What each server offered at the last look; absent when it did not answer. */
	const offered = new Map<LocalServer, readonly LocalPlanModel[]>();
	let lookedAt = Number.NEGATIVE_INFINITY;

	const login = (server: LocalServer): LocalServerLogin | null => {
		if (server === NAMED)
			return parseLocalServerLogin(deps.store.keys()[NAMED] ?? "");
		const url = addresses[server];
		return url ? { url } : null;
	};

	async function look() {
		lookedAt = now();
		const before = JSON.stringify([...offered].sort());
		await Promise.all(
			LOCAL_SERVERS.map(async (server) => {
				const at = login(server);
				const models = at
					? await localServerModels(server, at, deps.fetch).catch(() => null)
					: null;
				if (models) offered.set(server, models);
				else offered.delete(server);
				if (server === NAMED && models) deps.store.setPlanModels(NAMED, models);
			}),
		);
		return JSON.stringify([...offered].sort()) !== before;
	}

	return {
		look,
		/** The window came back to the front: looked for again, but not at every click. */
		lookAgain: () =>
			now() - lookedAt < LOOK_AGAIN_MS ? Promise.resolve(false) : look(),
		/** The ones a chat may run on: found with a model, or named by the person. */
		providers: () =>
			LOCAL_SERVERS.filter((server) =>
				server === NAMED
					? Boolean(login(server))
					: Boolean(offered.get(server)?.length),
			),
		planModels: () => Object.fromEntries(offered),
		/** What a turn opens them with; there even when a server is off, so a turn can say so. */
		logins: () =>
			Object.fromEntries(
				LOCAL_SERVERS.flatMap((server) => {
					const at = login(server);
					return at ? [[server, localServerLogin(at)] as const] : [];
				}),
			),
		state: (): LocalModelServerState[] =>
			LOCAL_SERVERS.flatMap((server) => {
				const at = login(server);
				const models = offered.get(server);
				return at && (models || server === NAMED)
					? [
							{
								server,
								url: at.url,
								running: Boolean(models),
								models: models?.length ?? 0,
							},
						]
					: [];
			}),
		/** Kept only once it answers with a model, so a wrong address says so at once. */
		async save(value: unknown) {
			if (value === null) {
				await deps.store.setKey(NAMED, null);
				offered.delete(NAMED);
				return;
			}
			const typed = (value ?? {}) as { url?: unknown; key?: unknown };
			const address = localServerAddress(String(typed.url ?? ""));
			if ("problem" in address) throw new Error(address.problem);
			const key = typeof typed.key === "string" ? typed.key.trim() : "";
			const at = { url: address.url, ...(key ? { key } : {}) };
			const models = await localServerModels(NAMED, at, deps.fetch).catch(
				(error: unknown) => {
					throw new Error(
						error instanceof LocalModelProblem
							? error.message
							: `Nothing answered at ${address.url}. Is the server running?`,
					);
				},
			);
			if (!models.length) throw new Error("This server lists no models.");
			await deps.store.setKey(NAMED, localServerLogin(at));
			deps.store.setPlanModels(NAMED, models);
			offered.set(NAMED, models);
		},
		async test(routeId: unknown): Promise<string | null> {
			const route = parseLocalRouteId(String(routeId));
			if (!route || !isLocalServer(route.provider)) return "Unknown model.";
			const at = login(route.provider);
			if (!at) return "This server is not set up.";
			return testLocalModel({
				server: route.provider,
				login: at,
				modelId: route.modelId,
				...(deps.fetch ? { fetch: deps.fetch } : {}),
			});
		},
	};
}
