import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import {
	cacheWrite,
	optimisticMutation,
	saveErrorMessage,
} from "#/lib/optimistic-mutation";
import { shownError } from "#/lib/shown-error";
import type { readMemoryModeFn } from "./memory.fn";
import {
	localMemoryBridge,
	type MemorySource,
	memoryModeKey,
	useMemoryApi,
} from "./memory-source";
import { ProblemLine } from "./settings-problem";
import { SettingsSwitch } from "./settings-switch";

export const MODE_KEY = ["memory-mode"];

type MemoryMode = Awaited<ReturnType<typeof readMemoryModeFn>>;

/** The switch moves at once; memory and dreams refetch once the save lands. */
export function memoryModeChange(
	queryClient: QueryClient,
	save: (input: { data: { mode: "spec" | "off" } }) => Promise<unknown>,
	source: MemorySource = "cloud",
) {
	return {
		mutationFn: (on: boolean) => save({ data: { mode: on ? "spec" : "off" } }),
		...optimisticMutation<unknown, boolean>({
			queryClient,
			scope: "memory-mode",
			writes: (on) => [
				cacheWrite<MemoryMode>(memoryModeKey(source), (current) =>
					current.available
						? { ...current, mode: on ? "spec" : "off" }
						: current,
				),
			],
			invalidate: [
				source === "local" ? ["memory", "local"] : ["memory"],
				["memory-dreams"],
			],
		}),
	};
}

/** Settings, Memory: whether chats recall and save memory (one switch per memory the app has). */
export function MemorySettings() {
	// The desktop app also keeps memory for chats on this computer.
	return localMemoryBridge() ? (
		<>
			<MemorySwitch source="local" />
			<MemorySwitch source="cloud" />
		</>
	) : (
		<MemorySwitch source="cloud" />
	);
}

function MemorySwitch({ source }: { source: MemorySource }) {
	const { api } = useMemoryApi(source);
	const queryClient = useQueryClient();
	const mode = useQuery({
		queryKey: memoryModeKey(source),
		queryFn: () => api.readMode(),
	});
	const change = useMutation(
		memoryModeChange(queryClient, (input) => api.saveMode(input), source),
	);
	return (
		<MemorySettingsView
			on={mode.data ? mode.data.mode !== "off" : undefined}
			available={mode.data?.available ?? true}
			error={saveErrorMessage(change.error) ?? shownError(mode.error)}
			onRetry={mode.error ? () => void mode.refetch() : undefined}
			onChange={(on) => change.mutate(on)}
			{...(source === "local"
				? { local: true }
				: localMemoryBridge()
					? { cloudToo: true }
					: {})}
		/>
	);
}

export function MemorySettingsView(props: {
	/** Undefined until the saved mode is known: the switch shows as loading. */
	readonly on: boolean | undefined;
	readonly available: boolean;
	readonly error?: string;
	/** Reads the setting again, when reading it failed. */
	readonly onRetry?: () => void;
	readonly onChange: (on: boolean) => void;
	/** Memory of chats on this computer (the desktop app), not the cloud's. */
	readonly local?: boolean;
	/** The cloud's, in an app that also has this computer's. */
	readonly cloudToo?: boolean;
}) {
	return (
		<section className="settings-section">
			<header className="settings-section-head">
				<div>
					<h3>
						{props.local
							? "Memory on this computer"
							: props.cloudToo
								? "Memory in the cloud"
								: "Memory"}
					</h3>
					<p>
						{props.local
							? "Notes for chats on this computer. They stay here as plain files."
							: "What the agent carries from one chat to the next."}
					</p>
				</div>
			</header>
			<div className="settings-group">
				<div className="settings-row">
					<div className="settings-row-text">
						<label
							htmlFor={props.local ? "memory-use-local" : "memory-use"}
							className="settings-row-title"
						>
							Use memory
						</label>
						<span className="settings-row-meta">
							{props.available
								? "When off, chats don't read or save memory. Your own edits still save."
								: "No memory storage on this server."}
						</span>
					</div>
					<div className="settings-row-actions">
						<SettingsSwitch
							id={props.local ? "memory-use-local" : "memory-use"}
							checked={props.available ? props.on : false}
							disabled={!props.available}
							onCheckedChange={props.onChange}
						/>
					</div>
				</div>
			</div>
			<ProblemLine text={props.error} onRetry={props.onRetry} />
		</section>
	);
}
