import { gzipSync } from "node:zlib";
import type { ModelMessage } from "ai";
import { ApiTurnCancelled } from "#/domain/api-turn-failure";
import type { WakeInput } from "#/domain/chat-wake";
import type { McpCallResult } from "#/domain/claude-code-mcp";
import {
	DEVICE_HUB_KEY_PATH,
	DEVICE_INBOX_ACK_PATH,
	DEVICE_INBOX_PATH,
} from "#/domain/device-hub-protocol";
import { LatestCoalescer } from "#/domain/latest-coalescer";
import type { DeviceCapabilities } from "#/domain/local-capabilities";
import type { TurnFailoverColumn } from "#/domain/model-failover";
import type { SessionItem } from "#/domain/session-item";
import {
	TURN_BOX_GRANT_REFRESH_MS,
	TURN_BOX_GRANT_TTL_MS,
} from "#/domain/turn-box-grant";
import {
	type BoxPortArgs,
	type BoxPortOp,
	claimResponse,
	type DeviceMoveAnswer,
	type DeviceMoveRequest,
	type DeviceStartRefusal,
	type DeviceStartRequest,
	edgeSocketMessage,
	historyResponse,
	portResponse,
	registerResponse,
	renewResponse,
	TURN_BOX_GZIP_ABOVE_BYTES,
	TURN_BOX_PATHS,
	TURN_BOX_PROGRESS_EVERY_MS,
	type TurnBoxEdgeSocketMessage,
	TurnBoxPortForbidden,
	type TurnBoxTurnIdentity,
	turnIdentity,
} from "#/domain/turn-box-protocol";
import {
	SUBSCRIPTION_ERROR_HEADER,
	subscriptionErrorOf,
} from "#/domain/turn-box-subscription";
import {
	isTunnelFrameText,
	isTunnelTurnPath,
	TURN_BOX_TUNNEL_LINK_PATHS,
	TURN_BOX_TUNNEL_MAX_BODY_CHARS,
} from "#/domain/turn-box-tunnel";
import { turnUsageFact } from "#/domain/usage-report";
import type { LocalNextSuggestion } from "../../domain/next-suggestion";
import type { InboxRow } from "../edge/device-hub/device-hub-routes";
import type { PeerSendAnswer } from "../services/thread-peer-paid";
import { LOCAL_HELPER_OPS, NOT_HELPER_OP } from "./local-helpers";
import type { LocalOwnModel } from "./local-own-model";
import type { SpentPlan } from "./local-plan-switch";
import type { QueuedSendsLink } from "./local-queue";
import { EdgeEndpoints } from "./turn-box-endpoints";
import { TunnelClient, TunnelClosed } from "./turn-box-tunnel-client";
import { TurnPortFailed, TurnPortUnavailable } from "./turn-ports";

/** The app's helper store, as a session's port overlay (local-helpers.ts, `portsFor`). */
export type LocalHelperOverlay = (
	op: string,
	args: unknown,
	next: () => Promise<unknown>,
) => Promise<unknown>;

/** A relayed Claude Code MCP call as the edge pushes it. */
export type ClaudeRelayFrame = Extract<
	TurnBoxEdgeSocketMessage,
	{ t: "claude-call" }
>;

/**
 * A turn runner box's client of the edge's thin-client API
 * (docs/turn-runner-boxes.md). It holds only the edge's URL and the box's
 * identity token (turn-box-grant.ts); everything else comes from the edge
 * per turn as a grant. Its methods have the shapes of the api-turns.ts
 * writers the model loop calls (`adapters()`), so the loop needs no database
 * URL, provider key, vault key or workspace credential of its own.
 * Plain fetch and an optional socket: no OS-specific code.
 */
export class TurnBoxLeaseLost extends Error {
	constructor() {
		super("API turn lease was lost.");
		this.name = "TurnBoxLeaseLost";
	}
}

/**
 * A `fetch` for the model SDK that sends every request with the turn's
 * CURRENT grant (renewals replace it, so the key cannot be fixed when the SDK
 * is built) and refuses any URL outside the edge's model proxy, so a grant
 * can never be sent to another host. Authentication slots of all three
 * providers (authorization, x-api-key, x-goog-api-key) carry the grant.
 */
export function grantRotatingFetch(options: {
	/** The turn's current grant, read per request. */
	readonly grant: () => string;
	/** The proxy's base URL (`<edge>/box/v1/model`). */
	readonly baseUrl: string;
	readonly fetch?: typeof fetch;
}): typeof fetch {
	const base = new URL(options.baseUrl);
	const prefix = `${base.pathname.replace(/\/+$/, "")}/`;
	return ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(
			typeof input === "string" || input instanceof URL ? input : input.url,
		);
		if (url.origin !== base.origin || !url.pathname.startsWith(prefix))
			throw new Error("A turn box only sends model requests to its edge.");
		const headers = new Headers(
			init?.headers ?? (input instanceof Request ? input.headers : undefined),
		);
		const grant = options.grant();
		headers.set("authorization", `Bearer ${grant}`);
		headers.set("x-api-key", grant);
		headers.set("x-goog-api-key", grant);
		// Redirects would carry the grant elsewhere: "manual" never follows one (a 3xx arrives as a non-ok response the SDK rejects); "error" is not supported on Workers.
		return (options.fetch ?? fetch)(input, {
			...init,
			headers,
			redirect: "manual",
		});
	}) as typeof fetch;
}

/**
 * A subscription route the edge could not serve answers with a typed code
 * (turn-box-subscription.ts); this throws the same error the Durable Object's
 * own transport would, so the turn's failure wording and failover reason do
 * not depend on where it ran. Any other response passes through unread.
 */
export function subscriptionErrorFetch(request: typeof fetch): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const response = await request(input, init);
		const code = response.headers.get(SUBSCRIPTION_ERROR_HEADER);
		if (!code) return response;
		const body = await response.json().catch(() => null);
		const error = subscriptionErrorOf(code, body);
		if (error) throw error;
		return new Response(JSON.stringify(body), {
			status: response.status,
			headers: response.headers,
		});
	}) as typeof fetch;
}

export type BoxSocket = {
	send(data: string): void;
	close(): void;
	onMessage(handler: (data: string) => void): void;
	onClose(handler: () => void): void;
};
export type BoxSocketFactory = (
	url: string,
	grant: string,
	signal?: AbortSignal,
) => Promise<BoxSocket>;

export const TURN_BOX_SOCKET_OPEN_TIMEOUT_MS = 5_000;

/**
 * Opens one socket with its own time limit: null when it did not open in time
 * or at all (a socket that opens after the limit is closed).
 */
async function openBoxSocketWithin(
	factory: BoxSocketFactory,
	url: string,
	grant: string,
	timeoutMs: number,
): Promise<BoxSocket | null> {
	const abort = new AbortController();
	let timedOut = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const opening = factory(url, grant, abort.signal).then(
		(socket) => {
			if (timedOut) {
				socket.close();
				return null;
			}
			return socket;
		},
		() => null,
	);
	try {
		return await Promise.race([
			opening,
			new Promise<null>((resolve) => {
				timer = setTimeout(() => {
					timedOut = true;
					resolve(null);
					abort.abort();
				}, timeoutMs);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/** The runtime's WebSocket (Node 22+, Bun, Deno), with the grant as the bearer. Not run against a real edge yet. */
export const runtimeBoxSocket: BoxSocketFactory = (url, grant, signal) =>
	new Promise((resolve, reject) => {
		const socket = new (
			WebSocket as unknown as new (
				url: string,
				options: unknown,
			) => WebSocket
		)(url.replace(/^http/, "ws"), {
			headers: { authorization: `Bearer ${grant}` },
		});
		const abort = () => {
			try {
				socket.close();
			} catch {}
			reject(new Error("socket opening aborted"));
		};
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });
		const messages: ((data: string) => void)[] = [];
		const closes: (() => void)[] = [];
		socket.addEventListener("open", () => {
			signal?.removeEventListener("abort", abort);
			resolve({
				send: (data) => socket.send(data),
				close: () => socket.close(),
				onMessage: (handler) => messages.push(handler),
				onClose: (handler) => closes.push(handler),
			});
		});
		socket.addEventListener("message", (event) => {
			if (typeof event.data === "string")
				for (const handler of messages) handler(event.data);
		});
		socket.addEventListener("close", () => {
			signal?.removeEventListener("abort", abort);
			reject(new Error("socket closed before opening"));
			for (const handler of closes) handler();
		});
		socket.addEventListener("error", () => {
			signal?.removeEventListener("abort", abort);
			reject(new Error("socket failed"));
		});
	});

/** A call cut by a closing socket that is safe to repeat waits this long for the socket to reopen (then goes over HTTP). */
const TUNNEL_REOPEN_WAIT_MS = 3_000;

/**
 * Port ops that may be sent again after the socket dropped under them: reads,
 * and `claude` (the runner's commands and the Claude session record: a Claude
 * step is built to be run again after a box restart, so a command sent twice
 * is no worse than the step retrying it).
 */
const REPEATABLE_PORT_OPS: ReadonlySet<string> = new Set([
	"sessionMetadata",
	"sessionAncestors",
	"importedSessions",
	"projectYMode",
	"modelConnection",
	"codexAuth",
	"lifecycleContinuations",
	"projectSecretNames",
	"peerInboxRead",
	"canvasRevision",
	"mcpListing",
	"pluginSkillIndex",
	"isDevEvalUser",
	"harnessVariant",
	"replyRenderers",
	"claude",
]);

/**
 * Whether a call may be sent a second time after the socket dropped under it:
 * history, renew, cancel-check and a checkpoint (the same items, the same
 * lease-checked write) and the read-only port ops. Model calls, finalize and
 * every other port op are not repeated.
 */
function repeatable(pathname: string, body: unknown) {
	if (
		pathname === TURN_BOX_PATHS.history ||
		pathname === TURN_BOX_PATHS.renew ||
		pathname === TURN_BOX_PATHS.cancel ||
		pathname === TURN_BOX_PATHS.checkpoint ||
		pathname === TURN_BOX_PATHS.progress
	)
		return true;
	if (pathname !== TURN_BOX_PATHS.port || typeof body !== "string")
		return false;
	try {
		const op = (JSON.parse(body) as { op?: unknown }).op;
		return typeof op === "string" && REPEATABLE_PORT_OPS.has(op);
	} catch {
		return false;
	}
}

/** One lease-renewal request waits this long; two attempts stay well inside the 45 s lease. */
export const TURN_BOX_RENEW_ATTEMPT_TIMEOUT_MS = 8_000;

/** What a turn on this computer shows its own window before the server has it (local-progress.ts). */
export type LocalProgressEvent = {
	readonly sessionId: string;
	readonly turnId: string;
	readonly items: readonly SessionItem[];
	/** Set on the turn's last write. */
	readonly settled?: "completed" | "failed" | "cancelled";
	/** Sent after it, with no items: the settled turn's next message suggestion. */
	readonly suggestion?: LocalNextSuggestion;
	/**
	 * A send the window started on this computer that the server then refused
	 * (or never answered): the turn was cancelled and its copy removed; the
	 * page shows `message` (local-send.ts).
	 */
	readonly refused?: { readonly code: string; readonly message: string };
};
/** At most one local event per this many ms (the newest items; the first at once). */
const LOCAL_PROGRESS_EVERY_MS = 60;

type ClientOptions = {
	/**
	 * A computer's own turn also hands its items to this window as they are
	 * made, ahead of the round trip through the server. Never sent anywhere
	 * but the app's own window (desktop host).
	 */
	readonly onLocalProgress?: (event: LocalProgressEvent) => void;
	/** The edge Worker's public origin, e.g. https://ytimesy.example (always the last address tried). */
	readonly edgeUrl: string;
	/**
	 * Origin addresses to try before `edgeUrl` (the private IP of the Node
	 * origin first), in order. The edge hands out the current list at every
	 * register (`origins`), which replaces this one; an empty answer returns
	 * the box to the Worker alone. Each call and each socket fails over to the
	 * next address with a growing backoff (turn-box-endpoints.ts).
	 */
	readonly originUrls?: readonly string[];
	/** Shared by the client and the turns it claims (built from the two above when absent). */
	readonly endpoints?: EdgeEndpoints;
	/** The box's identity token (`ytbi1...`): its only credential. */
	readonly identity: string;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly randomNonce?: () => string;
	readonly socket?: BoxSocketFactory;
	/** Renew the lease over the open socket (it ends in the edge Worker). On unless `false`; off: HTTP. */
	readonly renewOverSocket?: boolean;
	/**
	 * Keep the box's own socket (`TURN_BOX_PATHS.link`) open and send register
	 * and claim over it: one upgrade request instead of one request per claim
	 * wait and per heartbeat. Off: both are HTTP requests.
	 */
	readonly link?: boolean;
};

/** After a failed or dropped box socket, the next attempt waits this long (register and claim use HTTP meanwhile). */
const LINK_RETRY_MS = 15_000;
/** A claim is held for at most 25 s: without an answer by now, the socket's other end is gone. */
const CLAIM_TIMEOUT_MS = 40_000;

function nonce() {
	return Array.from(crypto.getRandomValues(new Uint8Array(8)), (value) =>
		value.toString(16).padStart(2, "0"),
	).join("");
}

export class TurnBoxIdentityRejected extends Error {
	constructor() {
		super(
			"Edge rejected the runner identity (HTTP 401); check expiry and signing key.",
		);
	}
}

export class TurnBoxEdgeClient {
	private identity: string;

	/** The program version the edge says is published (from the last registration). */
	latestVersion: string | null = null;

	/** The edge's answer to "may this box restart on the published program now"; null when it did not say. */
	restartApproved: boolean | null = null;

	/** The addresses this box may use, shared with every turn it claims. */
	readonly endpoints: EdgeEndpoints;
	private readonly options: ClientOptions & {
		readonly endpoints: EdgeEndpoints;
	};

	constructor(options: ClientOptions) {
		this.identity = options.identity;
		this.endpoints =
			options.endpoints ??
			new EdgeEndpoints(options.originUrls ?? [], options.edgeUrl);
		this.options = { ...options, endpoints: this.endpoints };
		this.claimEndpoints = new EdgeEndpoints([], options.edgeUrl);
	}

	/** Where claims go when the edge names an address of their own (`claimOrigins`). */
	private readonly claimEndpoints: EdgeEndpoints;
	private get claimsApart() {
		return this.claimEndpoints.list().length > 1;
	}
	private get linkEndpoints() {
		return this.claimsApart ? this.claimEndpoints : this.endpoints;
	}
	private claimsOnLink = 0;

	/** Leaves the socket for the preferred address; only between claims, as a claim cut short can lose its turn. */
	private moveLink() {
		if (!this.link || this.claimsOnLink > 0) return;
		if (this.linkBase === this.linkEndpoints.preferred()) return;
		const socket = this.linkSocket;
		this.link.closed();
		this.link = null;
		this.linkSocket = null;
		this.linkBase = null;
		this.linkRetryAt = 0;
		socket?.close();
	}

	/** The base URL the box's own socket is open on. */
	private linkBase: string | null = null;
	private linkSocket: BoxSocket | null = null;

	private link: TunnelClient | null = null;
	private linkOpening: Promise<void> | null = null;
	private linkRetryAt = 0;

	/** Opens the box's own socket unless it is open, opening, or recently failed; never throws. */
	private connectLink(): Promise<void> {
		if (!this.options.link || this.link) return Promise.resolve();
		if (this.linkOpening) return this.linkOpening;
		if (performance.now() < this.linkRetryAt) return Promise.resolve();
		const factory = this.options.socket ?? runtimeBoxSocket;
		this.linkOpening = (async () => {
			const endpoints = this.linkEndpoints;
			for (const base of endpoints.candidates()) {
				const socket = await openBoxSocketWithin(
					factory,
					new URL(TURN_BOX_PATHS.link, base).href,
					this.identity,
					TURN_BOX_SOCKET_OPEN_TIMEOUT_MS,
				);
				if (!socket) {
					endpoints.failed(base);
					continue;
				}
				// An address for claims has proved itself once a claim is answered.
				if (endpoints === this.endpoints) endpoints.succeeded(base);
				const tunnel = new TunnelClient((text) => socket.send(text));
				socket.onMessage((data) => {
					if (isTunnelFrameText(data)) tunnel.handle(data);
				});
				socket.onClose(() => {
					tunnel.closed();
					if (this.link === tunnel) {
						this.link = null;
						this.linkSocket = null;
						this.linkBase = null;
						this.linkRetryAt = performance.now() + 2_000;
					}
				});
				this.link = tunnel;
				this.linkSocket = socket;
				this.linkBase = base;
				return;
			}
			this.linkRetryAt = performance.now() + LINK_RETRY_MS;
		})()
			.catch(() => {
				this.linkRetryAt = performance.now() + LINK_RETRY_MS;
			})
			.finally(() => {
				this.linkOpening = null;
			});
		return this.linkOpening;
	}

	private async call(path: string, token: string, body: unknown, headers = {}) {
		const href = new URL(path, this.endpoints.preferred()).href;
		const init: RequestInit = {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				...headers,
			},
			body: JSON.stringify(body),
		};
		const claiming = path === TURN_BOX_PATHS.claim;
		if (
			TURN_BOX_TUNNEL_LINK_PATHS.has(path) &&
			(claiming || !this.claimsApart)
		) {
			if (claiming) this.moveLink();
			await this.connectLink();
			if (this.link?.canCarry(init)) {
				const base = this.linkBase;
				const apart = claiming && this.claimsApart && base;
				if (claiming) this.claimsOnLink++;
				try {
					const response = await this.link.fetch(
						href,
						claiming
							? { ...init, signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS) }
							: init,
					);
					if (apart) {
						if (response.ok) this.claimEndpoints.succeeded(apart);
						else this.claimEndpoints.failed(apart);
					}
					return response;
				} catch (error) {
					if (apart) this.claimEndpoints.failed(apart);
					// A claim cut mid-call is never sent again (it may have taken a
					// turn); a heartbeat is harmless to repeat over HTTP.
					if (!(error instanceof TunnelClosed) || claiming) throw error;
				} finally {
					if (claiming) this.claimsOnLink--;
				}
			}
		}
		return this.endpoints.wrap(this.options.fetch ?? fetch)(href, init);
	}

	/** Heartbeat of the box itself (capacity for routing); false once the box is revoked. */
	async register(input: {
		capacity: number;
		running: number;
		version?: string;
	}) {
		const presented = this.identity;
		const response = await this.call(TURN_BOX_PATHS.register, presented, {
			...input,
			refreshIdentity: true,
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			if (response.status === 403) return false;
			if (response.status === 401) throw new TurnBoxIdentityRejected();
			throw new Error("Box registration failed.");
		}
		const body: unknown = await response.json().catch(() => null);
		const result = registerResponse.safeParse(body);
		if (!result.success) throw new Error("Invalid box registration response.");
		// A delayed response cannot overwrite a replacement we already adopted.
		if (result.data.identity && this.identity === presented)
			this.identity = result.data.identity;
		if (result.data.latestVersion)
			this.latestVersion = result.data.latestVersion;
		this.restartApproved = result.data.restartApproved ?? null;
		// The edge's current origin addresses (absent: this box's own list stays).
		// The box's own socket follows at its next claim (moveLink).
		if (result.data.origins) this.endpoints.adopt(result.data.origins);
		if (result.data.claimOrigins)
			this.claimEndpoints.adopt(result.data.claimOrigins);
		return true;
	}

	/** Claims one queued turn; null when there is none. */
	async claim(
		perUserLimit?: number,
		waitMs?: number,
	): Promise<TurnBoxTurnSession | null> {
		const response = await this.call(
			TURN_BOX_PATHS.claim,
			this.identity,
			{
				...(perUserLimit ? { perUserLimit } : {}),
				...(waitMs ? { waitMs } : {}),
			},
			{
				"x-ytimesy-nonce": (this.options.randomNonce ?? nonce)(),
				"x-ytimesy-ts": String((this.options.now ?? Date.now)()),
			},
		);
		if (response.status === 204) return null;
		if (!response.ok)
			throw new Error(`Turn claim failed (${response.status}).`);
		const claimed = claimResponse.parse(await response.json());
		return new TurnBoxTurnSession(this.options, claimed.turn, claimed.grant);
	}
}

/**
 * A user's own computer as a client of the edge (docs/local-execution.md):
 * like a box, but it presents its device identity and claims only its
 * user's turns queued for it. The claimed turn's session is a box session:
 * every endpoint after the claim is the same.
 */
export class DeviceEdgeClient {
	/** The edge's address, shared with every turn this computer claims (its session needs one). */
	private readonly endpoints: EdgeEndpoints;

	constructor(private readonly options: ClientOptions) {
		this.endpoints =
			options.endpoints ??
			new EdgeEndpoints(options.originUrls ?? [], options.edgeUrl);
	}

	private call(path: string, body: unknown, headers = {}) {
		return (this.options.fetch ?? fetch)(
			new URL(path, this.options.edgeUrl).href,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${this.options.identity}`,
					"content-type": "application/json",
					...headers,
				},
				body: JSON.stringify(body),
			},
		);
	}

	/** The app's heartbeat (shown as online); false once the device is revoked or not enabled. */
	/** The person's "Ask before using a paid key", as last answered; undefined: not known. */
	askBeforePaid: boolean | undefined;
	/** The person's "Switch automatically during outages", answered along with it. */
	switchesModels: boolean | undefined;

	async register(input: {
		running: number;
		name?: string;
		platform?: string;
		version?: string;
		/** What this computer offers (providers, plan models, folders): no secrets. */
		capabilities?: DeviceCapabilities;
		/** The sealing public key (base64url) the transit queue seals to. */
		publicKey?: string;
		/** Asks for the person's setting about paid keys along with it. */
		readPaidSetting?: true;
	}) {
		const response = await this.call(TURN_BOX_PATHS.deviceRegister, input);
		if (input.readPaidSetting) {
			const answer = (await response.json().catch(() => null)) as {
				askBeforePaid?: unknown;
				switchesModels?: unknown;
			} | null;
			this.switchesModels =
				response.ok && typeof answer?.switchesModels === "boolean"
					? answer.switchesModels
					: undefined;
			this.askBeforePaid =
				response.ok && typeof answer?.askBeforePaid === "boolean"
					? answer.askBeforePaid
					: undefined;
		} else await response.body?.cancel().catch(() => undefined);
		if (response.status === 403 || response.status === 401) return false;
		if (!response.ok)
			throw new Error(`Device registration failed (${response.status}).`);
		return true;
	}

	/**
	 * The edge's public key, for checking a live read's envelope. Fetched over
	 * the edge's own TLS with the device identity; the caller pins it for the
	 * life of the process.
	 */
	async edgeKey(): Promise<string | null> {
		const response = await (this.options.fetch ?? fetch)(
			new URL(DEVICE_HUB_KEY_PATH, this.options.edgeUrl).href,
			{
				headers: { authorization: `Bearer ${this.options.identity}` },
			},
		);
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			return null;
		}
		const body = (await response.json().catch(() => null)) as {
			publicKey?: unknown;
		} | null;
		return typeof body?.publicKey === "string" ? body.publicKey : null;
	}

	/** Sealed messages waiting for this computer (the transit queue). */
	async inbox(): Promise<InboxRow[]> {
		const response = await this.call(DEVICE_INBOX_PATH, {});
		if (response.status === 401 || response.status === 403) {
			await response.body?.cancel().catch(() => undefined);
			throw new DeviceNotAuthorized(response.status);
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new Error(`Inbox read failed (${response.status}).`);
		}
		const body = (await response.json()) as { messages?: InboxRow[] };
		return body.messages ?? [];
	}

	/** Tells the server these messages are stored here: it deletes them. */
	async ackInbox(ids: string[]): Promise<void> {
		if (ids.length === 0) return;
		const response = await this.call(DEVICE_INBOX_ACK_PATH, { ids });
		await response.body?.cancel().catch(() => undefined);
		if (!response.ok) throw new Error(`Inbox ack failed (${response.status}).`);
	}

	/**
	 * A computer's own send (local-first phase 2): registers the send the app
	 * already started, with the turn id it chose. Throws on a transport failure
	 * (the caller retries: the turn id makes a repeat harmless) and
	 * DeviceNotAuthorized when the identity is refused.
	 */
	async startSend(
		request: DeviceStartRequest,
		signal?: AbortSignal,
	): Promise<DeviceStartAnswer> {
		const response = await this.call(TURN_BOX_PATHS.deviceStart, request, {});
		void signal;
		if (response.status === 401 || response.status === 403) {
			await response.body?.cancel().catch(() => undefined);
			throw new DeviceNotAuthorized(response.status);
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new Error(`Device send registration failed (${response.status}).`);
		}
		const body = (await response.json()) as
			| { ok: false; code: DeviceStartRefusal; message: string }
			| {
					ok: true;
					grant: string;
					turn: unknown;
					messageCount?: number;
					contentHome?: string;
			  };
		if (!body.ok) return body;
		return {
			ok: true,
			grant: body.grant,
			turn: turnIdentity.parse(body.turn),
			messageCount: Number(body.messageCount ?? 0),
			...(body.contentHome === "device"
				? { contentHome: "device" as const }
				: {}),
		};
	}

	/**
	 * One step of moving a local-only chat (docs/design/local-only-chats.md,
	 * 4.6), answered to this computer's identity. Throws on a transport failure
	 * and DeviceNotAuthorized when the identity is refused; a refused step is an
	 * answer (`ok: false`), not a throw.
	 */
	async move(request: DeviceMoveRequest): Promise<DeviceMoveAnswer> {
		const response = await this.call(TURN_BOX_PATHS.deviceMove, request, {});
		if (response.status === 401 || response.status === 403) {
			await response.body?.cancel().catch(() => undefined);
			throw new DeviceNotAuthorized(response.status);
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new Error(`The move step failed (${response.status}).`);
		}
		return (await response.json()) as DeviceMoveAnswer;
	}

	/**
	 * The session of a turn the computer started ahead of the server's answer:
	 * whole identity (it chose the id and the lease), no grant yet. Server calls
	 * wait for `grantArrived`.
	 */
	startedSession(turn: TurnBoxTurnIdentity): TurnBoxTurnSession {
		const session = new TurnBoxTurnSession(
			{ ...this.options, endpoints: this.endpoints },
			turn,
			"",
		);
		session.awaitGrant();
		return session;
	}

	/** Claims the oldest turn queued for this device; null when there is none. */
	async claim(): Promise<TurnBoxTurnSession | null> {
		const response = await this.call(
			TURN_BOX_PATHS.deviceClaim,
			{},
			{
				"x-ytimesy-nonce": (this.options.randomNonce ?? nonce)(),
				"x-ytimesy-ts": String((this.options.now ?? Date.now)()),
			},
		);
		if (response.status === 204) return null;
		if (response.status === 401 || response.status === 403)
			throw new DeviceNotAuthorized(response.status);
		if (!response.ok)
			throw new Error(`Device turn claim failed (${response.status}).`);
		const claimed = claimResponse.parse(await response.json());
		return new TurnBoxTurnSession(
			{ ...this.options, endpoints: this.endpoints },
			claimed.turn,
			claimed.grant,
		);
	}
}

/** What the port cache keeps for an op the edge does not serve (so a repeat does not ask again). */
const PORT_UNAVAILABLE = Symbol("port-unavailable");

/** Port writes whose answer the turn ignores: a started-ahead turn sends them after its grant. */
const PORT_WRITES_DEFERRED: ReadonlySet<BoxPortOp> = new Set<BoxPortOp>([
	"savePreparedCheckoutDirectory",
]);

/** What a computer's own send registration answers (the edge's `deviceStart`). */
export type DeviceStartAnswer =
	| {
			readonly ok: true;
			readonly grant: string;
			readonly turn: TurnBoxTurnIdentity;
			/** The saved model messages the server holds for the turn: compared with the computer's own. */
			readonly messageCount: number;
			/** `device`: the server stores no content for this chat (local-first phase 3). */
			readonly contentHome?: "device";
	  }
	| {
			readonly ok: false;
			readonly code: DeviceStartRefusal;
			readonly message: string;
	  };

/** The device's identity was refused (revoked, expired, or local chats are off for the user). */
export class DeviceNotAuthorized extends Error {
	constructor(readonly status: number) {
		super(
			status === 403
				? "This computer was removed from your account, or local chats are off. Turn on Run chats here to connect it again."
				: "This computer's connection expired. Turn on Run chats here to connect it again.",
		);
		this.name = "DeviceNotAuthorized";
	}
}

/**
 * A local-only turn (docs/design/local-only-chats.md, section 4.2) asked for
 * the server. It never should: the turn's whole state is on the computer. The
 * error names the call so a path that still reaches for the server is found
 * by a test, not by a user.
 */
export class StandaloneServerCall extends Error {
	constructor(readonly call: string) {
		super(`A local-only turn must not reach the server (${call}).`);
		this.name = "StandaloneServerCall";
	}
}

/** The computer's own answers to the ports a box asks its edge (a local-only turn's: nothing leaves). */
export type StandalonePorts = (
	op: BoxPortOp,
	args: unknown,
) => Promise<unknown>;

/** The version of a history the computer built itself (seedHistory). */
export const SEEDED_HISTORY_VERSION = "local-start";

export class TurnBoxTurnSession {
	/**
	 * A turn that runs on the computer alone (local-only chats): same surface as
	 * a claimed turn's session, no registration, grant, lease, socket,
	 * checkpoint, finalize or history call to the server. The history is the
	 * seed and each checkpoint, held here (the app's store keeps the durable
	 * copy: LocalTurnSession). The ports the turn reads are answered by `ports`.
	 * Stop is the computer's own (`cancelNow`).
	 */
	static standalone(
		turn: TurnBoxTurnIdentity,
		input: {
			readonly ports: StandalonePorts;
			/** The ports can make the move to the cloud (a step to the server for it exists). */
			readonly canMoveToCloud?: boolean;
			readonly onLocalProgress?: (event: LocalProgressEvent) => void;
			readonly now?: () => number;
		},
	) {
		const origin = "http://standalone.invalid";
		const refuse = (async (target: RequestInfo | URL) => {
			throw new StandaloneServerCall(
				new URL(String(target instanceof Request ? target.url : target))
					.pathname,
			);
		}) as typeof fetch;
		const session = new TurnBoxTurnSession(
			{
				edgeUrl: origin,
				identity: "standalone",
				endpoints: new EdgeEndpoints([], origin),
				fetch: refuse,
				...(input.onLocalProgress
					? { onLocalProgress: input.onLocalProgress }
					: {}),
				...(input.now ? { now: input.now } : {}),
			},
			turn,
			"standalone",
		);
		session.standalonePorts = input.ports;
		session.moveToCloudPossible = input.canMoveToCloud === true;
		session.granted = true;
		session.contentFree = true;
		return session;
	}

	/** Set for a local-only turn (see `standalone`): every server call is replaced by the computer's own. */
	private standalonePorts: StandalonePorts | null = null;

	/** Whether this turn runs on the computer alone (no server session exists for it). */
	get isStandalone() {
		return this.standalonePorts !== null;
	}

	/** Set for a local-only turn whose move to the cloud has a server step (see `standalone`). */
	private moveToCloudPossible = false;

	/** A local-only turn that can move its chat to the cloud: the move creates the cloud chat. */
	get canMoveToCloud() {
		return this.standalonePorts !== null && this.moveToCloudPossible;
	}

	private grantToken: string;
	/** When this box got its current grant (a claim's, or a renewal's replacement). */
	private grantIssuedAt: number;
	/** Set when the edge committed changes it must still push at finalize. */
	publishAfterFinalize = false;
	/** A helper's report, sent with finalize (a computer's turn). */
	reportAtFinalize:
		| { summary: string; eventType: "completed" | "failed" }
		| undefined = undefined;
	/** Set in place of a report: a helper here whose turn ended waits to be woken (helper-wait.ts). */
	waitingFor: string | undefined = undefined;
	/** Why the turn failed, sent with finalize: the edge records it. */
	failureAtFinalize: string | undefined = undefined;
	/** When the edge last confirmed the lease (a renewal, or a checkpoint's piggybacked one). */
	private renewedAt = Number.NEGATIVE_INFINITY;
	/** The state this box last checkpointed: the turn's own history, kept so a step boundary needs no read. */
	private saved: { messages: ModelMessage[]; items: SessionItem[] } | null =
		null;
	private socket: BoxSocket | null = null;
	/** The socket's tunnel (turn-box-tunnel.ts): the turn's HTTP calls as frames. Null while no socket is open. */
	private tunnel: TunnelClient | null = null;
	private socketWaiters: (() => void)[] = [];
	private seq = 0;
	private cancelled = false;
	private lost = false;
	private waiting = new Map<number, (ok: boolean, sent?: boolean) => void>();
	private historyCache: {
		version: string;
		messages: ModelMessage[];
		items: SessionItem[];
	} | null = null;
	/**
	 * The id of the turn's first item (what the edge's history named): every
	 * write sends the turn's own items from it and never the chat's earlier
	 * ones (turn-box-protocol.ts). Unknown before the first history.
	 */
	private itemsFromId: string | null = null;
	/** How many saved messages precede the ones this box holds (a Claude Code turn is sent only the last). */
	private messagesOffset = 0;
	private readonly progressSender: LatestCoalescer<readonly SessionItem[]>;
	private readonly localSender: LatestCoalescer<readonly SessionItem[]> | null;
	/** Called once when Stop reaches the box (socket push, or a heartbeat/write refusal). */
	onCancel?: () => void;
	/** A Claude Code turn's relayed MCP calls (claude-relay.ts): who runs them. */
	private claudeHandler:
		| ((call: ClaudeRelayFrame) => Promise<McpCallResult>)
		| null = null;
	/** Each relayed call taken: its answer once it has one (sent again if asked again). */
	private readonly claudeSeen = new Map<string, string | null>();
	/** Relay frames written while the socket was down; sent once it is back. */
	private claudeBacklog: string[] = [];
	private claudeTools: string | null = null;
	private finished = false;
	/** A request started before finalize that still travels the turn's socket. */
	private held: Promise<unknown> | null = null;
	private reconnecting = false;
	/**
	 * A computer's own send starts before the server has answered (local-first
	 * phase 2): until the grant arrives every call to the server waits here, and
	 * the turn's first history is the one the computer seeded. Null for a
	 * claimed turn (it has its grant), which is every other turn.
	 */
	private grantGate: {
		readonly wait: Promise<void>;
		readonly open: () => void;
		readonly refuse: (error: Error) => void;
	} | null = null;
	private granted = false;
	private grantRefusedAt = false;
	/**
	 * The server stores no content for this chat (local-first phase 3, the
	 * registration's `contentHome: "device"`): progress and checkpoints stay on
	 * the computer, and only the lease and the final state reach the server.
	 */
	private contentFree = false;
	private contentFreeExpected = false;
	/**
	 * A chat's folder is an opaque id on the server (local-first phase 3); the
	 * placement the server answers is turned back into this computer's path
	 * here, where the id was made. Null: the answer is used as it is.
	 */
	folderResolver: ((folder: string) => string | null) | null = null;
	/**
	 * A computer's own send serves a few reads that do not change from what the
	 * chat's last turn asked (local-first phase 2), so they do not wait for the
	 * grant. Set by the send; null on every other turn.
	 */
	portCache: {
		get(op: string, args: unknown): { readonly value: unknown } | undefined;
		set(op: string, args: unknown, value: unknown): void;
	} | null = null;
	private seededHistory: {
		version: string;
		messages: ModelMessage[];
		items: SessionItem[];
	} | null = null;

	private get endpoints() {
		return this.options.endpoints;
	}

	constructor(
		private readonly options: ClientOptions & {
			readonly endpoints: EdgeEndpoints;
		},
		/** The claimed turn; its failover follows this box's own checkpoints. */
		public turn: TurnBoxTurnIdentity,
		grant: string,
	) {
		this.grantToken = grant;
		this.grantIssuedAt = this.clock();
		const tap = options.onLocalProgress;
		this.localSender = tap
			? new LatestCoalescer((items) => this.tapLocal(items), {
					everyMs: LOCAL_PROGRESS_EVERY_MS,
					now: options.now,
				})
			: null;
		this.progressSender = new LatestCoalescer(
			(items) => this.sendProgress(items),
			{
				everyMs: TURN_BOX_PROGRESS_EVERY_MS,
				now: options.now,
				onError: () => undefined,
			},
		);
	}

	get grant() {
		return this.grantToken;
	}

	/** Marks this turn as started ahead of its grant: server calls wait for `grantArrived`. */
	awaitGrant() {
		let open = () => {};
		let refuse = (_error: Error) => {};
		const wait = new Promise<void>((resolve, reject) => {
			open = resolve;
			refuse = reject;
		});
		// A refusal nobody is waiting on yet is not an unhandled rejection.
		wait.catch(() => undefined);
		this.grantGate = { wait, open, refuse };
	}

	/** The server's answer: the grant that lets the waiting calls through. */
	grantArrived(grant: string, contentHome?: "device") {
		this.grantToken = grant;
		this.grantIssuedAt = this.clock();
		this.granted = true;
		if (contentHome === "device") this.contentFree = true;
		this.grantGate?.open();
	}

	/** Whether the server stores no content for this turn's chat (known once the grant arrived). */
	get contentStaysHere() {
		return this.contentFree;
	}

	/**
	 * Whether the server keeps no content for this chat, without waiting for its
	 * answer: the answer once given, else what the send expects (a computer with
	 * local-first on registers content-free; the server may still say the chat
	 * is stored in the account, which only costs that turn its helpers).
	 */
	contentStaysHereNow() {
		return this.granted ? this.contentFree : this.contentFreeExpected;
	}

	/** The send registers without content (local-send.ts): the turn runs as such until the server answers. */
	expectContentFree() {
		this.contentFreeExpected = true;
	}

	/** Waits for the server's answer to a send started ahead of it; refused: the turn is cancelled. */
	private async grantAnswered() {
		if (this.grantGate) await this.grantGate.wait;
	}

	/** The server refused (or never answered): the waiting calls fail with `error`. */
	grantRefused(_error?: Error) {
		// Every call waiting on the grant ends as a cancelled turn (the loop stops
		// on it; it is not a failure to retry).
		this.grantRefusedAt = true;
		this.markCancelled();
		this.grantGate?.refuse(new ApiTurnCancelled());
	}

	/** The history the computer built itself, returned once by the first `history()` without the edge. */
	seedHistory(
		history: {
			messages: ModelMessage[];
			items: SessionItem[];
		},
		itemsFrom: string,
		messagesFrom: number,
	) {
		this.itemsFromId = itemsFrom;
		this.messagesOffset = messagesFrom;
		this.seededHistory = { version: SEEDED_HISTORY_VERSION, ...history };
	}
	/**
	 * The model SDK's settings: the edge proxy as base URL, a placeholder
	 * "key" (the SDK needs one; the box holds no provider key) and a fetch
	 * that injects the current grant. API-key connections only.
	 */
	modelSdkSettings() {
		const baseUrl = new URL(TURN_BOX_PATHS.model, this.endpoints.preferred())
			.href;
		return {
			baseUrl,
			apiKey: "turn-box-grant",
			fetch: subscriptionErrorFetch(
				grantRotatingFetch({
					grant: () => this.grantToken,
					baseUrl,
					// Over the box's socket while it is up: a model call is then no billed request.
					fetch: (input, init) => this.transport(input, init),
				}),
			),
		};
	}
	/** The proxy base URL and API key to give the model SDK (API-key connections only). */
	modelEndpoint() {
		return {
			baseUrl: new URL(TURN_BOX_PATHS.model, this.endpoints.preferred()).href,
			apiKey: () => this.grantToken,
		};
	}

	private async post(path: string, body: unknown, timeoutMs?: number) {
		// A local-only turn has no server to post to.
		if (this.standalonePorts) throw new StandaloneServerCall(path);
		if (this.grantGate) await this.grantGate.wait;
		const json = JSON.stringify(body);
		// A long chat's history can pass the edge's body limit as JSON; sent
		// gzipped (the edge inflates it with its own, larger, limit). Over the
		// socket a body that fits one frame is sent as it is.
		const gzipped =
			json.length > TURN_BOX_GZIP_ABOVE_BYTES &&
			!(this.tunnel && json.length <= TURN_BOX_TUNNEL_MAX_BODY_CHARS);
		const cutoff = timeoutMs ? new AbortController() : undefined;
		const timer = cutoff
			? setTimeout(
					() => cutoff.abort(new Error("request timed out")),
					timeoutMs,
				)
			: undefined;
		const response = await this.transport(
			new URL(path, this.endpoints.preferred()).href,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${this.grantToken}`,
					"content-type": "application/json",
					...(gzipped ? { "content-encoding": "gzip" } : {}),
				},
				body: gzipped ? new Uint8Array(gzipSync(json)) : json,
				...(cutoff ? { signal: cutoff.signal } : {}),
			},
		).finally(() => clearTimeout(timer));
		if (response.status === 409) {
			const refused = (await response.json().catch(() => ({}))) as {
				reason?: string;
			};
			if (refused.reason === "cancelled") {
				this.markCancelled();
				throw new ApiTurnCancelled();
			}
			this.lost = true;
			throw new TurnBoxLeaseLost();
		}
		if (response.status === 401) {
			this.lost = true;
			throw new TurnBoxLeaseLost();
		}
		return response;
	}

	/**
	 * The renewal request, cut off after TURN_BOX_RENEW_ATTEMPT_TIMEOUT_MS and
	 * sent once more: a request that never answers must not pin the turn's
	 * one in-flight heartbeat until its 45 s lease lapses and another box takes
	 * over a turn that is running fine (production 2026-11-25, after renewals
	 * moved from the socket to HTTP).
	 */
	private async postRenewal() {
		try {
			return await this.post(
				TURN_BOX_PATHS.renew,
				{},
				TURN_BOX_RENEW_ATTEMPT_TIMEOUT_MS,
			);
		} catch (error) {
			if (
				error instanceof ApiTurnCancelled ||
				error instanceof TurnBoxLeaseLost
			)
				throw error;
			return this.post(
				TURN_BOX_PATHS.renew,
				{},
				TURN_BOX_RENEW_ATTEMPT_TIMEOUT_MS,
			);
		}
	}

	/**
	 * One call to the edge: over the socket's tunnel while it is open (no
	 * billed Worker request), else HTTP. A call the socket loses mid-flight is
	 * sent again on the reopened socket only when repeating it is harmless
	 * (`repeatable`); any other fails like a cut HTTP connection and its step
	 * retries, so a write is never doubled.
	 */
	private async transport(
		input: RequestInfo | URL,
		init: RequestInit = {},
	): Promise<Response> {
		const target =
			typeof input === "string" || input instanceof URL
				? new URL(input)
				: undefined;
		const http = () =>
			this.endpoints.wrap(this.options.fetch ?? fetch)(input, init);
		if (!target || !isTunnelTurnPath(target.pathname)) return http();
		for (let attempt = 0; ; attempt++) {
			const tunnel = this.tunnel;
			if (!tunnel?.canCarry(init)) return http();
			try {
				return await tunnel.fetch(input, init);
			} catch (error) {
				if (
					!(error instanceof TunnelClosed) ||
					init.signal?.aborted ||
					attempt > 0 ||
					!repeatable(target.pathname, init.body)
				)
					throw error;
				await this.socketBack(TUNNEL_REOPEN_WAIT_MS);
			}
		}
	}

	private socketBack(ms: number) {
		if (this.tunnel) return Promise.resolve();
		return new Promise<void>((resolve) => {
			const done = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(done, ms);
			this.socketWaiters.push(done);
		});
	}

	/**
	 * Work that is alive outside the turn's items (the model's own process): the
	 * local turn guard (local-turn-guard.ts) does not call a turn silent while it
	 * is held. Here a no-op; the guard's view of the session replaces it.
	 */
	holdWork(): () => void {
		return () => undefined;
	}

	/** Whether this turn was stopped (the person's Stop, or the computer's own cancel). */
	wasStopped() {
		return this.cancelled;
	}

	/** The computer stops its own turn (the server refused the send it started ahead of). */
	cancelNow() {
		this.markCancelled();
	}

	private markCancelled() {
		if (this.cancelled) return;
		this.cancelled = true;
		this.onCancel?.();
	}

	/**
	 * Opens the turn's ONE socket (progress, renewals, Stop, and a Claude Code
	 * turn's tool relay); falls back to HTTP when it cannot.
	 */
	async openSocket(stillNeeded: () => boolean = () => true) {
		// A local-only turn has no socket: Stop, progress and the lease are the computer's own.
		if (this.standalonePorts) return false;
		if (this.grantGate && !this.granted) {
			// The turn's first steps do not wait for the socket: it opens once the
			// grant is here (until then the HTTP calls wait on the gate themselves).
			void this.grantGate.wait
				.then(() => this.openSocket(stillNeeded))
				.catch(() => undefined);
			return false;
		}
		const factory = this.options.socket ?? runtimeBoxSocket;
		try {
			// The preferred address first; one that does not open in time cools off
			// and the next is tried (the public Worker is the last).
			for (const base of this.endpoints.candidates()) {
				const socket = await openBoxSocketWithin(
					factory,
					new URL(TURN_BOX_PATHS.socket, base).href,
					this.grantToken,
					TURN_BOX_SOCKET_OPEN_TIMEOUT_MS,
				);
				if (!socket) {
					this.endpoints.failed(base);
					continue;
				}
				this.endpoints.succeeded(base);
				if (this.finished || this.lost || this.cancelled || !stillNeeded()) {
					socket.close();
					return false;
				}
				const tunnel = new TunnelClient((text) => socket.send(text));
				socket.onMessage((data) => {
					if (isTunnelFrameText(data)) tunnel.handle(data);
					else this.socketMessage(data);
				});
				socket.onClose(() => {
					tunnel.closed();
					if (this.socket === socket) {
						this.socket = null;
						this.tunnel = null;
					}
					for (const done of this.waiting.values()) done(false);
					this.waiting.clear();
					// The calls that rode it were cut; the next ones use the new
					// socket (or HTTP until it is open), and a Claude Code turn
					// hears its tool calls only over a socket.
					this.reconnectSoon();
				});
				this.socket = socket;
				this.tunnel = tunnel;
				for (const resume of this.socketWaiters.splice(0)) resume();
				this.flushClaudeBacklog();
				return true;
			}
			return false;
		} catch {
			return false;
		}
	}

	private socketMessage(data: string) {
		let message: TurnBoxEdgeSocketMessage;
		try {
			message = edgeSocketMessage.parse(JSON.parse(data));
		} catch {
			return;
		}
		if (message.t === "claude-call") {
			this.claudeCall(message);
			return;
		}
		if (message.t === "cancel") this.markCancelled();
		else if (message.t === "lease-lost") this.lost = true;
		else this.waiting.get(message.seq)?.(message.ok, message.sent);
		if (message.t !== "ack")
			for (const done of this.waiting.values()) done(false);
	}

	/**
	 * One turn port call (turn-box-protocol.ts `boxPortArgs`) over HTTP. The
	 * edge answers from the grant's own turn: a stale lease is
	 * TurnBoxLeaseLost (409), a cancelled turn ApiTurnCancelled, an op the
	 * edge does not serve TurnPortUnavailable (501), an argument outside the
	 * turn's chat or project TurnBoxPortForbidden (403).
	 */
	async port<Op extends BoxPortOp>(
		op: Op,
		args: BoxPortArgs<Op>,
	): Promise<unknown> {
		const queued = this.queuedSends;
		// Send now on a message waiting on this computer: this turn's inbox has it.
		if (queued && op === "peerInboxRead") {
			const rows = (await this.answerPort(op, args)) as unknown[] | null;
			const sent = queued.released().map((message) => ({
				id: message.item.id,
				message: message.text,
				queued_send: { item: message.item, released: true },
			}));
			return [...(rows ?? []), ...sent];
		}
		// This computer keeps the wakes of the chats it runs (local-chat-wakes.ts).
		if (this.localWakes && op === "wakes")
			return this.localWakes.answer((args as BoxPortArgs<"wakes">).input);
		// This computer keeps the chat, so it decides (local-own-model.ts).
		if (
			op === "ownModel" &&
			this.localOwnModel &&
			(this.standalonePorts || this.contentStaysHereNow())
		)
			return this.localOwnModel.answer(
				this.turn,
				(args as BoxPortArgs<"ownModel">).request,
				Boolean(this.standalonePorts),
			);
		// This computer keeps the project's threads too (thread-peers.ts in the app).
		if (
			(op === "peerThread" || op === "peerSend") &&
			this.localThreads &&
			(this.standalonePorts || this.contentStaysHereNow())
		)
			return op === "peerThread"
				? this.localThreads.read((args as BoxPortArgs<"peerThread">).id)
				: this.localThreads.send(args as BoxPortArgs<"peerSend">);
		if (queued && op === "peerInboxAccept")
			for (const id of (args as { ids: readonly string[] }).ids)
				queued.taken(id);
		return this.answerPort(op, args);
	}

	/** The app's queue behind this chat's turn (local-queue.ts, set by the runner); absent: none. */
	queuedSends: QueuedSendsLink | null = null;

	/** The app's wakes for this chat (set by the runner); absent: none are kept here. */
	localWakes: {
		readonly answer: (input: WakeInput) => string;
		/** The chat's and its helpers' (a move to the cloud would lose them). */
		readonly waiting: () => number;
		/** A helper's turn: what it still waits for as it ends with these items. */
		readonly waitsFor?: (items: readonly SessionItem[]) => readonly string[];
	} | null = null;
	/** The project's other threads, for a chat this computer keeps (set by the runner); absent: the edge answers. */
	localThreads: {
		readonly read: (id?: string) => string;
		readonly send: (
			message: BoxPortArgs<"peerSend">,
		) => Promise<PeerSendAnswer>;
	} | null = null;
	/** change_model for the chats this computer keeps (set by the runner); absent: the edge answers. */
	localOwnModel: Pick<LocalOwnModel, "answer"> | null = null;
	/**
	 * The turn's subscription is used up: true when the same turn goes on with
	 * another one (local-plan-switch.ts), so the caller settles nothing.
	 */
	planSpent: ((stopped: SpentPlan) => Promise<boolean>) | null = null;

	private async answerPort<Op extends BoxPortOp>(
		op: Op,
		args: BoxPortArgs<Op>,
	): Promise<unknown> {
		// Helpers of a chat whose content stays here: the app's own helper store
		// answers the helper ops, for a local-only turn and a content-free one
		// alike (docs/local-helpers.md).
		if (
			this.localHelpers &&
			LOCAL_HELPER_OPS.has(op) &&
			(this.standalonePorts || this.contentStaysHereNow())
		) {
			const answer = await this.localHelpers(op, args, () =>
				this.basePort(op, args),
			);
			if (answer !== NOT_HELPER_OP) return answer;
		}
		return this.basePort(op, args);
	}

	/** The helper store of the app that holds this chat's helpers (set by the runner); absent: none. */
	private localHelpers: LocalHelperOverlay | null = null;

	setLocalHelpers(overlay: LocalHelperOverlay) {
		this.localHelpers = overlay;
	}

	/** Whether the app's helper store serves this turn (its helpers need no server record). */
	hasLocalHelpers() {
		return this.localHelpers !== null;
	}

	private async basePort<Op extends BoxPortOp>(
		op: Op,
		args: BoxPortArgs<Op>,
	): Promise<unknown> {
		// A local-only turn: the computer's own answer, never the edge's.
		if (this.standalonePorts) return this.standalonePorts(op, args);
		const cached = this.portCache?.get(op, args);
		if (cached) {
			if (cached.value === PORT_UNAVAILABLE) throw new TurnPortUnavailable(op);
			return cached.value;
		}
		// A write the turn does not read back: asked once the grant is here.
		if (
			this.grantGate &&
			!this.granted &&
			PORT_WRITES_DEFERRED.has(op as BoxPortOp)
		) {
			void this.grantGate.wait
				.then(() => this.port(op, args))
				.catch(() => undefined);
			return null;
		}
		const response = await this.post(TURN_BOX_PATHS.port, { op, args });
		if (response.status === 501) {
			await response.body?.cancel().catch(() => undefined);
			this.portCache?.set(op, args, PORT_UNAVAILABLE);
			throw new TurnPortUnavailable(op);
		}
		if (response.status === 403) {
			// The edge names the check that refused (an op name, never a value).
			const body = (await response.json().catch(() => null)) as {
				check?: unknown;
			} | null;
			throw new TurnBoxPortForbidden(
				op,
				typeof body?.check === "string" ? body.check.slice(0, 120) : undefined,
			);
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new TurnPortFailed(op, response.status);
		}
		let result = portResponse.parse(await response.json()).result;
		if (op === "devicePlacement" && this.folderResolver)
			result = this.withResolvedFolder(result);
		this.portCache?.set(op, args, result);
		return result;
	}

	private withResolvedFolder(placement: unknown) {
		const value = placement as { folder?: string | null } | null;
		if (!value || typeof value.folder !== "string") return placement;
		return {
			...value,
			folder: this.folderResolver?.(value.folder) ?? value.folder,
		};
	}

	/**
	 * Lease renewal over the socket, which ends in the edge Worker (never the
	 * chat's Durable Object: a message there bills the object for every second
	 * it stays awake). The answer carries Stop ("cancel"). An HTTP renewal also
	 * replaces the grant (10 min) when it is near its end, and is the fallback
	 * when the socket does not answer.
	 */
	async renew(): Promise<"renewed" | "cancel" | "lost"> {
		if (this.cancelled) return "cancel";
		// A local-only turn owns itself: there is no lease to renew.
		if (this.standalonePorts) {
			this.renewedAt = this.clock();
			return "renewed";
		}
		// A turn started ahead of its grant holds a lease the computer chose; the
		// server creates it with the registration, so there is nothing to renew yet.
		if (this.grantGate && !this.granted) return "renewed";
		const grantAging =
			this.clock() - this.grantIssuedAt >=
			TURN_BOX_GRANT_TTL_MS - TURN_BOX_GRANT_REFRESH_MS;
		const reads = this.inboxReads;
		if (this.socket && this.options.renewOverSocket !== false && !grantAging) {
			const seq = ++this.seq;
			const acked = await new Promise<boolean>((resolve) => {
				const timer = setTimeout(() => resolve(false), 10_000);
				this.waiting.set(seq, (ok, sent) => {
					clearTimeout(timer);
					this.waiting.delete(seq);
					if (ok) this.noteSent(reads, sent);
					resolve(ok);
				});
				this.socket?.send(JSON.stringify({ t: "renew", seq }));
			});
			if (acked) {
				this.renewedAt = this.clock();
				return "renewed";
			}
			if (this.cancelled) return "cancel";
			if (this.lost) return "lost";
			// No answer: the HTTP path decides.
		}
		const response = renewResponse.parse(
			await (await this.postRenewal()).json(),
		);
		if (response.grant) {
			this.grantToken = response.grant;
			this.grantIssuedAt = this.clock();
		}
		if (response.renewed) {
			this.renewedAt = this.clock();
			this.noteSent(reads, response.sent);
			return "renewed";
		}
		if (response.cancelRequested) this.markCancelled();
		else this.lost = true;
		return response.cancelRequested ? "cancel" : "lost";
	}

	/**
	 * The turn's own items for a write: from the turn's first item to the end.
	 * Before any history was read (tests, a bare client) the first item is the
	 * turn's. An item list that lost the first item is a bug, never sent: the
	 * edge would replace the chat with a slice.
	 */
	private turnItems(items: readonly SessionItem[]) {
		const from = this.itemsFromId ?? items[0]?.id;
		const start =
			from === undefined ? -1 : items.findIndex((item) => item.id === from);
		if (from === undefined || start < 0)
			throw new Error("The turn's first item is missing from its items.");
		return { from, items: start === 0 ? items : items.slice(start) };
	}

	private async sendProgress(items: readonly SessionItem[]) {
		// A chat whose content stays here: the server hears nothing of the
		// items (its viewers read the computer), only the lease renewals.
		await this.grantAnswered();
		if (this.contentFree) return;
		const own = this.turnItems(items);
		if (this.socket) {
			this.socket.send(
				JSON.stringify({ t: "progress", seq: ++this.seq, ...own }),
			);
			return;
		}
		await this.post(TURN_BOX_PATHS.progress, own);
	}

	/** Coalesced: at most one message per TURN_BOX_PROGRESS_EVERY_MS, the newest items. */
	publishProgress(items: readonly SessionItem[]) {
		this.localSender?.push(items);
		this.progressSender.push(items);
	}

	private tapLocal(
		items: readonly SessionItem[],
		settled?: "completed" | "failed" | "cancelled",
	) {
		try {
			const own = this.turnItems(items);
			this.options.onLocalProgress?.({
				sessionId: this.turn.session_id,
				turnId: this.turn.id,
				items: own.items,
				...(settled ? { settled } : {}),
			});
		} catch {
			// The window's copy is a convenience; the server's write is the record.
		}
	}

	async checkpoint(
		messages: readonly ModelMessage[],
		items: readonly SessionItem[],
		failover?: TurnFailoverColumn,
	) {
		// The checkpoint carries the items: nothing older may land after it.
		this.progressSender.discard();
		this.localSender?.discard();
		this.tapLocal(items);
		await this.grantAnswered();
		if (this.contentFree) {
			// Nothing is stored on the server; the lease is renewed by the
			// heartbeat and a stop is learned from it.
			if (failover !== undefined) this.turn = { ...this.turn, failover };
			// The computer's own copy is the history: a later read never asks the server.
			this.historyCache = {
				version: "local-checkpoint",
				messages: [...messages],
				items: [...items],
			};
			this.saved = { messages: [...messages], items: [...items] };
			return;
		}
		const reads = this.inboxReads;
		const response = await this.post(TURN_BOX_PATHS.checkpoint, {
			messages,
			...(this.messagesOffset ? { messagesFrom: this.messagesOffset } : {}),
			...this.turnItems(items),
			failover,
		});
		// A checkpoint the edge did not store is a failed step, never ignored
		// (a long chat's history over the limit was once lost silently).
		if (!response.ok)
			throw new Error(`Turn box checkpoint failed (${response.status}).`);
		// The next step runs on the route this checkpoint moved the turn to.
		if (failover !== undefined) this.turn = { ...this.turn, failover };
		const body = (await response.json().catch(() => ({}))) as {
			renewed?: boolean;
			sent?: boolean;
		};
		if (body.renewed) {
			this.renewedAt = this.clock();
			this.noteSent(reads, body.sent);
		}
		this.historyCache = null;
		this.saved = {
			messages: [...messages],
			items: [...items],
		};
	}

	private clock() {
		return (this.options.now ?? Date.now)();
	}

	/** Inbox reads so far: a renewal that left before one says nothing about what waits after it. */
	private inboxReads = 0;
	private sentWaits = false;
	private noteSent(reads: number, sent: boolean | undefined) {
		if (reads === this.inboxReads) this.sentWaits = sent === true;
	}
	/** The last renewal said that a message sent now waits, and the inbox was not read since. */
	sentMessageWaiting() {
		return this.sentWaits;
	}
	/** The turn read its inbox (and accepted what it took). */
	inboxRead() {
		this.inboxReads++;
		this.sentWaits = false;
	}

	/** Whether the edge confirmed the lease within `ms` (a renewal or a checkpoint). */
	renewedWithin(ms: number) {
		return this.clock() - this.renewedAt < ms;
	}

	/** The edge's public origin (what a Claude runner's CLI reaches it at). */
	edgeOrigin() {
		return new URL(this.options.edgeUrl).origin;
	}

	/**
	 * Runs the Claude Code run's relayed MCP calls with `handler` from now on
	 * (claude-relay.ts); the returned function stops it. The socket is kept
	 * open (reopened when it drops) while a handler is set.
	 */
	claudeRelay(
		handler: (call: ClaudeRelayFrame) => Promise<McpCallResult>,
	): () => void {
		this.claudeHandler = handler;
		if (this.socket) this.sendClaudeHello();
		else this.reconnectSoon(0);
		return () => {
			if (this.claudeHandler === handler) this.claudeHandler = null;
		};
	}

	/** The run's MCP tools, which the edge lists to it (sent again after a reconnect). */
	publishClaudeTools(definitions: readonly unknown[]) {
		this.claudeTools = JSON.stringify({
			t: "claude-tools",
			seq: ++this.seq,
			definitions,
		});
		this.sendClaudeFrame(this.claudeTools, false);
	}

	private claudeCall(call: ClaudeRelayFrame) {
		const handler = this.claudeHandler;
		// Not taken: the edge sends it again once a step listens.
		if (!handler) return;
		this.sendClaudeFrame(
			JSON.stringify({ t: "claude-ack", seq: ++this.seq, ids: [call.id] }),
			false,
		);
		if (this.claudeSeen.has(call.id)) {
			// Asked again (its edge request reconnected): the answer, if any.
			const answered = this.claudeSeen.get(call.id);
			if (answered) this.sendClaudeFrame(answered, true);
			return;
		}
		this.claudeSeen.set(call.id, null);
		void handler(call)
			.catch(
				(error: unknown): McpCallResult => ({
					text:
						error instanceof Error ? error.message : "The tool call failed.",
					isError: true,
				}),
			)
			.then((reply) => {
				const frame = JSON.stringify({
					t: "claude-reply",
					seq: ++this.seq,
					id: call.id,
					reply,
				});
				this.claudeSeen.set(call.id, frame);
				this.sendClaudeFrame(frame, true);
			});
	}

	/** Sends a relay frame now, or (`keep`) after the socket is back. */
	private sendClaudeFrame(text: string, keep: boolean) {
		if (this.socket) {
			try {
				this.socket.send(text);
				return;
			} catch {}
		}
		if (keep && this.claudeBacklog.length < 500) this.claudeBacklog.push(text);
	}

	/**
	 * Tells the edge this socket carries a Claude Code turn's calls: it sends
	 * the turn's unacked ones from then on (an ack of no call).
	 */
	private sendClaudeHello() {
		this.sendClaudeFrame(
			JSON.stringify({ t: "claude-ack", seq: ++this.seq, ids: [] }),
			false,
		);
	}

	private flushClaudeBacklog() {
		if (!this.claudeHandler) return;
		this.sendClaudeHello();
		if (this.claudeTools) this.sendClaudeFrame(this.claudeTools, false);
		const backlog = this.claudeBacklog;
		this.claudeBacklog = [];
		for (const text of backlog) this.sendClaudeFrame(text, true);
	}

	private reconnectSoon(delayMs = 1_000) {
		if (this.standalonePorts) return;
		if (this.reconnecting || this.finished || this.lost || this.cancelled)
			return;
		this.reconnecting = true;
		const attempt = (wait: number) =>
			setTimeout(async () => {
				if (this.finished || this.lost || this.cancelled) {
					this.reconnecting = false;
					return;
				}
				// A socket opened for a Claude relay is dropped if that relay ends
				// or changes before it opens; any other reconnect is always wanted.
				const handler = this.claudeHandler;
				if (!this.socket)
					await this.openSocket(
						() => !handler || this.claudeHandler === handler,
					);
				// A socket that closed while it was opening is opened again.
				if (this.socket) {
					this.reconnecting = false;
					return;
				}
				attempt(Math.min(10_000, Math.max(1_000, wait * 2)));
			}, wait);
		attempt(delayMs);
	}

	/** The id of the turn's first item, once the history named it (the `items_from` of the turn this box runs). */
	get itemsFrom() {
		return this.itemsFromId ?? undefined;
	}

	/** How many saved messages precede the ones this box holds (0 until the history named it). */
	get messagesFrom() {
		return this.messagesOffset;
	}

	/** What this box last checkpointed (null before the first): the turn's history without a request. */
	savedHistory() {
		return this.saved;
	}

	async finalize(
		state: "completed" | "failed" | "cancelled",
		items: readonly SessionItem[],
		messages?: readonly ModelMessage[],
	) {
		this.progressSender.close();
		this.localSender?.close();
		this.tapLocal(items, state);
		this.finished = true;
		// A local-only turn ends here: the store holds its final state (LocalTurnSession).
		if (this.standalonePorts) return state;
		await this.grantAnswered();
		// State and token counts only for a chat whose content stays here: no
		// items, messages or report leave the computer.
		const { known, ...usage } = turnUsageFact(items);
		const response = await this.post(
			TURN_BOX_PATHS.finalize,
			this.contentFree
				? { state, from: "-", items: [], ...(known ? { usage } : {}) }
				: {
						state,
						...this.turnItems(items),
						messages,
						...(messages && this.messagesOffset
							? { messagesFrom: this.messagesOffset }
							: {}),
						...(this.publishAfterFinalize ? { publish: true } : {}),
						...(this.reportAtFinalize ? { report: this.reportAtFinalize } : {}),
						...(state === "failed" && this.failureAtFinalize
							? { failure: this.failureAtFinalize }
							: {}),
					},
		);
		if (!response.ok)
			throw new Error(`Turn box finalize failed (${response.status}).`);
		const body = (await response.json()) as { state?: typeof state };
		// The socket is going away: calls after this (the box's last port
		// writes) must not be sent on it, and go over HTTP.
		const tunnel = this.tunnel;
		const socket = this.socket;
		const close = () => {
			tunnel?.closed();
			socket?.close();
		};
		this.tunnel = null;
		if (this.held) void this.held.finally(close);
		else close();
		return body.state ?? null;
	}

	/** Keeps the turn's socket open after finalize until `request` settled (bounded by its caller). */
	holdForRequest(request: Promise<unknown>) {
		this.held = request.catch(() => undefined);
	}

	/** Saves a settled turn's suggestion with the server, over HTTP. */
	async postSuggestion(input: unknown) {
		if (this.standalonePorts) return;
		const response = await this.post(TURN_BOX_PATHS.suggestion, input);
		await response.body?.cancel().catch(() => undefined);
	}

	/** Shows a suggestion in this computer's own window. */
	tapSuggestion(suggestion: LocalNextSuggestion) {
		this.options.onLocalProgress?.({
			sessionId: this.turn.session_id,
			turnId: this.turn.id,
			items: [],
			suggestion,
		});
	}

	/** The turn's messages and items; the edge answers "not modified" for the version held. */
	async history() {
		if (this.grantRefusedAt) throw new ApiTurnCancelled();
		if (this.seededHistory) {
			this.historyCache = this.seededHistory;
			this.seededHistory = null;
			return this.historyCache;
		}
		// Before the grant the turn's history is the one the computer built.
		// A chat whose content stays on this computer has no history on the
		// server: the computer's own copy (seeded, then each checkpoint) is it.
		if (this.contentFree && this.historyCache) return this.historyCache;
		if (this.grantGate && !this.granted && this.historyCache)
			return this.historyCache;
		const response = await this.post(TURN_BOX_PATHS.history, {
			version: this.historyCache?.version,
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new Error(`Turn box history failed (${response.status}).`);
		}
		const body = historyResponse.parse(await response.json());
		if (body.notModified && this.historyCache) return this.historyCache;
		if (body.notModified) throw new Error("History cache lost.");
		this.itemsFromId = body.itemsFrom;
		this.messagesOffset = body.messagesFrom;
		this.historyCache = {
			version: body.version,
			messages: body.messages,
			items: body.items,
		};
		return this.historyCache;
	}

	async reserve(tokens: number) {
		// Local turns are not metered: nothing is reserved anywhere (the person's own login pays).
		if (this.standalonePorts) return;
		const response = await this.post(TURN_BOX_PATHS.reserve, { tokens });
		const body = (await response.json()) as { ok: boolean; message?: string };
		if (!body.ok) throw new Error(body.message ?? "Token reservation refused.");
	}

	async cancelRequested() {
		if (this.cancelled) return true;
		// Only the computer can stop a local-only turn (`cancelNow`).
		if (this.standalonePorts) return false;
		// Nobody can have asked the server to stop a turn it does not know yet.
		if (this.grantGate && !this.granted) return false;
		const body = (await (
			await this.post(TURN_BOX_PATHS.cancel, {})
		).json()) as {
			cancelRequested: boolean;
		};
		if (body.cancelRequested) this.markCancelled();
		return body.cancelRequested;
	}

	/**
	 * The same-shaped functions the model loop calls in api-turns.ts and
	 * api-usage-budget.ts, bound to this turn (the `turn` argument is ignored:
	 * the grant names the turn).
	 */
	adapters() {
		return {
			renewApiTurn: async () => {
				const outcome = await this.renew();
				if (outcome === "lost") throw new TurnBoxLeaseLost();
				return outcome === "renewed";
			},
			checkpointApiTurn: (
				_turn: unknown,
				messages: ModelMessage[],
				items: readonly SessionItem[],
				failover?: TurnFailoverColumn,
			) => this.checkpoint(messages, items, failover),
			publishApiTurnProgress: async (
				_turn: unknown,
				items: readonly SessionItem[],
			) => {
				this.publishProgress(items);
				return 0;
			},
			finalizeApiTurn: (
				_turn: unknown,
				state: "completed" | "failed" | "cancelled",
				items: readonly SessionItem[],
				messages?: readonly ModelMessage[],
			) => this.finalize(state, items, messages),
			apiTurnCancelRequested: () => this.cancelRequested(),
			// The edge's model proxy reserves each request's tokens from its
			// size (turn-box-model-proxy.ts), so the loop's own reservation
			// would count a step twice.
			reserveApiTokens: async (
				_userId: string,
				_sessionId: string,
				_amount: number,
			) => undefined,
		};
	}
}
