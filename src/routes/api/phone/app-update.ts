import { createFileRoute } from "@tanstack/react-router";
import { phoneAppUpdate } from "../../../server/adapters/phone-app-update";

/** Asked by the installed phone app at each start, without a session. */
export const Route = createFileRoute("/api/phone/app-update")({
	server: { handlers: { GET: ({ request }) => phoneAppUpdate(request) } },
});
