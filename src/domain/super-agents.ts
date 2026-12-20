import { z } from "zod";

/**
 * Several named Super agents per project. The project's first Super agent is
 * its primary (rank 0): it is the one every project had before, keeps the
 * project's name as its label and can never be removed. The person may add
 * more, each with a name and a one-line role ("research", "release notes"),
 * rename them, change their role, reorder them below the primary and remove
 * them. Each has its own chat and its own wakes; they all see the project's
 * threads.
 *
 * Wake routing: a thread's turn notes wake the Super agent that started it
 * (its owner); a thread the person started, or one whose owner was removed,
 * wakes the primary. One wake per note, never a copy to every agent.
 */

export const SUPER_AGENT_NAME_LIMIT = 40;
export const SUPER_AGENT_ROLE_LIMIT = 80;
/** Most Super agents one project may have, the primary included. */
export const SUPER_AGENTS_PER_PROJECT = 8;

export type SuperAgent = {
	/** Its chat's id. */
	readonly id: string;
	readonly projectId: string;
	/** Null for a primary that was never named: it shows the project's name. */
	readonly name: string | null;
	/** One line under its name; null when none was given. */
	readonly role: string | null;
	/** 0 is the primary; the added ones follow in rank order. */
	readonly rank: number;
	/** When on, it messages other agents only when the person asked it to. */
	readonly askFirst: boolean;
};

const oneLine = (limit: number) =>
	z
		.string()
		.transform((value) => value.replace(/\s+/g, " ").trim())
		.pipe(z.string().max(limit));

const name = oneLine(SUPER_AGENT_NAME_LIMIT).pipe(z.string().min(1));
const role = oneLine(SUPER_AGENT_ROLE_LIMIT);

export const addSuperAgentInput = z.object({
	name,
	role: role.optional(),
});

export const updateSuperAgentInput = z.object({
	id: z.string().min(1).max(64),
	name: name.optional(),
	/** An empty role clears it. */
	role: role.optional(),
	askFirst: z.boolean().optional(),
});

export const moveSuperAgentInput = z.object({
	id: z.string().min(1).max(64),
	direction: z.enum(["up", "down"]),
});

export const isPrimarySuperAgent = (agent: Pick<SuperAgent, "rank">) =>
	agent.rank <= 0;

/** The primary first, then the added ones by rank (ties by id, so the order is stable). */
export function orderedSuperAgents<T extends Pick<SuperAgent, "id" | "rank">>(
	agents: readonly T[],
): T[] {
	return [...agents].sort(
		(a, b) =>
			Math.max(0, a.rank) - Math.max(0, b.rank) || a.id.localeCompare(b.id),
	);
}

/** The row's title: the agent's name, or the project's name for an unnamed primary. */
export function superAgentLabel(
	agent: Pick<SuperAgent, "name">,
	projectName: string,
) {
	return agent.name?.trim() || projectName;
}

/** The row's grey line: the agent's role, else the summary of the project's threads. */
export function superAgentMeta(
	agent: Pick<SuperAgent, "role">,
	summary: string,
) {
	return agent.role?.trim() || summary;
}

/**
 * The new ranks after moving one added agent up or down among the added
 * ones: the two rows that change. Empty when it cannot move (the primary, the
 * first added one going up, the last going down).
 */
export function moveSuperAgent(
	agents: readonly SuperAgent[],
	id: string,
	direction: "up" | "down",
): { readonly id: string; readonly rank: number }[] {
	const added = orderedSuperAgents(agents).filter(
		(agent) => !isPrimarySuperAgent(agent),
	);
	const at = added.findIndex((agent) => agent.id === id);
	if (at < 0) return [];
	const other = direction === "up" ? at - 1 : at + 1;
	const swap = added[other];
	const self = added[at];
	if (!swap || !self) return [];
	// Ranks are 1..n in the new order, so a gap left by a removed agent closes.
	const order = added.map((agent) => agent.id);
	order[at] = swap.id;
	order[other] = self.id;
	return [order[Math.min(at, other)], order[Math.max(at, other)]].map(
		(agentId) => ({
			id: agentId as string,
			rank: order.indexOf(agentId as string) + 1,
		}),
	);
}

/** The next added agent's rank. */
export function nextSuperAgentRank(
	agents: readonly Pick<SuperAgent, "rank">[],
) {
	return Math.max(0, ...agents.map((agent) => agent.rank)) + 1;
}

/** Who a thread's wake goes to: its owner while it is one of the project's agents, else the primary. */
export function wakeRouteFor(input: {
	readonly ownerId: string | null;
	readonly agents: readonly Pick<SuperAgent, "id" | "rank">[];
}): string | null {
	if (input.ownerId && input.agents.some((agent) => agent.id === input.ownerId))
		return input.ownerId;
	return orderedSuperAgents(input.agents)[0]?.id ?? null;
}

/** What one Super agent reads about the project's other Super agents (the `agents` tool). */
export function superAgentsOverview(
	agents: readonly SuperAgent[],
	selfId: string,
	projectName: string,
) {
	const others = orderedSuperAgents(agents).filter(
		(agent) => agent.id !== selfId,
	);
	if (!others.length) return "No other Super agent in this project.";
	return others
		.map(
			(agent) =>
				`- "${superAgentLabel(agent, projectName)}" (id ${agent.id}): ${
					agent.role?.trim() ||
					(isPrimarySuperAgent(agent) ? "primary" : "no role given")
				}${isPrimarySuperAgent(agent) && agent.role ? " (primary)" : ""}`,
		)
		.join("\n");
}

/** A change to one Super agent, as the page asks the app (or the server) for it. */
export type SuperAgentChange =
	| {
			readonly action: "add";
			readonly projectId: string;
			readonly name: string;
			readonly role?: string;
	  }
	| {
			readonly action: "update";
			readonly id: string;
			readonly name?: string;
			readonly role?: string;
			readonly askFirst?: boolean;
	  }
	| {
			readonly action: "move";
			readonly id: string;
			readonly direction: "up" | "down";
	  }
	| { readonly action: "remove"; readonly id: string }
	/** Hides it from the sidebar and keeps its chat; "restore" brings it back. */
	| { readonly action: "archive"; readonly id: string }
	| { readonly action: "restore"; readonly id: string };

export type SuperAgentAnswer =
	| { readonly ok: true; readonly superAgents: readonly SuperAgent[] }
	| { readonly ok: false; readonly message: string };
