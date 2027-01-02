import { createFileRoute } from "@tanstack/react-router";
import { agentsNow } from "../../../server/adapters/phone-notifications";
import { requireUser } from "../../../server/auth/auth";
import { endpoint } from "../../../server/http";

export const Route = createFileRoute("/api/phone/agents")({
	server: {
		handlers: {
			/** What the box on an iPhone's Lock Screen shows now, or null. */
			GET: ({ request }) =>
				endpoint(async () => ({
					box: await agentsNow((await requireUser(request.headers)).id),
				})),
		},
	},
});
