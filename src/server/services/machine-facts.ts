import {
	MACHINE_PROBE,
	type MachineFacts,
	parseMachineProbe,
} from "#/domain/own-machine";
import type { AgentToolWorkspace } from "./agent-tool-workspace";

const LOOKS_AFTER_GROWTH = 10;

/**
 * What the machine says it has and uses now; null when it cannot say. After a
 * growth it takes a moment to show the new memory: looks again until it does,
 * and gives up with null, never with the old size.
 */
export async function readMachineFacts(
	{ machines, vm }: Pick<AgentToolWorkspace, "machines" | "vm">,
	grownToGiB = 0,
	pauseMs = 500,
): Promise<MachineFacts | null> {
	for (let look = 1; ; look++) {
		const read = await machines
			.exec(vm, MACHINE_PROBE, 10_000)
			.catch(() => null);
		const facts = read ? parseMachineProbe(read.stdout) : null;
		if (!facts || facts.memoryGiB >= grownToGiB) return facts;
		if (look === LOOKS_AFTER_GROWTH) return null;
		await new Promise((done) => setTimeout(done, pauseMs));
	}
}
