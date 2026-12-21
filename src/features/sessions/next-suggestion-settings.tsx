import { SettingsSwitch } from "../workspace/settings-switch";
import { setSuggestionsOn, useSuggestionsOn } from "./next-suggestion-client";

const LABEL = "Suggest next message";

export function NextSuggestionSettings() {
	const on = useSuggestionsOn();
	return (
		<section
			aria-label={LABEL}
			className="settings-section settings-section-gap"
		>
			<ul className="settings-group">
				<li className="settings-row">
					<div className="settings-row-text">
						<span className="settings-row-title">{LABEL}</span>
						<span className="settings-row-meta">Tab to accept</span>
					</div>
					<div className="settings-row-actions">
						<SettingsSwitch
							aria-label={LABEL}
							checked={on}
							onCheckedChange={setSuggestionsOn}
						/>
					</div>
				</li>
			</ul>
		</section>
	);
}
