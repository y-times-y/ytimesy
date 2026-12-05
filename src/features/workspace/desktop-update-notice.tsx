import { useEffect, useState } from "react";
import { type AppUpdateView, desktopUpdateNote } from "#/domain/desktop-update";

/**
 * The desktop app's own update note, bottom right: "An app update is ready.
 * Restart to update", or, when the page is newer than the app, a way to look
 * for an update. It is the only update note the desktop shows: the web's
 * "A new version is available. Reload" (reconnecting-notice.tsx) never does.
 * Lazy: only the desktop app loads it.
 */
export default function DesktopUpdateNotice({
	pageNewer,
}: {
	readonly pageNewer: boolean;
}) {
	const [update, setUpdate] = useState<AppUpdateView | null>(null);
	useEffect(() => {
		const bridge = window.ytimesyDesktop?.updates;
		if (!bridge) return;
		let live = true;
		void bridge.state().then((state) => {
			if (live) setUpdate(state);
		});
		const off = bridge.onState((state) => setUpdate(state));
		return () => {
			live = false;
			off();
		};
	}, []);
	const note = desktopUpdateNote({ update, pageNewer });
	if (!note) return null;
	const bridge = window.ytimesyDesktop?.updates;
	return (
		<div
			role="status"
			data-desktop-update={update?.kind}
			className="pointer-events-none fixed right-4 bottom-4 z-[240] max-w-[min(22rem,calc(100vw-2rem))]"
		>
			<p className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5 text-muted-foreground text-xs shadow-sm">
				<span>{note.text}</span>
				{note.action ? (
					<button
						type="button"
						className="pointer-events-auto font-medium text-foreground underline"
						onClick={() =>
							note.action?.kind === "install"
								? bridge?.install()
								: bridge?.check()
						}
					>
						{note.action.label}
					</button>
				) : null}
			</p>
		</div>
	);
}
