import {
	type CSSProperties,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	MOD_SANDBOX,
	type ModBlockBoot,
	modPageDocument,
} from "#/domain/mod-frame";
import type { LoadedMod } from "#/domain/mod-registry";
import { useFrameTheme } from "./frame-theme";
import { modRuntime } from "./mod-host";
import { useModBuiltins } from "./use-mod-builtins";

/**
 * One sandboxed frame of a mod's API 2 surface (a reply block, a page, an
 * overlay): the same sandbox, policy and bridge as every mod frame
 * (mod-frame.ts), registered with the runtime for as long as it is mounted.
 * A reply block's frame is isolated: its crash falls back where it is and
 * never counts against the mod.
 */
export function SurfaceFrame(props: {
	readonly mod: Extract<LoadedMod, { ok: true }>;
	readonly entry: string;
	readonly title: string;
	readonly slotKey: string;
	readonly className?: string;
	readonly block?: ModBlockBoot;
	/** Sized to its content between these heights. */
	readonly autoHeight?: { readonly min: number; readonly max: number };
	readonly isolated?: boolean;
	readonly onReady?: () => void;
	readonly onCrash?: (message: string) => void;
	readonly onHeight?: (height: number) => void;
	readonly style?: CSSProperties;
}) {
	const ref = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState<number | null>(null);
	const [loaded, setLoaded] = useState(false);
	const { mod, entry, block, autoHeight, isolated } = props;
	const handlers = useRef(props);
	handlers.current = props;
	const contentWindow = useCallback(() => ref.current?.contentWindow, []);
	const theme = useFrameTheme(contentWindow, loaded);
	const blockJson = block ? JSON.stringify(block) : "";
	const ready = useModBuiltins(mod.files[entry] ?? "");
	// biome-ignore lint/correctness/useExhaustiveDependencies: blockJson stands for the block.
	const document = useMemo(
		() =>
			ready
				? modPageDocument(mod.files[entry] ?? "", mod.files, theme, block)
				: "",
		[mod, entry, theme, blockJson, ready],
	);
	const min = autoHeight?.min ?? 0;
	const max = autoHeight?.max ?? 0;
	useEffect(() => {
		const target = ready ? ref.current?.contentWindow : null;
		if (!target) return;
		return modRuntime.register(target, {
			folder: mod.folder,
			manifest: mod.manifest,
			kind: "page",
			...(isolated ? { isolated: true } : {}),
			onReady: () => {
				setLoaded(true);
				handlers.current.onReady?.();
			},
			onCrash: (message) => handlers.current.onCrash?.(message),
			...(max
				? {
						onResize: (next: number) => {
							const sized = Math.max(min, Math.min(max, Math.ceil(next)));
							setHeight(sized);
							handlers.current.onHeight?.(sized);
						},
					}
				: {}),
		});
	}, [mod, isolated, min, max, ready]);
	// Never an empty frame first: Chrome often does not paint one whose document is replaced a moment later.
	if (!ready) return null;
	return (
		<iframe
			ref={ref}
			title={props.title}
			sandbox={MOD_SANDBOX}
			referrerPolicy="no-referrer"
			srcDoc={document}
			className={props.className}
			data-mod-frame={mod.folder}
			data-mod-slot={props.slotKey}
			data-mod-loaded={loaded ? "true" : undefined}
			style={max ? { ...props.style, height: height ?? min } : props.style}
		/>
	);
}
