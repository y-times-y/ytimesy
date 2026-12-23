/**
 * A native confirmation, in the main process, before the three bridge calls
 * that move data or code off this computer: pushing an approved commit,
 * uploading local agent sessions, pairing this computer. The page's own
 * button is not consent enough (anything running in the ytimesy origin could
 * call the bridge); this dialog cannot be clicked by a page. "Cancel" is the
 * default. A development run may auto-accept (dev-hooks.ts devAutoConfirm).
 */
import type { ApprovalChoice } from "../../../src/domain/computer-policy.ts";

export type MessageBox = (options: {
	type: "question";
	title: string;
	message: string;
	detail?: string;
	buttons: string[];
	defaultId: number;
	cancelId: number;
	noLink: true;
	/** Closes the dialog as if it were cancelled (the person pressed Stop elsewhere). */
	signal?: AbortSignal;
}) => Promise<{ response: number }>;

type Base = { show: MessageBox; autoAccept: boolean };

async function ask(
	base: Base,
	text: { title: string; message: string; detail?: string; yes: string },
) {
	if (base.autoAccept) return true;
	const { response } = await base.show({
		type: "question",
		title: text.title,
		message: text.message,
		...(text.detail ? { detail: text.detail } : {}),
		buttons: ["Cancel", text.yes],
		defaultId: 0,
		cancelId: 0,
		noLink: true,
	});
	return response === 1;
}

export function confirmPush(
	input: Base & {
		request: { owner: string; name: string; branch: string; newId: string };
	},
) {
	const { owner, name, branch, newId } = input.request;
	return ask(input, {
		title: "Push to GitHub?",
		message: `Push ${newId.slice(0, 7)} to ${branch} in ${owner}/${name}?`,
		detail: "This sends the commit from your computer using your git sign-in.",
		yes: "Push",
	});
}

/**
 * The native one-line question when a chosen folder could not be matched to a
 * chat's project: it shows the path the person picked. Cancel is the default.
 */
export function confirmChatFolder(input: Base & { folder: string }) {
	return ask(input, {
		title: "Use this folder for the chat?",
		message: "Use this folder for the chat?",
		detail: `${input.folder.slice(0, 300)}\nytimesy could not check that it is the same project the chat used.`,
		yes: "Use this folder",
	});
}

/**
 * The native question before ytimesy runs a CLI's update: the tool, the
 * versions and the exact command. The page's own button is not consent
 * enough; this dialog cannot be clicked by a page. Cancel is the default.
 */
export function confirmCliUpdate(
	input: Base & {
		request: {
			name: string;
			from: string | null;
			to: string | null;
			command: string;
		};
	},
) {
	const { name, from, to, command } = input.request;
	return ask(input, {
		title: `Update ${name}?`,
		message: `Update ${name}${from ? ` from ${from}` : ""}${to ? ` to ${to}` : ""}?`,
		detail: `ytimesy will run: ${command}\nIt never uses sudo, and nothing about this computer is sent.`,
		yes: "Update",
	});
}

export function confirmHandoff(
	input: Base & {
		request: {
			session: { tool: string; id: string };
			choices: {
				pushUntracked: boolean;
				allowPublic: boolean;
				createRepository?: string;
			};
		};
	},
) {
	const { session, choices } = input.request;
	const lines = [
		`The ${session.tool} session ${session.id.slice(0, 8)} will be uploaded to ytimesy.`,
		...(choices.pushUntracked
			? ["Your untracked files will be pushed to GitHub too."]
			: []),
		...(choices.createRepository
			? [
					`A new ${choices.allowPublic ? "public " : ""}repository ${choices.createRepository} will be created.`,
				]
			: []),
	];
	return ask(input, {
		title: "Send this session to ytimesy?",
		message: "Send this session to ytimesy?",
		detail: lines.join("\n"),
		yes: "Send",
	});
}

/** What a move to the cloud will do, as the dialog lists it (names only, never values). */
export type MoveSummary = {
	readonly branch: string;
	readonly repository: string;
	/** A new private repository on the person's GitHub login, not an existing one. */
	readonly newRepository: boolean;
	readonly files: readonly string[];
	readonly secrets: readonly string[];
	readonly historyItems: number;
	/** A message the person typed holds what looks like a key: it moves with the history. */
	readonly messagesHaveKeys?: boolean;
};

const SHOWN_FILES = 25;
const clip = (text: unknown, max: number) =>
	String(text)
		.replace(/[\r\n]+/g, " ")
		.slice(0, max);

/**
 * The native question before a chat moves to the cloud: the person's own
 * "yes" in the chat is not enough, because the agent (or text it read) can
 * write one. Lists the repository, branch, files and secret NAMES; Cancel is
 * the default; the move runs only what this showed.
 */
export function confirmMove(
	input: Base & {
		request: MoveSummary;
		/** A development run's answer (dev-hooks.ts devMoveAnswer); absent in an installed build. */
		devAnswer?: ((request: MoveSummary) => Promise<boolean>) | undefined;
	},
) {
	const { request } = input;
	if (input.devAnswer) return input.devAnswer(request);
	const files = request.files.slice(0, SHOWN_FILES).map((f) => clip(f, 200));
	const more = request.files.length - files.length;
	const lines = [
		`${request.newRepository ? "New private repository" : "Repository"}: ${clip(request.repository, 200)}`,
		`Branch: ${clip(request.branch, 200)}`,
		`Chat history: ${request.historyItems} messages go to ytimesy`,
		files.length
			? `Files (${request.files.length}): ${files.join(", ")}${more > 0 ? `, and ${more} more` : ""}`
			: "Files: none",
		request.secrets.length
			? `Secrets sent to the project (names only): ${request.secrets.map((n) => clip(n, 100)).join(", ")}`
			: "Secrets: none",
		// Same words as MOVE_KEYS_LINE in src/domain/move-to-cloud.ts.
		...(request.messagesHaveKeys
			? ["Messages contain what look like keys; they move with the history."]
			: []),
	];
	return ask(input, {
		title: "Move this chat to the cloud?",
		message: "Move this chat to the cloud?",
		detail: lines.join("\n"),
		yes: "Move",
	});
}

/**
 * The native question the first time an agent acts on one of the person's
 * other apps. Deny is the default and what closing the dialog means. A
 * sensitive app (a terminal, an automation tool) offers only "Allow once".
 * An answer from a development run (dev-hooks.ts) skips the dialog.
 */
/** The answer, or `denied` the moment the signal fires (a Stop ends a question nobody answered). */
function denyOnAbort<T>(
	answer: Promise<T>,
	signal: AbortSignal | undefined,
	denied: T,
): Promise<T> {
	if (!signal) return answer;
	return new Promise<T>((resolve) => {
		if (signal.aborted) return resolve(denied);
		signal.addEventListener("abort", () => resolve(denied), { once: true });
		answer.then(resolve, () => resolve(denied));
	});
}

export async function confirmComputerUse(
	input: Base & {
		request: {
			app: string;
			tier: "normal" | "sensitive";
			remote: boolean;
			/** What the agent is about to do, in a few words ("read", "click", "type"). */
			action: string;
		};
		/** Ends the question: the dialog closes as a No (the person pressed Stop in the chat). */
		signal?: AbortSignal;
		/** A development run's answer; absent in an installed build. */
		devAnswer?: (request: {
			app: string;
			tier: "normal" | "sensitive";
			remote: boolean;
			action: string;
		}) => ApprovalChoice | Promise<ApprovalChoice> | undefined;
	},
): Promise<ApprovalChoice> {
	const dev = input.devAnswer?.(input.request);
	if (dev)
		return denyOnAbort(Promise.resolve(dev), input.signal, "deny" as const);
	const { app, tier, remote, action } = input.request;
	const clean = (text: string) => text.replace(/[\r\n]+/g, " ").slice(0, 80);
	const buttons =
		tier === "sensitive"
			? ["Deny", "Allow once"]
			: remote
				? ["Deny", "Allow once", "Allow for this chat"]
				: [
						"Deny",
						"Allow once",
						"Allow for this chat",
						"Always allow this app",
					];
	const { response } = await denyOnAbort(
		input.show({
			type: "question",
			title: `Let the agent use ${clean(app)}?`,
			message: `Let the agent use ${clean(app)}?`,
			detail: [
				`It wants to ${clean(action)} in ${clean(app)} on this computer.`,
				remote
					? "This chat was started from another device. Only say yes if you asked for it."
					: "",
				tier === "sensitive"
					? `${clean(app)} can run anything you can, so this is asked every time.`
					: "You can press Stop in the chat at any time.",
			]
				.filter(Boolean)
				.join("\n"),
			buttons,
			defaultId: 0,
			cancelId: 0,
			noLink: true,
			...(input.signal ? { signal: input.signal } : {}),
		}),
		input.signal,
		{ response: 0 },
	);
	return response === 1
		? "once"
		: response === 2
			? "chat"
			: response === 3 && tier !== "sensitive" && !remote
				? "always"
				: "deny";
}

export function confirmPair(input: Base & { edge: string }) {
	let host = input.edge;
	try {
		host = new URL(input.edge).host;
	} catch {
		// Shown as given.
	}
	return ask(input, {
		title: "Pair this computer?",
		message: "Pair this computer with ytimesy?",
		detail: `Chats you start at ${host} can then run commands in the folders you picked.`,
		yes: "Pair",
	});
}
