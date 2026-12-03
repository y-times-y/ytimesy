/**
 * A native confirmation, in the main process, before the three bridge calls
 * that move data or code off this computer: pushing an approved commit,
 * uploading local agent sessions, pairing this computer. The page's own
 * button is not consent enough (anything running in the ytimesy origin could
 * call the bridge); this dialog cannot be clicked by a page. "Cancel" is the
 * default. A development run may auto-accept (dev-hooks.ts devAutoConfirm).
 */
export type MessageBox = (options: {
	type: "question";
	title: string;
	message: string;
	detail?: string;
	buttons: string[];
	defaultId: number;
	cancelId: number;
	noLink: true;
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
