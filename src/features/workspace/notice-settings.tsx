import { useEffect, useState } from "react";
import { NOTICE_SWITCHES } from "#/domain/thread-notices";
import { useInDesktopApp } from "#/features/analytics/usage-choice";
import {
	askNotificationPermission,
	notificationPermission,
	showNotification,
} from "../app/safe-notification";
import { setNoticeSettings, useNoticeSettings } from "./notice-settings-store";
import { SettingsSwitch } from "./settings-switch";

/** Settings → Chat: which threads notify, or the way to let them. */
export function NoticeSettingsSection() {
	const settings = useNoticeSettings();
	// Unknown until mounted: the server has no browser to ask.
	const [permission, setPermission] =
		useState<ReturnType<typeof notificationPermission>>();
	useEffect(() => {
		const read = () => setPermission(notificationPermission());
		read();
		// Changed in the browser's own settings meanwhile.
		window.addEventListener("focus", read);
		return () => window.removeEventListener("focus", read);
	}, []);
	const inDesktop = useInDesktopApp();
	const [refused, setRefused] = useState(false);
	const line =
		refused || permission === "denied"
			? inDesktop
				? "Turned off in your computer's settings"
				: "Blocked in your browser's settings"
			: permission === "unsupported"
				? "Not available in this browser"
				: null;
	return (
		<section className="settings-section">
			<header className="settings-section-head">
				<div>
					<h3>Notifications</h3>
					{line ? <p>{line}</p> : null}
				</div>
				{permission === "default" ? (
					<button
						type="button"
						className="settings-secondary"
						onClick={() => void askNotificationPermission().then(setPermission)}
					>
						Turn on
					</button>
				) : permission === "granted" ? (
					<button
						type="button"
						className="settings-secondary"
						onClick={() => {
							setRefused(false);
							showNotification(
								"ytimesy",
								{ body: "Notifications work.", tag: "ytimesy-test" },
								() => undefined,
								() => setRefused(true),
							);
						}}
					>
						Send a test
					</button>
				) : null}
			</header>
			<ul className="settings-group">
				{NOTICE_SWITCHES.map(({ setting, title, hint }) => (
					<li key={setting} className="settings-row">
						<div className="settings-row-text">
							<label
								htmlFor={`notice-${setting}`}
								className="settings-row-title"
							>
								{title}
							</label>
							<span className="settings-row-meta">{hint}</span>
						</div>
						<div className="settings-row-actions">
							<SettingsSwitch
								id={`notice-${setting}`}
								checked={settings?.[setting]}
								onCheckedChange={(on) => setNoticeSettings({ [setting]: on })}
							/>
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}
