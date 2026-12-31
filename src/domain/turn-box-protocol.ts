import type { ModelMessage } from "ai";
import { z } from "zod";
import { type ServerAnalyticsEvent, serverAnalyticsEvents } from "./analytics";
import type { ApiTokenUsage } from "./api-token-usage";
import { wakeInput } from "./chat-wake";
import { deviceCapabilitiesSchema } from "./local-capabilities";
import {
	MESSAGE_ATTACHMENT_LIMITS,
	messageAttachment,
} from "./message-attachment";
import type { TurnFailoverColumn } from "./model-failover";
import { OWN_MACHINE_SIZES } from "./own-machine";
import type { SessionItem } from "./session-item";

/**
 * The typed contract between a turn runner box and the edge's thin-client
 * API (docs/turn-runner-boxes.md), shared by both sides. Every path below is
 * authenticated by a per-turn grant (turn-box-grant.ts) except `claim` and
 * `register`, which present the box's identity.
 */
export const TURN_BOX_API_PREFIX = "/box/v1";
export const TURN_BOX_PATHS = {
	register: `${TURN_BOX_API_PREFIX}/register`,
	claim: `${TURN_BOX_API_PREFIX}/claim`,
	/** POST, no identity: an EC2 box proves its instance role through STS and is given an identity. */
	enroll: `${TURN_BOX_API_PREFIX}/enroll`,
	/** GET, by identity: where a new box downloads its program (a short-lived link). */
	bundle: `${TURN_BOX_API_PREFIX}/bundle`,
	renew: `${TURN_BOX_API_PREFIX}/renew`,
	checkpoint: `${TURN_BOX_API_PREFIX}/checkpoint`,
	progress: `${TURN_BOX_API_PREFIX}/progress`,
	finalize: `${TURN_BOX_API_PREFIX}/finalize`,
	history: `${TURN_BOX_API_PREFIX}/history`,
	reserve: `${TURN_BOX_API_PREFIX}/reserve`,
	/** A settled turn's next message suggestion (next-suggestion-delivery.ts). */
	suggestion: `${TURN_BOX_API_PREFIX}/suggestion`,
	cancel: `${TURN_BOX_API_PREFIX}/cancel`,
	/** One lease-checked call of a turn "port" (see `boxPortArgs`). */
	port: `${TURN_BOX_API_PREFIX}/port`,
	socket: `${TURN_BOX_API_PREFIX}/socket`,
	/** GET upgrade, by identity: the box's own socket (register and claim travel on it, turn-box-tunnel.ts). */
	link: `${TURN_BOX_API_PREFIX}/link`,
	/** `${model}/<provider path>`: the model proxy (API-key connections only). */
	model: `${TURN_BOX_API_PREFIX}/model`,
	/**
	 * A user's own computer (docs/local-execution.md), with its device
	 * identity: claims only that user's turns routed to that device. The
	 * claimed turn's grant then works with every path above.
	 */
	deviceClaim: `${TURN_BOX_API_PREFIX}/device/claim`,
	deviceRegister: `${TURN_BOX_API_PREFIX}/device/register`,
	/**
	 * A computer's own send (local-first phase 2): the app already started the
	 * turn on the computer with an id it chose; this registers the same send
	 * (stores the message, creates the turn with THAT id under the computer's
	 * lease, checks the usual gates) and answers with the per-turn grant.
	 */
	deviceStart: `${TURN_BOX_API_PREFIX}/device/start`,
	/**
	 * Whether the device's user is on the local-first rollout (YTIMESY_LOCAL_FIRST),
	 * answered to the device identity alone: the app asks here instead of
	 * reading an environment variable, so an installed app follows the server.
	 */
	deviceLocalFirst: `${TURN_BOX_API_PREFIX}/device/local-first`,
	/**
	 * Moving a local-only chat (docs/design/local-only-chats.md, 4.6), answered
	 * to the device identity of the chat's own computer: Move to cloud stages the
	 * history and creates the cloud chat; Move to computer reads a cloud chat and
	 * deletes it once the computer holds its own copy.
	 */
	deviceMove: `${TURN_BOX_API_PREFIX}/device/move`,
} as const;

export const deviceStartRequest = z
	.object({
		chatId: z.uuid(),
		/** Chosen by the computer; the turn row is created with it (exactly once by this id). */
		turnId: z.uuid(),
		/** The turn's lease, chosen with the id so the turn's identity is whole before the server answers. */
		leaseId: z.uuid(),
		/** When the computer started the turn (ms): the stored message keeps this start time, so both copies agree. */
		startedAt: z.number().int().positive(),
		/** The message's id (the send's idempotency key and its transcript item's id). */
		messageId: z.uuid(),
		/** Absent on a content-free registration (`contentFree`): the message stays on the computer. */
		text: z.string().min(1).max(200_000).optional(),
		/** The local route id (`local:<provider>:<model>`). */
		modelId: z.string().min(1).max(600),
		variant: z.string().max(64).optional(),
		/**
		 * Local-first phase 3: the chat's content lives only on the computer. The
		 * server stores the turn's state and nothing else (no text, no items, no
		 * messages), and answers `contentHome: "device"` so the computer sends no
		 * checkpoint, progress or content afterwards.
		 */
		contentFree: z.literal(true).optional(),
		/** A new chat the computer opens with its first message: the server makes a metadata row for it (content-free only). */
		newChat: z
			.object({
				projectId: z.uuid(),
				/** An opaque folder id (`folder:<hex>`), never a path or a name. */
				folderId: z.string().regex(/^folder:[0-9a-f]{24}$/),
			})
			.optional(),
	})
	.refine((request) => request.contentFree === true || Boolean(request.text), {
		message: "A registration carries the message or says it is content-free.",
	});
export type DeviceStartRequest = z.infer<typeof deviceStartRequest>;

/** Why the server did not start the turn: the computer cancels its own and shows the message. */
export const DEVICE_START_REFUSALS = [
	"not-found",
	"not-here",
	"queued",
	"duplicate",
	"refused",
	/** A content-free registration for a chat whose content is stored in the account (it keeps the old send). */
	"account-chat",
] as const;
export type DeviceStartRefusal = (typeof DEVICE_START_REFUSALS)[number];

const moveText = z.string().min(1).max(512);

/**
 * One step of a move, tagged by `op`. The history pieces and the commit carry
 * the move id the computer chose for this attempt; nothing of a move is visible
 * to any list or read until `commit`.
 */
export const deviceMoveRequest = z.discriminatedUnion("op", [
	/** Keeps a piece of the chat's history where nothing reads it. */
	z.object({
		op: z.literal("stage"),
		moveId: z.uuid(),
		chatId: z.uuid(),
		from: z.number().int().min(0),
		items: z.array(z.record(z.string(), z.unknown())).min(1).max(200),
	}),
	/** Makes the cloud chat (same id, project of `repository`, `branch`) from `count` staged items, or refuses and changes nothing. */
	z.object({
		op: z.literal("commit"),
		moveId: z.uuid(),
		chatId: z.uuid(),
		count: z.number().int().min(0).max(1_000_000),
		branch: moveText,
		/** `owner/name`: the repository the branch was pushed to; its project is found or made. */
		repository: moveText,
		title: z.string().max(200).optional(),
	}),
	/**
	 * The rest of the turn that made the move, once it ended on the computer:
	 * placed after the item `after` (null: from the start), before anything the
	 * chat got in the cloud since. Sending it again changes nothing.
	 */
	z.object({
		op: z.literal("finish"),
		chatId: z.uuid(),
		after: z.string().min(1).max(200).nullable(),
		items: z.array(z.record(z.string(), z.unknown())).min(1).max(200),
	}),
	/** A failed move: what it staged is deleted. */
	z.object({ op: z.literal("abort"), moveId: z.uuid() }),
	/** A secret the person approved, by name, to the new chat's project (values come from the person's own files). */
	z.object({
		op: z.literal("secret"),
		chatId: z.uuid(),
		scope: z.enum(["project", "account"]),
		name: moveText,
		kind: moveText,
		value: z.string().min(1).max(65_536),
	}),
	/** Move to computer: a page of the cloud chat's items and what it is. */
	z.object({
		op: z.literal("read"),
		chatId: z.uuid(),
		from: z.number().int().min(0).default(0),
	}),
	/** Move to computer, last: the computer holds its own copy, so the cloud chat goes. */
	z.object({ op: z.literal("delete"), chatId: z.uuid() }),
]);
export type DeviceMoveRequest = z.infer<typeof deviceMoveRequest>;

/** Why a move step was refused (the computer shows the message and changes nothing). */
export const DEVICE_MOVE_REFUSALS = [
	"not-local-only",
	"no-consent",
	"not-found",
	"incomplete",
	"chat-exists",
	"no-project",
	"running",
	"refused",
	/** Move to computer: the cloud chat's latest work is not pushed, so it would be lost. */
	"not-pushed",
] as const;
export type DeviceMoveRefusal = (typeof DEVICE_MOVE_REFUSALS)[number];

export type DeviceMoveAnswer =
	| { readonly ok: true; readonly [key: string]: unknown }
	| {
			readonly ok: false;
			readonly code: DeviceMoveRefusal;
			readonly message: string;
	  };

export const deviceRegisterRequest = z.object({
	name: z.string().min(1).max(120).optional(),
	platform: z.string().max(32).optional(),
	version: z.string().max(64).optional(),
	running: z.number().int().min(0).max(64).default(0),
	/** What this computer offers (local-capabilities.ts): ids and folder paths, never a key. */
	capabilities: deviceCapabilitiesSchema.optional(),
	/** The computer's sealing public key (base64url, 32 bytes): where the transit queue seals to. */
	publicKey: z
		.string()
		.regex(/^[A-Za-z0-9_-]{43}$/)
		.optional(),
	/** The answer also says whether the person is asked before a paid key is used (paid-model.ts). */
	readPaidSetting: z.literal(true).optional(),
});

/** Largest JSON body an endpoint accepts (history is the bulk of it). */
export const TURN_BOX_MAX_BODY_BYTES = 8 * 1024 * 1024;
/** A box gzips a request body larger than this (a long chat's history). */
export const TURN_BOX_GZIP_ABOVE_BYTES = 256 * 1024;
/** Largest body the edge inflates a gzipped request to. */
export const TURN_BOX_MAX_INFLATED_BYTES = 64 * 1024 * 1024;
/** Largest history the edge returns (the turn's model messages and its own items); a bigger turn must be compacted first. */
export const TURN_BOX_MAX_HISTORY_BYTES = 16 * 1024 * 1024;
/**
 * A turn that is not a Claude Code turn and is claimed with more model
 * messages than this runs in its chat's Durable Object instead: it can still
 * grow during the turn within the limit above (a long Y² chat once had 8.5 MB
 * and failed on a box). The chat's items do not count (a box is sent the
 * turn's own), and a Claude Code turn is never held back by size.
 */
export const TURN_BOX_HANDOFF_HISTORY_BYTES = 8 * 1024 * 1024;
/**
 * A Claude Code turn's box is sent only this many of the last model messages
 * (its prompt is the user messages since the last answer and at most 40,000
 * characters of earlier text), whatever the chat's length.
 */
export const TURN_BOX_CLAUDE_MESSAGE_TAIL = 100;
/** Progress is sent at most this often (a Worker WebSocket message is not a billed request, and the chat's Durable Object is not on the path). */
export const TURN_BOX_PROGRESS_EVERY_MS = 500;
/**
 * The lease heartbeat goes over the box's socket (it ends in the edge Worker,
 * never the chat's Durable Object) this often; the lease lasts 45 s. The
 * answer carries Stop, so Stop reaches the box within this long.
 */
export const TURN_BOX_RENEW_EVERY_MS = 5_000;

// Messages and items are validated by the server's own writers; here only
// their shape (arrays of objects) and size are fixed.
const records = z.array(z.record(z.string(), z.unknown())).max(100_000);
const messages = records as unknown as z.ZodType<ModelMessage[]>;
const items = records as unknown as z.ZodType<SessionItem[]>;

/**
 * What a turn's commit answers: the notice, whether a push is pending and,
 * from a computer, the files the commit changed (bounded like the computer's
 * own report: 500 files, 60 KB of diff each).
 */
export const commitTurnResult = z
	.object({
		notice: z.string().max(4096).optional(),
		publish: z.boolean(),
		changes: z
			.array(
				z.strictObject({
					path: z.string().min(1).max(4096),
					change: z.enum(["add", "delete", "update"]),
					additions: z.number().int().min(0),
					deletions: z.number().int().min(0),
					preview: z
						.string()
						.max(60 * 1024)
						.nullable(),
					size: z.number().int().min(0).optional(),
				}),
			)
			.max(500)
			.optional(),
	})
	.nullable();

export type CommitTurnResult = z.infer<typeof commitTurnResult>;

export const turnIdentity = z.object({
	id: z.uuid(),
	session_id: z.uuid(),
	user_id: z.string().min(1).max(128),
	connection_id: z.string().nullable(),
	connection_revision: z.string(),
	model_id: z.string(),
	lease_id: z.uuid(),
	settings: z.unknown().optional(),
	failover: z.unknown().optional(),
	run_attempts: z.number().int().nonnegative().default(0),
});
export type TurnBoxTurnIdentity = z.infer<typeof turnIdentity>;

export const registerRequest = z.object({
	capacity: z.number().int().min(1).max(64),
	running: z.number().int().min(0).max(64),
	version: z.string().max(128).optional(),
	refreshIdentity: z.literal(true).optional(),
});
export const registerResponse = z.object({
	ok: z.literal(true),
	/**
	 * The program version published now: a box running another finishes its
	 * turns, takes no new ones and restarts on it (box-runner.ts).
	 */
	latestVersion: z.string().max(128).optional(),
	/**
	 * Only with `latestVersion` on a box running another program: whether this
	 * box may stop claiming and restart now. The edge approves one box at a
	 * time, so a deploy never takes every claimer away together (2026-11-27:
	 * 12 turns waited 45 s or more at deploys). Absent: restart as before.
	 */
	restartApproved: z.boolean().optional(),
	/**
	 * The origin addresses this box tries before the public Worker, in order
	 * (the private IP of a Node origin; docs/aws-origin-plan.md). Present in
	 * every answer once the edge has any configured; an empty list sends the
	 * box back to the Worker alone. Absent: the box keeps its own list. No
	 * address or region is fixed in code: this list is the configuration.
	 */
	origins: z.array(z.string().url().max(512)).max(4).optional(),
	/**
	 * Where this box asks for work, when that is not where its turns' calls go:
	 * waiting for a turn is most of an idle box's cost on the Worker. Heartbeats
	 * stay on `origins`, so an empty list here always reaches the box.
	 */
	claimOrigins: z.array(z.string().url().max(512)).max(4).optional(),
	identity: z
		.string()
		.max(1024)
		.regex(/^ytbi1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
		.optional(),
});
export const claimRequest = z.object({
	perUserLimit: z.number().int().min(1).max(64).optional(),
	/**
	 * A long poll: with nothing queued the edge keeps looking (every
	 * TURN_BOX_CLAIM_RECHECK_MS) for up to this long before answering 204, so
	 * an idle box makes one Worker request per wait instead of one per poll.
	 */
	waitMs: z.number().int().min(0).max(25_000).optional(),
});
/**
 * How often a long-polled claim looks at the queue again. A box keeps one poll
 * at a time (turn-dispatcher.ts), so this costs about 1000 / this queries a
 * second per box, and a new turn waits about half of it before a box sees it.
 * At 2 s the measured pickup was 1.8 to 3.3 s; 250 ms is about 4 queries a second per box.
 */
export const TURN_BOX_CLAIM_RECHECK_MS = 250;
/** The longest a box asks the edge to hold an empty claim. */
export const TURN_BOX_CLAIM_WAIT_MS = 20_000;
export const claimResponse = z.object({
	turn: turnIdentity,
	grant: z.string(),
	grantExpiresAt: z.number(),
});
export type TurnBoxClaimResponse = z.infer<typeof claimResponse>;

export const renewResponse = z.object({
	/** False: the lease is gone, cancelled or stale; the box must stop writing. */
	renewed: z.boolean(),
	cancelRequested: z.boolean().default(false),
	/** The chat's peer inbox holds something a step should see. */
	inbox: z.boolean().default(false),
	/** A message sent now waits for the running turn. Absent from an older edge; an older box ignores it. */
	sent: z.boolean().optional(),
	/** A replacement grant when the one presented is past half its life. */
	grant: z.string().optional(),
	grantExpiresAt: z.number().optional(),
});
export type TurnBoxRenewResponse = z.infer<typeof renewResponse>;

/**
 * A box never sends or receives the whole chat (docs/turn-runner-boxes.md,
 * "What crosses the wire"). `from` is the id of the turn's first item (the one
 * its row names, which the edge checks): `items` are the turn's own items,
 * the first being `from`'s, and the chat's earlier items stay in the database.
 * `messagesFrom` says how many saved messages precede `messages` (a Claude
 * Code turn is sent only the tail of a long history): the edge keeps those
 * and replaces the rest.
 */
const itemsFrom = z.string().min(1).max(256);
const messagesFrom = z.number().int().min(0).max(1_000_000);
export const checkpointRequest = z.object({
	messages,
	messagesFrom: messagesFrom.optional(),
	from: itemsFrom,
	items,
	failover: z.custom<TurnFailoverColumn>().optional(),
});
export const progressRequest = z.object({ from: itemsFrom, items });
export const finalizeRequest = z.object({
	state: z.enum(["completed", "failed", "cancelled"]),
	from: itemsFrom,
	items,
	messages: messages.optional(),
	messagesFrom: messagesFrom.optional(),
	/**
	 * The box's turn committed changes the edge still has to push (a draft
	 * pull request): the edge does it after the turn is settled, with its own
	 * GitHub and Freestyle credentials.
	 */
	publish: z.boolean().optional(),
	/**
	 * Token counts of a turn whose chat keeps its content on its computer:
	 * numbers only, for the Usage page (its items are not sent).
	 */
	usage: z
		.object({
			inputTokens: z.number().int().min(0),
			outputTokens: z.number().int().min(0),
			cacheReadTokens: z.number().int().min(0),
		})
		.optional(),
	/**
	 * A computer's helper turn: its report for its lead, made on the computer
	 * before the turn settled. The edge files it (and wakes the lead) once
	 * the turn is settled in this state.
	 */
	report: z
		.object({
			summary: z.string().min(1).max(200_000),
			eventType: z.enum(["completed", "failed"]),
		})
		.optional(),
	/**
	 * Why a turn server's turn failed (turnFailureCause: short plain words, no
	 * content). The edge records it and tells the owner; one that is not in
	 * that shape is dropped, never a reason to refuse the turn's ending.
	 */
	failure: z
		.string()
		.regex(/^[A-Za-z0-9_./-]{1,120}$/)
		.optional()
		.catch(undefined),
});
export const finalizeResponse = z.object({
	state: z.enum(["completed", "failed", "cancelled"]).nullable(),
});
/** The write was fenced (stale lease) or refused because the turn was stopped. */
export const writeResponse = z.object({
	ok: z.boolean(),
	reason: z.enum(["lease-lost", "cancelled"]).optional(),
});
export type TurnBoxWriteResponse = z.infer<typeof writeResponse>;

export const historyRequest = z.object({
	/** The version the box already holds; the edge answers `notModified`. */
	version: z.string().max(64).optional(),
});
export const historyResponse = z.union([
	z.object({ notModified: z.literal(true), version: z.string() }),
	z.object({
		notModified: z.literal(false).default(false),
		version: z.string(),
		messages,
		/** How many saved messages precede `messages` (0: all of them are here). */
		messagesFrom: messagesFrom.default(0),
		/** The id of the turn's first item (what `items` start at, and what every write names). */
		itemsFrom,
		/** The turn's own items, from `itemsFrom` to the end of the chat. */
		items,
	}),
]);
export type TurnBoxHistoryResponse = z.infer<typeof historyResponse>;

const tokenUsage = z.custom<ApiTokenUsage>(
	(value) => !!value && typeof value === "object",
);
export const suggestionRequest = z.object({
	itemId: z.string().min(1).max(200),
	apiUsage: tokenUsage.optional(),
	text: z.string().max(400).nullable(),
	usage: tokenUsage.nullable(),
});
export const reserveRequest = z.object({
	tokens: z.number().int().min(1).max(50_000_000),
});
export const reserveResponse = z.object({
	ok: z.boolean(),
	reason: z.enum(["lease-lost", "budget"]).optional(),
	message: z.string().optional(),
});
export const cancelResponse = z.object({ cancelRequested: z.boolean() });

export const errorResponse = z.object({
	error: z.enum([
		"unauthorized",
		"forbidden",
		"lease-lost",
		"cancelled",
		"too-large",
		"bad-request",
		"unavailable",
		"not-served",
	]),
});

/** Messages over the per-turn WebSocket (box <-> the chat's Durable Object). */
export const boxSocketMessage = z.discriminatedUnion("t", [
	/** Coalesced progress: the turn's own items from `from` (the latest replaces older ones). */
	z.object({
		t: z.literal("progress"),
		seq: z.number().int(),
		from: itemsFrom,
		items,
	}),
	z.object({ t: z.literal("renew"), seq: z.number().int() }),
	/** A Claude Code turn's MCP tools, for the edge to list to the run (claude-relay.ts). */
	z.object({
		t: z.literal("claude-tools"),
		seq: z.number().int(),
		definitions: z.array(z.unknown()).max(1000),
	}),
	/** The relayed calls the box has taken (it runs each once). */
	z.object({
		t: z.literal("claude-ack"),
		seq: z.number().int(),
		ids: z.array(z.string().min(1).max(64)).max(200),
	}),
	/** A relayed call's answer. */
	z.object({
		t: z.literal("claude-reply"),
		seq: z.number().int(),
		id: z.string().min(1).max(64),
		reply: z.object({
			text: z.string(),
			isError: z.boolean(),
			content: z.array(z.unknown()).max(1000).optional(),
		}),
	}),
]);
export type TurnBoxSocketMessage = z.infer<typeof boxSocketMessage>;
export const edgeSocketMessage = z.discriminatedUnion("t", [
	z.object({
		t: z.literal("ack"),
		seq: z.number().int(),
		ok: z.boolean(),
		inbox: z.boolean().optional(),
		/** To a renewal: a message sent now waits (as in `renewResponse`). */
		sent: z.boolean().optional(),
	}),
	z.object({ t: z.literal("cancel") }),
	z.object({ t: z.literal("lease-lost") }),
	/**
	 * One of the Claude Code run's MCP calls, relayed by the edge to the box
	 * running the turn (claude-relay.ts); sent again until the box acks it.
	 */
	z.object({
		t: z.literal("claude-call"),
		id: z.string().min(1).max(64),
		name: z.string().min(1).max(256),
		args: z.record(z.string(), z.unknown()),
		invocationId: z.string().max(256).optional(),
		timeoutMs: z.number().int().positive(),
		graceMs: z.number().int().nonnegative(),
	}),
]);
export type TurnBoxEdgeSocketMessage = z.infer<typeof edgeSocketMessage>;

/** Per-turn budget this slice is sized for (docs/turn-runner-boxes.md). */
export const TURN_BOX_REQUEST_BUDGET = {
	steps: 40,
	workerRequests: 100,
	durableObjectRequests: 10,
} as const;

/**
 * The helper (subagent) operations a box's agent tools reach through the
 * edge (`subagent` port, turn-box-subagent-port.ts): the members of
 * SubagentToolDeps that read or write the database or act on another VM.
 * Lead mode fusion's three (round start, sidekick state, retirement) are not
 * served: routing keeps fusion turns off boxes.
 */
export const SUBAGENT_PORT_DEPS = [
	"ancestors",
	"tree",
	"itemsOfKinds",
	"openTask",
	"saveSpec",
	"fork",
	"saveProviderRef",
	"mergeFork",
	"start",
	"routes",
	"modelChoices",
	"markFailed",
	"releaseStart",
	"takeReport",
	"message",
	"queueAfterTurn",
	"interrupt",
	"stop",
	"usageWindowsOpen",
] as const;
export type SubagentPortDep = (typeof SUBAGENT_PORT_DEPS)[number];

/**
 * The super agent's (Y²) operations a box's Y² tools reach through the edge
 * (`ySquared` port, turn-box-y-squared-port.ts): the members of the tools'
 * Deps that read the database, the project's crew or another thread.
 */
export const Y_SQUARED_PORT_DEPS = [
	"list",
	"metadata",
	"outcome",
	"canvas",
	"download",
	"send",
	"stop",
	"archive",
	"prOpen",
	"crewList",
	"crewThread",
	"crewReconcile",
	"crewNoteY2Sent",
	"crewSchedule",
	"models",
	"setModel",
	"place",
	"deviceChats",
	"cloudThreads",
	"setMachineSize",
	"changeMachine",
	"isYSquared",
	"threadExtras",
	"logDecisions",
	"superAgents",
	"claimThread",
	"messageAgent",
] as const;
export type YSquaredPortDep = (typeof Y_SQUARED_PORT_DEPS)[number];

const portText = z.string().min(1).max(512);
const portKey = z.string().min(1).max(256);
const optionalText = portText.nullable();

/**
 * The turn "ports" the edge serves to a box (docs/turn-runner-boxes.md, table
 * of dependencies): one endpoint, `POST /box/v1/port {op, args}`, lease-checked
 * like every other grant endpoint. The user, the chat and the turn are NEVER
 * arguments: the edge takes them from the grant, so a box can only reach its
 * own turn's data. What is not listed here is not served.
 */
export const boxPortArgs = {
	// Reads of the chat, its project and its user.
	sessionMetadata: z.object({ sessionId: z.uuid() }),
	sessionAncestors: z.object({}),
	importedSessions: z.object({ projectId: portText }),
	projectYMode: z.object({ projectId: portText }),
	/**
	 * A local chat's project secret values, for the computer running its turn
	 * (docs/local-execution.md): kept in its memory, passed to its commands.
	 * Refused to anything but a device holding the turn.
	 */
	deviceProjectSecrets: z.object({}),
	/**
	 * A push to the default branch the local guard refused
	 * (local-git-guard.ts): recorded as the git proxy records one in the
	 * cloud, for request_push_approval's card. Answers the recorded row.
	 */
	deviceRefusedPush: z.object({
		owner: portText,
		name: portText,
		branch: portText,
		oldId: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
		newId: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
	}),
	/** request_push_approval posted its card in this chat. */
	deviceMarkPushRequested: z.object({ requestId: z.uuid() }),
	/**
	 * save_project_secret in a local chat: a value the agent found on the
	 * user's computer, saved to the turn's own project (or the account).
	 * Refused to anything but a device holding the turn.
	 */
	deviceSaveSecret: z.object({
		scope: z.enum(["project", "account"]),
		name: portText,
		kind: portText,
		value: z.string().min(1).max(65_536),
	}),
	/**
	 * move_to_cloud (docs/design/local-first-chats.md, phase 5), from the
	 * computer running the chat, for this chat only: the item ids the server
	 * holds, the items it lacks (written from a position, never past the
	 * range), and the move itself (project, branch, the chat's new place).
	 */
	deviceMoveState: z.object({}),
	deviceMoveHistory: z.object({
		from: z.number().int().min(0),
		items: z.array(z.record(z.string(), z.unknown())).min(1).max(200),
	}),
	/** A move that failed after history was written: the chat goes back to its computer, content-free. */
	deviceMoveAbort: z.object({}),
	deviceMoveCommit: z.object({
		branch: portText,
		/** A repository the move created (owner/name): its project is made and linked. */
		repository: portText.optional(),
	}),
	/** The highest revision of a canvas title in the turn's own chat. */
	/** The connection WITHOUT its sealed credential. */
	modelConnection: z.object({ id: portKey }),
	/**
	 * A Codex subscription turn: the catalog row, effort and cache key the
	 * edge chose with the account's token (which never leaves the edge).
	 */
	codexSelection: z.object({
		modelId: portText,
		reasoning: portText.optional(),
		fast: z.boolean(),
		alternateContext: z.boolean(),
		cacheScopeId: portKey,
	}),
	/** Whether the account has a Codex sign-in the turn can use. */
	codexAuth: z.object({}),
	/**
	 * Where a device's turn works (docs/local-execution.md): its chat's folder
	 * on that device. Answered for device turns only.
	 */
	devicePlacement: z.object({}),
	/**
	 * The signed-in user's connected GitHub identity, name and email only (never
	 * a token), for the author of the commits a computer makes in its chat's
	 * worktree. Null when GitHub did not identify them. Device turns only.
	 */
	deviceCommitAuthor: z.object({}),
	/**
	 * The computer made the worktree of a chat that came from the cloud
	 * (adoptCloudBranch): the edge stops telling it to fetch the branch.
	 */
	deviceAdopted: z.object({}),
	/**
	 * The models of the computer this device turn runs on, for a lead that
	 * chooses a helper's model: the capabilities that computer reported
	 * (never a cloud model). Answered for device turns only.
	 */
	deviceModels: z.object({}),
	/**
	 * Several subscription accounts of one provider (subscription-accounts.ts):
	 * the edge puts the chat's pinned or Auto's account in use before a turn
	 * (`prepare`), or moves to the next one when the plan hit a limit
	 * (`rotate`). The owner and chat come from the turn, never from the box.
	 */
	subscriptionAccount: z.object({
		action: z.enum(["prepare", "rotate"]),
		provider: z.enum(["codex", "claude", "grok"]),
		reportedResetAt: z.number().finite().nullable().optional(),
	}),
	lifecycleContinuations: z.object({}),
	conversationPointCodeRef: z.object({ messageId: portKey }),
	verificationBaseline: z.object({ directory: z.string().max(4096) }),
	preparedCheckoutDirectory: z.object({ projectId: optionalText }),
	projectDerivedValue: z.object({ projectId: portText, key: portKey }),
	sessionDerivedValue: z.object({ key: portKey }),
	pluginSkillIndex: z.object({ projectId: optionalText }),
	pluginSkillBody: z.object({ installId: portText, skill: portText }),
	harnessVariant: z.object({}),
	/** The names and hints of the person's reply-block renderers (mods), never their files. */
	replyRenderers: z.object({}),
	isDevEvalUser: z.object({}),
	otherRunningTurnOnMachine: z.object({ vm: portText }),
	/** Secret NAMES and kinds only: never a value, an env file or a redaction list. */
	projectSecretNames: z.object({}),
	// Writes.
	savePreparedCheckoutDirectory: z.object({ directory: z.string().max(4096) }),
	saveSessionDerivedValue: z.object({ key: portKey, value: z.unknown() }),
	archiveContext: z.object({ messages }),
	cloudProjectReport: z.object({ items }),
	saveTaskResult: z.object({
		summary: z.string().max(100_000),
		eventType: z.enum(["completed", "failed"]),
	}),
	releaseHeldTaskEvents: z.object({}),
	enqueueTaskEvent: z.object({ eventId: portText.optional() }),
	/** Batched: the loop emits one event per tool and model call. */
	analytics: z.object({
		events: z
			.array(
				z.object({
					event: z.custom<ServerAnalyticsEvent>(
						(event) =>
							typeof event === "string" &&
							Object.hasOwn(serverAnalyticsEvents, event),
					),
					properties: z.record(z.string(), z.unknown()),
					identity: z.object({
						key: portKey,
						timestamp: z.number(),
						setOnce: z.record(z.string(), z.string()).optional(),
					}),
				}),
			)
			.min(1)
			.max(50),
	}),
	userHubNote: z.object({ topics: z.array(portText).max(32) }),
	// The turn ended on a card for the person: the project's crew hears it.
	crewWaiting: z.object({
		projectId: portText,
		ySquaredId: portText.nullable(),
		waitingOn: portText,
	}),
	// The chat's peer inbox: read, then accept what a checkpoint has saved.
	peerInboxRead: z.object({}),
	peerInboxAccept: z.object({ ids: z.array(portText).min(1).max(16) }),
	/**
	 * The edge writes the turn's project secrets (env file) onto the chat's
	 * VM with its own machines: the values never reach the box, which sends
	 * no argument.
	 */
	writeSecretsToVm: z.object({}),
	/**
	 * The edge writes the chat's attached files onto its VM with its own
	 * machines: a box holds no storage credential, so it cannot download
	 * them. The files are read from the turn's own user and chat, never from
	 * ids the box could point elsewhere (the sealed envelope binds both).
	 */
	writeAttachmentsToVm: z.object({
		attachments: z
			.array(messageAttachment)
			.min(1)
			// Every message's files: a long chat can hold many.
			.max(MESSAGE_ATTACHMENT_LIMITS.files * 64),
	}),
	/**
	 * The edge commits the turn's changes in the chat's checkout (the same
	 * `commitSessionTurn` the Durable Object calls). Answers null (nothing to
	 * commit for this chat) or the notice and whether a push is still pending;
	 * the push and pull request run at `finalize` (`publish`).
	 */
	commitTurn: z.object({ items }),
	/**
	 * The edge captures the code recovery point of a user message
	 * (`ensureConversationCodePoint`) on the chat's own VM (taken from the
	 * chat, never from the box); `cwd` is the checkout path the box read.
	 */
	ensureCodePoint: z.object({ messageId: portKey, cwd: z.string().max(4096) }),
	/**
	 * One helper operation of the turn's own agent tools. Every chat, VM and
	 * user it names is checked against the turn's own chat and its helpers
	 * (the edge's handler); records travel as ids and are reloaded there.
	 */
	subagent: z.object({
		dep: z.enum(SUBAGENT_PORT_DEPS),
		args: z.array(z.unknown()).max(8),
	}),
	/**
	 * Cross-chat memory for the turn's own chat (turn-box-memory-port.ts): the
	 * edge reads the memory repo, embeds, clones onto the chat's own VM and
	 * queues the save hook; the box applies the recalled parts. `wording` and
	 * `writer` are the harness variant's memory options.
	 */
	memory: z.object({
		op: z.enum([
			"init",
			"prepareVm",
			"releaseVm",
			"parts",
			"recordSaved",
			"afterTurn",
		]),
		wording: portText.optional(),
		writer: portText.optional(),
		vm: portText.nullable().optional(),
		scrub: z.boolean().optional(),
		cwd: z.string().max(4096).optional(),
		messages: messages.optional(),
		items: items.optional(),
	}),
	/**
	 * Plain git on the turn's own VM (turn-box-machine-git-port.ts): the edge
	 * mints the step's git proxy token and sets git up, or removes and
	 * revokes it. `vm` must be the chat's own.
	 */
	machineGit: z.object({
		op: z.enum(["prepareVm", "releaseVm"]),
		vm: portText.nullable().optional(),
	}),
	/**
	 * A tool the edge runs whole for the turn's own chat (turn-box-tool-port.ts):
	 * saving or describing a secret, asking for a push approval. `cwd` is the
	 * checkout path the box read (for counting the push's commits).
	 */
	remoteTool: z.object({
		tool: z.enum([
			"save_project_secret",
			"describe_secret",
			"request_push_approval",
			"save_project_environment",
		]),
		input: z.unknown(),
		cwd: z.string().max(4096).optional(),
	}),
	/**
	 * The chat's tool-call receipts (agent-task-command-receipts.ts), which
	 * keep a resumed step from running a journaled tool call twice.
	 */
	commandReceipt: z.object({
		op: z.enum(["claim", "complete", "renew", "retained"]),
		requestId: portText.optional(),
		requestIds: z.array(portText).max(64).optional(),
		response: z.record(z.string(), z.unknown()).optional(),
	}),
	/** The highest revision a canvas with this title has in the turn's chat. */
	canvasRevision: z.object({ title: z.string().min(1).max(200) }),
	/** The next route after this turn's route failed (planModelFailover on the turn's own row). */
	planFailover: z.object({
		reason: z.string().min(1).max(64),
		child: z.boolean(),
		allowCustom: z.boolean(),
	}),
	/** One of the super agent's tool operations (turn-box-y-squared-port.ts). */
	ySquared: z.object({
		dep: z.enum(Y_SQUARED_PORT_DEPS),
		args: z.array(z.unknown()).max(8),
	}),
	/** change_machine: the turn's agent grows its machine or a subagent's (own-machine.ts); chat and person come from the grant. */
	ownMachine: z.object({
		request: z.object({
			size: z.enum(OWN_MACHINE_SIZES),
			agent: z.string().min(1).max(40).optional(),
		}),
	}),
	/** change_model: the turn's agent changes its own model (own-model.ts); chat and person come from the grant, the choice is checked by whoever keeps the chat. */
	ownModel: z.object({
		request: z.object({
			model: z.string().min(1).max(300).optional(),
			reasoning: z.string().min(1).max(40).optional(),
			continue: z.boolean().optional(),
		}),
		/** What the asking turn runs with: a change of the level alone keeps the rest. */
		running: z.object({
			reasoning: z.string().min(1).max(40).optional(),
			speed: z.enum(["fast", "ultrafast"]).optional(),
			alternateContext: z.boolean().optional(),
		}),
	}),
	/** One read of another thread of the turn's project (read_thread); the edge takes the user, project and chat from the grant. */
	/** Without an id: the project's other threads. */
	peerThread: z.object({ id: portText.optional() }),
	/** wake_me in the turn's own chat (chat-wake.ts); the user and the chat come from the grant. */
	wakes: z.object({ input: wakeInput }),
	/** One message from the turn's chat to another thread of its project (message_thread); user, project and chat come from the grant. */
	peerSend: z.object({
		id: portText,
		text: z.string().min(1).max(8_000),
		mode: z.enum(["queue", "steer"]),
		/** Absent from an older box: a new exchange at hop 1. */
		exchangeId: z
			.string()
			.regex(/^[\w-]{1,64}$/)
			.optional(),
		hop: z.number().int().min(1).max(1_000).optional(),
	}),
	/** A helper's step count and its own helpers' token use (guardSubagentStep). */
	helperStep: z.object({ op: z.enum(["record", "descendantUsage"]) }),
	/**
	 * A helper's read-only memory (subagentMemory), run by the edge: whether
	 * there is any, one of its two read tools, or the parts its request gets.
	 */
	helperMemory: z.object({
		op: z.enum(["available", "tool", "attach"]),
		wording: portText.optional(),
		tool: z.enum(["search_memory", "read_memory"]).optional(),
		input: z.unknown().optional(),
		messages: messages.optional(),
		items: items.optional(),
	}),
	/** Push cards of this chat answered meanwhile, claimed once (gitPushRequests.claimUnnoticed). */
	pushNotices: z.object({}),
	/** The turn's MCP tools as data (names, descriptions, input schemas); credentials stay on the edge. */
	mcpListing: z.object({}),
	/** One MCP tool call, made by the edge on one of the turn's own servers. */
	mcpCall: z.object({ server: portText, tool: portText, input: z.unknown() }),
	/**
	 * A Claude Code turn on a box (turn-box-claude-port.ts): its runner box
	 * (chosen and signed for by the edge), the run's grant, the chat's Claude
	 * session record and transcripts, and the plan's status.
	 */
	claude: z.discriminatedUnion("op", [
		z.object({
			op: z.literal("runner"),
			reader: z.boolean(),
			ySquared: z.boolean(),
		}),
		z.object({
			op: z.literal("exec"),
			baseUrl: portText,
			command: z
				.string()
				.min(1)
				.max(256 * 1024),
			timeoutMs: z
				.number()
				.int()
				.positive()
				.max(15 * 60_000),
		}),
		z.object({
			op: z.literal("write"),
			baseUrl: portText,
			path: z.string().min(1).max(4096),
			contents: z.string().max(TURN_BOX_MAX_INFLATED_BYTES),
		}),
		z.object({
			op: z.literal("read"),
			baseUrl: portText,
			path: z.string().min(1).max(4096),
		}),
		z.object({ op: z.literal("disk"), baseUrl: portText }),
		z.object({ op: z.literal("grant") }),
		z.object({ op: z.literal("sessionRead") }),
		z.object({
			op: z.literal("sessionSave"),
			record: z.object({
				claudeSessionId: portText,
				transcriptPath: z.string().max(4096).nullable(),
				cwd: z.string().min(1).max(4096),
			}),
		}),
		z.object({
			op: z.literal("transcriptUpload"),
			claudeSessionId: portText,
			text: z.string().max(TURN_BOX_MAX_INFLATED_BYTES),
		}),
		z.object({
			op: z.literal("transcriptDownload"),
			path: z.string().min(1).max(4096),
		}),
		z.object({ op: z.literal("subscription") }),
	]),
} as const;
export type BoxPortOp = keyof typeof boxPortArgs;
export const boxPortOps = Object.keys(boxPortArgs) as BoxPortOp[];
export type BoxPortArgs<Op extends BoxPortOp> = z.infer<
	(typeof boxPortArgs)[Op]
>;

export const portRequest = z.object({
	op: z.string().min(1).max(64),
	args: z.unknown().optional(),
});
/** `result` is the port function's JSON result; `notServed`: the edge has no handler (yet). */
export const portResponse = z.object({
	ok: z.literal(true),
	result: z.unknown(),
});

/** A port call reached outside the grant's own turn, chat or project (answered 403). */
export class TurnBoxPortForbidden extends Error {
	/**
	 * `op` is the port (or the check that threw, on the edge); `check` is the
	 * edge's own check when the box learns of the refusal over the wire, so
	 * the message says why, not only which port.
	 */
	constructor(
		readonly op: string,
		readonly check?: string,
	) {
		const code = check ?? op;
		const why = TURN_BOX_REFUSAL_REASONS[code];
		super(
			`${op} is outside this turn's scope${code !== op ? ` (${code})` : ""}${
				why ? `: ${why}` : ""
			}.`,
		);
		this.name = "TurnBoxPortForbidden";
	}
}

/** What a refusing check means, in a clause (the model reads it, so it can act). */
const TURN_BOX_REFUSAL_REASONS: Readonly<Record<string, string>> = {
	"y2:session": "this chat is not a Y² that belongs to a project",
	"y2:not-y2": "this chat is not one of the project's Y²s",
	"y2:send:cloud-model":
		"a thread from a computer's Y² runs on one of that computer's own models, not a cloud model",
	"y2:send:folder":
		"this computer's Y² has no folder to start threads in; open a folder for it in the app",
	"y2:send:machines": "this edge has no cloud machines to send from",
	"y2:stop:machines": "this edge has no cloud machines to stop from",
	"y2:send:attachments": "an attachment was not in the expected shape",
	"y2:send:model": "no model was named for the thread",
	"y2:send:key": "the send had no idempotency key",
	"y2:send:text": "the message was empty or too long",
	"y2:send:computer":
		"the thread is not on this Y²'s own computer, on a local model",
};

/** The edge proxy's answer for an endpoint it does not call; the person reads UnsupportedEdgeModelEndpoint's words instead. */
export const MODEL_ENDPOINT_REFUSED = "That model endpoint is not allowed.";

/** Ours, not a provider's: the turn moved to another server or was settled. */
export const TURN_ACCESS_ENDED = "This turn's access ended.";
