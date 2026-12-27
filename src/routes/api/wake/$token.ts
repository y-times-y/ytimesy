import { createFileRoute } from "@tanstack/react-router";
import { receiveWebhookWake } from "#/server/services/chat-wakes";

/** A wake's private address: any service may POST to it (chat-wake.ts). */
export const Route = createFileRoute("/api/wake/$token")({
	server: {
		handlers: {
			POST: ({ request, params }) => receiveWebhookWake(request, params.token),
		},
	},
});
