import { Palette } from "lucide-react";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { customizeDeepLink } from "#/domain/open-customize";

/**
 * The page's answer to an Open Customize click. The desktop app's workspace
 * listens and starts the Customize chat (`handled`); on the web nobody does,
 * and the card's link opens the desktop app instead.
 */
export const OPEN_CUSTOMIZE_EVENT = "ytimesy:open-customize";
export type OpenCustomizeDetail = {
	readonly request: string;
	handled: boolean;
	/** Send the request as the new chat opens. Otherwise it waits in the composer. */
	readonly send?: boolean;
};

/** How long a click on the link waits for the desktop app to take the page's focus. */
const APP_OPEN_WAIT_MS = 2000;

/**
 * One click on Open Customize: the desktop app's workspace takes it
 * (`handled`, the link is not followed); otherwise the link goes to the
 * desktop app, and when the page keeps its focus for a moment no app
 * answered (`onNoApp`). `page` is the window (visibilitychange bubbles to it).
 */
export function openCustomizeClick(input: {
	readonly request: string;
	readonly page: EventTarget;
	readonly visible: () => boolean;
	readonly onNoApp: () => void;
	readonly waitMs?: number;
}): { readonly handled: boolean; readonly stop: () => void } {
	const detail: OpenCustomizeDetail = {
		request: input.request,
		handled: false,
	};
	input.page.dispatchEvent(new CustomEvent(OPEN_CUSTOMIZE_EVENT, { detail }));
	if (detail.handled) return { handled: true, stop: () => undefined };
	let left = false;
	const away = () => {
		left = true;
	};
	input.page.addEventListener("blur", away);
	input.page.addEventListener("visibilitychange", away);
	const stop = () => {
		clearTimeout(timer);
		input.page.removeEventListener("blur", away);
		input.page.removeEventListener("visibilitychange", away);
	};
	const timer = setTimeout(() => {
		stop();
		if (!left && input.visible()) input.onNoApp();
	}, input.waitMs ?? APP_OPEN_WAIT_MS);
	return { handled: false, stop };
}

/**
 * open_customize's card: the request and one button. In the desktop app it
 * starts the Customize chat with the request in the composer; on the web it
 * opens the app there through a ytimesy:// link, and offers the download when
 * no app answers.
 */
export function OpenCustomizeCard({ request }: { request: string }) {
	const [noApp, setNoApp] = useState(false);
	const pending = useRef<(() => void) | null>(null);
	useEffect(() => () => pending.current?.(), []);

	function open(event: MouseEvent<HTMLAnchorElement>) {
		pending.current?.();
		const click = openCustomizeClick({
			request,
			page: window,
			visible: () => document.visibilityState === "visible",
			onNoApp: () => setNoApp(true),
		});
		if (click.handled) event.preventDefault();
		pending.current = click.stop;
	}

	return (
		<section
			className="plan-proposal open-customize-card"
			data-kind="open-customize"
			aria-label="Customize"
		>
			<header className="plan-proposal-header">
				<Palette size={14} strokeWidth={1.5} aria-hidden="true" />
				<strong>Change ytimesy in Customize</strong>
			</header>
			<div className="plan-proposal-body">
				<p data-customize="request">{request}</p>
			</div>
			<div className="plan-proposal-actions">
				{noApp ? (
					<p data-customize="no-app">
						No desktop app? <a href="/download">Download it</a>
					</p>
				) : null}
				<a
					className="plan-proposal-approve open-customize-button"
					data-customize="open"
					href={customizeDeepLink(request)}
					onClick={open}
				>
					Open Customize
				</a>
			</div>
		</section>
	);
}
