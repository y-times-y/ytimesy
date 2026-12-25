import { AppPreview } from "../landing/app-preview";
import { WorldScene } from "../landing/worlds/world-scene";

/** The app in one of its looks, larger than its half of the page so its text reads. */
export function SignInStageView() {
	return (
		<div className="sign-in-stage-view" inert>
			<WorldScene id="planets" />
			<div className="sign-in-stage-window">
				<AppPreview />
			</div>
		</div>
	);
}
