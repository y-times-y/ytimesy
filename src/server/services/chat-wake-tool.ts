import { type Tool, type ToolSet, tool } from "ai";
import { runningBackgroundCommands } from "#/domain/background-command";
import {
	commandWakeRefusal,
	HELPER_WAKE_TOOL_DESCRIPTION,
	parseWakeCreate,
	WAKE_COMMAND_ALLOWED,
	WAKE_TOOL,
	WAKE_TOOL_DESCRIPTION,
	type WakeInput,
	wakeInput,
} from "#/domain/chat-wake";
import { posixShellQuoted } from "#/domain/posix-command";
import type { SessionItem } from "#/domain/session-item";
import { Y_SQUARED_QUIET_REPLY } from "#/domain/y-squared-proactive";
import { backgroundCommandMaxSeconds } from "./api-command-scope";

const DAY = 24 * 60 * 60_000;

/**
 * Runs beside the command in its process group: it prints what the command
 * prints, and at the first matching line ends the group and exits 0.
 */
const UNTIL = `import re, os, signal, subprocess, sys, time
command, pattern = sys.argv[1], sys.argv[2]
try: wanted = re.compile(pattern)
except re.error: wanted = re.compile(re.escape(pattern))
child = subprocess.Popen(['bash', '-lc', command], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for raw in child.stdout:
    line = raw.decode('utf-8', 'replace')
    sys.stdout.write(line); sys.stdout.flush()
    if wanted.search(line):
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        if os.getpgrp() == os.getpid(): os.killpg(0, signal.SIGTERM)
        else: child.terminate()
        try: child.wait(timeout=5)
        except subprocess.TimeoutExpired: child.kill()
        sys.exit(0)
code = child.wait()
print('[The command ended and no line matched ' + pattern + ']')
sys.exit(code if code >= 0 else 128 - code)`;

/** The command, ended by its first output line that matches `until`. */
export const commandUntil = (command: string, until: string) =>
	`exec python3 -c ${posixShellQuoted(UNTIL)} ${posixShellQuoted(command)} ${posixShellQuoted(until)}`;

type CommandTools = {
	readonly execute_command?: Tool;
	readonly stop_command?: Tool;
};
type ExecuteOptions = Parameters<NonNullable<Tool["execute"]>>[1];

/** This turn's own commands may not be stored yet, so they are counted from its items too. */
function ownCommandWakes(items: readonly SessionItem[], now: number) {
	const records = items.flatMap((item) =>
		item.kind === "dynamicToolCall" && item.background?.wake
			? [item.background]
			: [],
	);
	return records.filter((record) => record.startedAt > now - DAY).length;
}

/**
 * wake_me, for the main agent of a chat and for its helpers (helper-wait.ts). A command it waits for is the
 * chat's own background command (background-command.ts): its exit wakes the
 * chat, Stop and the agents list know it, and no second record can disagree.
 * The other triggers are kept where the chat is kept (`answer`).
 */
export function chatWakeTools(input: {
	readonly answer: (input: WakeInput) => Promise<string>;
	readonly items: () => readonly SessionItem[];
	readonly commandTools: CommandTools;
	/** A helper: its outcome goes to its lead, as its report. */
	readonly helper?: boolean;
}): ToolSet {
	const answer = (asked: WakeInput) =>
		input.answer(asked).catch(() => "This did not work: nothing was changed.");
	const running = () =>
		runningBackgroundCommands(
			input.items(),
			Date.now(),
			backgroundCommandMaxSeconds(),
		).filter((command) => command.wake);

	async function startCommand(asked: WakeInput, options: ExecuteOptions) {
		const parsed = parseWakeCreate(asked, { now: Date.now(), timezone: null });
		if (!parsed.ok) return `Not created. ${parsed.error}`;
		if (parsed.kind !== "command") return answer(asked);
		const refused = commandWakeRefusal({
			running: running().length,
			today: ownCommandWakes(input.items(), Date.now()),
		});
		if (refused) return refused;
		// Where the chat is kept, its helpers' commands are counted as well.
		const allowed = await answer(asked);
		if (allowed !== WAKE_COMMAND_ALLOWED) return allowed;
		const { command, until, reason, note } = parsed.draft;
		const execute = input.commandTools.execute_command?.execute;
		if (!execute) return "Not created. This chat cannot run commands.";
		const started = (await execute(
			{
				command: until === null ? command : commandUntil(command, until),
				maxSeconds: 600,
				yieldSeconds: 0,
				background: { label: reason },
			},
			options,
		)) as { id?: unknown; status?: unknown };
		if (typeof started.id !== "string" || started.status !== "running")
			return { ...started, note: "Not created. The command did not start." };
		return {
			background: true,
			wake: true,
			status: "running",
			id: started.id,
			command,
			label: reason,
			note: `You wake up when it ${until === null ? "exits" : "prints a matching line or exits"}, at the latest after ${Math.round(backgroundCommandMaxSeconds() / 3600)} hours.${note ? ` Then: ${note}` : ""} ${input.helper ? "End your turn now; your lead gets your report after that." : `If there is nothing worth telling the person then, reply with exactly ${Y_SQUARED_QUIET_REPLY}.`}`,
		};
	}

	return {
		[WAKE_TOOL]: tool({
			description: input.helper
				? HELPER_WAKE_TOOL_DESCRIPTION
				: WAKE_TOOL_DESCRIPTION,
			inputSchema: wakeInput,
			execute: async (asked, options) => {
				if (asked.action === "create" && asked.command)
					return startCommand(asked, options);
				const commands = running();
				if (asked.action === "cancel") {
					const command = commands.find((entry) => entry.id === asked.id);
					const stop = input.commandTools.stop_command?.execute;
					if (command && stop) {
						await stop({ id: command.id }, options);
						return "Cancelled. The command was stopped.";
					}
				}
				const said = await answer(asked);
				return asked.action === "list" && commands.length
					? `${commands.map((entry) => `- id ${entry.id}: ${entry.label} · a command on this chat's machine`).join("\n")}\n${said}`
					: said;
			},
		}),
	};
}
