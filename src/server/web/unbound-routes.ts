import { handleLocalLiveRead } from "../sockets/local-live-read";

/**
 * Requests that reach the app without Cloudflare bindings: the AWS origin
 * (which serves ytimesy.com since 2026-12-02) and the local Node dev server.
 * The routes here need no binding (the database is reached directly), so
 * they answer here too, before the page renderer: without this the web app's
 * live reads of a computer's chats got the 404 page and said "Not available
 * yet" while the computer was online.
 */
export async function routeWithoutBindings(
	request: Request,
	render: (request: Request) => Response | Promise<Response>,
): Promise<Response> {
	return (await handleLocalLiveRead(request)) ?? render(request);
}
