import { Check, Monitor } from "lucide-react";
import { useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import { computerUseView } from "#/domain/local-computer";
import type { ComputerUseRequestItem } from "#/domain/session-item";

/**
 * The agent needed the desktop while computer use was off. One line and one
 * button, laid out like the push approval card: the click turns the same
 * switch Settings turns (so macOS permission lines show as they do there), and
 * the next message the person sends has the computer tools. Where this page
 * is not the Mac app (a phone, the web) there is nothing to click.
 */
export function ComputerUseRequestCard({
	item,
}: {
	item: ComputerUseRequestItem;
}) {
	const bridge = desktopBridge()?.computer;
	// The first paint is the desktop one (the page is server-rendered where the
	// bridge is not there yet); a page that is not the Mac app drops the button after it.
	const [mounted, setMounted] = useState(false);
	useEffect(() => setMounted(true), []);
	const offered = !mounted || Boolean(bridge);
	const [on, setOn] = useState(false);
	const [working, setWorking] = useState(false);
	const [line, setLine] = useState<string | null>(null);
	useEffect(() => {
		if (!bridge) return;
		let live = true;
		const read = () =>
			void bridge
				.status()
				.then((status) => {
					if (live) setOn(status.enabled);
				})
				.catch(() => undefined);
		read();
		// Turned on or off in Settings while the card is showing.
		const off = bridge.onEvent((event) => {
			if (event.kind === "status") read();
		});
		return () => {
			live = false;
			off();
		};
	}, [bridge]);

	async function turnOn() {
		if (!bridge || working || on) return;
		setWorking(true);
		setLine(null);
		try {
			const status = await bridge.setEnabled(true);
			setOn(status.enabled);
			// A missing macOS permission is told as Settings tells it.
			setLine(computerUseView(status)?.line ?? null);
			if (!status.enabled)
				setLine(status.problem ?? "Computer use could not be turned on.");
		} catch {
			setLine("Computer use could not be turned on.");
		} finally {
			setWorking(false);
		}
	}

	return (
		<section
			className="plan-proposal"
			data-outcome={on ? "approved" : "pending"}
			aria-label="Computer use"
		>
			<header className="plan-proposal-header">
				<Monitor size={14} aria-hidden="true" />
				<strong>Turn on computer use?</strong>
				<span className="plan-proposal-status">
					{on ? (
						<>
							<Check size={14} aria-hidden="true" /> On. Reply to continue.
						</>
					) : offered ? (
						"Waiting for you"
					) : (
						"Open ytimesy on your Mac"
					)}
				</span>
			</header>
			{item.reason ? (
				<div className="plan-proposal-body">
					<p title={item.reason}>{item.reason}</p>
				</div>
			) : null}
			{line ? <p className="secret-request-note">{line}</p> : null}
			{offered && !on ? (
				<div className="plan-proposal-actions">
					<button
						type="button"
						className="plan-proposal-approve"
						disabled={working}
						onClick={() => void turnOn()}
					>
						{working ? "Turning on…" : "Turn on computer use"}
					</button>
				</div>
			) : null}
		</section>
	);
}
