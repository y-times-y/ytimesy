import { expect, it } from "vitest";
import { Route } from "../routes/download_.android";
import { ANDROID_BUILD, androidApkUrl } from "./android-release";

it("ytimesy.com/download/android gives the released file", async () => {
	const { GET } = (
		Route.options as never as {
			server: { handlers: { GET: () => Response } };
		}
	).server.handlers;
	const response = GET();
	expect(response.status).toBe(302);
	expect(response.headers.get("location")).toBe(androidApkUrl(ANDROID_BUILD));
	expect(ANDROID_BUILD).toBeGreaterThan(0);
});
