import { expect, it } from "vitest";
import { redactErrorText } from "./analytics";

it("removes a person's computer paths from error text sent to error tracking", () => {
	const text =
		"ENOENT: open '/Users/alice/work/secret-app/src/index.ts' and C:\\Users\\bob\\proj\\a.ts and /home/carol/repo/x";
	const redacted = redactErrorText(text);
	for (const leak of ["alice", "secret-app", "bob", "proj", "carol", "repo"])
		expect(redacted).not.toContain(leak);
	expect(redacted).toContain("ENOENT");
});
