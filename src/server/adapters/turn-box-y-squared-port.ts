import { parseLocalRouteId } from "#/domain/local-route";
import { incomingAttachments } from "#/domain/message-attachment";
import { harnessForModelId } from "#/domain/model-harness";
import { isProjectYSquared } from "#/domain/project-y-mode";
import {
	TurnBoxPortForbidden,
	type YSquaredPortDep,
} from "#/domain/turn-box-protocol";
import type { CrewRow } from "#/domain/y-squared-crew";
import type { WorkspaceMachines } from "../services/workspace-machines";
import {
	type YSquaredToolDeps,
	ySquaredToolDefaultDeps,
} from "../services/y-squared-tools";
import { agentSessionMetadataForOwner } from "./agent-sessions";
import type { ApiTurn } from "./api-turns";
import { chatPlacement, cloudThreadIds } from "./local-devices";
import { projectYMode } from "./y-mode";

/**
 * The edge's side of the `ySquared` port (docs/turn-runner-boxes.md, "The
 * super agent and helpers on a box"): a box runs the super agent's (Y²)
 * tools and reaches the database, the project's crew and the other threads
 * through here.
 *
 * The box is trusted with its own turn and nothing else: the turn's chat
 * must be its project's Y² chat; every user is the turn's user and every
 * project the chat's project; a thread named must be a root chat of that
 * project and not Y² itself; the crew is the chat's project's; a schedule is
 * always for this Y² chat; attachments are read from this chat only. The
 * edge's own machines carry sends and stops.
 */
export type TurnBoxYSquaredDeps = {
	readonly machines?: () => WorkspaceMachines;
	/** Test hooks (default: the product's). */
	readonly run?: YSquaredToolDeps;
	readonly owner?: typeof agentSessionMetadataForOwner;
	readonly yMode?: typeof projectYMode;
	/** Where a chat runs (default: the database). */
	readonly placement?: typeof chatPlacement;
	/** Which threads never ran on a computer (default: the database). */
	readonly cloudThreads?: typeof cloudThreadIds;
};

const text = (value: unknown, op: string, max = 512) => {
	if (typeof value !== "string" || !value || value.length > max)
		throw new TurnBoxPortForbidden(op);
	return value;
};
const record = (value: unknown, op: string) => {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new TurnBoxPortForbidden(op);
	return value as Record<string, unknown>;
};

/** Stands in for the cloud machines where there are none: using one says so. */
const NO_CLOUD_MACHINES = new Proxy(
	{},
	{
		get: (_target, property) =>
			property === "then"
				? undefined
				: () => {
						throw new Error(
							`A thread on a computer has no cloud machine (${String(property)}).`,
						);
					},
	},
) as WorkspaceMachines;

export async function ySquaredPort(
	turn: ApiTurn,
	dep: YSquaredPortDep,
	args: readonly unknown[],
	deps: TurnBoxYSquaredDeps = {},
): Promise<unknown> {
	const run = deps.run ?? ySquaredToolDefaultDeps;
	const user = turn.user_id;
	const self = await (deps.owner ?? agentSessionMetadataForOwner)(
		user,
		turn.session_id,
	);
	if (!self?.projectId || self.parentSessionId)
		throw new TurnBoxPortForbidden("y2:session");
	const project = self.projectId;
	const mode = await (deps.yMode ?? projectYMode)(user, project);
	if (!isProjectYSquared(mode, self.id))
		throw new TurnBoxPortForbidden("y2:not-y2");
	// A computer's Y²: it manages only threads on that computer, on its local
	// models. Read here from Y²'s own row, never taken from the box.
	const placementOf = deps.placement ?? chatPlacement;
	const mine = await placementOf(user, self.id);
	const computer =
		mine?.place === "device" && mine.deviceId
			? { deviceId: mine.deviceId, folder: mine.folder }
			: null;
	/** A thread a computer-placed Y² may send to: on its own computer, on a local model. */
	const sameComputer = async (chat: {
		id: string;
		listedModelId?: unknown;
	}) => {
		if (!computer) return;
		const there = await placementOf(user, chat.id);
		if (
			there?.place !== "device" ||
			there.deviceId !== computer.deviceId ||
			(typeof chat.listedModelId === "string" &&
				!parseLocalRouteId(chat.listedModelId))
		)
			throw new TurnBoxPortForbidden(`y2:${dep}:computer`);
	};
	const ownUser = (value: unknown) => {
		if (value !== user) throw new TurnBoxPortForbidden(`y2:${dep}:user`);
		return user;
	};
	const ownProject = (value: unknown) => {
		if (value !== project) throw new TurnBoxPortForbidden(`y2:${dep}:project`);
		return project;
	};
	/**
	 * A root thread of the project other than a Y² (on this computer, for a
	 * computer's Y²): read here, never taken from the box.
	 */
	const thread = async (value: unknown) => {
		const id = text(value, `y2:${dep}:thread`, 128);
		const chat = id === self.id ? null : await run.metadata(user, id);
		if (
			!chat ||
			chat.projectId !== project ||
			chat.parentSessionId ||
			chat.agentRole ||
			isProjectYSquared(mode, chat.id)
		)
			throw new TurnBoxPortForbidden(`y2:${dep}:thread`);
		if (computer) {
			const there = await placementOf(user, chat.id);
			if (there?.place !== "device" || there.deviceId !== computer.deviceId)
				throw new TurnBoxPortForbidden(`y2:${dep}:thread`);
		}
		return chat;
	};
	const machines = () => {
		if (deps.machines) return deps.machines();
		// A computer's Y² sends to threads on its computer, which touch no cloud
		// machine: an edge without any (the development one) still serves it.
		if (computer) return NO_CLOUD_MACHINES;
		throw new TurnBoxPortForbidden(`y2:${dep}:machines`);
	};
	// A computer's Y² has its own crew, keyed by its chat id; the cloud Y²'s is the project's.
	const crew = () => run.crew(computer ? self.id : project);
	// A Super agent the person added lists the project's crew like the primary,
	// but its wakes, schedules and send marks are its own crew's (super-agents.ts).
	const added = !computer && (mode?.added ?? []).includes(self.id);
	const wakeCrew = () => (added ? run.crew(self.id) : crew());
	switch (dep) {
		case "list":
			ownUser(args[0]);
			return run.list(user, ownProject(args[1]));
		case "metadata": {
			ownUser(args[0]);
			// The tools check the project themselves; answer only this project's chats.
			const chat = await run.metadata(user, text(args[1], dep, 128));
			return chat && chat.projectId === project ? chat : null;
		}
		case "outcome":
			ownUser(args[0]);
			return run.outcome(user, (await thread(args[1])).id);
		case "canvas":
			ownUser(args[0]);
			return run.canvas(
				user,
				(await thread(args[1])).id,
				text(args[2], dep, 200),
			);
		case "download":
			ownUser(args[0]);
			if (args[1] !== self.id) throw new TurnBoxPortForbidden("y2:download");
			return run.download(user, self.id, text(args[2], dep, 128));
		case "send": {
			const scope = record(args[0], dep);
			ownUser(scope.userId);
			ownProject(scope.projectId);
			const input = record(args[1], dep);
			const target =
				scope.createNew === true ? null : await thread(scope.sessionId);
			if (target) await sameComputer(target);
			const modelId = text(input.modelId, "y2:send:model", 256);
			// A new thread of a computer-placed Y²: on that computer, in its folder,
			// on a local model, whatever the box asks for.
			if (computer && !target && !parseLocalRouteId(modelId))
				throw new TurnBoxPortForbidden("y2:send:cloud-model");
			if (computer && !target && !computer.folder)
				throw new TurnBoxPortForbidden("y2:send:folder");
			const parsed =
				input.attachments === undefined
					? undefined
					: incomingAttachments.safeParse(input.attachments);
			if (parsed && !parsed.success)
				throw new TurnBoxPortForbidden("y2:send:attachments");
			const files = parsed?.data;
			return run.send(
				machines(),
				{
					userId: user,
					projectId: project,
					// A new thread takes Y²'s own harness; an existing one keeps its
					// own. A model chosen for the thread names its harness (the send
					// switches a chat between runtimes), so only those two are taken.
					harnessId: computer
						? "api"
						: scope.harnessId === "codex" || scope.harnessId === "api"
							? scope.harnessId
							: target
								? target.harness
								: self.harness,
					...(target
						? { sessionId: target.id, createNew: false }
						: { createNew: true }),
					...(!computer &&
					(scope.machineSize === "small" ||
						scope.machineSize === "medium" ||
						scope.machineSize === "large")
						? { machineSize: scope.machineSize }
						: {}),
				} as never,
				{
					text: text(input.text, "y2:send:text", 100_000),
					modelId,
					...(computer && !target && computer.folder
						? {
								localPlace: {
									deviceId: computer.deviceId,
									folder: computer.folder,
								},
							}
						: {}),
					idempotencyKey: text(input.idempotencyKey, "y2:send:key", 256),
					...(files ? { attachments: files } : {}),
					...(input.released === true ? { released: true } : {}),
					...(typeof input.variant === "string" && input.variant.length <= 64
						? { variant: input.variant }
						: {}),
					...(input.speed === "fast" || input.speed === "ultrafast"
						? { speed: input.speed }
						: {}),
					...(input.fast === true ? { fast: true } : {}),
				} as never,
			);
		}
		case "stop": {
			const scope = record(args[0], dep);
			ownUser(scope.userId);
			ownProject(scope.projectId);
			const target = await thread(scope.sessionId);
			return run.stop(machines(), {
				userId: user,
				projectId: project,
				sessionId: target.id,
				harnessId: target.harness,
				createNew: false,
			} as never);
		}
		case "archive": {
			ownUser(args[0]);
			await run.archive(user, (await thread(args[1])).id);
			return null;
		}
		case "threadExtras": {
			ownUser(args[0]);
			ownProject(args[1]);
			const ids = args[2];
			if (
				!Array.isArray(ids) ||
				ids.length > 100 ||
				!ids.every((id) => typeof id === "string" && id.length <= 64)
			)
				throw new TurnBoxPortForbidden("y2:threadExtras:ids");
			return run.threadExtras(user, project, ids);
		}
		case "logDecisions": {
			ownUser(args[0]);
			ownProject(args[1]);
			const rows = args[2];
			if (!Array.isArray(rows) || rows.length > 100)
				throw new TurnBoxPortForbidden("y2:logDecisions");
			// Only threads of this project, read here: never taken from the box.
			const checked = [];
			for (const row of rows) {
				const entry = record(row, "y2:logDecisions:row");
				const target = await thread(entry.sessionId);
				if (!["archived", "kept", "refused"].includes(String(entry.decision)))
					throw new TurnBoxPortForbidden("y2:logDecisions:decision");
				checked.push({
					sessionId: target.id,
					decision: entry.decision as "archived" | "kept" | "refused",
					code: text(entry.code, "y2:logDecisions:code", 64),
					reason: text(entry.reason, "y2:logDecisions:reason", 300),
					facts: record(entry.facts ?? {}, "y2:logDecisions:facts"),
				});
			}
			await run.logDecisions(user, project, checked);
			return null;
		}
		case "prOpen":
			ownUser(args[0]);
			return run.prOpen(user, ownProject(args[1]), text(args[2], dep, 400));
		case "place": {
			// Where one chat of the project runs (Y² itself included): no content.
			ownUser(args[0]);
			const id = text(args[1], dep, 128);
			const chat = id === self.id ? self : await run.metadata(user, id);
			if (!chat || chat.projectId !== project)
				throw new TurnBoxPortForbidden("y2:place:thread");
			const place = await placementOf(user, chat.id);
			return place?.place === "device"
				? { place: "device", deviceId: place.deviceId }
				: { place: "cloud" };
		}
		case "deviceChats": {
			// Which of these chats run on this computer: a computer's Y² reads and
			// manages only those. The computer is Y²'s own, read here.
			ownUser(args[0]);
			const ids = args[1];
			if (
				!Array.isArray(ids) ||
				ids.length > 500 ||
				!ids.every((id) => typeof id === "string" && id.length <= 128)
			)
				throw new TurnBoxPortForbidden("y2:deviceChats:ids");
			if (!computer) return [];
			return [...(await run.deviceChats(user, computer.deviceId, ids))];
		}
		case "cloudThreads": {
			// Which of these threads the cloud Y² may read: those of this account
			// and project that never ran on a computer. Every other id is left out,
			// and the box treats what is left out as private.
			ownUser(args[0]);
			const ids = args[1];
			if (
				!Array.isArray(ids) ||
				ids.length > 500 ||
				!ids.every((id) => typeof id === "string" && id.length <= 128)
			)
				throw new TurnBoxPortForbidden("y2:cloudThreads:ids");
			return (deps.cloudThreads ?? cloudThreadIds)(user, project, ids);
		}
		// The older turn servers' name for it; they take a plain yes or no.
		case "setMachineSize":
		case "changeMachine": {
			// Only a thread of the project, and never one on a computer.
			ownUser(args[0]);
			const size = args[2];
			if (
				computer ||
				(size !== "small" && size !== "medium" && size !== "large")
			)
				throw new TurnBoxPortForbidden(`y2:${dep}:size`);
			const target = await thread(args[1]);
			const change = await run.changeMachine?.(
				machines(),
				{
					userId: user,
					id: target.id,
					providerRef: target.providerRef,
					machineProvider: target.machineProvider,
					turnStatus: target.turnStatus,
				},
				size,
			);
			if (dep === "changeMachine") return change;
			return ["first-start", "grown", "same"].includes(change?.kind ?? "");
		}
		case "isYSquared": {
			// Whether one chat is a Y² of this project (read from the project's mode).
			ownUser(args[0]);
			return isProjectYSquared(mode, text(args[1], dep, 128));
		}
		case "models":
			ownUser(args[0]);
			ownProject(args[1]);
			return run.models(user, project, computer?.deviceId);
		case "setModel": {
			// Only a thread of the project (never Y²): the edge reads the thread itself.
			const change = record(args[0], dep);
			const target = await thread(change.sessionId);
			const modelId = text(change.modelId, "y2:setModel:model", 512);
			// The tools checked it; the edge does not take the box's word for it.
			await sameComputer(target);
			const choices = await run.models(user, project, computer?.deviceId);
			if (
				!choices.enabled ||
				!choices.models.some((model) => model.id === modelId && model.usable)
			)
				throw new TurnBoxPortForbidden("y2:setModel:model");
			return run.setModel({
				userId: user,
				projectId: project,
				sessionId: target.id,
				modelId,
				harness: harnessForModelId(modelId) ?? "api",
				...(typeof change.variant === "string" && change.variant.length <= 64
					? { variant: change.variant }
					: {}),
				...(change.speed === "fast" || change.speed === "ultrafast"
					? { speed: change.speed }
					: {}),
				line: text(change.line, "y2:setModel:line", 300),
				changeId: text(change.changeId, "y2:setModel:change", 200),
			});
		}
		case "crewList":
			return (await crew()?.list()) ?? null;
		case "crewThread":
			return (await crew()?.thread(text(args[0], dep, 128))) ?? null;
		case "crewReconcile": {
			const rows = args[0];
			if (!Array.isArray(rows) || rows.length > 500)
				throw new TurnBoxPortForbidden("y2:crewReconcile");
			await crew()?.reconcile(rows as CrewRow[]);
			return null;
		}
		case "crewNoteY2Sent": {
			const id = args[0] == null ? null : (await thread(args[0])).id;
			await crew()?.noteY2Sent?.(id);
			if (added) await wakeCrew()?.noteY2Sent?.(id);
			return null;
		}
		case "superAgents":
			ownUser(args[0]);
			return (await run.superAgents?.(user, ownProject(args[1]))) ?? [];
		case "messageAgent": {
			const message = record(args[0], dep);
			ownUser(message.userId);
			ownProject(message.projectId);
			// Always from this Super agent; the target is checked where the database is.
			if (message.fromId !== self.id)
				throw new TurnBoxPortForbidden("y2:messageAgent:from");
			if (!run.messageAgent)
				return "Other Super agents cannot be reached from here.";
			return run.messageAgent({
				machines: machines(),
				userId: user,
				projectId: project,
				fromId: self.id,
				toId: text(message.toId, "y2:messageAgent:to", 128),
				text: text(message.text, "y2:messageAgent:text", 20_000),
				exchangeId: text(message.exchangeId, "y2:messageAgent:exchange", 64),
				hop:
					typeof message.hop === "number" && Number.isInteger(message.hop)
						? message.hop
						: 1,
				idempotencyKey: text(
					message.idempotencyKey,
					"y2:messageAgent:key",
					256,
				),
			});
		}
		case "claimThread": {
			ownUser(args[0]);
			const target = await thread(args[1]);
			// Only for itself, and only an added agent claims (the primary's are the project's).
			if (args[2] !== self.id) throw new TurnBoxPortForbidden("y2:claim");
			if (added) await run.claimThread?.(user, target.id, self.id);
			return null;
		}
		case "crewSchedule": {
			const client = wakeCrew();
			if (!client?.schedule) return null;
			// Always this Y² chat's own schedule, whatever the box names.
			return client.schedule(args[0], { userId: user, ySquaredId: self.id });
		}
		default: {
			const never: never = dep;
			throw new TurnBoxPortForbidden(String(never));
		}
	}
}
