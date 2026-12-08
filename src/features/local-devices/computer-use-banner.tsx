import "./local-devices.css";
import { useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	type ComputerBanner,
	computerBannerView,
} from "#/domain/local-computer";

/**
 * A line above a chat's composer while the agent holds the person's computer:
 * "The agent is using your computer (Notes)" with a Stop button that ends the
 * call in flight and refuses more, then "Hand back" once they have taken it.
 * Mirrors the browser panel's Stop and Hand back. Lazy: loaded only where the
 * desktop bridge has computer use (a Mac app); nothing renders until the app
 * says the agent is using the computer, so the first paint is unchanged.
 */
export default function ComputerUseBanner({ chatId }: { chatId: string }) {
	const bridge = desktopBridge()?.computer;
	const [banner, setBanner] = useState<ComputerBanner | null>(null);
	useEffect(() => {
		if (!bridge) return;
		setBanner(null);
		let live = true;
		const stop = bridge.onEvent((event) => {
			if (event.kind === "banner" && event.chatId === chatId) {
				live = false;
				setBanner(event.banner);
			}
		});
		// A turn that started before this page opened pushed its state already:
		// ask for it, unless a newer push came first.
		void bridge
			.banner?.(chatId)
			.then((current) => {
				if (live) setBanner(current);
			})
			.catch(() => undefined);
		return () => {
			live = false;
			stop();
		};
	}, [bridge, chatId]);
	const view = computerBannerView(banner);
	if (!bridge || !view) return null;
	return (
		<div className="computer-banner" role="status" data-action={view.action}>
			<span>{view.text}</span>
			<button
				type="button"
				className="settings-secondary"
				onClick={() =>
					view.action === "stop" ? bridge.stop(chatId) : bridge.handBack(chatId)
				}
			>
				{view.label}
			</button>
		</div>
	);
}
