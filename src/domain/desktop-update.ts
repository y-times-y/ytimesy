/**
 * What the desktop app's page says about app updates. The page is served by
 * the Worker, but the app is installed: a page newer than the app means the
 * app is behind (or a development Worker differs), and the web's "Reload"
 * would not help. The app updates itself through its updater
 * (packages/desktop/src/updates.ts); the page only shows its state, in one
 * place, once.
 */

/** The updater's state as the page sees it (`off`: unpackaged or updates disabled). */
export type AppUpdateView =
	| { readonly kind: "off" }
	| { readonly kind: "idle" }
	| { readonly kind: "checking" }
	| { readonly kind: "downloading"; readonly version: string }
	| { readonly kind: "ready"; readonly version: string }
	| { readonly kind: "failed" };

export type DesktopUpdateNote = {
	readonly text: string;
	/** The one button, if any: restart to install, or look for an update now. */
	readonly action: null | {
		readonly kind: "install" | "check";
		readonly label: string;
	};
};

/**
 * The single note for the desktop: null when there is nothing to say.
 * `pageNewer`: the page's build differs from the Worker's (the web app would
 * say "A new version is available. Reload").
 */
export function desktopUpdateNote(input: {
	readonly update: AppUpdateView | null;
	readonly pageNewer: boolean;
}): DesktopUpdateNote | null {
	const { update, pageNewer } = input;
	if (!update || update.kind === "off") return null;
	// Only a downloaded update is worth a note. A page newer than the app is not
	// an app problem (the page comes from the server and copes with an older
	// bridge), so it never says "out of date", and checking/downloading are quiet.
	void pageNewer;
	if (update.kind === "ready")
		return {
			text: "An app update is ready.",
			action: { kind: "install", label: "Restart to update" },
		};
	return null;
}
