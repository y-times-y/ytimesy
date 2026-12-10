/**
 * What the page shows when a call to the desktop app fails. Electron wraps
 * an error thrown in the app's main process as `Error invoking remote method
 * 'ytimesy:...': Error: <the app's words>`; that wrapper never reaches a
 * person. Every place that shows such an error goes through here: the
 * wrapper is stripped, known messages become a short plain line, and a
 * folder this computer has not picked also carries the action that fixes it
 * (choose the folder again).
 */
export type DesktopErrorView = {
	readonly message: string;
	readonly action: "choose-folder" | null;
};

export const FOLDER_NOT_SET_UP =
	"This chat's folder isn't set up on this computer.";
export const FOLDER_GONE = "This chat's folder is gone from this computer.";
export const UPDATE_THE_APP =
	"This version of the app can't do that yet. Update the app.";

const WRAPPER =
	/Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/g;

/** The app's own words, without Electron's wrapper (also when it is nested). */
export function stripRemoteInvoke(raw: string) {
	return raw.replace(WRAPPER, "").trim();
}

const KNOWN: readonly {
	readonly test: RegExp;
	readonly view: DesktopErrorView;
}[] = [
	{
		test: /did not pick that folder|was not picked on this computer|folder isn't set up on this computer/i,
		view: { message: FOLDER_NOT_SET_UP, action: "choose-folder" },
	},
	{
		test: /folder is gone from this computer/i,
		view: { message: FOLDER_GONE, action: "choose-folder" },
	},
	{
		test: /^No handler registered for/i,
		view: { message: UPDATE_THE_APP, action: null },
	},
	{
		test: /^Invalid (chat|folder|push|session)\.?$/i,
		view: {
			message: "That did not work. Reload the page and try again.",
			action: null,
		},
	},
	{
		test: /^The push was cancelled\.?$/i,
		view: { message: "Push cancelled.", action: null },
	},
];

export function desktopErrorView(
	error: unknown,
	fallback = "Something went wrong.",
): DesktopErrorView {
	const raw =
		error instanceof Error
			? error.message
			: typeof error === "string"
				? error
				: "";
	const text = stripRemoteInvoke(raw);
	if (!text) return { message: fallback, action: null };
	const known = KNOWN.find((entry) => entry.test.test(text));
	return known ? known.view : { message: text, action: null };
}

export function desktopErrorMessage(error: unknown, fallback?: string) {
	return desktopErrorView(error, fallback).message;
}
