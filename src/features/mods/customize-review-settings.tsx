import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";
import { SettingsSwitch } from "../workspace/settings-switch";
import { useCustomizations } from "./customizations-store";

/** Settings, Mods (desktop): whether the Customize chat reviews big visual changes twice. */
export function CustomizeReviewSettings() {
	const current = useCustomizations();
	const mods = desktopBridge()?.mods;
	if (current.source !== "desktop" || !mods?.setReviewBigChanges) return null;
	return (
		<div className="mods-review" data-mods="review">
			<h4 className="mods-subhead">Customize chat</h4>
			<div className="settings-group">
				<div className="settings-row">
					<div className="settings-row-text">
						<label htmlFor="review-big-changes" className="settings-row-title">
							Review big visual changes twice
						</label>
						<span
							className="settings-row-meta"
							title="After a theme, a new panel or a large change, the chat compares the picture with your request, names flaws and fixes them. Small tweaks finish after one look. Off is faster."
						>
							Themes and new panels only.
						</span>
					</div>
					<div className="settings-row-actions">
						<SettingsSwitch
							id="review-big-changes"
							data-mods="review-big-changes"
							checked={current.snapshot.reviewBigChanges !== false}
							onCheckedChange={(on) =>
								void mods
									.setReviewBigChanges?.(on)
									.catch(() => toast.error("Could not change this."))
							}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}
