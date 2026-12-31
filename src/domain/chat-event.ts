import { wasStopped } from "./background-command";
import { backgroundLabel } from "./background-label";
import type { UserMessageItem } from "./session-item";

/**
 * Something that happened, told to the agent as input: a background command
 * ended, a wake it had set fired. Nobody typed it, so the chat shows one quiet
 * line for it and never a message of the person's.
 */
export type ChatEvent =
	| {
			readonly kind: "command";
			/** All of it in one line (the phone): "Test suite finished after 4m". */
			readonly title: string;
			readonly commands: readonly EndedCommand[];
	  }
	| {
			readonly kind: "wake";
			readonly title: string;
			/** The whole note, when the title is only its start. */
			readonly text?: string;
	  };

/** How one background command ended, as its card shows it. */
export type EndedCommand = {
	/** "Test suite", "Dev server", "Command". */
	readonly name: string;
	readonly outcome: "finished" | "failed" | "stopped" | "interrupted";
	readonly took: string;
	readonly command: string;
	/** "Exit 1", with why when the app stopped it. */
	readonly result: string;
	/** The last lines it printed. */
	readonly output?: string;
};

/** What the message of a chat's own wake opens with (chat-wake.ts). */
export const WAKE_OPENING_CHAT = "Your wake fired:";

const NOTICE_CLOSING = "(Runtime notice, not a new user request.)";
const COMMAND_ENDED =
	/^Background command (\S+) \(([\s\S]*?)\) (finished with exit (\d+)(?: \([^)\n]*\))?|was interrupted \(no exit status\)) after ([\dhms ]+); output: [^\n]*; last lines:\n/gm;

const SHELL_WORDS =
	/^(cd|echo|sleep|for|while|until|if|case|set|export|source|env)$/;
/** What came before the real work: `cd x &&`, `NAME=value;`, `sleep 5;`. */
const LEAD_IN = /^(?:cd\s+\S+|sleep\s+\S+|\w+=\S*?)\s*(?:;|&&|\n)\s*/;

/** The command's short name, for the start of a line: "Test suite", "Dev server", "Command". */
function commandName(command: string) {
	let work = command.trim();
	while (LEAD_IN.test(work)) work = work.replace(LEAD_IN, "");
	const name = backgroundLabel(work);
	const plain = /^[\w.-]+(?: \w+)*$/.test(name) && !SHELL_WORDS.test(name);
	const shown = plain ? name : "command";
	return shown.charAt(0).toUpperCase() + shown.slice(1);
}

export function commandsEnded(text: string): ChatEvent | null {
	const found = [...text.matchAll(COMMAND_ENDED)];
	if (!found.length || found[0]?.index !== 0) return null;
	const commands = found.map((match, at): EndedCommand => {
		const [all, , command = "", how = "", exit, took = ""] = match;
		const output = text
			.slice(match.index + all.length, found[at + 1]?.index ?? text.length)
			.replace(NOTICE_CLOSING, "")
			.trim();
		return {
			name: commandName(command),
			outcome:
				exit === undefined
					? "interrupted"
					: exit === "0"
						? "finished"
						: // With a reason behind the code, a limit ended it.
							wasStopped(Number(exit)) && how.endsWith(exit)
							? "stopped"
							: "failed",
			took: took.trim(),
			command,
			result:
				exit === undefined
					? "Interrupted"
					: how.replace(/^finished with exit/, "Exit"),
			...(output && output !== "(no output)" ? { output } : {}),
		};
	});
	const [only] = commands;
	if (!only) return null;
	const failures = commands.filter((one) => one.outcome === "failed").length;
	return {
		kind: "command",
		title:
			commands.length === 1
				? `${only.name} ${only.outcome === "interrupted" || only.outcome === "stopped" ? `was ${only.outcome}` : only.outcome} after ${only.took}`
				: `${commands.length} commands ended${failures ? `, ${failures} failed` : ""}`,
		commands,
	};
}

/** A chat's own wake, from the hidden message that starts its turn (chat-wake.ts). */
export function wakeEvent(text: string): ChatEvent | null {
	const at = text.indexOf(WAKE_OPENING_CHAT);
	// The marker's line may stand in front of it, nothing else.
	if (at < 0 || text.slice(0, at).trim().includes("\n")) return null;
	const said = /^ waiting for ([^\n]+?) \(id [^\s)]+\)\. ([^\n]*)/.exec(
		text.slice(at + WAKE_OPENING_CHAT.length),
	);
	if (!said?.[1]) return null;
	const ended = said[2]?.startsWith("It did not happen");
	return {
		kind: "wake",
		title: ended ? `Stopped waiting: ${said[1]}` : `Woke up: ${said[1]}`,
	};
}

/** The event a message of the chat stands for; null for everything somebody wrote. */
export function chatEvent(
	item: Pick<UserMessageItem, "text" | "sentBy">,
): ChatEvent | null {
	// Messages stored before the mark existed carry the notice's closing line.
	const notice =
		item.sentBy === "wake" ||
		(item.sentBy === undefined && item.text.trimEnd().endsWith(NOTICE_CLOSING));
	if (!notice) return null;
	const known = commandsEnded(item.text) ?? wakeEvent(item.text);
	if (known) return known;
	if (item.sentBy !== "wake") return null;
	const text = item.text.trim();
	const first = text.split("\n")[0]?.trim() ?? "";
	const title = first.length > 80 ? `${first.slice(0, 79)}…` : first;
	return {
		kind: "wake",
		title: title || "Woke up",
		...(title === text ? {} : { text }),
	};
}
