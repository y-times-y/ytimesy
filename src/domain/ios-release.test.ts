import { expect, it } from "vitest";
import { Route } from "../routes/download_.ios";
import { IOS_APP_URL } from "./ios-release";

it("ytimesy.com/download/ios opens Apple's page for the app", () => {
	const { GET } = (
		Route.options as never as {
			server: { handlers: { GET: () => Response } };
		}
	).server.handlers;
	const response = GET();
	expect(response.status).toBe(302);
	expect(response.headers.get("location")).toBe(IOS_APP_URL);
});
