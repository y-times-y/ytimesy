import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	OPEN_CUSTOMIZE_EVENT,
	type OpenCustomizeDetail,
} from "../sessions/open-customize-card";

/** Things to ask for, in a person's own words. Each one works as a request as it is. */
export const MOD_IDEAS = [
	"Turn my sidebar into a pixel game",
	"Make the whole app look like a printed newspaper",
	"Show my open pull requests in a panel",
	"Add a panel that replays what the agent did, step by step",
] as const;

/**
 * Settings, Mods: a few ideas. A click opens a Customize chat with the words
 * waiting in the message box, to change and send. Desktop only: the web
 * cannot change the app.
 */
export function ModIdeas() {
	if (!desktopBridge()?.mods) return null;
	const ask = (request: string) => {
		const detail: OpenCustomizeDetail = { request, handled: false };
		window.dispatchEvent(new CustomEvent(OPEN_CUSTOMIZE_EVENT, { detail }));
		if (!detail.handled) toast.error("Could not open Customize.");
	};
	return (
		<section
			className="settings-group"
			data-mods="ideas"
			aria-label="Ideas to try"
		>
			<p className="settings-row-meta mods-ideas-label">Try asking for</p>
			{MOD_IDEAS.map((idea) => (
				<button
					key={idea}
					type="button"
					className="mods-idea"
					data-mods-idea={idea}
					title="Opens in the message box. Nothing is sent yet."
					onClick={() => ask(idea)}
				>
					<span>{idea}</span>
					<ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
				</button>
			))}
		</section>
	);
}
