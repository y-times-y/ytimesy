import { MOVED_TO_COMPUTER } from "#/domain/moved-to-computer";

/** SQL over agent_session as `row`: the chat went back to a computer, which holds it. Never null. */
export const chatOnComputer = (row: string) =>
	`(${row}.execution_place='device' and ${row}.device_folder is not distinct from '${MOVED_TO_COMPUTER}')`;

/**
 * How long the cloud keeps the copy of a chat that went back to a computer:
 * until the person deletes the chat, its project (or lets an archived project
 * run out) or the account. No clock of its own and no storage sweep takes it or
 * its machine. This is the one place of that rule:
 * for a keep of N days, add "and (row).archived_at > now() - interval 'N days'".
 */
export const keptForComputer = chatOnComputer;
