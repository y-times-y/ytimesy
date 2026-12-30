import { expect, it } from "vitest";
import { carriesText, DIES_AT } from "../scripts/rehearsal/vm";
import { scopedShellCommand } from "../src/server/services/api-command-scope";

it("finds the mark in an agent's command as the machine gets it", () => {
	const scoped = (command: string) =>
		scopedShellCommand({
			turnId: "00000000-0000-4000-8000-000000000001",
			cwd: "/app",
			command,
			seconds: 60,
		});
	// api-agent-command-tools.ts writes the scoped command as an encoded script.
	const sent = (command: string) =>
		`python3 -c write '/tmp/job.sh' ${Buffer.from(scoped(command)).toString("base64")} && tmux`;
	expect(carriesText(sent(`echo hi # ${DIES_AT}`), DIES_AT)).toBe(true);
	expect(carriesText(sent("echo first-command"), DIES_AT)).toBe(false);
});
