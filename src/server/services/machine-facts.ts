import {
	MACHINE_PROBE,
	type MachineFacts,
	parseMachineProbe,
} from "#/domain/own-machine";
import type { AgentToolWorkspace } from "./agent-tool-workspace";

/** What the machine says it has and uses now; null when it cannot say. */
export async function readMachineFacts({
	machines,
	vm,
}: Pick<AgentToolWorkspace, "machines" | "vm">): Promise<MachineFacts | null> {
	const read = await machines.exec(vm, MACHINE_PROBE, 10_000).catch(() => null);
	return read ? parseMachineProbe(read.stdout) : null;
}
