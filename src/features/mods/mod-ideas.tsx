import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	OPEN_CUSTOMIZE_EVENT,
	type OpenCustomizeDetail,
} from "../sessions/open-customize-card";

/**
 * Things to ask for: a short name on the page, and the request it puts in the
 * message box. The request says enough for a full design; a few words alone
 * get a much plainer one.
 */
export const MOD_IDEAS: readonly {
	readonly name: string;
	readonly request: string;
}[] = [
	{
		name: "Fly past giant planets",
		request:
			"Turn ytimesy into a journey past giant planets, drawn live in large dithered dots: a ringed world that fills the space behind the chat, moons crossing in front, a tiny ship leaving a trail. Vivid orange, black and pale cream. The camera keeps travelling. The chat stays easy to read.",
	},
	{
		name: "Live inside a manga page",
		request:
			"Turn ytimesy into a living black and white manga page: ink panels, screentone, speed lines and a city rooftop at night, with an original character whose coat and hair move in the wind. My messages are speech bubbles. One red accent. The chat stays easy to read.",
	},
	{
		name: "Turn the app into a video game",
		request:
			"Turn ytimesy into a 16-bit role-playing game. A pixel-art village at night lives behind the chat: lit windows, drifting clouds, a river, villagers walking. My threads are the party with their status, messages are dialogue boxes, the message box is the command menu. The chat stays easy to read.",
	},
	{
		name: "Put my agents in an office",
		request:
			"Add an Office page to the sidebar: a pixel-art office seen from above at an angle, where every one of my threads is a little person. They type while they work, stand up and wave when they need me, and go for coffee when they are done. A name tag shows the thread; a click opens it.",
	},
];

/**
 * Settings, Mods: a few ideas. A click opens a Customize chat with the
 * request waiting in the message box, to change and send. Desktop only: the web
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
					key={idea.name}
					type="button"
					className="mods-idea"
					data-mods-idea={idea.name}
					title="Opens in the message box. Nothing is sent yet."
					onClick={() => ask(idea.request)}
				>
					<span>{idea.name}</span>
					<ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
				</button>
			))}
		</section>
	);
}
