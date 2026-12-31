/**
 * Local chats (docs/local-execution.md): the model is reached from the
 * user's computer with the user's own login, so ytimesy stores which provider
 * and model, never a credential. The web app and server name such a choice
 * with a route id (`local/<provider>/<model>`, like `api/<connection>/<model>`)
 * and the turn row with a revision (`local:{"provider":…}`) and no
 * connection id; the desktop app turns that into its own connection
 * (`local:<provider>`) when it runs the turn.
 */
import { z } from "zod";
import { API_MODEL_LIST, OFFERED_API_MODELS } from "./api-model-list";
import { chatBranchCandidate } from "./chat-branch";
import type { ListedSpeed } from "./listed-model";
import {
	availableConnectionModels,
	MODEL_PROVIDERS,
	type ModelProvider,
	type PublicModelConnection,
} from "./model-connection";

export const LOCAL_PROVIDERS = [
	"anthropic",
	"openai",
	"google",
	"openrouter",
	"xai",
	"codex",
	"claude-code",
	// Models running on the person's own computer or network (local-model-server.ts).
	"ollama",
	"lm-studio",
	"local-server",
] as const;
export type LocalProvider = (typeof LOCAL_PROVIDERS)[number];

/**
 * Providers a computer reaches that are not a cloud connection kind of their
 * own: Grok with an xAI key is an OpenAI-compatible endpoint (as a cloud
 * "compatible" connection to api.x.ai is).
 */
const LOCAL_ONLY_PROVIDERS: Record<
	Exclude<LocalProvider, ModelProvider>,
	{ label: string; baseUrl: string; kind: ModelProvider; author: string }
> = {
	xai: {
		label: "xAI (Grok)",
		baseUrl: "https://api.x.ai/v1",
		kind: "compatible",
		author: "x-ai",
	},
	// The user's ChatGPT plan, signed in on this computer (device-codex.ts).
	codex: {
		label: "ChatGPT plan (Codex)",
		baseUrl: "https://chatgpt.com/backend-api",
		kind: "openai",
		author: "openai",
	},
	// The user's own `claude` CLI, signed in as they are (device-claude-code.ts).
	"claude-code": {
		label: "Claude Code",
		baseUrl: "https://api.anthropic.com/v1",
		kind: "anthropic",
		author: "anthropic",
	},
	// The address here only names the source: a turn uses the one the app holds.
	ollama: {
		label: "Ollama",
		baseUrl: "http://127.0.0.1:11434/v1",
		kind: "compatible",
		author: "ollama",
	},
	"lm-studio": {
		label: "LM Studio",
		baseUrl: "http://127.0.0.1:1234/v1",
		kind: "compatible",
		author: "lm-studio",
	},
	"local-server": {
		label: "Local server",
		baseUrl: "http://127.0.0.1/v1",
		kind: "compatible",
		author: "local-server",
	},
};

/**
 * Providers that are a CLI installed on this computer, run with its own
 * login: nothing is pasted or signed in to from ytimesy.
 */
export const LOCAL_CLI_PROVIDERS = [
	"claude-code",
] as const satisfies readonly LocalProvider[];
export function isLocalCliProvider(provider: LocalProvider) {
	return (LOCAL_CLI_PROVIDERS as readonly string[]).includes(provider);
}

/**
 * Providers signed in to on this computer (a plan's login, kept in its
 * keychain) rather than reached with a pasted API key.
 */
export const LOCAL_SIGN_IN_PROVIDERS = [
	"codex",
] as const satisfies readonly LocalProvider[];
export function isLocalSignInProvider(provider: LocalProvider) {
	return (LOCAL_SIGN_IN_PROVIDERS as readonly string[]).includes(provider);
}

/** A model of the user's own plan catalog (the ChatGPT plan), as the app lists it. */
export type LocalPlanModel = {
	readonly id: string;
	readonly label: string;
	/** The plan offers Fast mode on this model. */
	readonly fast?: boolean;
	/** Tokens a model on the person's own server is run with. */
	readonly contextWindow?: number;
};
const localOnly = (provider: LocalProvider) =>
	(
		LOCAL_ONLY_PROVIDERS as Record<string, (typeof LOCAL_ONLY_PROVIDERS)["xai"]>
	)[provider];

const localProvider = z.enum(LOCAL_PROVIDERS);
const REVISION_PREFIX = "local:";
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const UNSAFE_MODEL_ID = /[\s\u0000-\u001f\u007f"'`&|;<>^%!$(){}\\*?[\]#]/;
const ROUTE_PATTERN = /^local\/([a-z][a-z-]*)\/(.+)$/;

export function isLocalProvider(value: unknown): value is LocalProvider {
	return localProvider.safeParse(value).success;
}

export function localProviderLabel(provider: LocalProvider) {
	return (
		localOnly(provider)?.label ??
		MODEL_PROVIDERS[provider as ModelProvider].label
	);
}

/** The provider's own API, which the desktop calls directly. */
export function localProviderBaseUrl(provider: LocalProvider) {
	return (
		localOnly(provider)?.baseUrl ??
		(MODEL_PROVIDERS[provider as ModelProvider].baseUrl as string)
	);
}

export function localRouteId(provider: LocalProvider, modelId: string) {
	return `local/${provider}/${encodeURIComponent(modelId)}`;
}

/**
 * Whether a model id may reach a command line on the user's computer: no
 * whitespace, quotes or shell operators. Real model ids are letters, digits
 * and . _ - / : ~ @ +.
 */
export function isSafeLocalModelId(modelId: string) {
	return (
		modelId.length > 0 &&
		modelId.length <= 512 &&
		!UNSAFE_MODEL_ID.test(modelId)
	);
}

export function parseLocalRouteId(
	value: string,
): { provider: LocalProvider; modelId: string } | null {
	const match = ROUTE_PATTERN.exec(value);
	if (!match || !isLocalProvider(match[1])) return null;
	try {
		const modelId = decodeURIComponent(match[2] as string);
		// A model id reaches a command line on the user's computer (Claude Code
		// is started through cmd.exe on Windows): no whitespace, quotes or shell
		// operators. Real model ids are letters, digits and . _ - / : ~ @ +.
		return isSafeLocalModelId(modelId) ? { provider: match[1], modelId } : null;
	} catch {
		return null;
	}
}

export function localRevision(provider: LocalProvider) {
	return `${REVISION_PREFIX}${JSON.stringify({ provider })}`;
}

export function isLocalRevision(revision: string | null | undefined) {
	return typeof revision === "string" && revision.startsWith(REVISION_PREFIX);
}

export function parseLocalRevision(
	revision: string | null | undefined,
): { provider: LocalProvider } | null {
	if (!isLocalRevision(revision)) return null;
	try {
		const value = JSON.parse(
			(revision as string).slice(REVISION_PREFIX.length),
		);
		return isLocalProvider(value?.provider)
			? { provider: value.provider }
			: null;
	} catch {
		return null;
	}
}

/** The connection id the desktop runs a local turn under (never stored). */
export function localConnectionId(provider: LocalProvider) {
	return `local:${provider}`;
}

export function parseLocalConnectionId(value: string): LocalProvider | null {
	const provider = value.startsWith("local:") ? value.slice(6) : "";
	return isLocalProvider(provider) ? provider : null;
}

/**
 * The connection a local turn runs under on the desktop: the provider's own
 * API and the curated models ytimesy offers for it (the same list a cloud
 * connection of that provider offers), so the turn's model checks pass
 * exactly as they would in the cloud. It carries no credential: the desktop
 * supplies the user's key with the model access.
 */
export function localConnection(
	provider: LocalProvider,
	options: {
		readonly includeRetired?: boolean;
		/** A plan's own models (its account catalog), in place of the curated list. */
		readonly planModels?: readonly LocalPlanModel[];
	} = {},
): PublicModelConnection {
	const list = options.includeRetired ? API_MODEL_LIST : OFFERED_API_MODELS;
	if (options.planModels)
		return {
			id: localConnectionId(provider),
			provider: localOnly(provider)?.kind ?? (provider as ModelProvider),
			label: `${localProviderLabel(provider)} on this computer`,
			baseUrl: localProviderBaseUrl(provider),
			revision: localRevision(provider),
			models: options.planModels.map((model) => ({
				id: model.id,
				label: model.label,
				toolStreamingVerified: false,
				...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
			})),
		};
	return {
		id: localConnectionId(provider),
		provider: localOnly(provider)?.kind ?? (provider as ModelProvider),
		label: `${localProviderLabel(provider)} on this computer`,
		baseUrl: localProviderBaseUrl(provider),
		revision: localRevision(provider),
		models: list.flatMap((entry) => {
			const author = localOnly(provider)?.author ?? provider;
			const id =
				provider === "openrouter"
					? entry.openRouterId
					: entry.author === author
						? entry.directId
						: undefined;
			return id
				? [{ id, label: entry.label, toolStreamingVerified: false }]
				: [];
		}),
	};
}

/**
 * Which models a composer offers (docs/local-execution.md): a local chat
 * keeps to this computer's models, a cloud chat to the cloud's, and a new
 * chat may start either way. The server enforces the same rule.
 */
export function composerModelPlaces(input: {
	/** The desktop app is paired and has at least one provider key. */
	readonly localReady: boolean;
	/** The open chat's model (its last send), or null. */
	readonly listedModelId: string | null;
	readonly newChat: boolean;
	/** Where the chat runs, once read; it wins over the model (Move to cloud). */
	readonly chatPlace?: "cloud" | "device" | null;
	/** A Super agent: it never moves, so its kind alone decides the models. */
	readonly ySquared?: "computer" | "cloud" | null;
}) {
	if (input.ySquared === "computer")
		return { cloud: false, local: input.localReady, chatIsLocal: true };
	if (input.ySquared === "cloud")
		return { cloud: true, local: false, chatIsLocal: false };
	const chatIsLocal =
		!input.newChat &&
		(input.chatPlace
			? input.chatPlace === "device"
			: input.listedModelId !== null &&
				parseLocalRouteId(input.listedModelId) !== null);
	return {
		cloud: !chatIsLocal,
		local: input.localReady && (input.newChat || chatIsLocal),
		chatIsLocal,
	};
}

/**
 * Which Y² the composer is in: null for any other chat. The place read from
 * the server wins, else the stored model (a `local/` route is a computer's);
 * with neither it is the cloud Y².
 */
export function ySquaredComposerKind(input: {
	readonly ySquared: boolean;
	readonly listedModelId: string | null;
	readonly chatPlace?: "cloud" | "device" | null;
}): "computer" | "cloud" | null {
	if (!input.ySquared) return null;
	if (input.chatPlace)
		return input.chatPlace === "device" ? "computer" : "cloud";
	return input.listedModelId !== null &&
		parseLocalRouteId(input.listedModelId) !== null
		? "computer"
		: "cloud";
}

/**
 * Whether an open chat is a local one for the composer. The chat's own last
 * model says so; so does a local pick in a chat that already has messages,
 * which only a local chat's composer can hold. Without that last rule the
 * label reverted to the cloud default right after the first send, before the
 * chat's model or place had been read back.
 */
export function composerChatRanLocally(input: {
	readonly listedModelId: string | null;
	readonly selectedModelId: string;
	readonly newChat: boolean;
}) {
	return (
		(input.listedModelId !== null &&
			parseLocalRouteId(input.listedModelId) !== null) ||
		(!input.newChat && parseLocalRouteId(input.selectedModelId) !== null)
	);
}

/**
 * Why a send on a local model is refused, or null. A local model only runs
 * on a chat that is on a computer (or a new chat naming its place); a chat
 * moved to the cloud needs a cloud model.
 */
export function localModelSendRefusal(input: {
	readonly place: "cloud" | "device" | null;
	readonly namesPlace: boolean;
}) {
	if (input.place === "device" || input.namesPlace) return null;
	return "This chat runs in the cloud. Choose a cloud model, or start a new chat on your computer.";
}

/**
 * The composer's model once a local chat moved to the cloud: the chat's last
 * cloud model when it is still listed, else the preferred one. "" when no
 * cloud model is connected (the composer then asks to choose one); a local
 * model is never kept.
 */
export function modelAfterMoveToCloud<Model extends { readonly id: string }>(
	cloudModels: readonly Model[],
	lastCloudModelId: string | undefined,
	preferred: (models: readonly Model[]) => string,
) {
	const cloud = cloudModels.filter((model) => !parseLocalRouteId(model.id));
	if (cloud.length === 0) return "";
	if (lastCloudModelId && cloud.some((model) => model.id === lastCloudModelId))
		return lastCloudModelId;
	return preferred(cloud);
}

/** What the composer's picker lists for one provider on this computer. */
export type LocalModelOption = Omit<
	ReturnType<typeof availableConnectionModels>[number],
	"id" | "speeds"
> & {
	/** Faster speeds the plan offers on this model (Fast on the ChatGPT plan). */
	readonly speeds?: readonly ListedSpeed[];
	/** `local/<provider>/<model>`: what the send carries. */
	readonly id: string;
	readonly provider: LocalProvider;
};

/** The picker's models for the providers the user has a login for on this computer. */
export function localModelOptions(
	providers: readonly LocalProvider[],
	/** The ChatGPT plan's models, as this computer's app last read them. */
	planModels: Partial<Record<LocalProvider, readonly LocalPlanModel[]>> = {},
): LocalModelOption[] {
	return providers.flatMap((provider) =>
		availableConnectionModels(
			[
				localConnection(provider, {
					...(planModels[provider] ? { planModels: planModels[provider] } : {}),
				}),
			],
			[],
		).map((route) => {
			const modelId = decodeURIComponent(
				route.id.slice(`api/${localConnectionId(provider)}/`.length),
			);
			// "Claude Opus 5.5", not "... · Your Claude Code login": the
			// picker's heading and the chat's strip already say where it runs.
			const fast =
				planModels[provider]?.find((model) => model.id === modelId)?.fast ===
				true;
			return {
				...route,
				...(fast ? { speeds: [{ id: "fast" as const }] } : {}),
				id: localRouteId(provider, modelId),
				provider,
				label: route.label.split(" · ")[0] ?? route.label,
			};
		}),
	);
}

/**
 * A local chat's branch: made in its worktree on the computer, pushed there
 * by "Move to cloud", then the branch the cloud chat continues on.
 */
export function localChatBranch(sessionId: string) {
	return chatBranchCandidate(sessionId);
}
