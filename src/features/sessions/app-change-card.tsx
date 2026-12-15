import { Palette } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { AppChange } from "#/domain/app-customize";
import { desktopBridge } from "#/domain/desktop-bridge";

type Answer = "open" | "undoing" | "undone" | "kept";

/** "Changed the app: styles/mario.css" or "Removed from the app: cost-panel". */
export function appChangeLine(change: AppChange) {
	return `${change.action === "delete" ? "Removed from the app" : "Changed the app"}: ${change.path}`;
}

/**
 * A chat's change to the app itself (app_customize): one compact line. In
 * the desktop app (the buttons show only there, from the first paint), Undo puts the path back as it was before the change (a
 * new version; Settings, Mods keeps them all) and Keep leaves it. The
 * before/after pictures of the Customize chat's self-check would sit here
 * (`data-kind="app-change"` is the seam); this card has none yet.
 */
export function AppChangeCard({ change }: { change: AppChange }) {
	const [answer, setAnswer] = useState<Answer>("open");
	// Undo needs the app on this computer (CSS shows it only under
	// html[data-desktop], set before the first paint) and the version before.
	const canUndo = Boolean(change.before);
	async function undo() {
		const mods = desktopBridge()?.mods;
		if (!change.before || answer !== "open") return;
		if (!mods) {
			toast.error("Undo it from Settings, Mods.");
			return;
		}
		setAnswer("undoing");
		try {
			await mods.restore(change.path, change.before);
			setAnswer("undone");
		} catch {
			setAnswer("open");
			toast.error("Could not undo that change.");
		}
	}
	return (
		<div
			className="session-activity app-change-card"
			data-kind="app-change"
			data-answer={answer}
		>
			<p>
				<Palette size={14} strokeWidth={1.5} aria-hidden="true" />
				<span
					className="app-change-line"
					title={
						change.safeMode
							? "Safe mode is on: it shows once safe mode is off."
							: undefined
					}
				>
					{appChangeLine(change)}
				</span>
				{answer === "undone" ? (
					<span className="app-change-state">Undone</span>
				) : answer === "kept" ? (
					<span className="app-change-state">Kept</span>
				) : canUndo ? (
					<span className="app-change-actions">
						<button
							type="button"
							data-app-change="undo"
							disabled={answer === "undoing"}
							onClick={() => void undo()}
						>
							Undo
						</button>
						<button
							type="button"
							data-app-change="keep"
							disabled={answer === "undoing"}
							onClick={() => setAnswer("kept")}
						>
							Keep
						</button>
					</span>
				) : null}
			</p>
		</div>
	);
}
