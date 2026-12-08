import { isProjectYSquared } from "#/domain/project-y-mode";
import type { TurnBoxTurnSession } from "./turn-box-client";

/**
 * Whether the chat a turn runs is a Y² (the cloud one, or a computer's), read
 * through the same two ports the Claude Code Y² route reads it with. Fails
 * closed: a role that cannot be read counts as a Y², which gets no computer use.
 *
 * The ports' having Y² tool deps says nothing about the role: a turn the
 * server registered carries them for every chat.
 */
export async function turnIsYSquared(
	session: Pick<TurnBoxTurnSession, "turn" | "port">,
): Promise<boolean> {
	try {
		const owner = (await session.port("sessionMetadata", {
			sessionId: session.turn.session_id,
		})) as {
			id: string;
			projectId?: string | null;
			parentSessionId?: string | null;
		} | null;
		if (!owner?.projectId || owner.parentSessionId) return false;
		return isProjectYSquared(
			(await session.port("projectYMode", {
				projectId: owner.projectId,
			})) as Parameters<typeof isProjectYSquared>[0],
			owner.id,
		);
	} catch {
		return true;
	}
}
