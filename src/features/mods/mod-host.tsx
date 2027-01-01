import {
	Activity,
	Blocks,
	Bug,
	Camera,
	ChartColumn,
	ClipboardList,
	FileText,
	Gauge,
	GitPullRequest,
	ListChecks,
	type LucideIcon,
	MessageSquare,
	Music,
	Palette,
	Rocket,
	Sparkles,
	SquareTerminal,
	Star,
	Timer,
	WandSparkles,
	Zap,
} from "lucide-react";
import {
	Component,
	type ComponentType,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { customizationsSignature } from "#/domain/account-customizations";
import { desktopBridge } from "#/domain/desktop-bridge";
import { ModDataError, pluginDataCode } from "#/domain/mod-data";
import {
	MOD_SANDBOX,
	modLogicDocument,
	modPageDocument,
} from "#/domain/mod-frame";
import type { ModIcon } from "#/domain/mod-manifest";
import {
	type LoadedMod,
	loadMod,
	type ModSlots,
	NO_SLOTS,
	placeModSlots,
} from "#/domain/mod-registry";
import { onScenePace } from "#/features/app/scene-pace";
import { onWindowSeen, windowSeen } from "#/features/app/window-seen";
import {
	type CustomizationsView,
	customizationsStore,
	safeModeOf,
	useCustomizations,
} from "./customizations-store";
import { onThemeChanged, readFrameTheme, useFrameTheme } from "./frame-theme";
import {
	modPage,
	modQuestions,
	modStatus,
	useModQuestion,
	useModStatus,
} from "./mod-page";
import { createModRuntime, type ModServices } from "./mod-runtime";
import { surfaceCall } from "./mod-surface-services";
import { ModSurfacesHost } from "./mod-surfaces-host";
import { PluginApprovalCards } from "./plugin-approval-card";
import { useModBuiltins } from "./use-mod-builtins";
import { USER_STYLES_GLOBAL } from "./user-styles";

/**
 * Mods on the page: their frames, their slots, and the services their calls
 * reach (mod-runtime.ts checks every call first). Everything here falls back
 * to the built-in UI: a mod that fails shows nothing, never breaks the page.
 */

const STORAGE_PREFIX = "ytimesy.mod-storage.";
const MAX_STORAGE_CHARS = 256 * 1024;
const ALLOWED_HOSTS_KEY = "ytimesy.mod-allowed-hosts";
/** Mods turned off in this browser after a crash (the web has no folder to go back in). */
const webOff = new Set<string>();

function storageOf(folder: string): Record<string, string> {
	try {
		const value = JSON.parse(
			window.localStorage.getItem(STORAGE_PREFIX + folder) ?? "{}",
		);
		return value && typeof value === "object"
			? (value as Record<string, string>)
			: {};
	} catch {
		return {};
	}
}
function saveStorage(folder: string, values: Record<string, string>) {
	const text = JSON.stringify(values);
	if (text.length > MAX_STORAGE_CHARS)
		throw new Error("This mod's storage is full.");
	try {
		window.localStorage.setItem(STORAGE_PREFIX + folder, text);
	} catch {
		throw new Error("Storage is not available here.");
	}
}
function allowedHosts(): Record<string, string[]> {
	try {
		return JSON.parse(window.localStorage.getItem(ALLOWED_HOSTS_KEY) ?? "{}");
	} catch {
		return {};
	}
}

/** Live plugin data reaches panels on the desktop only (mod-data.ts). */
function desktopData(): ModServices["data"] {
	return {
		available: (pluginId) => {
			const bridge = desktopBridge()?.mods;
			if (!bridge?.dataGet) return "needs-desktop";
			const current = customizationsStore.get();
			return pluginDataCode(
				current.source === "desktop"
					? (current.snapshot.plugins ?? [])
					: undefined,
				pluginId,
			);
		},
		async get(pluginId, key) {
			const answer = await desktopBridge()?.mods?.dataGet?.(pluginId, key);
			if (!answer) throw new ModDataError("needs-desktop");
			if (!answer.ok) throw new ModDataError(answer.code, answer.message);
			return answer.value === null || answer.value === undefined
				? null
				: { value: answer.value, at: answer.at ?? Date.now() };
		},
		async call(pluginId, name, args) {
			const answer = await desktopBridge()?.mods?.dataCall?.(
				pluginId,
				name,
				args,
			);
			if (!answer) throw new ModDataError("needs-desktop");
			if (!answer.ok) throw new ModDataError(answer.code, answer.message);
			return answer.value;
		},
	};
}

const services: ModServices = {
	readChat: () => modPage.readChat(),
	insert(text) {
		const composer = modPage.composer();
		if (!composer) return false;
		composer.insert(text);
		return true;
	},
	async send(modName, text) {
		if (!modPage.composer()) return false;
		const yes = await modQuestions.ask({ kind: "send", modName, text });
		const composer = modPage.composer();
		if (!yes || !composer) return false;
		composer.send(text);
		return true;
	},
	async allowHost(folder, modName, host) {
		if (allowedHosts()[folder]?.includes(host)) return true;
		const yes = await modQuestions.ask({ kind: "host", modName, host });
		if (!yes) return false;
		const all = allowedHosts();
		all[folder] = [...(all[folder] ?? []), host];
		try {
			window.localStorage.setItem(ALLOWED_HOSTS_KEY, JSON.stringify(all));
		} catch {
			// asked again next time
		}
		return true;
	},
	async fetch(folder, call) {
		const desktopFetch = desktopBridge()?.mods?.fetch;
		const request = {
			url: call.url,
			method: call.httpMethod,
			headers: call.headers,
			...(call.body !== null ? { body: call.body } : {}),
		};
		if (desktopFetch) return desktopFetch(folder, request);
		const response = await window.fetch(call.url, {
			method: call.httpMethod,
			headers: call.headers,
			...(call.body !== null ? { body: call.body } : {}),
			credentials: "omit",
			// Never followed: a redirect could leave the listed host. It comes back as a non-OK answer.
			redirect: "manual",
		});
		return {
			status: response.status,
			text: (await response.text()).slice(0, 1_000_000),
		};
	},
	storage: {
		get: (folder, key) => storageOf(folder)[key] ?? null,
		set(folder, key, value) {
			saveStorage(folder, { ...storageOf(folder), [key]: value });
		},
		remove(folder, key) {
			const values = storageOf(folder);
			delete values[key];
			saveStorage(folder, values);
		},
	},
	setStatus: (key, text) => modStatus.set(key, text),
	surface: surfaceCall,
	listThreads: () => modPage.threads()?.list() ?? [],
	listSuperAgents: () => modPage.threads()?.superAgents() ?? [],
	openThread: (id) => modPage.threads()?.open(id) ?? false,
	openFile: (path) => modPage.files()?.open(path) ?? false,
	data: desktopData(),
	loaded(folder) {
		void desktopBridge()
			?.mods?.markGood?.(folder)
			.catch(() => undefined);
	},
	crashed(folder, modName) {
		const crashed = desktopBridge()?.mods?.crashed;
		if (crashed) {
			void crashed(folder).then(
				(outcome) =>
					toast(
						outcome.action === "reverted"
							? `${modName} went back to its last working version.`
							: `${modName} is turned off: it did not load.`,
					),
				() => undefined,
			);
			return;
		}
		webOff.add(folder);
		toast(`${modName} is turned off: it did not load.`);
		for (const listener of offListeners) listener();
	},
};
const offListeners = new Set<() => void>();

/** A slot that throws shows nothing; the built-in UI around it keeps working. */
class ModSlotBoundary extends Component<
	{ children: ReactNode },
	{ failed: boolean }
> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? null : this.props.children;
	}
}

function guarded<P extends object>(Slot: ComponentType<P>) {
	return function GuardedSlot(props: P) {
		return (
			<ModSlotBoundary>
				<Slot {...props} />
			</ModSlotBoundary>
		);
	};
}

export const modRuntime = createModRuntime(services);

/** The app's own drawing of each icon a mod's button may name. */
const MOD_ICON_SHAPES: Record<ModIcon, LucideIcon> = {
	blocks: Blocks,
	sparkles: Sparkles,
	wand: WandSparkles,
	"list-checks": ListChecks,
	"file-text": FileText,
	clipboard: ClipboardList,
	timer: Timer,
	gauge: Gauge,
	activity: Activity,
	chart: ChartColumn,
	bug: Bug,
	"git-pull-request": GitPullRequest,
	rocket: Rocket,
	camera: Camera,
	music: Music,
	palette: Palette,
	star: Star,
	zap: Zap,
	message: MessageSquare,
	terminal: SquareTerminal,
};
function ModIconShape(props: { icon?: ModIcon; size: number }) {
	const Shape = MOD_ICON_SHAPES[props.icon ?? "blocks"] ?? Blocks;
	return <Shape size={props.size} strokeWidth={1.5} />;
}

const MAX_THEME_TOKENS = 40;
/**
 * The theme for every mod frame: the person's theme as frame-theme.ts reads
 * it (resolved colours and the light or dark scheme), plus a style's own
 * extra tokens (`--app-glow`), whose names come from the user styles' sheet
 * and whose values come from the page. Nothing while customization is off.
 */
function pageTheme() {
	const theme = readFrameTheme();
	if (!theme) return null;
	const css = getComputedStyle(document.documentElement);
	const tokens: Record<string, string> = {};
	const sheet = (
		window as unknown as Record<string, CSSStyleSheet | undefined>
	)[USER_STYLES_GLOBAL];
	let text = "";
	try {
		for (const rule of sheet?.cssRules ?? []) text += rule.cssText;
	} catch {
		// no sheet yet
	}
	for (const [name] of text.matchAll(/--app-[a-z-]+/g)) {
		if (Object.keys(tokens).length >= MAX_THEME_TOKENS) break;
		const value = css.getPropertyValue(name).trim();
		if (value) tokens[name] = value;
	}
	return { scheme: theme.scheme, tokens: { ...tokens, ...theme.tokens } };
}

function sourcesOf(current: CustomizationsView) {
	if (current.source === "desktop") return current.snapshot.mods ?? [];
	if (current.source === "account") return current.account.mods ?? [];
	return [];
}
function offOf(current: CustomizationsView) {
	if (current.source === "desktop") return current.snapshot.off ?? [];
	if (current.source === "account") return current.account.off ?? [];
	return [];
}

/** The mods that load, and where each shows up. */
export function useModSlots(takenCommands?: ReadonlySet<string>): ModSlots {
	const current = useCustomizations();
	const [, setVersion] = useState(0);
	useEffect(() => {
		const changed = () => setVersion((value) => value + 1);
		offListeners.add(changed);
		return () => {
			offListeners.delete(changed);
		};
	}, []);
	const loaded = useLoadedMods(current);
	const safeMode = safeModeOf(current).on;
	const offKey = [...offOf(current), ...webOff].sort().join(",");
	return useMemo(
		() =>
			loaded.length
				? placeModSlots(loaded, {
						safeMode,
						off: new Set(offKey ? offKey.split(",") : []),
						...(takenCommands ? { takenCommands } : {}),
					})
				: NO_SLOTS,
		[loaded, safeMode, offKey, takenCommands],
	);
}

let lastLoaded: {
	readonly signature: string;
	readonly loaded: readonly LoadedMod[];
} | null = null;

function useLoadedMods(current: CustomizationsView): readonly LoadedMod[] {
	const sources = sourcesOf(current);
	const signature = customizationsSignature({ styles: [], mods: sources });
	// biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for the sources.
	return useMemo(() => {
		// Every part on the page (each code block, say) asks: read once per change.
		if (lastLoaded?.signature === signature) return lastLoaded.loaded;
		const loaded = sources
			.map((source) => loadMod(source))
			.filter((mod): mod is LoadedMod => mod !== null);
		lastLoaded = { signature, loaded };
		return loaded;
	}, [signature]);
}

/** Every mod, loaded or not (Settings lists them with their problems). */
export function useAllMods(): readonly LoadedMod[] {
	return useLoadedMods(useCustomizations());
}

/** A key that changes whenever a mod's files do: its frames start over (hot reload). */
function filesKey(mod: Extract<LoadedMod, { ok: true }>) {
	return customizationsSignature({
		styles: [],
		mods: [{ folder: mod.folder, files: mod.files }],
	});
}

/** A frame loading behind the one on screen: laid over it, not drawn, not clickable. */
const PENDING_FRAME_STYLE = {
	position: "absolute",
	inset: 0,
	width: "100%",
	height: "100%",
	visibility: "hidden",
	pointerEvents: "none",
} as const;

/**
 * A mod's frame the person can see, changed without a blink: when the mod's
 * files change, the new version loads hidden behind the old one and takes its
 * place only once it says it is ready. (A frame that never gets ready, or
 * crashes, never replaces it; the mod goes back by itself, as before.)
 */
function SwappingFrame(props: {
	readonly mod: Extract<LoadedMod, { ok: true }>;
	readonly kind: "logic" | "page";
	readonly entry?: string;
	readonly title: string;
	readonly autoHeight?: boolean;
	readonly className?: string;
	readonly slotKey?: string;
	readonly scene?: boolean;
	readonly onCanvasesLost?: () => void;
}) {
	const key = filesKey(props.mod);
	const [shown, setShown] = useState({ key, mod: props.mod });
	const pending = key === shown.key ? null : { key, mod: props.mod };
	return (
		<>
			<ModFrame key={shown.key} {...props} mod={shown.mod} />
			{pending ? (
				<ModFrame
					key={pending.key}
					{...props}
					mod={pending.mod}
					pending
					onLoaded={() => setShown(pending)}
				/>
			) : null}
		</>
	);
}

/** One sandboxed frame of a mod, registered with the runtime for as long as it is on the page. */
export function ModFrame(props: {
	readonly mod: Extract<LoadedMod, { ok: true }>;
	readonly kind: "logic" | "page";
	readonly entry?: string;
	readonly title: string;
	readonly autoHeight?: boolean;
	readonly className?: string;
	readonly slotKey?: string;
	/** A picture behind the app (mod-runtime.ts). */
	readonly scene?: boolean;
	readonly onLoaded?: () => void;
	/** The page's canvases came back empty after a graphics restart. */
	readonly onCanvasesLost?: () => void;
	/** A part's data (mod-parts.ts): sent as `part.input` once loaded and whenever it changes. */
	readonly input?: unknown;
	/** Every crash of this frame, including never loading. */
	readonly onCrash?: (message: string) => void;
	/** With autoHeight: the tallest it grows (400 by default). */
	readonly maxHeight?: number;
	/** A new version loading behind the one on screen: hidden until it is ready (SwappingFrame). */
	readonly pending?: boolean;
}) {
	const ref = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState<number | null>(null);
	const [loaded, setLoaded] = useState(false);
	const { mod, kind, entry, autoHeight, scene } = props;
	const onLoaded = useRef(props.onLoaded);
	onLoaded.current = props.onLoaded;
	const contentWindow = useCallback(() => ref.current?.contentWindow, []);
	// The person's theme: in the document when it is made, then sent on each change.
	const theme = useFrameTheme(contentWindow, loaded);
	const onCanvasesLost = useRef(props.onCanvasesLost);
	onCanvasesLost.current = props.onCanvasesLost;
	const onCrash = useRef(props.onCrash);
	onCrash.current = props.onCrash;
	const maxHeight = props.maxHeight ?? 400;
	const inputText =
		props.input === undefined ? null : JSON.stringify(props.input);
	const ready = useModBuiltins(mod.files[entry ?? ""] ?? "");
	const document = useMemo(
		() =>
			kind === "logic"
				? modLogicDocument(mod.files[mod.manifest.main ?? ""] ?? "", theme)
				: ready
					? modPageDocument(mod.files[entry ?? ""] ?? "", mod.files, theme)
					: "",
		[mod, kind, entry, theme, ready],
	);
	useEffect(() => {
		const target = ready ? ref.current?.contentWindow : null;
		if (!target) return;
		modRuntime.forget(mod.folder);
		return modRuntime.register(target, {
			folder: mod.folder,
			manifest: mod.manifest,
			kind,
			...(scene ? { scene } : {}),
			onReady: () => {
				setLoaded(true);
				onLoaded.current?.();
			},
			onCanvasesLost: () => onCanvasesLost.current?.(),
			onCrash: (message: string) => onCrash.current?.(message),
			...(autoHeight
				? { onResize: (next: number) => setHeight(Math.min(maxHeight, next)) }
				: {}),
		});
	}, [mod, kind, autoHeight, maxHeight, scene, ready]);
	useEffect(() => {
		if (!loaded || inputText === null) return;
		ref.current?.contentWindow?.postMessage(
			{
				ytimesyMod: 1,
				type: "event",
				name: "part.input",
				data: JSON.parse(inputText),
			},
			"*",
		);
	}, [loaded, inputText]);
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
			data-mod-pending={props.pending ? "true" : undefined}
			style={{
				...(props.autoHeight ? { height: height ?? 0 } : {}),
				...(props.pending ? PENDING_FRAME_STYLE : {}),
			}}
		/>
	);
}

/**
 * Mounted once by the root: the message listener, the load watchdog, the
 * mods' logic frames (hidden) and the questions they ask the person.
 */
export function ModHost() {
	const slots = useModSlots();
	// Each changed mod's pages load once, hidden, so a page that crashes is
	// caught (and goes back) even when its tab or section is not on screen.
	const [checked, setChecked] = useState<ReadonlyMap<string, string>>(
		new Map(),
	);
	const pages = [
		...slots.panelTabs,
		...slots.sidebarSections,
		...slots.pages,
		...slots.overlays,
	].filter(({ mod, key }) => checked.get(key) !== filesKey(mod));
	// Mods' pages follow the app's look: sent now and after every style change.
	useEffect(() => {
		let frame = 0;
		const send = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				const theme = pageTheme();
				if (theme) modRuntime.setTheme(theme.tokens, theme.scheme);
			});
		};
		send();
		const stop = customizationsStore.subscribe(send);
		const stopTheme = onThemeChanged(send);
		return () => {
			cancelAnimationFrame(frame);
			stop();
			stopTheme();
		};
	}, []);
	// Scenes and panels stand still while nobody can see the window.
	useEffect(() => {
		modRuntime.setSeen(windowSeen());
		return onWindowSeen((seen) => modRuntime.setSeen(seen));
	}, []);
	useEffect(() => onScenePace((pace) => modRuntime.setPace(pace)), []);
	// Live plugin data (desktop): published values reach subscribed panels, and a plugin's state change tells them why data stopped.
	useEffect(() => {
		const stopData = desktopBridge()?.mods?.onData?.((event) =>
			modRuntime.dataPublished(event.plugin, event.key, event.data),
		);
		const stopState = customizationsStore.subscribe(
			() => void modRuntime.dataAvailabilityChanged(),
		);
		return () => {
			stopData?.();
			stopState();
		};
	}, []);
	useEffect(() => {
		const listener = (event: MessageEvent) =>
			void modRuntime.handleMessage(event.source, event.data);
		window.addEventListener("message", listener);
		const watchdog = setInterval(() => modRuntime.checkLoadTimeouts(), 2000);
		return () => {
			window.removeEventListener("message", listener);
			clearInterval(watchdog);
		};
	}, []);
	return (
		<>
			<PluginApprovalCards />
			<div className="mod-logic-frames" aria-hidden="true">
				{slots.logic.map((mod) => (
					<ModFrame
						key={`${mod.folder}:${filesKey(mod)}`}
						mod={mod}
						kind="logic"
						title={mod.manifest.name}
					/>
				))}
				{pages.map(({ mod, slot, key }) => (
					<ModFrame
						key={`check:${key}:${filesKey(mod)}`}
						mod={mod}
						kind="page"
						entry={slot.entry}
						title={slot.title}
						onLoaded={() =>
							setChecked((current) => new Map(current).set(key, filesKey(mod)))
						}
					/>
				))}
			</div>
			<ModBackground />
			<ModSurfacesHost slots={slots} />
			<ModQuestionDialog />
		</>
	);
}

/**
 * A mod's page drawn behind the whole app (a "background" slot). It can be
 * seen, never used: no clicks, no focus, hidden from assistive tech. The app
 * shows through only where a style makes its surfaces see-through.
 */
function ModBackgroundSlot() {
	const { backgrounds } = useModSlots();
	const placed = backgrounds[0];
	const [loads, setLoads] = useState(0);
	useEffect(() => {
		if (!placed) return;
		document.documentElement.dataset.modBackground = placed.key;
		return () => {
			delete document.documentElement.dataset.modBackground;
		};
	}, [placed]);
	if (!placed) return null;
	return (
		<div
			className="mod-background"
			aria-hidden="true"
			inert
			data-mod-slot={placed.key}
		>
			<SwappingFrame
				key={loads}
				onCanvasesLost={() => setLoads((count) => count + 1)}
				mod={placed.mod}
				kind="page"
				entry={placed.slot.entry}
				title={placed.slot.title}
				className="mod-background-frame"
				scene
			/>
		</div>
	);
}

function ModQuestionDialog() {
	const question = useModQuestion();
	if (!question) return null;
	const sending = question.kind === "send";
	return (
		<div className="mod-question-backdrop">
			<div
				role="alertdialog"
				aria-labelledby="mod-question-title"
				className="mod-question"
				data-mod-question={question.kind}
			>
				<p id="mod-question-title" className="mod-question-title">
					{sending
						? `${question.modName} wants to send a message`
						: `Let ${question.modName} reach ${question.host}?`}
				</p>
				{sending ? (
					<p className="mod-question-text">{question.text}</p>
				) : (
					<p
						className="mod-question-meta"
						title="It can send and read data there; you can remove the mod in Settings, Mods."
					>
						Asked once for this site.
					</p>
				)}
				<div className="mod-question-actions">
					<button
						type="button"
						className="settings-secondary"
						onClick={() => modQuestions.answer(false)}
					>
						{sending ? "Cancel" : "Don't allow"}
					</button>
					<button
						type="button"
						className="settings-primary"
						onClick={() => modQuestions.answer(true)}
					>
						{sending ? "Send" : "Allow"}
					</button>
				</div>
			</div>
		</div>
	);
}

/** Sidebar sections of mods: a titled frame each, sized to its content. */
function ModSidebarSectionsSlot() {
	const { sidebarSections } = useModSlots();
	if (!sidebarSections.length) return null;
	return (
		<>
			{sidebarSections.map(({ mod, slot, key }) => (
				<section
					key={key}
					className="sidebar-y-section mod-sidebar-section"
					data-mod-slot={key}
					style={{ position: "relative" }}
				>
					<div className="sidebar-status-heading sidebar-section-header">
						<h3 className="sidebar-section-title">{slot.title}</h3>
					</div>
					<SwappingFrame
						mod={mod}
						kind="page"
						entry={slot.entry}
						title={slot.title}
						autoHeight
						slotKey={key}
						className="mod-sidebar-frame"
					/>
				</section>
			))}
		</>
	);
}

/** Buttons mods add next to the composer's own; a click is the mod's "action" event. */
function ModComposerActionsSlot() {
	const { composerActions } = useModSlots();
	return (
		<>
			{composerActions.map(({ mod, slot, key }) => (
				<button
					key={key}
					type="button"
					className="composer-control mod-composer-action"
					aria-label={slot.title}
					title={slot.title}
					data-mod-slot={key}
					onClick={() =>
						modRuntime.emit("action", { slot: slot.id }, mod.folder)
					}
				>
					<ModIconShape icon={slot.icon} size={16} />
				</button>
			))}
		</>
	);
}

function ModStatusItem(props: {
	readonly slotKey: string;
	readonly title: string;
}) {
	const text = useModStatus(props.slotKey);
	if (!text) return null;
	return (
		<span
			className="mod-status-item"
			title={props.title}
			data-mod-slot={props.slotKey}
		>
			{text}
		</span>
	);
}

/** Short text items mods keep near the composer's model picker. */
function ModStatusItemsSlot() {
	const { statusItems } = useModSlots();
	return (
		<>
			{statusItems.map(({ slot, key }) => (
				<ModStatusItem key={key} slotKey={key} title={slot.title} />
			))}
		</>
	);
}

/** Actions mods add to a reply; a click is the mod's "action" event with the message's text. */
function ModMessageActionsSlot(props: {
	readonly text: string;
	readonly messageId?: string;
}) {
	const { messageActions } = useModSlots();
	return (
		<>
			{messageActions.map(({ mod, slot, key }) => (
				<button
					key={key}
					type="button"
					className="session-message-copy mod-message-action"
					aria-label={slot.title}
					title={slot.title}
					data-mod-slot={key}
					onClick={() =>
						modRuntime.emit(
							"action",
							{
								slot: slot.id,
								message: { id: props.messageId ?? null, text: props.text },
							},
							mod.folder,
						)
					}
				>
					<ModIconShape icon={slot.icon} size={14} />
				</button>
			))}
		</>
	);
}

/** A right-panel tab's body: the mod's page, full height. */
function ModPanelBodySlot(props: { readonly slotKey: string }) {
	const { panelTabs } = useModSlots();
	const placed = panelTabs.find((tab) => tab.key === props.slotKey);
	if (!placed) return null;
	return (
		<section
			className="mod-panel"
			data-mod-slot={placed.key}
			style={{ position: "relative" }}
		>
			<SwappingFrame
				mod={placed.mod}
				kind="page"
				entry={placed.slot.entry}
				title={placed.slot.title}
				slotKey={placed.key}
				className="mod-panel-frame"
			/>
		</section>
	);
}

const ModBackground = guarded(ModBackgroundSlot);

export const ModSidebarSections = guarded(ModSidebarSectionsSlot);

export const ModComposerActions = guarded(ModComposerActionsSlot);

export const ModStatusItems = guarded(ModStatusItemsSlot);

export const ModMessageActions = guarded(ModMessageActionsSlot);

export const ModPanelBody = guarded(ModPanelBodySlot);
