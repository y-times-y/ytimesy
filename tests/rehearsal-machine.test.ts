import { expect, it } from "vitest";
import { carriesText, DIES_AT } from "../scripts/rehearsal/vm";

it("finds the mark in a command as sent: plain, or in a base64 argument", () => {
	const encoded = Buffer.from(`. env\necho hi # ${DIES_AT}`).toString("base64");
	expect(carriesText(`echo hi # ${DIES_AT}`, DIES_AT)).toBe(true);
	expect(carriesText(`python3 -c 'x' '/app' '${encoded}'`, DIES_AT)).toBe(true);
	expect(carriesText("echo first-command", DIES_AT)).toBe(false);
});
