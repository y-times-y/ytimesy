import { isDevelopmentEnvironment } from "./development-environment";
import { TURN_BOX_HANDOFF_HISTORY_BYTES } from "./turn-box-protocol";

/**
 * Where a queued turn runs: a Node process (a turn runner box), its chat's
 * Durable Object, or the user's own computer (`device`, a local chat:
 * docs/local-execution.md). `device` is never configured: a chat placed on a
 * device has all its turns routed there.
 */
export type TurnExecutor = "node" | "durable-object" | "device";

export function configuredTurnExecutor(
	value: string | undefined,
): TurnExecutor {
	if (value === undefined || value === "node") return "node";
	if (value === "durable-object") return value;
	throw new Error("Invalid model turn executor selection.");
}

/**
 * The users whose local chats may run on their own computers
 * (YTIMESY_LOCAL_DEVICES: comma separated ids; "*" is everyone). Separate
 * from the box flag: a device holds no fleet secret and runs only its user's
 * turns.
 */
export function localDeviceUsers(value: string | undefined) {
	return boxTurnUsers(value);
}

export function localDevicesEnabledFor(
	userId: string,
	value: string | undefined = process.env.YTIMESY_LOCAL_DEVICES,
) {
	const users = localDeviceUsers(value);
	return users.has("*") || users.has(userId);
}

/**
 * The users on the local-first rollout (YTIMESY_LOCAL_FIRST, the same flag the
 * desktop app reads): `*` or comma separated user ids; unset or blank, nobody.
 * On the server it gates what changes behaviour for chats: live reads from
 * other devices, the sealed transit queue, the sidebar filter for computers
 * that are off, and the plain refusal when such a chat is opened.
 */
export function localFirstEnabledFor(
	userId: string,
	value: string | undefined = process.env.YTIMESY_LOCAL_FIRST,
) {
	const users = boxTurnUsers(value);
	return users.has("*") || users.has(userId);
}

/**
 * The users on the local-only rollout (YTIMESY_LOCAL_ONLY,
 * docs/design/local-only-chats.md): `*` or comma separated user ids; unset or
 * blank, nobody. For these users a send from the app's own window runs its
 * whole turn on the computer with no server record. It is an addition to
 * local-first: the server answers on only for a user who is on both.
 */
export function localOnlyEnabledFor(
	userId: string,
	value: string | undefined = process.env.YTIMESY_LOCAL_ONLY,
) {
	const users = boxTurnUsers(value);
	return users.has("*") || users.has(userId);
}

/** The users whose API turns may run on the turn runner boxes (comma separated ids; "*" is everyone). */
export function boxTurnUsers(value: string | undefined): ReadonlySet<string> {
	return new Set(
		(value ?? "")
			.split(",")
			.map((id) => id.trim())
			.filter(Boolean),
	);
}

/**
 * Where a new turn runs. The boxes take it only when the deployment runs
 * turns in Durable Objects, the user is enabled for boxes, the turn is an API
 * connection's (not a Codex or Claude subscription's), and a box was seen
 * lately: with none, the turn runs in its chat's object as before, so a
 * down fleet never strands a turn.
 */
export function chooseTurnExecutor(input: {
	readonly configured: TurnExecutor;
	readonly userId: string;
	readonly boxUsers: ReadonlySet<string>;
	readonly eligible: boolean;
	readonly boxAlive: boolean;
}): TurnExecutor {
	if (input.configured !== "durable-object") return input.configured;
	const enabled = input.boxUsers.has("*") || input.boxUsers.has(input.userId);
	return enabled && input.eligible && input.boxAlive
		? "node"
		: input.configured;
}

/** A helper's turn when its lead is on a computer but the helper itself is not. */
export const HELPER_OF_LOCAL_CHAT_REFUSAL =
	"This chat belongs to a chat on your computer, so it runs there with a model from This computer, never in the cloud.";

/**
 * Where a send's turn runs when local models or a computer are involved
 * (docs/local-execution.md): a local model's turn runs only on the computer
 * its chat is placed on, a chat on a computer takes only local models, and a
 * local model is never queued for a chat's object or a box (no login there).
 * Null for a cloud model in a cloud chat: the usual choice applies. Throws
 * the sentence the person sees.
 */
export function localTurnExecutor(input: {
	readonly local: boolean;
	readonly place: {
		readonly executionPlace: "cloud" | "device" | null;
		readonly deviceId: string | null;
	};
}): { executor: "device"; deviceId: string } | null {
	const onDevice = input.place.executionPlace === "device";
	if (onDevice !== input.local)
		throw new Error(
			onDevice
				? "This chat runs on your computer: pick a model from This computer."
				: "Models on your computer run only in chats on that computer.",
		);
	if (!onDevice) return null;
	if (!input.place.deviceId)
		throw new Error(
			"The computer this chat ran on was removed. Move the chat to the cloud to continue.",
		);
	return { executor: "device", deviceId: input.place.deviceId };
}

/**
 * Whether a chat's history (its base turn's messages as JSON text, counted in
 * the database) is small enough to send to a box. A longer one is queued for
 * its chat's object: a box would claim it, find it too long and hand it back,
 * and every claim and the object's own load read the row in full.
 *
 * A Claude Code turn always fits: its prompt is the last messages, and the
 * `claude` process keeps its own session on the VM, so the box is sent a
 * bounded tail of the messages (`TURN_BOX_CLAUDE_MESSAGE_TAIL`) and the turn's
 * own items, never the chat.
 */
export function historyFitsBox(bytes: number | undefined, claudeCode = false) {
	return (
		claudeCode || bytes === undefined || bytes <= TURN_BOX_HANDOFF_HISTORY_BYTES
	);
}

/**
 * What keeps one turn off the boxes even though its user is enabled
 * (docs/turn-runner-boxes.md, "Routing"). Decided when the turn is queued,
 * from facts read about its chat; null means the box may run it.
 *
 * - `subagent`: a child chat without a role (a side chat); helpers with a
 *   role run on boxes.
 * - `evaluation`: harness evaluation runs stay in Durable Objects.
 * - `lead-fusion`: harness variant lead=fusion; its sidekick's round, state
 *   and retirement are not served to a box.
 *
 * Runtime secrets no longer keep a turn off a box: the edge writes the
 * project's secrets file onto the VM and the VM redacts its own output
 * (turn-box-vm-routes.ts `ensure`, vm-secret-redaction.ts); only a VM that
 * cannot redact (no python3, an unreadable env file) hands the turn back.
 *
 * A project's Y² chat and helpers with a role run on boxes (their tools and
 * reports go through the edge: turn-box-y-squared-port.ts,
 * turn-box-helper-port.ts).
 */
export type BoxTurnBlock =
	| "subagent"
	| "evaluation"
	| "lead-fusion"
	| "ec2-machine";

export function boxTurnBlock(facts: {
	readonly subagent: boolean;
	readonly evaluation: boolean;
	readonly ySquared?: boolean;
	/** Harness variant lead=fusion (its sidekick work is not served to a box). */
	readonly leadFusion?: boolean;
	/**
	 * The chat's machine is an EC2 one, which grants a box no identity: the
	 * box would start the turn, send its first model request, then hand it
	 * back to be started again (production, week to 2026-12-29: 298 turns).
	 */
	readonly ec2Machine?: boolean;
}): BoxTurnBlock | null {
	if (facts.subagent) return "subagent";
	if (facts.evaluation) return "evaluation";
	if (facts.leadFusion) return "lead-fusion";
	if (facts.ec2Machine && !facts.ySquared) return "ec2-machine";
	return null;
}

/**
 * Development only (`YTIMESY_LOCAL_TURNS=1` on a development server, never a
 * production build): a Y² turn, which needs no machine, runs in this Node
 * process instead of on the deployed edge, so new turn code can be tried on
 * localhost without deploying (src/server/jobs/local-turn.ts).
 */
export function localTurnsEnabled(
	env: {
		readonly YTIMESY_LOCAL_TURNS?: string;
		readonly YTIMESY_ENVIRONMENT?: string;
		readonly NODE_ENV?: string;
	} = process.env,
): boolean {
	return (
		env.YTIMESY_LOCAL_TURNS === "1" &&
		isDevelopmentEnvironment(env) &&
		env.NODE_ENV !== "production"
	);
}
