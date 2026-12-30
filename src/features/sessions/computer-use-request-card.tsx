import { Check, Monitor } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	COMPUTER_PERMISSION_USE,
	type ComputerUseStatus,
	computerUseView,
} from "#/domain/local-computer";
import type { ComputerUseRequestItem } from "#/domain/session-item";

/**
 * The agent needed the desktop while computer use was off. One line and one
 * button, laid out like the push approval card: the click turns the same
 * switch Settings turns, then each macOS permission still missing has its own
 * Allow. Once all is allowed the chat goes on by itself. Where this page is
 * not the Mac app (a phone, the web) there is nothing to click.
 */
export function ComputerUseRequestCard({
	item,
	onReady,
}: {
	item: ComputerUseRequestItem;
	/** Turned on here and allowed by macOS: the agent can go on. Called once. */
	onReady?: () => void;
}) {
	const bridge = desktopBridge()?.computer;
	// The first paint is the desktop one (the page is server-rendered where the
	// bridge is not there yet); a page that is not the Mac app drops the button after it.
	const [mounted, setMounted] = useState(false);
	useEffect(() => setMounted(true), []);
	const offered = !mounted || Boolean(bridge);
	const [status, setStatus] = useState<ComputerUseStatus | null>(null);
	const on = status?.enabled === true;
	/** The person turned it on with this card, on this page. */
	const turnedOn = useRef(false);
	const [working, setWorking] = useState(false);
	const [line, setLine] = useState<string | null>(null);
	useEffect(() => {
		if (!bridge) return;
		let live = true;
		const read = () =>
			void bridge
				.status()
				.then((status) => {
					if (live) setStatus(status);
				})
				.catch(() => undefined);
		read();
		// Turned on or off in Settings while the card is showing.
		const off = bridge.onEvent((event) => {
			if (event.kind === "status") read();
		});
		// Back from System Settings: what macOS allows may have changed.
		const back = () => {
			if (!turnedOn.current) return;
			void bridge
				.refresh()
				.then((next) => {
					if (live) setStatus(next);
				})
				.catch(() => undefined);
		};
		window.addEventListener("focus", back);
		return () => {
			live = false;
			window.removeEventListener("focus", back);
			off();
		};
	}, [bridge]);

	async function turnOn() {
		if (!bridge || working || on) return;
		setWorking(true);
		setLine(null);
		try {
			turnedOn.current = true;
			const status = await bridge.setEnabled(true);
			setStatus(status);
			if (status.enabled && status.problem) setLine(status.problem);
			if (!status.enabled)
				setLine(status.problem ?? "Computer use could not be turned on.");
		} catch {
			setLine("Computer use could not be turned on.");
		} finally {
			setWorking(false);
		}
	}

	const permissions = turnedOn.current
		? (computerUseView(status)?.permissions ?? [])
		: [];
	const missing = permissions.some((row) => row.allowed === false);
	const ready =
		permissions.length > 0 && permissions.every((row) => row.allowed === true);
	const continued = useRef(false);
	useEffect(() => {
		if (!ready || continued.current) return;
		continued.current = true;
		onReady?.();
	}, [ready, onReady]);

	return (
		<section
			className="plan-proposal"
			data-outcome={on ? "approved" : "pending"}
			aria-label="Computer use"
		>
			<header className="plan-proposal-header">
				<Monitor size={14} aria-hidden="true" />
				<strong>{on ? "Computer use" : "Turn on computer use?"}</strong>
				<span className="plan-proposal-status">
					{on ? (
						<>
							<Check size={14} aria-hidden="true" />{" "}
							{ready && onReady
								? "On"
								: missing
									? "On. Allow both to continue"
									: "On. Reply to continue."}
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
			{missing ? (
				<ul className="computer-permissions">
					{permissions.map((row) => (
						<li key={row.key} data-permission={row.key}>
							<span>
								<strong>{row.label}</strong>
								<small>{COMPUTER_PERMISSION_USE[row.key]}</small>
							</span>
							{row.allowed ? (
								<span className="computer-permission-allowed">
									<Check size={14} aria-hidden="true" /> Allowed
								</span>
							) : (
								<button
									type="button"
									className="plan-proposal-approve"
									onClick={() => bridge?.openPane(row.key)}
								>
									Allow
								</button>
							)}
						</li>
					))}
				</ul>
			) : null}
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
