import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AGENT = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"fake-acp-agent.mjs",
);

/**
 * A program that is the fake ACP agent with the given flags (see
 * fake-acp-agent.mjs), as an agent's `bin` or a YTIMESY_ACP_*_BIN value.
 * Written in a fresh temporary folder; `log` is where the agent records what
 * it received.
 */
export function fakeAcpBin(flags: readonly string[] = []) {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "yt-fake-acp-"));
	const log = path.join(folder, "agent.log");
	const bin = path.join(folder, "fake-agent");
	fs.writeFileSync(
		bin,
		`#!/bin/sh\nexec "${process.execPath}" "${AGENT}" --log="${log}" ${flags.map((flag) => `"${flag}"`).join(" ")} "$@"\n`,
		{ mode: 0o755 },
	);
	return {
		bin,
		log,
		folder,
		/** Every line the agent logged, as objects. */
		entries: () =>
			fs.existsSync(log)
				? fs
						.readFileSync(log, "utf8")
						.split("\n")
						.filter(Boolean)
						.map((line) => JSON.parse(line) as Record<string, any>)
				: [],
		remove: () => fs.rmSync(folder, { recursive: true, force: true }),
	};
}
