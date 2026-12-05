import type { ModelStep, ProtocolModel } from "./bounded-explorer";

/**
 * Two binders of one chat's machine at once (executeSessionMachinePlan in
 * src/server/services/agent-session-machine.ts), e.g. a turn and the Desktop
 * tab (workspace-desktop.ts), both bound through bindAgentSessionMachine.
 * Each reads the chat's provider_ref, finds the VM failing, makes a copy and
 * names it the chat's machine, then works on the machine it named.
 *
 * - "unstartable": replace-unstartable, a copy under the next generation's
 *   slug, named by compare-and-swap (swapAgentSessionProviderRef); a lost swap
 *   throws and the binder binds again.
 * - "gone": recover-read-only / recover-checkpoint, a copy under the plain
 *   slug, named by a blind write (saveAgentSessionProviderRef).
 *
 * Copies are slug-keyed, so two binders on the same path get the same copy.
 */
type Path = "unstartable" | "gone";
type Pc = "start" | "read" | "copied" | "working" | "retry";
export type SwapState = {
	ref: string;
	binders: {
		path: Path;
		pc: Pc;
		seen: string | null;
		copy: string | null;
		using: string | null;
	}[];
};

export function machineSwapModel(
	paths: readonly [Path, Path],
): ProtocolModel<SwapState> {
	return {
		initial: {
			ref: "vm-0",
			binders: paths.map((path) => ({
				path,
				pc: "start" as Pc,
				seen: null,
				copy: null,
				using: null,
			})),
		},
		steps: (state) => state.binders.flatMap((_, i) => binderSteps(state, i)),
		violations: (state) =>
			state.binders.some((b) => b.pc === "working" && b.using !== state.ref) &&
			state.binders.every((b) => b.pc === "working")
				? ["!binder-works-on-a-machine-the-chat-does-not-name"]
				: [],
	};
}

const clone = (s: SwapState): SwapState => JSON.parse(JSON.stringify(s));
const copyName = (path: Path, from: string) =>
	path === "unstartable" ? `${from}-gen2` : `${from}-copy`;

function binderSteps(state: SwapState, i: number): ModelStep<SwapState>[] {
	const me = state.binders[i];
	if (!me) return [];
	const next = clone(state);
	const self = next.binders[i] as SwapState["binders"][number];
	const name = `${me.path === "unstartable" ? "turn" : "Desktop"} (${me.path})`;
	switch (me.pc) {
		case "start":
		case "retry":
			self.seen = state.ref;
			self.pc = "read";
			return [
				{ label: `${name} reads the chat's machine (${state.ref})`, next },
			];
		case "read":
			if (me.seen !== "vm-0") {
				// The machine it read is the fresh copy: it starts and is used as is.
				self.pc = "working";
				self.using = me.seen;
				return [{ label: `${name} uses ${me.seen}`, next }];
			}
			self.copy = copyName(me.path, me.seen);
			self.pc = "copied";
			return [{ label: `${name} makes copy ${self.copy}`, next }];
		case "copied":
			if (me.path === "unstartable") {
				if (state.ref === me.seen) {
					next.ref = me.copy as string;
					self.pc = "working";
					self.using = me.copy;
					return [
						{
							label: `${name} swaps ${me.seen} -> ${me.copy} (compare-and-swap wins)`,
							next,
						},
					];
				}
				self.pc = "retry";
				return [{ label: `${name}'s swap loses and binds again`, next }];
			}
			next.ref = me.copy as string;
			self.pc = "working";
			self.using = me.copy;
			return [{ label: `${name} saves ${me.copy} (blind write)`, next }];
		default:
			return [];
	}
}
