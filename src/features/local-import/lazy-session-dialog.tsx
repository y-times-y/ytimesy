import { type ComponentType, lazy, Suspense } from "react";
import type { PreparedImportView } from "#/domain/agent-sessions-view";
import type { LocalAgent } from "#/domain/local-import-view";
import "./agent-session-list.css";

type DialogProps = Parameters<
	typeof import("./continue-agent-session-dialog").ContinueAgentSessionDialog
>[0];

/** The dialog once its code is in: then it renders at once, with nothing to suspend on. */
let loaded: ComponentType<DialogProps> | null = null;
let loading: Promise<void> | null = null;

/** Brings the dialog's code in (a separate chunk): on hover, on idle, or at the click. */
export function preloadSessionDialogCode() {
	loading ??= import("./continue-agent-session-dialog")
		.then((module) => {
			loaded = module.ContinueAgentSessionDialog;
		})
		.catch(() => {
			loading = null;
		});
	return loading;
}

const Dialog = lazy<ComponentType<DialogProps>>(async () => {
	await preloadSessionDialogCode();
	return {
		default: loaded ?? (() => null),
	};
});

/**
 * What shows while the code comes in: the frame and rows of the dialog, so the
 * panel is never blank (React holds a resolved lazy part back for up to 300 ms).
 */
function DialogShell() {
	return (
		<>
			<div className="agent-session-dialog-overlay" />
			<div
				className="agent-session-dialog"
				role="status"
				aria-label="Continue a session"
			>
				<div className="agent-session-dialog-head">
					<h2>Continue a session</h2>
				</div>
				<div className="agent-sessions-skeleton">
					{["a", "b", "c", "d", "e", "f", "g", "h"].map((key) => (
						<span key={key} className="agent-sessions-skel" />
					))}
				</div>
			</div>
		</>
	);
}

/**
 * The one "Continue a session" dialog, loaded when first opened. The composer,
 * the setup step and Settings all open it here, so none of them carries it in
 * its own chunk.
 */
export function LazySessionDialog(props: {
	readonly onOpenChange: (open: boolean) => void;
	readonly currentFolder?: string | null;
	readonly allowedFolders: readonly string[];
	/** Only this agent's sessions (Settings > Coding sessions > Browse). */
	readonly agent?: LocalAgent;
	readonly onReady: (prepared: PreparedImportView) => void;
}) {
	if (loaded) {
		const Ready = loaded;
		return <Ready open {...props} />;
	}
	return (
		<Suspense fallback={<DialogShell />}>
			<Dialog open {...props} />
		</Suspense>
	);
}
