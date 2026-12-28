// Loaded into the app's main process first (NODE_OPTIONS, harness.ts): writes
// down every process it starts, with its pid and arguments. A child that ended
// while the main process hangs is only "<defunct>" in the process list. Never
// the environment: the file is uploaded.
const { isMainThread } = require("node:worker_threads");
const file = process.env.E2E_START_TRAIL;
if (isMainThread && file) {
	const fs = require("node:fs");
	const { ChildProcess } = require("node:child_process");
	// Not for the app's own children: a Node program among them would load this too.
	const rest = process.env.E2E_START_TRAIL_OPTIONS;
	if (rest) process.env.NODE_OPTIONS = rest;
	else delete process.env.NODE_OPTIONS;
	delete process.env.E2E_START_TRAIL;
	delete process.env.E2E_START_TRAIL_OPTIONS;
	const started = performance.now();
	const say = (line) => {
		try {
			fs.appendFileSync(
				file,
				`${Math.round(performance.now() - started)} ms ${line}\n`,
			);
		} catch {
			// The evidence is never the reason a journey fails.
		}
	};
	const { spawn } = ChildProcess.prototype;
	ChildProcess.prototype.spawn = function (options) {
		const command = [options.file, ...(options.args ?? []).slice(1)].join(" ");
		// Said before it, too: a start that never comes back is seen.
		say(`starting ${command.slice(0, 1500)}`);
		const result = spawn.call(this, options);
		say(`pid ${this.pid ?? "none"} ${command.slice(0, 1500)}`);
		return result;
	};
	say(`main process ${process.pid}`);
}
