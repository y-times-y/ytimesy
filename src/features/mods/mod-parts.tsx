import {
	Component,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { customizationsSignature } from "#/domain/account-customizations";
import { choosePartDrawers } from "#/domain/mod-parts";
import type { ModSlots } from "#/domain/mod-registry";
import { useCustomizationOn } from "./customization-flag";
import { ModFrame, useModSlots } from "./mod-host";
import { usePartChoices } from "./part-choices";

/**
 * A built-in part a mod may draw instead (mod-parts.ts). The built-in part
 * is the children: it stays mounted under the mod's page, hidden only once
 * that page has loaded, so a crash or a page that never loads shows it again
 * with its state as it was. "decorate" keeps it visible and adds the page
 * above it. With customization off, or no mod for the part, this is the
 * children and nothing else.
 */

type Placed = ModSlots["parts"][number];

/** Parts' health on this page, for Settings ("stopped, showing the built-in one"). */
const stopped = new Set<string>();
const stoppedListeners = new Set<() => void>();
function markStopped(slotKey: string, on: boolean) {
	if (stopped.has(slotKey) === on) return;
	if (on) stopped.add(slotKey);
	else stopped.delete(slotKey);
	for (const listener of stoppedListeners) listener();
}
export function useStoppedParts(): ReadonlySet<string> {
	const [, setVersion] = useState(0);
	useEffect(() => {
		const changed = () => setVersion((value) => value + 1);
		stoppedListeners.add(changed);
		return () => {
			stoppedListeners.delete(changed);
		};
	}, []);
	return stopped;
}

/** The placed slot that draws this part key now; null for the built-in part. */
export function useModPart(partKey: string | null): Placed | null {
	const on = useCustomizationOn();
	const { parts } = useModSlots();
	const choices = usePartChoices();
	const drawers = useMemo(
		() => choosePartDrawers(parts, choices),
		[parts, choices],
	);
	return on && partKey ? (drawers.get(partKey) ?? null) : null;
}

/** Whether a mod draws some language's code blocks now (settled replies then render through the parts). */
export function useCodeBlockParts(): boolean {
	const on = useCustomizationOn();
	const { parts } = useModSlots();
	return on && parts.some((placed) => placed.slot.part === "code-block");
}

/** Our own code failing around a part shows the built-in part. */
class PartBoundary extends Component<
	{ readonly fallback: ReactNode; readonly children: ReactNode },
	{ failed: boolean }
> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? this.props.fallback : this.props.children;
	}
}

function filesKey(placed: Placed) {
	return customizationsSignature({
		styles: [],
		mods: [{ folder: placed.mod.folder, files: placed.mod.files }],
	});
}

export function ModPart(props: {
	/** `thread-list`, `file-viewer:csv`, ... (mod-parts.ts partKeysOf). */
	readonly partKey: string | null;
	/**
	 * What the mod's page is given (mod-part-inputs.ts); computed only when a
	 * mod draws the part, with that mod's capabilities (data behind one is
	 * left out without it).
	 */
	readonly input: (capabilities: readonly string[]) => unknown;
	/** "content": as tall as the page (up to maxHeight); "fill": its container's height. */
	readonly fit?: "content" | "fill";
	readonly maxHeight?: number;
	readonly children: ReactNode;
}) {
	const placed = useModPart(props.partKey);
	// Once a mod drew this part, the wrapper stays (with the built-in part
	// in it) even after the mod is gone, so the built-in part never remounts.
	const drawn = useRef(false);
	if (placed) drawn.current = true;
	if (!drawn.current) return <>{props.children}</>;
	return (
		<PartBoundary fallback={props.children}>
			<DrawnPart
				placed={placed}
				partKey={props.partKey ?? ""}
				input={props.input}
				fit={props.fit ?? "content"}
				maxHeight={props.maxHeight ?? 2000}
			>
				{props.children}
			</DrawnPart>
		</PartBoundary>
	);
}

function DrawnPart(props: {
	readonly placed: Placed | null;
	readonly partKey: string;
	readonly input: (capabilities: readonly string[]) => unknown;
	readonly fit: "content" | "fill";
	readonly maxHeight: number;
	readonly children: ReactNode;
}) {
	const { placed } = props;
	const version = placed ? `${placed.key}:${filesKey(placed)}` : "";
	const [state, setState] = useState<{
		readonly version: string;
		readonly phase: "loading" | "ready" | "stopped";
	}>({ version, phase: "loading" });
	// A new version of the mod (or another pick) gets a fresh start.
	const phase = state.version === version ? state.phase : "loading";
	useEffect(() => {
		if (!placed) return;
		markStopped(placed.key, phase === "stopped");
	}, [placed, phase]);
	const drawing = placed !== null && phase !== "stopped";
	const replacing = drawing && placed.slot.mode === "replace";
	const input = drawing
		? props.input(placed.mod.manifest.capabilities)
		: undefined;
	return (
		<div
			className="mod-part"
			data-mod-part={props.partKey}
			data-mod-part-state={placed ? phase : "builtin"}
			data-mod-part-mode={placed?.slot.mode}
			data-fit={props.fit}
		>
			{drawing ? (
				<div className="mod-part-page" hidden={phase !== "ready"}>
					<ModFrame
						key={version}
						mod={placed.mod}
						kind="page"
						entry={placed.slot.entry}
						title={placed.slot.title}
						slotKey={placed.key}
						className="mod-part-frame"
						autoHeight={props.fit === "content"}
						maxHeight={props.maxHeight}
						input={input}
						onLoaded={() => setState({ version, phase: "ready" })}
						onCrash={() => setState({ version, phase: "stopped" })}
					/>
				</div>
			) : null}
			<div className="mod-part-builtin" hidden={replacing && phase === "ready"}>
				{props.children}
			</div>
		</div>
	);
}
