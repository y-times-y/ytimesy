/**
 * A project's Y mode and its Y² chats: one cloud Y² and, for each of the
 * user's computers that runs threads of the project, one Y² of that computer
 * (docs/local-execution.md, "Y² and local chats"). They never move.
 */
export type ProjectYMode = {
	readonly enabled: boolean;
	/**
	 * A folder on this computer, no repository: it has no cloud Y² (nothing of
	 * it runs in the cloud), only the Y² of the computer that has the folder.
	 */
	readonly folder?: boolean;
	/** The project's cloud Y² (null when it has none). */
	readonly ySquaredId: string | null;
	/** The project's computer Y²s, one per computer. */
	readonly computers: readonly {
		readonly id: string;
		readonly deviceId: string;
	}[];
};

/** Whether this chat is one of the project's live Y²s (the cloud one or a computer's). */
export function isProjectYSquared(
	mode: ProjectYMode | null | undefined,
	chatId: string,
): boolean {
	return (
		!!mode?.enabled &&
		(mode.ySquaredId === chatId ||
			// An older caller's mode (a test double, a cached edge reply) may lack the list.
			(mode.computers ?? []).some((computer) => computer.id === chatId))
	);
}
