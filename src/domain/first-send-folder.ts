/**
 * A chat that lives in a folder works there. Holding its history is not
 * permission to edit files: the first message is. When this computer does not
 * allow the folder yet, sending allows it
 * (the app checks it is safe and still there) and the turn goes on without a
 * click or a prompt. Only a folder that is gone, unreadable or far too broad
 * brings a short choice: another folder, or no folder.
 */

export type ChatFolderProblem =
	| "missing"
	| "unreadable"
	| "home"
	| "root"
	| "system";

export type AllowChatFolderResult =
	| { readonly ok: true; readonly folder: string }
	| {
			readonly ok: false;
			readonly reason: ChatFolderProblem;
			readonly message: string;
	  };

export type FirstSendStep =
	| {
			readonly kind: "ready";
			readonly folder: string | null;
			/** The one quiet line the chat shows ("Using api"), when the folder was just allowed. */
			readonly note: string | null;
	  }
	| {
			readonly kind: "choose";
			readonly reason: ChatFolderProblem;
			readonly message: string;
	  };

const lastPart = (folder: string) =>
	folder
		.split(/[\\/]+/)
		.filter(Boolean)
		.at(-1) ?? folder;

export function usingFolderLine(folder: string) {
	return `Using ${lastPart(folder)}`;
}

const CHOOSE_FALLBACK = "Choose a folder to work in.";

/**
 * What a local-only chat's first send does about its folder: nothing when the
 * computer allows it already, otherwise ask the app to allow it (by chat id:
 * the app reads the folder from its own store, the page never names a path).
 */
export async function prepareFirstSend(input: {
	readonly chatId: string;
	readonly folder: string | null;
	/** The page's kept list: a folder on it is allowed; one missing from it may have been added since. */
	readonly allowed: readonly string[];
	/** The computer's list as it is now, read before a folder counts as not allowed. */
	readonly readAllowed?: () => Promise<readonly string[]>;
	readonly allow:
		| ((chatId: string) => Promise<AllowChatFolderResult>)
		| undefined;
}): Promise<FirstSendStep> {
	if (!input.folder || input.allowed.includes(input.folder))
		return { kind: "ready", folder: input.folder, note: null };
	const now = (await input.readAllowed?.().catch(() => [])) ?? [];
	if (now.includes(input.folder))
		return { kind: "ready", folder: input.folder, note: null };
	if (!input.allow)
		return { kind: "choose", reason: "unreadable", message: CHOOSE_FALLBACK };
	try {
		const result = await input.allow(input.chatId);
		if (result.ok)
			return {
				kind: "ready",
				folder: input.folder,
				note: usingFolderLine(result.folder),
			};
		return { kind: "choose", reason: result.reason, message: result.message };
	} catch {
		return { kind: "choose", reason: "unreadable", message: CHOOSE_FALLBACK };
	}
}

/** "Pick another folder": the folder dialog; null when it is cancelled. */
export async function chooseAnotherFolder(
	addFolder: () => Promise<{
		readonly folder: string | null;
		readonly access?: { readonly message: string } | null | undefined;
	}>,
): Promise<FirstSendStep | null> {
	const picked = await addFolder().catch(() => null);
	if (!picked?.folder) return null;
	if (picked.access)
		return {
			kind: "choose",
			reason: "unreadable",
			message: picked.access.message,
		};
	return {
		kind: "ready",
		folder: picked.folder,
		note: usingFolderLine(picked.folder),
	};
}
