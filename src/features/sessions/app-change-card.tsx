import { Palette } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { type AppChange, appChangeRestores } from "#/domain/app-customize";
import { desktopBridge } from "#/domain/desktop-bridge";

type Answer = "open" | "undoing" | "undone" | "kept";

/** "Changed the app: styles/mario.css" or "Removed from the app: cost-panel". */
export function appChangeLine(change: AppChange) {
	return `${change.action === "delete" ? "Removed from the app" : "Changed the app"}: ${change.path}`;
}

/**
 * A chat's change to the app itself (app_customize): one compact line.
 * Keep and Undo show once, on the last line of a finished stretch, not on
 * each write. Undo puts every path in that stretch back (a new version;
 * Settings, Mods keeps them). The buttons are in the markup from the first
 * paint; CSS shows them in the desktop app only.
 */
export function AppChangeCard({
	change,
	decision,
}: {
	change: AppChange;
	/** Every change in this stretch, set only on its last line once the turn has finished. */
	decision?: readonly AppChange[];
}) {
	const [answer, setAnswer] = useState<Answer>("open");
	const restores = decision ? appChangeRestores(decision) : [];
	async function undo() {
		const mods = desktopBridge()?.mods;
		if (!restores.length || answer !== "open") return;
		if (!mods) {
			toast.error("Undo it from Settings, Mods.");
			return;
		}
		setAnswer("undoing");
		try {
			for (const restore of restores)
				await mods.restore(restore.path, restore.before);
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
				) : restores.length ? (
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
