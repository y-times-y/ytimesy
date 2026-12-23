import { createMiddleware, createStart } from "@tanstack/react-start";
import { serverFnFetch } from "./features/app/server-fn-fetch";
import { serverFnRefusal } from "./server/server-fn-refusal";

/** Around every server function: input it cannot read is refused in plain words (server-fn-refusal.ts). */
const plainRefusals = createMiddleware({ type: "function" }).server(
	async ({ next }) => {
		try {
			return await next();
		} catch (error) {
			throw serverFnRefusal(error);
		}
	},
);

/** TanStack Start's options (read by its plugin): see server-fn-fetch.ts. */
export const startInstance = createStart(() => ({
	serverFns: { fetch: serverFnFetch },
	functionMiddleware: [plainRefusals],
}));
