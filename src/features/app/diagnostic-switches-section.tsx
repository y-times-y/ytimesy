import { useState } from "react";
import { SettingsSwitch } from "#/features/workspace/settings-switch";
import {
	type DiagnosticSwitchName,
	diagnosticSwitchOn,
	setDiagnosticSwitch,
} from "./diagnostic-switches";

const ROWS: readonly {
	readonly name: DiagnosticSwitchName;
	readonly title: string;
	readonly meta: string;
}[] = [
	{
		name: "lite",
		title: "Lite rendering",
		meta: "No animations, blur, shadows, masks or layer promotion. Turn on to see whether crashes stop.",
	},
	{
		name: "nolive",
		title: "No live updates",
		meta: "No live connection and no timed refresh; reload to see changes.",
	},
	{
		name: "static",
		title: "Static transcript",
		meta: "Shows only the last 40 rows of a chat.",
	},
];

/** Settings → Privacy: switches for finding what makes a browser tab crash. */
export function DiagnosticSwitchesSection() {
	const [, rerender] = useState(0);
	return (
		<section className="settings-section">
			<header className="settings-section-head">
				<div>
					<h3>Display diagnostics</h3>
					<p>
						Turn these on one at a time to find what crashes a tab. Reload the
						page after a change.
					</p>
				</div>
			</header>
			<div className="settings-group">
				{ROWS.map((row) => (
					<div key={row.name} className="settings-row">
						<div>
							<label htmlFor={`diagnostic-${row.name}`}>{row.title}</label>
							<p>{row.meta}</p>
						</div>
						<SettingsSwitch
							id={`diagnostic-${row.name}`}
							checked={diagnosticSwitchOn(row.name)}
							onCheckedChange={(on) => {
								setDiagnosticSwitch(row.name, on);
								rerender((count) => count + 1);
							}}
						/>
					</div>
				))}
			</div>
		</section>
	);
}
