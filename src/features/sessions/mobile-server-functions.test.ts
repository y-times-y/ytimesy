import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SERVER_FUNCTIONS } from "../../../packages/mobile/src/lib/server-functions";

/**
 * An installed phone app finds a server function by its file and its name, and
 * cannot follow a rename. Moving one of these breaks every installed app: keep
 * the old export in place, or release the app first.
 */
describe("server functions the phone app calls", () => {
	it.each(Object.values(SERVER_FUNCTIONS))(
		"$name is still a $method function in $file",
		({ file, name, method }) => {
			const source = readFileSync(file, "utf8");
			const declared = new RegExp(
				`export const ${name} = createServerFn\\(\\{\\s*method: "(GET|POST)"`,
			).exec(source);
			expect(declared?.[1]).toBe(method);
		},
	);
});
