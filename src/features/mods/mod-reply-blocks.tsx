import {
	Component,
	Fragment,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type ReplyBlockNames,
	type ReplySegment,
	splitReplyBlocks,
} from "#/domain/mod-reply-blocks";
import type { PlacedSurface } from "#/domain/mod-surface-registry";
import { SurfaceFrame } from "./mod-surface-frame";
import { useSurfaceSlots } from "./mod-surfaces-store";

/**
 * Blocks of the agent's replies that installed mods draw (mod-reply-blocks.ts
 * in the domain): each a sandboxed frame inline in the message, sized to its
 * content (560 px at most). The block's text shows until the frame loads,
 * and again if it crashes. A frame mounts when the block comes near the
 * screen and unmounts far from it, so a long chat stays light; its last
 * height stays, so nothing above the screen moves.
 */

const MIN_HEIGHT = 48;
const MAX_HEIGHT = 560;
/** Mount this far before the block scrolls into view; unmount past it. */
const NEAR = "900px 0px";

type MarkdownRender = (text: string, key: string) => ReactNode;

/** One finished reply segment, with the blocks mods draw cut out of its Markdown. */
export function ModReplySegments(props: {
	readonly text: string;
	/** The reply's segment key (`<message id>:<index>`): the plain case keeps it. */
	readonly segmentKey: string;
	readonly markdown: MarkdownRender;
}) {
	const { replyBlocks } = useSurfaceSlots();
	const names = useMemo<ReplyBlockNames>(
		() => ({
			fences: new Set(
				replyBlocks.flatMap(({ slot }) => (slot.fence ? [slot.fence] : [])),
			),
			directives: new Set(
				replyBlocks.flatMap(({ slot }) =>
					slot.directive ? [slot.directive] : [],
				),
			),
		}),
		[replyBlocks],
	);
	const segments = useMemo(
		() => splitReplyBlocks(props.text, names),
		[props.text, names],
	);
	if (segments.length === 1 && segments[0]?.kind === "markdown")
		return <>{props.markdown(props.text, props.segmentKey)}</>;
	return (
		<>
			{segments.map((segment, index) => {
				const key = `${props.segmentKey}:${index}`;
				if (segment.kind === "markdown")
					return (
						<Fragment key={key}>{props.markdown(segment.text, key)}</Fragment>
					);
				const placed = replyBlocks.find(({ slot }) =>
					segment.via === "fence"
						? slot.fence === segment.name
						: slot.directive === segment.name,
				);
				const fallback = props.markdown(segment.raw, `${key}:raw`);
				return placed ? (
					<BlockBoundary key={key} fallback={fallback}>
						<ReplyBlock
							placed={placed}
							segment={segment}
							blockKey={key}
							fallback={fallback}
						/>
					</BlockBoundary>
				) : (
					<Fragment key={key}>{fallback}</Fragment>
				);
			})}
		</>
	);
}

/** A block whose own code throws shows its text, never breaks the reply. */
class BlockBoundary extends Component<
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

/** Whether the element is near the screen now (and as it scrolls). */
function useNearScreen(ref: React.RefObject<HTMLElement | null>) {
	const [near, setNear] = useState(false);
	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		if (typeof IntersectionObserver === "undefined") {
			setNear(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries.at(-1);
				if (entry) setNear(entry.isIntersecting);
			},
			{ rootMargin: NEAR },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref]);
	return near;
}

function ReplyBlock(props: {
	readonly placed: PlacedSurface<"reply.block">;
	readonly segment: Extract<ReplySegment, { kind: "block" }>;
	readonly blockKey: string;
	readonly fallback: ReactNode;
}) {
	const { placed, segment } = props;
	const ref = useRef<HTMLDivElement>(null);
	const near = useNearScreen(ref);
	const [state, setState] = useState<"loading" | "ready" | "crashed">(
		"loading",
	);
	/** The frame's last height: kept while it is unmounted, so the page does not move. */
	const [height, setHeight] = useState<number | null>(null);
	// A new block text (or a mod's new files) draws again.
	// biome-ignore lint/correctness/useExhaustiveDependencies: these stand for the frame's inputs.
	useEffect(() => setState("loading"), [segment.raw, placed.mod]);
	useEffect(() => {
		if (!near && state === "ready") setState("loading");
	}, [near, state]);
	const crashed = state === "crashed";
	const showFrame = near && !crashed;
	const ready = showFrame && state === "ready";
	return (
		<div
			ref={ref}
			className="mod-reply-block"
			data-mod-block={placed.key}
			data-block-state={crashed ? "crashed" : ready ? "ready" : "loading"}
		>
			{showFrame ? (
				<SurfaceFrame
					mod={placed.mod}
					entry={placed.slot.entry}
					title={placed.slot.title}
					slotKey={placed.key}
					className="mod-reply-block-frame"
					block={{
						via: segment.via,
						name: segment.name,
						text: segment.body,
						attributes: segment.attributes,
						key: props.blockKey,
					}}
					autoHeight={{ min: MIN_HEIGHT, max: MAX_HEIGHT }}
					isolated
					onReady={() => setState((now) => (now === "crashed" ? now : "ready"))}
					onCrash={() => setState("crashed")}
					onHeight={setHeight}
					style={ready ? undefined : HIDDEN_FRAME}
				/>
			) : null}
			{ready ? null : height !== null && !crashed ? (
				<div
					className="mod-reply-block-placeholder"
					style={{ height }}
					aria-hidden="true"
				/>
			) : (
				<div className="mod-reply-block-fallback">
					{props.fallback}
					{crashed ? (
						<p className="mod-reply-block-note">
							{placed.mod.manifest.name} could not draw this block.
						</p>
					) : null}
				</div>
			)}
		</div>
	);
}

/** Loading: laid out (so it can measure itself) but not seen and not in the way. */
const HIDDEN_FRAME = {
	position: "absolute",
	visibility: "hidden",
	pointerEvents: "none",
} as const;
