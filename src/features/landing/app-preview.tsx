import "./landing-page.css";
import { PREVIEW } from "./preview/preview.gen";
import "./preview/preview-styles.gen";

/**
 * The app as it is today: the product's own components rendered with demo
 * data by `pnpm previews` (preview/preview-demo.tsx). Plain markup with no
 * app script on this page; inert, so none of it takes focus or clicks.
 */
export function AppPreview() {
	return (
		<div
			className="landing-preview"
			role="img"
			aria-label="The ytimesy app: the Super agent in the left sidebar above the Threads list grouped into Needs you, Working and Recently finished, the Super agent's chat, and an Overview of what needs you."
			inert
			// biome-ignore lint/security/noDangerouslySetInnerHtml: markup generated from our own components by pnpm previews, never user input
			dangerouslySetInnerHTML={{ __html: PREVIEW["super-agent"] }}
		/>
	);
}
