import { createRoot } from "react-dom/client";
import "./update-prompt.css";
import AppUpdatesSection from "../../../src/features/local-devices/app-updates-section";
import DesktopUpdateNotice from "../../../src/features/workspace/desktop-update-notice";

// The real prompt and the real Settings section, mounted after hydration like the app does.
createRoot(document.getElementById("root") as HTMLElement).render(
	<>
		<AppUpdatesSection />
		<DesktopUpdateNotice />
	</>,
);
