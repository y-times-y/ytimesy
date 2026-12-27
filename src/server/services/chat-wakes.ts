import { createHash, randomBytes } from "node:crypto";
import { Effect } from "effect";
import { readBoundedRequestBody } from "#/domain/bounded-request-body";
import {
	CHAT_WAKE_LIMITS,
	chatWakeKey,
	chatWakeMessage,
	chatWakeQueueText,
	commandWakeRefusal,
	describeWakeTrigger,
	parseWakeCreate,
	WAKE_COMMAND_ALLOWED,
	type WakeDraft,
	type WakeInput,
	wakeListText,
} from "#/domain/chat-wake";
import { githubWakeEvent } from "#/domain/github-wake-event";
import { helperWasStopped } from "#/domain/helper-wait";
import { wakeMessageId } from "#/domain/pull-request-wake";
import { formatLocal } from "#/domain/y-squared-proactive";
import { agentSessionMetadataForOwner } from "../adapters/agent-sessions";
import {
	activeWakes,
	cancelWake,
	chatRepositories,
	claimDueWakes,
	createWake,
	holdGithubEvent,
	holdWebhookCall,
	settleWake,
	type WakeFire,
	type WakeOutcome,
	wakeTimezone,
} from "../adapters/chat-wakes";
import { authorizedRepository } from "../adapters/github";
import { installationEvents } from "../adapters/github/installation-events";
import { commandWakesOfTree } from "../adapters/helper-waits";
import { githubAccessToken } from "../auth/github-connection";
import { enqueueChatWakes } from "../jobs/queue";
import { backgroundCommandMaxSeconds } from "./api-command-scope";
import { releaseStrandedHelpers } from "./helper-waits";
import { sendComposerMessage } from "./queued-user-messages";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * A cloud chat's wakes (src/domain/chat-wake.ts): what the agent's tool asks
 * for, what comes in from GitHub and private addresses, and the turns they
 * cause. Payloads, tokens and addresses are never logged.
 */

export const WAKE_WEBHOOK_PATH = "/api/wake";

const tokenHash = (token: string) =>
	createHash("sha256").update(token).digest("hex");

type Scope = { readonly userId: string; readonly sessionId: string };

/** A repository the person's own GitHub sign-in can no longer reach, as opposed to GitHub being down. */
async function repositoryRefusal(
	userId: string,
	repository: { installationId: number; repositoryId: number },
): Promise<string | null> {
	try {
		await authorizedRepository(
			await githubAccessToken(userId),
			repository.installationId,
			repository.repositoryId,
		);
		return null;
	} catch (error) {
		if (error instanceof Response && error.status < 500)
			return "The person's GitHub sign-in has no access to the repository.";
		throw error;
	}
}

async function repositoryForWake(
	scope: Scope,
	filter: { readonly event: string; readonly repository?: string },
): Promise<
	| { ok: true; repositoryId: number; fullName: string }
	| { ok: false; error: string }
> {
	const repositories = await chatRepositories(scope.userId, scope.sessionId);
	const names = repositories.map((entry) => entry.fullName).join(", ");
	if (!repositories.length)
		return {
			ok: false,
			error: "This chat's project has no GitHub repository.",
		};
	const wanted = filter.repository?.toLowerCase();
	const [chosen, ...others] = wanted
		? repositories.filter((entry) => entry.fullName.toLowerCase() === wanted)
		: repositories;
	if (!chosen)
		return {
			ok: false,
			error: `${filter.repository} is not one of this project's repositories: ${names}.`,
		};
	if (others.length)
		return {
			ok: false,
			error: `This project has several repositories; name one: ${names}.`,
		};
	const refusal = await repositoryRefusal(scope.userId, chosen);
	if (refusal) return { ok: false, error: refusal };
	const received =
		process.env.YTIMESY_PR_REPAIR_ENABLED === "1"
			? await installationEvents(chosen.installationId)
			: [];
	if (!received.includes(filter.event))
		return {
			ok: false,
			error: `ytimesy does not receive ${filter.event} events from GitHub${received.length ? `; it receives ${received.join(", ")}` : ""}. Wait for it with a command that checks (such as gh run watch), or with a time.`,
		};
	return { ok: true, ...chosen };
}

function createdText(input: {
	readonly id: string;
	readonly draft: WakeDraft;
	readonly timezone: string;
	readonly place: string | null;
	readonly address: string | null;
}) {
	const { draft, timezone } = input;
	return [
		`You wake up for ${draft.reason} (id ${input.id}): ${describeWakeTrigger(draft.trigger)}${input.place ? ` in ${input.place}` : ""}.`,
		draft.dueAt === null
			? null
			: `Next: ${formatLocal(draft.dueAt, timezone)} (${timezone}).`,
		draft.expiresAt === null
			? null
			: `It ends ${formatLocal(draft.expiresAt, timezone)} (${timezone}).`,
		input.address
			? `Address, shown only now: ${input.address}\nAny POST to it wakes you. Whoever has it can wake you, so give it only to that service.`
			: null,
	]
		.filter(Boolean)
		.join("\n");
}

/** The wake tool for a cloud chat, everything but its command trigger (chat-wake-tool.ts). */
export async function answerWakeCall(
	input: Scope & { readonly input: WakeInput; readonly now?: number },
): Promise<string> {
	const { userId, sessionId, input: asked, now = Date.now() } = input;
	const saved = await wakeTimezone(userId);
	if (asked.action === "list")
		return wakeListText(await activeWakes(userId, sessionId), saved ?? "UTC");
	if (asked.action === "cancel")
		return asked.id &&
			(await cancelWake({ userId, sessionId, id: asked.id, now }))
			? "Cancelled."
			: "No active wake of this chat has that id.";
	const parsed = parseWakeCreate(asked, { now, timezone: saved });
	if (!parsed.ok) return `Not created. ${parsed.error}`;
	// The command itself is started on the chat's machine, by the agent's own turn.
	if (parsed.kind === "command")
		return (
			commandWakeRefusal(
				await commandWakesOfTree({
					userId,
					sessionId,
					now,
					maxSeconds: backgroundCommandMaxSeconds(),
				}),
			) ?? WAKE_COMMAND_ALLOWED
		);
	const { draft } = parsed;
	const timezone =
		draft.trigger.kind === "time" ? draft.trigger.timezone : (saved ?? "UTC");
	const repository =
		draft.trigger.kind === "github"
			? await repositoryForWake(input, draft.trigger.filter)
			: null;
	if (repository && !repository.ok) return `Not created. ${repository.error}`;
	// Hex: log redaction recognizes it as an id in a request's URL.
	const token =
		draft.trigger.kind === "webhook" ? randomBytes(32).toString("hex") : null;
	const made = await createWake({
		userId,
		sessionId,
		draft,
		timezone,
		repositoryId: repository?.repositoryId ?? null,
		tokenHash: token && tokenHash(token),
		now,
	});
	if (!made.ok) return `Not created. ${made.error}`;
	return createdText({
		id: made.id,
		draft,
		timezone,
		place: repository?.fullName ?? null,
		address:
			token &&
			`${process.env.APP_URL ?? "http://localhost:3000"}${WAKE_WEBHOOK_PATH}/${token}`,
	});
}

/**
 * The event is already kept, and the minute job delivers it in any case: a job
 * runner that cannot be reached now must not refuse the event to its sender.
 */
const deliverSoon = () =>
	enqueueChatWakes().catch(() =>
		console.warn("A wake's delivery was not started at once."),
	);

/** A signed GitHub delivery, given to the wakes that wait for it; how many there were. */
export async function receiveGithubWakeEvent(input: {
	readonly event: string;
	readonly deliveryId: string;
	readonly payload: unknown;
	readonly now?: number;
}) {
	const event = githubWakeEvent(input.event, input.payload);
	// ytimesy's own comments, or an agent would wake itself by answering.
	if (!event || event.viaAppId === Number(process.env.GITHUB_APP_ID)) return 0;
	const held = await holdGithubEvent({
		event,
		key: input.deliveryId,
		now: input.now ?? Date.now(),
	});
	if (held) await deliverSoon();
	return held;
}

/** The sender's own id for a delivery, so its retries count once; else the same body within a minute does. */
function callKey(request: Request, body: string, now: number) {
	const named = [
		"webhook-id",
		"x-github-delivery",
		"idempotency-key",
		"x-request-id",
	]
		.map((name) => request.headers.get(name))
		.find(Boolean);
	return tokenHash(named ?? `${Math.floor(now / 60_000)}:${body}`);
}

/** A POST to a wake's private address. An unknown, ended or malformed address all look the same. */
export async function receiveWebhookWake(
	request: Request,
	token: string,
	now = Date.now(),
) {
	const unknown = () => new Response("Not found", { status: 404 });
	if (!/^[a-f0-9]{64}$/.test(token)) return unknown();
	let body: string;
	try {
		body = await readBoundedRequestBody(
			request,
			CHAT_WAKE_LIMITS.webhookBodyBytes,
		);
	} catch (error) {
		return new Response("Invalid request body", {
			status: error instanceof RangeError ? 413 : 400,
		});
	}
	const kept = body.replaceAll("\u0000", "");
	const outcome = await holdWebhookCall({
		tokenHash: tokenHash(token),
		key: callKey(request, body, now),
		title: "A call came in",
		body:
			kept.length > CHAT_WAKE_LIMITS.webhookKeptCharacters
				? `${kept.slice(0, CHAT_WAKE_LIMITS.webhookKeptCharacters)}\n[cut: ${kept.length} characters in all]`
				: kept || "(no body)",
		now,
	});
	if (outcome === "unknown") return unknown();
	if (outcome === "too-many")
		return new Response("Too many calls", {
			status: 429,
			headers: { "retry-after": "60" },
		});
	await deliverSoon();
	return Response.json({ accepted: true }, { status: 202 });
}

/** Everything checked when the wake was made is checked again: days may have passed. */
async function sendFire(
	machines: WorkspaceMachines,
	fire: WakeFire,
): Promise<{ sent: true } | { sent: false; problem: string; final: true }> {
	const stop = (problem: string) =>
		({ sent: false, problem, final: true }) as const;
	const chat = await agentSessionMetadataForOwner(fire.userId, fire.sessionId);
	if (!chat) return stop("The chat is gone.");
	if (helperWasStopped(chat)) return stop("The helper was stopped.");
	if (!chat.listedModelId) return stop("The chat has no model.");
	if (fire.repositoryId !== null) {
		const repository = (
			await chatRepositories(fire.userId, fire.sessionId)
		).find((entry) => entry.repositoryId === fire.repositoryId);
		if (!repository) return stop("The repository left the project.");
		const refusal = await repositoryRefusal(fire.userId, repository);
		if (refusal) return stop(refusal);
	}
	await Effect.runPromise(
		sendComposerMessage(
			machines,
			{
				userId: fire.userId,
				projectId: chat.projectId,
				sessionId: chat.id,
				harnessId: chat.harness,
				createNew: false,
			},
			{
				text: chatWakeQueueText(
					fire.id,
					fire.fire,
					chatWakeMessage({
						wake: fire,
						fire,
						events: fire.events,
						moreEvents: fire.moreEvents,
						timezone: fire.timezone,
						helper: !!chat.agentRole,
					}),
				),
				sentBy: "wake",
				modelId: chat.listedModelId,
				idempotencyKey: wakeMessageId(chatWakeKey(fire.id, fire.fire)),
			},
		),
	);
	return { sent: true };
}

/** Wakes every chat whose time came or whose event happened. */
export async function deliverChatWakes(
	machines: WorkspaceMachines,
	now = Date.now(),
) {
	for (const fire of await claimDueWakes({ now })) {
		const outcome: WakeOutcome = await sendFire(machines, fire).then(
			(result) => ({ ...result, now }),
			(error: unknown) => {
				console.warn("A chat could not be woken.", {
					wakeId: fire.id,
					error: error instanceof Error ? error.name : "unknown",
				});
				return { sent: false, problem: "The chat could not be woken.", now };
			},
		);
		await settleWake(fire, outcome);
	}
	await releaseStrandedHelpers(machines);
}
