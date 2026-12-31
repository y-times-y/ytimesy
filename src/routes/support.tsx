import { createFileRoute } from "@tanstack/react-router";
import support from "#/content/support.md?raw";
import { LegalPage } from "../features/legal/legal-page";

/** Where the app stores and the phone app send people for help. */
export const Route = createFileRoute("/support")({
	head: () => ({ meta: [{ title: "Support · ytimesy" }] }),
	component: () => <LegalPage markdown={support} />,
});
