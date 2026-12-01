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
 */
export function historyFitsBox(bytes: number | undefined) {
	return bytes === undefined || bytes <= TURN_BOX_HANDOFF_HISTORY_BYTES;
}

/**
 * What keeps one turn off the boxes even though its user is enabled
 * (docs/turn-runner-boxes.md, "Routing"). Decided when the turn is queued,
 * from facts read about its chat; null means the box may run it.
 *
 * - `subagent`: a child chat without a role (a side chat); helpers with a
 *   role run on boxes.
 * - `evaluation`: harness evaluation runs stay in Durable Objects.
 * - `runtime-secrets`: the project (or the user's account) holds a
 *   runtime-kind secret. `vm/ensure` answers 403 `secrets` for those unless
 *   YTIMESY_TURN_BOX_SECRETS=1 (or the Claude runner's
 *   YTIMESY_CLAUDE_BOX_TOOLS_SECRETS=1); then the VM redacts its own output.
 * - `lead-fusion`: harness variant lead=fusion; its sidekick's round, state
 *   and retirement are not served to a box.
 *
 * A project's Y² chat and helpers with a role run on boxes (their tools and
 * reports go through the edge: turn-box-y-squared-port.ts,
 * turn-box-helper-port.ts).
 */
export type BoxTurnBlock =
	| "subagent"
	| "evaluation"
	| "runtime-secrets"
	| "fresh-machine-secrets"
	| "lead-fusion";

/** Whether turn boxes may run chats whose project or account holds runtime secrets. */
export function turnBoxSecretsAllowed(env: {
	readonly YTIMESY_TURN_BOX_SECRETS?: string;
	readonly YTIMESY_CLAUDE_BOX_TOOLS_SECRETS?: string;
}) {
	return (
		env.YTIMESY_TURN_BOX_SECRETS === "1" ||
		env.YTIMESY_CLAUDE_BOX_TOOLS_SECRETS === "1"
	);
}

export function boxTurnBlock(
	facts: {
		readonly subagent: boolean;
		readonly evaluation: boolean;
		readonly hasRuntimeSecrets: boolean;
		readonly ySquared?: boolean;
		/** Harness variant lead=fusion (its sidekick work is not served to a box). */
		readonly leadFusion?: boolean;
		/**
		 * The chat has no machine yet (its first turn). A box would boot one,
		 * find it cannot redact the runtime secrets and hand the turn to the
		 * chat's object, which queues and locks all over again: with runtime
		 * secrets the turn goes to the object at once.
		 */
		readonly freshMachine?: boolean;
	},
	env: {
		readonly YTIMESY_TURN_BOX_SECRETS?: string;
		readonly YTIMESY_CLAUDE_BOX_TOOLS_SECRETS?: string;
	} = process.env,
): BoxTurnBlock | null {
	if (facts.subagent) return "subagent";
	if (facts.evaluation) return "evaluation";
	if (facts.leadFusion) return "lead-fusion";
	if (facts.hasRuntimeSecrets && !turnBoxSecretsAllowed(env))
		return "runtime-secrets";
	if (facts.hasRuntimeSecrets && facts.freshMachine)
		return "fresh-machine-secrets";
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
