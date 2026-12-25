import "./change-app-card.css";
import { X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import {
	OPEN_CUSTOMIZE_EVENT,
	type OpenCustomizeDetail,
} from "../sessions/open-customize-card";
import { useCustomizationBridge } from "./customization-flag";
import { LOOK_CHOICES, useLooks } from "./looks";

/** Requests the box types out by itself: each is something a mod can do. */
export const CHANGE_EXAMPLES = [
	"Add a focus timer to the sidebar",
	"Put the sidebar on the right",
	"Make it look like an old green terminal",
	"Make the text bigger",
] as const;

const TYPE_MS = 42;
const HOLD_TICKS = 46;

/**
 * In a new person's first chat: the app itself is something they can change.
 * In the desktop app they ask for a change right here (an agent makes it, in
 * a Customize chat, on their own plan). The web cannot change the app, so
 * there it offers the ready looks and says where asking works.
 */
export function ChangeAppCard({ onClose }: { readonly onClose: () => void }) {
	const canAsk = Boolean(useCustomizationBridge());
	const { current, busy, pick } = useLooks();
	const on = current?.id ?? "classic";
	return (
		<section className="change-app" aria-labelledby="change-app-title">
			<div className="change-app-head">
				<div>
					<h2 id="change-app-title">
						{canAsk ? "This app changes when you ask" : "Make this app yours"}
					</h2>
					<p>
						{canAsk ? (
							"Layout, colours, new panels, anything."
						) : (
							<>
								In the <a href="/download">desktop app</a> you can ask for any
								change.
							</>
						)}
					</p>
				</div>
				<button
					type="button"
					className="change-app-close"
					aria-label="Close"
					onClick={onClose}
				>
					<X size={14} aria-hidden="true" />
				</button>
			</div>
			{canAsk ? (
				<>
					<ChangeRequest />
					<p className="change-app-or">
						Or start from one of these, then keep asking
					</p>
				</>
			) : null}
			<div className="change-app-looks">
				{LOOK_CHOICES.map((look) => (
					<button
						key={look.id}
						type="button"
						aria-pressed={look.id === on}
						aria-busy={busy === look.id}
						aria-label={look.name}
						title={look.name}
						disabled={busy !== null}
						onClick={() => void pick(look.id)}
					>
						<img
							src={`/looks/${look.id}.webp`}
							alt=""
							width={480}
							height={300}
							decoding="async"
						/>
					</button>
				))}
			</div>
		</section>
	);
}

function ChangeRequest() {
	const [text, setText] = useState("");
	const { shown, example } = useTypedExample(text === "");
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const detail: OpenCustomizeDetail = {
			request: text.trim() || example,
			handled: false,
			send: true,
		};
		window.dispatchEvent(new CustomEvent(OPEN_CUSTOMIZE_EVENT, { detail }));
		if (detail.handled) setText("");
		else toast.error("Could not open Customize.");
	};
	return (
		<form className="change-app-ask" onSubmit={submit}>
			<input
				aria-label="What should change in the app?"
				autoComplete="off"
				placeholder={shown}
				value={text}
				onChange={(event) => setText(event.target.value)}
			/>
			<button type="submit">Change it</button>
		</form>
	);
}

/** The example being typed. `example` is whole, so pressing the button sends what the person was reading. */
function useTypedExample(typing: boolean) {
	const [tick, setTick] = useState({ index: 0, length: 0, held: 0 });
	useEffect(() => {
		if (!typing) return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			setTick({ index: 0, length: CHANGE_EXAMPLES[0].length, held: 0 });
			return;
		}
		const timer = setInterval(() => {
			if (document.hidden) return;
			setTick(nextTick);
		}, TYPE_MS);
		return () => clearInterval(timer);
	}, [typing]);
	const example = CHANGE_EXAMPLES[tick.index] ?? CHANGE_EXAMPLES[0];
	return { example, shown: example.slice(0, tick.length) };
}

type Tick = {
	readonly index: number;
	readonly length: number;
	readonly held: number;
};

export function nextTick({ index, length, held }: Tick): Tick {
	const whole = CHANGE_EXAMPLES[index]?.length ?? 0;
	if (length < whole) return { index, length: length + 1, held: 0 };
	if (held < HOLD_TICKS) return { index, length, held: held + 1 };
	return { index: (index + 1) % CHANGE_EXAMPLES.length, length: 1, held: 0 };
}
