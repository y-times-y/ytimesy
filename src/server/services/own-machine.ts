import { WorkspaceId } from "#/domain/ids";
import {
	NOT_CONFIRMED,
	type OwnMachineAnswer,
	type OwnMachineRequest,
	worksOnParentMachine,
} from "#/domain/own-machine";
import { subagentTree } from "#/domain/subagent-tree";
import {
	type AgentSessionRecord,
	agentSessionMetadataForOwner,
} from "../adapters/agent-sessions";
import { chatPlacement } from "../adapters/local-devices";
import {
	subagentTree as loadSubagentTree,
	subagentAncestors,
} from "../adapters/subagents";
import type { WorkspaceMachines } from "./workspace-machines";

type Session = Pick<
	AgentSessionRecord,
	| "id"
	| "parentSessionId"
	| "agentRole"
	| "taskPlacement"
	| "agentFork"
	| "providerRef"
>;

type Deps = {
	readonly session: (userId: string, id: string) => Promise<Session | null>;
	/** A direct subagent of `parentId`, by the id its lead calls it. */
	readonly child: (
		userId: string,
		parentId: string,
		label: string,
	) => Promise<Session | null>;
	readonly placeOf: (
		userId: string,
		id: string,
	) => Promise<{ readonly place: string } | null>;
};

const live: Deps = {
	session: agentSessionMetadataForOwner,
	child: async (userId, parentId, label) => {
		const root =
			(await subagentAncestors(userId, parentId)).at(-1)?.id ?? parentId;
		const node = subagentTree(
			root,
			await loadSubagentTree(userId, root),
			Date.now(),
		).nodes.find(
			(entry) => entry.label === label && entry.parentId === parentId,
		);
		return node ? agentSessionMetadataForOwner(userId, node.id) : null;
	},
	placeOf: chatPlacement,
};

const kept = (reason: string): OwnMachineAnswer => ({ changed: false, reason });

/**
 * change_machine, where the chat is kept. A shared machine is its owner's,
 * whoever asks, and the machine only ever grows, so agents that ask at once
 * cannot undo each other (growAdmittedVm decides under the machine's lease).
 *
 * The thread's saved size (machine_size) is not touched: it stays what a
 * person or the Super agent chose.
 */
export async function answerOwnMachine(
	input: {
		readonly machines: () => Pick<WorkspaceMachines, "growMachine">;
		readonly userId: string;
		readonly sessionId: string;
		readonly request: OwnMachineRequest;
	},
	deps: Deps = live,
): Promise<OwnMachineAnswer> {
	const { userId, sessionId, request } = input;
	if ((await deps.placeOf(userId, sessionId))?.place === "device")
		return kept("This thread runs on a person's computer: its size is fixed.");
	const ownerOf = async (session: Session | null) => {
		let owner = session;
		while (owner?.parentSessionId && worksOnParentMachine(owner))
			owner = await deps.session(userId, owner.parentSessionId);
		return owner;
	};
	const asking = await deps.session(userId, sessionId);
	const about =
		request.agent === undefined
			? asking
			: await deps.child(userId, sessionId, request.agent);
	if (!about) return kept(`You have no subagent ${request.agent ?? ""}.`);
	const owner = await ownerOf(about);
	if (!owner?.providerRef)
		return kept("There is no machine yet; ask again once a command has run.");
	const change = (await input
		.machines()
		.growMachine?.(WorkspaceId(owner.providerRef), request.size, userId)) ?? {
		kind: "fixed-size" as const,
	};
	switch (change.kind) {
		case "grown": {
			const another =
				request.agent !== undefined && owner.id !== (await ownerOf(asking))?.id;
			return {
				changed: true,
				fromGiB: change.fromGiB,
				toGiB: change.memoryGiB,
				...(another ? { agent: request.agent } : {}),
				next: another
					? "Tell the subagent to run again what was killed."
					: "Run again what was killed; everything else kept running.",
			};
		}
		case "same":
		case "cannot-shrink":
			return kept(`The machine already has ${change.memoryGiB} GB of memory.`);
		case "refused":
			return kept(`The machine kept its size: ${change.reason}.`);
		case "fixed-size":
			return kept(
				"This machine's size is fixed. Do the work in smaller parts, or tell the person it needs more memory.",
			);
		default:
			return kept(NOT_CONFIRMED);
	}
}
