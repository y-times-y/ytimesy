import {
	MACHINE_PROBE,
	type MachineFacts,
	parseMachineProbe,
} from "#/domain/own-machine";
import type { AgentToolWorkspace } from "./agent-tool-workspace";

/** What a machine that just grew has at least. */
export type GrownTo = { readonly cpu: number; readonly memoryGiB: number };

const LOOKS_AFTER_GROWTH = 10;

/**
 * What the machine says it has and uses now; null when it cannot say. After a
 * growth it takes a moment to show the new memory, and another for the new
 * processors: looks again until it has both, and gives up with null, never with the old size.
 */
export async function readMachineFacts(
	{ machines, vm }: Pick<AgentToolWorkspace, "machines" | "vm">,
	grownTo: GrownTo = { cpu: 0, memoryGiB: 0 },
	pauseMs = 500,
): Promise<MachineFacts | null> {
	for (let look = 1; ; look++) {
		const read = await machines
			.exec(vm, MACHINE_PROBE, 10_000)
			.catch(() => null);
		const facts = read ? parseMachineProbe(read.stdout) : null;
		if (
			!facts ||
			(facts.memoryGiB >= grownTo.memoryGiB && facts.cpus >= grownTo.cpu)
		)
			return facts;
		if (look === LOOKS_AFTER_GROWTH) return null;
		await new Promise((done) => setTimeout(done, pauseMs));
	}
}
