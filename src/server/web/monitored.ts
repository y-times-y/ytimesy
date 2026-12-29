import { captureServerException } from "../adapters/analytics";

/**
 * Server errors go to PostHog error tracking: thrown errors, and 5xx
 * responses (server functions turn their errors into those). Only the method
 * and path are recorded, never the query or body. A request whose sender
 * went away (a closed tab, a page left) ends in a 500 nobody receives: that
 * is not an error, so it is not reported.
 */
export async function monitored(
	request: Request,
	handle: () => Response | Promise<Response>,
): Promise<Response> {
	const where = () => {
		const { pathname } = new URL(request.url);
		return { method: request.method, path: pathname.slice(0, 200) };
	};
	try {
		const response = await handle();
		if (response.status >= 500 && !request.signal.aborted)
			void captureServerException(
				new Error(`HTTP ${response.status} from ${request.method} route`),
				{ source: "web", properties: { ...where(), status: response.status } },
			);
		return response;
	} catch (error) {
		if (!(request.signal.aborted && isAbort(error)))
			void captureServerException(error, {
				source: "web",
				properties: where(),
			});
		throw error;
	}
}

function isAbort(error: unknown) {
	return error instanceof Error && error.name === "AbortError";
}
