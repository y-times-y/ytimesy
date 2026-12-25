import "./sign-in-stage.css";
import { type ComponentType, useEffect, useState } from "react";

/** The same width the stylesheet makes room for the stage at. */
const WIDE = "(min-width: 1080px)";

/**
 * The app beside the sign-in form, on a wide screen. Its half of the page is
 * there from the first paint (CSS); the picture loads after hydration as its
 * own chunk and fades in, so signing in never waits for it and a phone never
 * loads it.
 */
export function SignInStage() {
	const [View, setView] = useState<ComponentType | null>(null);
	useEffect(() => {
		const wide = window.matchMedia(WIDE);
		let live = true;
		const load = () => {
			if (!wide.matches) return;
			void import("./sign-in-stage-view")
				.then((module) => {
					if (live) setView(() => module.SignInStageView);
				})
				// The form works without its picture.
				.catch(() => undefined);
		};
		load();
		wide.addEventListener("change", load);
		return () => {
			live = false;
			wide.removeEventListener("change", load);
		};
	}, []);
	return (
		<div className="sign-in-stage" aria-hidden="true">
			{View ? <View /> : null}
		</div>
	);
}
