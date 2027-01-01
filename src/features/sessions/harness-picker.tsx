import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
	ChevronDown,
	KeyRound,
	Laptop,
	LockKeyhole,
	RefreshCw,
	Search,
	Star,
	Zap,
} from "lucide-react";
import { contextWindowLabel } from "#/domain/context-window-option";
import { modelDisplayName } from "#/domain/model-display";
import { noteFirstStep } from "#/features/analytics/first-steps";
import { ClaudeSignInLine } from "./desktop-sign-in";
import "./model-picker.css";
import { type KeyboardEvent, type ReactNode, useMemo, useState } from "react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import {
	type AgentProviderId,
	offeredAgentProviders,
} from "#/domain/agent-provider";
import { AUTHOR_LABELS, recentModelGenerations } from "#/domain/browse-models";
import {
	claudeCodeCoveredOpenRouterIds,
	claudeCodeSearchMatches,
	isClaudeCodeRoute,
} from "#/domain/claude-code-route";
import { type LocalProvider, parseLocalRouteId } from "#/domain/local-route";
import {
	CLI_UPDATE_ROW_COPY,
	filterLocalSections,
	type LocalSection,
	localSections,
	sectionsNeedingCliUpdate,
} from "#/domain/local-sections";
import { grokSignInLine } from "#/domain/local-setup-view";
import { localSourceLogo } from "#/domain/local-sources";
import { parseModelRouteId } from "#/domain/model-connection";
import { apiPickerSections } from "#/domain/provider-access";
import {
	claudeCodeVersionOf,
	updateCliTool,
	useCliTools,
} from "../local-devices/cli-tools-store";
import {
	GrokPickerSignIn,
	type GrokSignInState,
} from "../local-devices/grok-sign-in";
import { useLocalChats } from "../local-devices/use-local-chats";
import {
	ModelPickerUsage,
	useCloudUsageWindows,
} from "../workspace/usage-windows";
import { AgentProviderMark } from "./agent-provider-mark";
import { ApiModelBrowser } from "./api-model-browser";
import { ClaudeMark } from "./claude-mark";
import { getClaudeSubscription } from "./claude-subscription.fn";
import { codexCatalogKey } from "./codex-catalog-store";
import { CodexMark } from "./codex-mark";
import {
	type ComposerSpeed,
	resolveReasoningLevel,
	type SessionModel,
	sessionModelsFromListed,
} from "./model-capabilities";
import { getModelConnections } from "./model-connections.fn";
import {
	ModelDetailCard,
	ModelDetailProvider,
	type ModelDetailSpec,
	ModelInfoButton,
	ModelRowMeta,
	selectedModelSpec,
	useModelDetail,
} from "./model-detail";
import {
	ModelFavoriteButton,
	type RenderModelFavorite,
} from "./model-favorite-button";
import {
	favoriteModelKey,
	readModelFavorites,
	writeModelFavorites,
} from "./model-picker-favorites";
import { modelContextLabel, nextFocusIndex } from "./model-picker-format";
import { ModelPickerSettings } from "./model-picker-settings";
import { ModelProviderLogo, triggerLogoProvider } from "./model-provider-logo";
import {
	CLAUDE_PLAN_USAGE_HINT,
	SectionPlanUsage,
	useClaudePlanUsageLine,
	useGrokPlanUsageLine,
	usePlanUsageLine,
	usePrefetchPlanUsage,
} from "./plan-usage";
import { AccountPin } from "./subscription-accounts";
import { SubscriptionMark } from "./subscription-mark";
import { useCodexCatalog } from "./use-codex-catalog";

/** The composer's model button; Cmd+Shift+M clicks it. */
export const MODEL_PICKER_ID = "session-harness-select";

/** Shared with the composer's own read of the Codex catalog (session-launcher). */
export { codexCatalogKey };

/** Skeleton rows in the list's own row style while a catalog loads. */
function ModelListSkeleton() {
	return (
		<div className="model-picker-skeleton" aria-hidden="true">
			{[0, 1, 2].map((row) => (
				<div className="model-picker-row" key={row}>
					<span className="model-picker-option" />
				</div>
			))}
		</div>
	);
}

/** API maker sections; mounted only while the picker is open. */
function ApiProviderRail({
	selected,
	onSelect,
}: {
	selected: string | null;
	onSelect: (id: string) => void;
}) {
	const loadConnections = useServerFn(getModelConnections);
	const connections = useQuery({
		queryKey: ["model-connections"],
		queryFn: () => loadConnections(),
	});
	return apiPickerSections(connections.data ?? [])
		.map((id) => [id, AUTHOR_LABELS[id] ?? id] as const)
		.map(([id, label]) => (
			<button
				type="button"
				key={id}
				title={label}
				aria-label={label}
				aria-pressed={selected === id}
				onClick={() => onSelect(id)}
			>
				<ModelProviderLogo provider={id} size={21} />
			</button>
		));
}

export function HarnessPicker({
	connectionContent,
	harnessId,
	onHarnessIdChange,
	models,
	modelId,
	onModelIdChange,
	modelsEnabled,
	onConnect,
	catalogStatus = "ready",
	providerConnected = false,
	reasoningId = "",
	onReasoningIdChange,
	speed = "",
	onSpeedChange,
	alternateContext = false,
	onAlternateContextChange,
	withoutClaudeCode = false,
	localModels = NO_LOCAL_MODELS,
	localName = "This computer",
	localComputerName,
	localOnly = false,
	localOnline = true,
	onAddLocalKey,
	agentSessionId,
}: {
	/** The saved chat, for choosing which of several plan accounts it uses. */
	agentSessionId?: string | null;
	/** Y²: no Claude subscription section (it has no machine for the CLI). */
	withoutClaudeCode?: boolean;
	/**
	 * Models this computer runs with its own keys (the desktop app, paired;
	 * docs/local-execution.md): the rail's "This computer" entry. Empty
	 * elsewhere.
	 */
	localModels?: readonly LocalPickerModel[];
	/** The computer those models run on. */
	localName?: string;
	/** The computer's own name, for the footer (localName is "This computer" here). */
	localComputerName?: string;
	/**
	 * The chat runs on a computer: the picker lists only that computer's
	 * models, grouped by the login that provides them (no cloud models).
	 */
	localOnly?: boolean;
	/** The computer is online (the footer's dot). */
	localOnline?: boolean;
	/**
	 * Opens Settings to this computer's API keys. Only when the chat's
	 * computer is the one this app runs on (keys are saved on it).
	 */
	onAddLocalKey?: () => void;
	connectionContent?: ReactNode;
	harnessId: AgentProviderId;
	onHarnessIdChange: (id: AgentProviderId) => void;
	models: readonly SessionModel[];
	modelId: string;
	onModelIdChange: (id: string) => void;
	modelsEnabled: boolean;
	onConnect?: () => void;
	catalogStatus?: "loading" | "error" | "ready";
	providerConnected?: boolean;
	reasoningId?: string;
	onReasoningIdChange?: (id: string) => void;
	speed?: ComposerSpeed;
	/** `forModelId`: the speed was set for another model than the chosen one (the one browsed in the picker); choosing it takes that model. */
	onSpeedChange?: (speed: ComposerSpeed, forModelId?: string) => void;
	alternateContext?: boolean;
	onAlternateContextChange?: (alternate: boolean) => void;
}) {
	const options = offeredAgentProviders();
	const selected =
		options.find((option) => option.id === harnessId) ?? options[0];
	const [open, setOpen] = useState(false);
	// Read with the composer, so the picker opens at its full height.
	const usageWindows = useCloudUsageWindows();
	const planUsage = usePlanUsageLine(open);
	const [browse, setBrowse] = useState(
		harnessId === "api" && !isClaudeCodeRoute(modelId),
	);
	const [claudeView, setClaudeView] = useState(
		harnessId === "api" && isClaudeCodeRoute(modelId),
	);
	// A local chat's model, or a new chat with nothing chosen: the desktop app
	// leads with this computer.
	const [localPick, setLocalView] = useState(
		parseLocalRouteId(modelId) !== null || !modelId,
	);
	const localView = localOnly || (localPick && localModels.length > 0);
	const loadClaude = useServerFn(getClaudeSubscription);
	const claude = useQuery({
		queryKey: ["claude-subscription"],
		queryFn: () => loadClaude(),
		staleTime: 30_000,
	});
	const claudeData =
		!withoutClaudeCode && claude.data?.enabled ? claude.data : null;
	const claudeConnected =
		claudeData?.status === "connected" || claudeData?.status === "limited";
	const claudeUsage = useClaudePlanUsageLine(open, claudeConnected);
	const [apiProvider, setApiProvider] = useState("openai");
	// The Grok subscription's own rail entry: the xAI models, on the plan.
	const [grokView, setGrokView] = useState(false);
	const loadConnections = useServerFn(getModelConnections);
	const connections = useQuery({
		queryKey: ["model-connections"],
		queryFn: () => loadConnections(),
	});
	const grokSubscription = connections.data?.some(
		(connection) => connection.subscription?.provider === "xai",
	);
	const grokUsage = useGrokPlanUsageLine(open, Boolean(grokSubscription));
	const prefetchUsage = usePrefetchPlanUsage(
		claudeConnected,
		Boolean(grokSubscription),
	);
	const codexCatalog = useCodexCatalog();
	// Hover and focus warm only the plan usage: the Codex list comes from the
	// saved copy (or one read when there is none), never from the trigger.
	const prefetchPlanUsage = prefetchUsage;
	// The Codex section reads its own list; the active harness's `models` only
	// stand in for it when Codex is the active harness.
	// The account's own list wins (it is what "Refresh models" updates); the
	// active harness's models stand in while it has none.
	const accountModels = codexCatalog.models
		? sessionModelsFromListed(codexCatalog.models)
		: [];
	const codexModels = accountModels.length
		? accountModels
		: harnessId === "codex"
			? models
			: [];
	const codexStatus = accountModels.length
		? "ready"
		: harnessId === "codex"
			? catalogStatus
			: codexCatalog.status;
	const codexRetry = harnessId === "codex" ? onConnect : codexCatalog.refetch;
	const [search, setSearch] = useState("");
	const [favoritesOnly, setFavoritesOnly] = useState(false);
	// A computer chat's picker shows one source at a time, like the cloud picker's
	// provider rail; null means the selected model's source.
	const [localSource, setLocalSource] = useState<string | null>(null);
	// A model the installed Claude Code is too old for stays listed, locked, with its update.
	const claudeCodeVersion = claudeCodeVersionOf(useCliTools());
	// Only the app this computer's keys are in says how Grok is used here; an older one does not.
	const localChats = useLocalChats();
	const grokPlan = onAddLocalKey ? localChats?.grokPlan : undefined;
	const grokSignIn = onAddLocalKey ? localChats?.grokSignIn : undefined;
	const allLocalSections = useMemo(
		() => localSections(localModels, { claudeCodeVersion, grokPlan }),
		[localModels, claudeCodeVersion, grokPlan],
	);
	const sections = useMemo(
		() => (localOnly ? allLocalSections : []),
		[localOnly, allLocalSections],
	);
	// The rail entry shown: the one picked, else the selected model's, else the first.
	const localCurrent =
		sections.find((section) => section.id === localSource)?.id ??
		sections.find((section) =>
			section.rows.some((row) => row.route === modelId),
		)?.id ??
		sections[0]?.id ??
		null;
	const [favorites, setFavorites] = useState<readonly string[]>([]);
	// The model the side card shows: the last row hovered or focused. Set from
	// what the rows already hold, so hovering never reads anything.
	const [detail, setDetail] = useState<ModelDetailSpec | null>(null);
	const [detailExpanded, setDetailExpanded] = useState(false);
	const searching = Boolean(search.trim());
	const model = models.find((candidate) => candidate.id === modelId);
	// The button shows what is saved at once: the selected model's mark and name
	// from its route id, before the model list or the catalog has loaded.
	const triggerLogo =
		harnessId === "api"
			? triggerLogoProvider(
					modelId,
					parseModelRouteId(modelId),
					isClaudeCodeRoute(modelId),
				)
			: null;
	const triggerLabel =
		model?.label ??
		(modelId
			? modelDisplayName(modelId)
			: catalogStatus === "loading"
				? null
				: "Select model");
	function chooseModel(id: string) {
		onModelIdChange(id);
		setOpen(false);
	}
	const visibleModels = recentModelGenerations(codexModels).filter(
		(candidate) =>
			candidate.label.toLowerCase().includes(search.trim().toLowerCase()),
	);
	if (!selected) return null;

	function toggleFavorite(id: string, provider: AgentProviderId = harnessId) {
		const key = favoriteModelKey(provider, id);
		const next = favorites.includes(key)
			? favorites.filter((value) => value !== key)
			: [...favorites, key];
		setFavorites(next);
		writeModelFavorites(next);
	}

	function renderFavorite(provider: AgentProviderId): RenderModelFavorite {
		return (id, label) => (
			<ModelFavoriteButton
				label={label}
				favorite={favorites.includes(favoriteModelKey(provider, id))}
				onToggle={() => toggleFavorite(id, provider)}
			/>
		);
	}

	function detailRowProps(spec: ModelDetailSpec) {
		return {
			onPointerEnter: (event: { pointerType?: string }) => {
				if (event.pointerType === "mouse") setDetail(spec);
			},
			onFocus: () => setDetail(spec),
		};
	}
	// Arrow keys walk the options from the search box and between rows.
	function onPickerKeyDown(event: KeyboardEvent<HTMLElement>) {
		if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
		const target = event.target as HTMLElement;
		const inSearch = target.matches(".model-picker-search input");
		if (!inSearch && !target.matches("[data-model-option]")) return;
		if (inSearch && (event.key === "Home" || event.key === "End")) return;
		const options = Array.from(
			event.currentTarget.querySelectorAll<HTMLElement>(
				"[data-model-option]:not(:disabled)",
			),
		);
		const at = options.indexOf(target);
		if (inSearch && event.key === "ArrowUp") return;
		const next = inSearch ? 0 : nextFocusIndex(at, options.length, event.key);
		if (next === null) {
			if (!inSearch && event.key === "ArrowUp" && at === 0) {
				event.preventDefault();
				event.currentTarget
					.querySelector<HTMLInputElement>(".model-picker-search input")
					?.focus();
			}
			return;
		}
		event.preventDefault();
		options[next]?.focus();
		options[next]?.scrollIntoView({ block: "nearest" });
	}
	// The card shows the row last hovered or focused, and the selected model
	// until then, so the reasoning slider it carries is there at once.
	const selectedSpec = selectedModelSpec(harnessId, modelId, model);
	const shownDetail =
		detail ??
		(selectedSpec && grokPlan && parseLocalRouteId(modelId)?.provider === "xai"
			? { ...selectedSpec, plan: true }
			: selectedSpec);
	const detailSelected =
		shownDetail !== null &&
		shownDetail.provider === harnessId &&
		shownDetail.id === modelId;
	const detailModel = detailSelected ? model : undefined;
	// The settings block follows the model being browsed, so a Codex model's
	// Speed is there while Claude is the chosen one; choosing a speed for it
	// takes that model.
	const browsedModel =
		shownDetail && shownDetail.provider === harnessId && !detailSelected
			? models.find((candidate) => candidate.id === shownDetail.id)
			: undefined;
	const settingsModel = browsedModel ?? model;
	const detailFavorite = shownDetail
		? favorites.includes(favoriteModelKey(shownDetail.provider, shownDetail.id))
		: false;

	return (
		<Popover
			open={open}
			onOpenChange={(value) => {
				setOpen(value);
				if (value) noteFirstStep("model_picker_opened");
				if (value) {
					setFavorites(readModelFavorites());
					setSearch("");
					setDetail(null);
					// On a phone the card sits under the list, always folded: open,
					// its slider took half the sheet and left one model row to
					// pick from. The folded row shows the reasoning level; a tap
					// opens it.
					setDetailExpanded(false);
					// Open on the section the chosen model belongs to: Codex,
					// Claude Code, the Grok plan, or its provider's API keys.
					const view = pickerViewFor(harnessId, modelId, connections.data);
					setFavoritesOnly(false);
					setClaudeView(view.kind === "claude");
					setGrokView(view.kind === "grok");
					setBrowse(view.kind === "grok" || view.kind === "api");
					if (view.kind === "grok") setApiProvider("x-ai");
					if (view.kind === "api") setApiProvider(view.author);
				}
			}}
		>
			<PopoverTrigger
				id={MODEL_PICKER_ID}
				className="composer-select harness-select"
				data-control="model-picker"
				aria-label="Model"
				onPointerEnter={prefetchPlanUsage}
				onFocus={prefetchPlanUsage}
				title={`${selected.name}${model ? ` · ${model.label}` : ""}${speed === "ultrafast" ? " · Ultrafast" : speed ? " · Fast" : ""}${alternateContext && model?.contextWindow ? ` · ${contextWindowLabel(model.contextWindow.alternate)} context` : ""}`}
			>
				{harnessId === "api" ? (
					triggerLogo ? (
						<ModelProviderLogo provider={triggerLogo} size={16} />
					) : (
						// Not known yet: a neutral placeholder, never another provider's mark.
						<span className="harness-select-skeleton" aria-hidden="true" />
					)
				) : (
					<AgentProviderMark provider={selected.id} size={16} />
				)}
				{triggerLabel === null ? (
					<span className="harness-select-skeleton-label" aria-hidden="true" />
				) : (
					<span>{triggerLabel}</span>
				)}
				{speed ? (
					<Zap
						className="size-3 harness-select-speed"
						aria-label={speed === "ultrafast" ? "Ultrafast" : "Fast"}
					/>
				) : null}
				<ChevronDown className="size-3" />
			</PopoverTrigger>
			<PopoverContent
				collisionPadding={12}
				side="top"
				align="start"
				className="harness-picker"
				aria-label="Choose model"
				onKeyDown={onPickerKeyDown}
			>
				<ModelDetailProvider
					value={{
						rowProps: detailRowProps,
						open: (spec) => {
							setDetail(spec);
							setDetailExpanded(true);
						},
					}}
				>
					<label className="model-picker-search">
						<Search size={16} aria-hidden="true" />
						<input
							aria-label="Search models"
							placeholder="Search models"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
						/>
					</label>
					{model ? (
						<ModelPickerSettings
							model={settingsModel ?? model}
							speed={settingsModel && settingsModel.id !== modelId ? "" : speed}
							// The computer's runner takes the plan's Fast speed (a model that
							// has none lists none, so no row shows) but no context choice: the
							// window is shown (when the catalog knows it), nothing is set.
							onSpeedChange={
								onSpeedChange
									? (next) =>
											onSpeedChange(
												next,
												settingsModel && settingsModel.id !== modelId
													? settingsModel.id
													: undefined,
											)
									: undefined
							}
							alternateContext={alternateContext}
							onAlternateContextChange={
								localOnly ? undefined : onAlternateContextChange
							}
							context={
								localOnly
									? localContextLabel(sections, modelId, model)
									: undefined
							}
						/>
					) : null}
					<div
						className="model-picker-body"
						// The mouse leaving the list brings back the selected model's
						// card, the one that carries the reasoning slider.
						onPointerLeave={(event) => {
							if (event.pointerType === "mouse") setDetail(null);
						}}
					>
						{localOnly ? (
							<LocalSourceRail
								sections={sections}
								name={localName}
								favoritesOnly={favoritesOnly}
								onFavorites={() => setFavoritesOnly(!favoritesOnly)}
								current={localCurrent}
								grokSignIn={grokSignIn}
								onPick={(id) => {
									setLocalSource(id);
									setFavoritesOnly(false);
									setSearch("");
								}}
							/>
						) : (
							<nav className="model-provider-rail" aria-label="Model providers">
								<button
									type="button"
									aria-label="Favorites"
									title="Favorites across all models"
									aria-pressed={favoritesOnly}
									onClick={() => {
										setBrowse(false);
										setClaudeView(false);
										setLocalView(false);
										setFavoritesOnly(!favoritesOnly);
									}}
								>
									<Star size={19} />
								</button>
								{localModels.length > 0 ? (
									<button
										type="button"
										className="model-provider-subscription"
										title={`${localName} · runs there with its own keys`}
										aria-label={localName}
										aria-pressed={localView && !favoritesOnly}
										onClick={() => {
											setFavoritesOnly(false);
											setBrowse(false);
											setClaudeView(false);
											setGrokView(false);
											setLocalView(true);
											setSearch("");
										}}
									>
										<Laptop size={19} />
									</button>
								) : null}
								{options
									.filter((option) => option.id === "codex")
									.map((option) => (
										<button
											key={option.id}
											className="model-provider-subscription"
											type="button"
											title={`${option.name} · ChatGPT subscription`}
											aria-label={option.name}
											aria-pressed={
												!browse && !favoritesOnly && !claudeView && !localView
											}
											onClick={() => {
												setFavoritesOnly(false);
												setBrowse(false);
												setClaudeView(false);
												setLocalView(false);
												setGrokView(false);
												setSearch("");
											}}
										>
											<SubscriptionMark brand="codex" size={21} />
										</button>
									))}
								{claudeData ? (
									<button
										className="model-provider-subscription"
										type="button"
										title="Claude Agent · Claude subscription"
										aria-label="Claude Agent"
										aria-pressed={
											claudeView && !browse && !favoritesOnly && !localView
										}
										onClick={() => {
											setFavoritesOnly(false);
											setBrowse(false);
											setClaudeView(true);
											setLocalView(false);
											setGrokView(false);
											setSearch("");
										}}
									>
										<SubscriptionMark brand="claude" size={21} />
									</button>
								) : null}
								{grokSubscription ? (
									<button
										className="model-provider-subscription"
										type="button"
										title="Grok · Grok subscription"
										aria-label="Grok subscription"
										aria-pressed={
											browse &&
											grokView &&
											apiProvider === "x-ai" &&
											!favoritesOnly
										}
										onClick={() => {
											setFavoritesOnly(false);
											setClaudeView(false);
											setLocalView(false);
											setGrokView(true);
											setApiProvider("x-ai");
											setBrowse(true);
											setSearch("");
										}}
									>
										<SubscriptionMark brand="grok" size={21} />
									</button>
								) : null}
								<ApiProviderRail
									selected={browse && !grokView ? apiProvider : null}
									onSelect={(id) => {
										setBrowse(true);
										setGrokView(false);
										setClaudeView(false);
										setLocalView(false);
										setApiProvider(id);
										setFavoritesOnly(false);
										setSearch("");
									}}
								/>
							</nav>
						)}
						<section
							className="model-picker-catalog"
							aria-label={
								favoritesOnly
									? "Favorite models"
									: searching
										? "Search all models"
										: browse
											? (AUTHOR_LABELS[apiProvider] ?? "OpenRouter")
											: claudeView && claudeData
												? "Claude Agent"
												: "Codex"
							}
						>
							{localOnly ? (
								<LocalModels
									sections={
										favoritesOnly || searching
											? filterLocalSections(sections, {
													search,
													favorite: favoritesOnly
														? (route) =>
																favorites.includes(
																	favoriteModelKey("api", route),
																)
														: undefined,
												})
											: sections.filter(
													(section) => section.id === localCurrent,
												)
									}
									name={localName}
									renderFavorite={renderFavorite("api")}
									selectedRoute={harnessId === "api" ? modelId : ""}
									grokSignIn={grokSignIn}
									onAddKey={
										onAddLocalKey
											? () => {
													setOpen(false);
													onAddLocalKey();
												}
											: undefined
									}
									onSelect={(id) => {
										if (harnessId !== "api") onHarnessIdChange("api");
										onModelIdChange(id);
										setOpen(false);
									}}
								/>
							) : searching || favoritesOnly ? (
								<>
									{favoritesOnly && favorites.length === 0 ? (
										<p className="model-picker-status">
											No favorites yet. Star a model in any list to add it here.
										</p>
									) : null}
									<LocalModels
										sections={usableSections(
											filterLocalSections(allLocalSections, {
												search,
												favorite: favoritesOnly
													? (route) =>
															favorites.includes(favoriteModelKey("api", route))
													: undefined,
											}),
										)}
										renderFavorite={renderFavorite("api")}
										selectedRoute={harnessId === "api" ? modelId : ""}
										onSelect={(id) => {
											if (harnessId !== "api") onHarnessIdChange("api");
											onModelIdChange(id);
											setOpen(false);
										}}
										compact
									/>
									{claudeData ? (
										<ClaudeCodeSearch
											favoriteIds={favoritesOnly ? favorites : undefined}
											renderFavorite={renderFavorite("api")}
											models={claudeData.models}
											search={search}
											selectedRoute={harnessId === "api" ? modelId : ""}
											onSelect={(id) => {
												if (harnessId !== "api") onHarnessIdChange("api");
												onModelIdChange(id);
												setOpen(false);
											}}
										/>
									) : null}
									<CodexModelSearch
										favoriteIds={favoritesOnly ? favorites : undefined}
										renderFavorite={renderFavorite("codex")}
										search={search}
										fallbackModels={codexModels}
										onSelect={(id) => {
											if (harnessId !== "codex") onHarnessIdChange("codex");
											onModelIdChange(id);
											setOpen(false);
										}}
									/>
									<ApiModelBrowser
										renderFavorite={renderFavorite("api")}
										author={null}
										favoriteIds={favoritesOnly ? favorites : undefined}
										search={search}
										// The subscription row above is the usable one; no locked copy.
										coveredIds={
											claudeData
												? claudeCodeCoveredOpenRouterIds(claudeData.models)
												: undefined
										}
										hasOtherResults={
											favoritesOnly ||
											claudeCodeSearchMatches(claudeData?.models ?? [], search)
												.length > 0
										}
										onBrowseProvider={(author) => {
											setLocalView(false);
											setApiProvider(author);
											setBrowse(true);
											setSearch("");
										}}
										selectedRoute={modelId}
										onSelect={(id) => {
											if (harnessId !== "api") onHarnessIdChange("api");
											onModelIdChange(id);
											setOpen(false);
										}}
									/>
								</>
							) : localView ? (
								<LocalModels
									sections={usableSections(allLocalSections)}
									name={localName}
									renderFavorite={renderFavorite("api")}
									selectedRoute={harnessId === "api" ? modelId : ""}
									onSelect={(id) => {
										if (harnessId !== "api") onHarnessIdChange("api");
										onModelIdChange(id);
										setOpen(false);
									}}
								/>
							) : claudeView && claudeData ? (
								<ClaudeCodeModels
									renderFavorite={renderFavorite("api")}
									models={claudeData.models}
									usage={
										<>
											<SectionPlanUsage
												line={claudeUsage}
												label="Claude plan"
												hint={CLAUDE_PLAN_USAGE_HINT}
											/>
											<AccountPin
												provider="claude"
												sessionId={agentSessionId}
											/>
										</>
									}
									selectedRoute={harnessId === "api" ? modelId : ""}
									onSelect={(id) => {
										if (harnessId !== "api") onHarnessIdChange("api");
										onModelIdChange(id);
										setOpen(false);
									}}
								/>
							) : browse ? (
								<ApiModelBrowser
									renderFavorite={renderFavorite("api")}
									key={`${apiProvider}:${grokView ? "plan" : "keys"}`}
									author={apiProvider}
									// Grok's plan has its own rail entry; xAI lists API keys only.
									source={
										apiProvider === "x-ai" && grokSubscription
											? grokView
												? "plan"
												: "keys"
											: undefined
									}
									usage={
										<>
											<SectionPlanUsage line={grokUsage} label="Grok plan" />
											<AccountPin provider="grok" sessionId={agentSessionId} />
										</>
									}
									search={search}
									selectedRoute={modelId}
									onSelect={(id) => {
										if (harnessId !== "api") {
											onHarnessIdChange("api");
											onModelIdChange(id);
											setOpen(false);
										} else chooseModel(id);
									}}
								/>
							) : (
								<CodexSection
									models={codexModels}
									visibleModels={visibleModels}
									status={codexStatus}
									onRetry={codexRetry}
									onRefresh={codexCatalog.refresh}
									refreshing={codexCatalog.refreshing}
									refreshDisabled={codexCatalog.cooling}
									search={search}
									modelId={harnessId === "codex" ? modelId : ""}
									modelsEnabled={modelsEnabled}
									providerConnected={providerConnected}
									connectionContent={
										harnessId === "codex" ? connectionContent : null
									}
									usage={
										<>
											<SectionPlanUsage line={planUsage} label="ChatGPT plan" />
											<AccountPin provider="codex" sessionId={agentSessionId} />
										</>
									}
									renderFavorite={renderFavorite("codex")}
									onSelect={(id) => {
										if (harnessId !== "codex") onHarnessIdChange("codex");
										chooseModel(id);
									}}
								/>
							)}
						</section>
					</div>
					{localOnly ? <ClaudeSignInLine /> : null}
					{localOnly ? (
						<LocalComputerLine
							name={localComputerName ?? localName}
							online={localOnline}
						/>
					) : localView ? null : (
						<ModelPickerUsage windows={usageWindows} />
					)}
					{shownDetail ? (
						<ModelDetailCard
							spec={shownDetail}
							expanded={detailExpanded}
							onExpandedChange={setDetailExpanded}
							favorite={detailFavorite}
							onToggleFavorite={() =>
								toggleFavorite(shownDetail.id, shownDetail.provider)
							}
							reasoning={
								detailModel?.reasoning && onReasoningIdChange
									? {
											levels: detailModel.reasoning.levels,
											valueId:
												resolveReasoningLevel(detailModel, reasoningId)?.id ??
												"",
											onChange: onReasoningIdChange,
										}
									: undefined
							}
						/>
					) : null}
				</ModelDetailProvider>
			</PopoverContent>
		</Popover>
	);
}

/**
 * The Codex (ChatGPT plan) section. It is handed the plan's own list, never
 * an API model list: a loading catalog shows skeleton rows, not other models.
 */
export function CodexSection({
	models,
	visibleModels,
	status,
	onRetry,
	onRefresh,
	refreshing = false,
	refreshDisabled = false,
	search,
	modelId,
	modelsEnabled,
	providerConnected,
	connectionContent,
	usage,
	renderFavorite,
	onSelect,
}: {
	models: readonly SessionModel[];
	visibleModels: readonly SessionModel[];
	status: "loading" | "error" | "ready";
	onRetry?: () => void;
	/** Reads the account's list again (once a minute at most; the caller limits it). */
	onRefresh?: () => void;
	refreshing?: boolean;
	refreshDisabled?: boolean;
	search: string;
	modelId: string;
	modelsEnabled: boolean;
	providerConnected: boolean;
	connectionContent?: ReactNode;
	usage?: ReactNode;
	renderFavorite?: RenderModelFavorite;
	onSelect: (id: string) => void;
}) {
	const detail = useModelDetail();
	return (
		<>
			<div className="model-section-head">
				<h3>Codex</h3>
				{usage}
				{onRefresh ? (
					<button
						type="button"
						className="model-section-refresh"
						aria-label="Refresh model list"
						title="Check your ChatGPT plan for new models"
						disabled={refreshDisabled || refreshing}
						data-refreshing={refreshing}
						onClick={onRefresh}
					>
						<RefreshCw size={12} aria-hidden="true" />
					</button>
				) : null}
			</div>
			<p className="model-browser-caption">ChatGPT subscription</p>
			<div className="model-picker-list">
				{connectionContent}
				{models.length === 0 && status === "loading" ? (
					<ModelListSkeleton />
				) : null}
				{visibleModels.map((candidate) => {
					const spec = {
						id: candidate.id,
						provider: "codex",
						label: candidate.label,
						logo: "codex",
						priceId: candidate.id,
						plan: true,
						contextTokens: candidate.contextWindow?.standard,
					} as const;
					return (
						<div
							className="model-picker-row"
							key={candidate.id}
							data-selected={candidate.id === modelId}
						>
							<button
								type="button"
								className="model-picker-option"
								disabled={!modelsEnabled}
								data-model-option
								aria-pressed={candidate.id === modelId}
								title={candidate.notice ?? candidate.label}
								{...detail?.rowProps(spec)}
								onClick={() => {
									onSelect(candidate.id);
								}}
							>
								<AgentProviderMark provider="codex" size={16} />
								<span>{candidate.label}</span>
								<ModelRowMeta
									priceId={candidate.id}
									plan
									selected={candidate.id === modelId}
								/>
							</button>
							{renderFavorite?.(candidate.id, candidate.label)}
							<ModelInfoButton spec={spec} />
						</div>
					);
				})}
				{visibleModels.length === 0 && models.length > 0 ? (
					<p className="model-picker-status" role="status">
						{search.trim()
							? "No matching models"
							: "No favorites for this provider yet"}
					</p>
				) : null}
				{models.length === 0 ? (
					<div aria-busy={status === "loading"}>
						<p className="model-picker-status" role="status">
							{status === "loading"
								? "Fetching available models…"
								: status === "error"
									? "Could not load saved models"
									: providerConnected
										? "No saved model list yet"
										: "Connect this provider once to discover its models"}
						</p>
						{onRetry && status !== "loading" ? (
							<button
								type="button"
								className="model-picker-connect"
								onClick={() => {
									onRetry();
								}}
							>
								{status === "error"
									? "Retry"
									: providerConnected
										? "Refresh models"
										: "Connect provider"}
							</button>
						) : null}
					</div>
				) : null}
			</div>
		</>
	);
}

/** Claude Code's models (the user's Claude subscription), apart from API keys. */
/** A model this computer runs (local-route.ts), for the picker. */
export type LocalPickerModel = {
	readonly id: string;
	readonly label: string;
	readonly provider: LocalProvider;
};

const NO_LOCAL_MODELS: readonly LocalPickerModel[] = [];

/** The mark a local source shows: its vendor's, never a generic one. */
function LocalSourceMark({
	provider,
	size,
}: {
	provider: LocalProvider;
	size: number;
}) {
	if (provider === "claude-code")
		return <SubscriptionMark brand="claude" size={size} />;
	if (provider === "codex")
		return <SubscriptionMark brand="codex" size={size} />;
	return <ModelProviderLogo provider={localSourceLogo(provider)} size={size} />;
}

/**
 * A row's mark: the plain glyph, like the cloud rows (a direct svg child of the
 * option, so the name keeps the room; the badge is for the rail and heads).
 */
function LocalRowMark({
	provider,
	size,
}: {
	provider: LocalProvider;
	size: number;
}) {
	if (provider === "claude-code") return <ClaudeMark size={size} />;
	if (provider === "codex") return <CodexMark size={size} />;
	return <ModelProviderLogo provider={localSourceLogo(provider)} size={size} />;
}

/** A section's mark: a plan source's badge, or the maker's plain glyph. */
function LocalSectionMark({
	section,
	size,
}: {
	section: LocalSection;
	size: number;
}) {
	return section.plan ? (
		<LocalSourceMark provider={section.plan} size={size} />
	) : (
		<ModelProviderLogo provider={section.id} size={size} />
	);
}

/** The Grok maker's section (local-sections.ts). */
const GROK_SECTION = "x-ai";

/**
 * The rail of a computer chat's picker: the cloud picker's rail (favorites,
 * the plan sources on the computer, then every maker). A maker no key on the
 * computer serves stays in the rail, dimmed with a lock.
 */
export function LocalSourceRail({
	sections,
	name,
	favoritesOnly,
	onFavorites,
	current,
	onPick,
	grokSignIn,
}: {
	sections: readonly LocalSection[];
	name: string;
	favoritesOnly: boolean;
	onFavorites: () => void;
	/** The section whose models the list shows. */
	current: string | null;
	/** Show this section's models (a click also leaves favorites and search). */
	onPick: (id: string) => void;
	/** Grok can be signed in to here (GrokPickerSignIn). */
	grokSignIn?: GrokSignInState;
}) {
	return (
		<nav className="model-provider-rail" aria-label="Model providers">
			<button
				type="button"
				aria-label="Favorites"
				title="Favorites across all models"
				aria-pressed={favoritesOnly}
				onClick={onFavorites}
			>
				<Star size={19} />
			</button>
			{sections.map((section) => (
				<button
					key={section.id}
					type="button"
					data-provider-section={section.id}
					className={section.plan ? "model-provider-subscription" : undefined}
					data-locked={section.locked || undefined}
					title={
						section.locked
							? `${section.name} · ${grokSignIn && section.id === GROK_SECTION ? "sign in" : "add a key"} to use`
							: `${section.name} · ${section.line} · on ${name}`
					}
					aria-label={section.name}
					aria-pressed={!favoritesOnly && current === section.id}
					onClick={() => onPick(section.id)}
				>
					<LocalSectionMark section={section} size={21} />
					{section.locked ? (
						<LockKeyhole
							className="model-provider-lock"
							size={9}
							aria-hidden="true"
						/>
					) : null}
				</button>
			))}
		</nav>
	);
}

/** Sections and rows a key on the computer serves (the mixed picker lists no locked model). */
function usableSections(sections: readonly LocalSection[]): LocalSection[] {
	return sections
		.filter((section) => !section.locked)
		.map((section) => ({
			...section,
			rows: section.rows.filter((row) => row.route && !row.needsCliUpdate),
		}))
		.filter((section) => section.rows.length > 0);
}

/** The selected model's context window, where the catalog knows it. */
function localContextLabel(
	sections: readonly LocalSection[],
	modelId: string,
	model: SessionModel,
): string | null {
	const row = sections
		.flatMap((section) => section.rows)
		.find((candidate) => candidate.route === modelId);
	return modelContextLabel(
		row?.priceId ?? parseLocalRouteId(modelId)?.modelId ?? "",
		model.contextWindow?.standard,
	);
}

/** The footer of a computer chat's picker: where it runs, in place of cloud usage. */
function LocalComputerLine({
	name,
	online,
}: {
	name: string;
	online: boolean;
}) {
	return (
		<section
			className="model-picker-usage model-picker-computer"
			aria-label="This computer"
		>
			<span className="model-picker-usage-label">This computer</span>
			<span className="model-picker-computer-name">
				<span
					className="model-picker-computer-dot"
					data-online={online}
					role="img"
					aria-label={online ? "Online" : "Offline"}
					title={online ? "Online" : "Offline"}
				/>
				{name}
			</span>
		</section>
	);
}

/**
 * A computer's models in the cloud picker's own look: one section per rail
 * entry (its mark and plain name, one quiet line), rows with the price cell
 * and the check. A section no key serves is locked: the same rows, dimmed
 * and not selectable, and one row to add a key. A new chat on a usable row
 * runs on this computer, in a folder the person picks.
 */
export function LocalModels({
	sections,
	name = "This computer",
	renderFavorite,
	selectedRoute,
	onSelect,
	onAddKey,
	grokSignIn,
	compact = false,
}: {
	sections: readonly LocalSection[];
	/** The computer these models run on. */
	name?: string;
	renderFavorite?: RenderModelFavorite;
	selectedRoute: string;
	onSelect: (id: string) => void;
	/** Opens Settings to the computer's keys; absent when this app cannot add one there. */
	onAddKey?: () => void;
	/** Grok's sign-in on this computer, in an app that can make one. */
	grokSignIn?: GrokSignInState;
	/** In search results: no caption, and nothing when nothing matches. */
	compact?: boolean;
}) {
	const detail = useModelDetail();
	const cli = useCliTools();
	if (compact && sections.length === 0) return null;
	const updating = cli.busy === "claude";
	const updateFailed =
		cli.result && cli.result.id === "claude" && !cli.result.ok
			? cli.result
			: null;
	return (
		<>
			{sections.length === 0 ? (
				<p className="model-picker-status">No models match.</p>
			) : null}
			{sections.map((section) => {
				const signIn =
					section.locked && section.id === GROK_SECTION
						? grokSignIn
						: undefined;
				return (
					<div
						key={section.id}
						data-local-source={section.id}
						data-locked={section.locked || undefined}
					>
						<div className="model-section-head">
							<h3 className="inline-flex items-center gap-1.5">
								<LocalSectionMark section={section} size={14} />
								{section.name}
							</h3>
						</div>
						{compact ? null : (
							<p
								className="model-browser-caption"
								title={
									section.plan
										? `${section.line}. Runs on this computer, in a folder you pick. Never used for training.`
										: section.rows.some((row) => row.inPlan)
											? "The request is made by this computer with your Grok plan, not by ytimesy."
											: "The request is made by this computer with your key, not by ytimesy."
								}
							>
								{section.plan
									? name === "This computer"
										? "On this computer"
										: `On ${name}`
									: signIn
										? grokSignInLine(signIn)
										: section.line}
							</p>
						)}
						{signIn ? <GrokPickerSignIn signIn={signIn} /> : null}
						{section.locked ? (
							onAddKey ? (
								<button
									type="button"
									className="model-picker-addkey"
									onClick={onAddKey}
								>
									<KeyRound size={14} aria-hidden="true" />
									<span>Add a key</span>
								</button>
							) : (
								<p className="model-picker-status">{`Add a key on ${name}`}</p>
							)
						) : null}
						{!compact && sectionsNeedingCliUpdate([section]).length > 0 ? (
							<>
								<button
									type="button"
									className="model-picker-addkey"
									disabled={updating}
									title="Newer Claude models need a newer Claude Code on this computer. Updating runs the update command after you agree."
									onClick={() => void updateCliTool("claude")}
								>
									<RefreshCw size={14} aria-hidden="true" />
									<span>
										{updating
											? (cli.line ?? "Updating Claude Code…")
											: "Update Claude Code for newer models"}
									</span>
								</button>
								{updateFailed ? (
									<p className="model-picker-status" role="alert">
										{updateFailed.message}
										{updateFailed.manualCommand
											? ` Run: ${updateFailed.manualCommand}`
											: ""}
									</p>
								) : null}
							</>
						) : null}
						<div className="model-picker-list">
							{section.rows.map((row) => {
								const needsUpdate = row.needsCliUpdate;
								const locked = row.route === null || Boolean(needsUpdate);
								const spec = {
									id: row.route ?? `locked:${row.priceId}`,
									provider: "api",
									label: row.label,
									logo: row.logo,
									priceId: row.priceId,
									plan: section.plan !== null || row.inPlan === true,
								} as const;
								const chosen = !locked && row.route === selectedRoute;
								return (
									<div
										className="model-picker-row"
										key={row.route ?? row.priceId}
										data-selected={chosen}
										data-locked={locked || undefined}
									>
										<button
											type="button"
											className="model-picker-option"
											data-model-option={locked ? undefined : true}
											aria-pressed={locked ? undefined : chosen}
											aria-disabled={locked || undefined}
											title={
												needsUpdate
													? `Needs Claude Code ${needsUpdate.minimum} or newer`
													: locked
														? signIn
															? "Sign in to use this"
															: "Add a key to use this"
														: `${row.label} · ${section.line}`
											}
											{...detail?.rowProps(spec)}
											onClick={() => {
												if (row.route) onSelect(row.route);
											}}
										>
											{section.plan ? (
												<LocalRowMark provider={section.plan} size={16} />
											) : (
												<ModelProviderLogo provider={row.logo} size={16} />
											)}
											<span>{row.label}</span>
											{needsUpdate ? (
												<span className="model-picker-note">
													{CLI_UPDATE_ROW_COPY}
												</span>
											) : (
												<ModelRowMeta
													priceId={row.priceId}
													plan={spec.plan}
													priceTitle={
														spec.plan ? undefined : "Billed to your own key"
													}
													selected={chosen}
												/>
											)}
										</button>
										{needsUpdate ? (
											<button
												type="button"
												className="model-picker-update"
												disabled={updating}
												title={`Updates Claude Code to ${needsUpdate.minimum} or newer`}
												onClick={() => void updateCliTool("claude")}
											>
												{updating ? "Updating…" : "Update"}
											</button>
										) : null}
										{!locked && row.route
											? renderFavorite?.(row.route, row.label)
											: null}
										<ModelInfoButton spec={spec} />
									</div>
								);
							})}
						</div>
					</div>
				);
			})}
		</>
	);
}

export function ClaudeCodeModels({
	renderFavorite,
	models,
	usage,
	selectedRoute,
	onSelect,
}: {
	models: readonly { readonly id: string; readonly label: string }[];
	renderFavorite?: RenderModelFavorite;
	/** The Claude plan's usage line, under the caption. */
	usage?: ReactNode;
	selectedRoute: string;
	onSelect: (id: string) => void;
}) {
	const detail = useModelDetail();
	return (
		<>
			<div className="model-section-head">
				<h3>Claude Agent</h3>
				{usage}
			</div>
			<p
				className="model-browser-caption"
				title="Runs the Claude Agent SDK on the chat's machine, billed to your Claude plan."
			>
				Claude subscription
			</p>
			<div className="model-picker-list">
				{models.map((model) => {
					const spec = {
						id: model.id,
						provider: "api",
						label: model.label,
						logo: "anthropic",
						priceId: model.id,
						plan: true,
					} as const;
					return (
						<div
							className="model-picker-row"
							key={model.id}
							data-selected={model.id === selectedRoute}
						>
							<button
								type="button"
								className="model-picker-option"
								data-model-option
								aria-pressed={model.id === selectedRoute}
								title={`${model.label} in Claude Agent`}
								{...detail?.rowProps(spec)}
								onClick={() => onSelect(model.id)}
							>
								<ModelProviderLogo provider="anthropic" size={16} />
								<span>{model.label}</span>
								<ModelRowMeta
									priceId={model.id}
									plan
									selected={model.id === selectedRoute}
								/>
							</button>
							{renderFavorite?.(model.id, model.label)}
							<ModelInfoButton spec={spec} />
						</div>
					);
				})}
				{models.length === 0 ? (
					<p className="model-picker-status" role="status">
						Connect your Claude plan in Settings › Agents
					</p>
				) : null}
			</div>
		</>
	);
}

/** Search results from the connected Claude subscription, ranked above API-key models. */
function ClaudeCodeSearch({
	favoriteIds,
	renderFavorite,
	models,
	search,
	selectedRoute,
	onSelect,
}: {
	models: readonly { readonly id: string; readonly label: string }[];
	renderFavorite?: RenderModelFavorite;
	search: string;
	favoriteIds?: readonly string[];
	selectedRoute: string;
	onSelect: (id: string) => void;
}) {
	const results = (
		favoriteIds && !search.trim()
			? models
			: claudeCodeSearchMatches(models, search)
	).filter(
		(model) =>
			!favoriteIds || favoriteIds.includes(favoriteModelKey("api", model.id)),
	);
	const detail = useModelDetail();
	if (!results.length) return null;
	return (
		<>
			<h3>Claude Agent · Claude subscription</h3>
			{results.map((model) => {
				const spec = {
					id: model.id,
					provider: "api",
					label: model.label,
					logo: "anthropic",
					priceId: model.id,
					plan: true,
				} as const;
				return (
					<div className="model-picker-row" key={model.id}>
						<button
							type="button"
							className="model-browser-option model-browser-choice"
							data-model-option
							aria-pressed={model.id === selectedRoute}
							title={`${model.label} in Claude Agent`}
							{...detail?.rowProps(spec)}
							onClick={() => onSelect(model.id)}
						>
							<ModelProviderLogo provider="anthropic" size={16} />
							<span>{model.label}</span>
							<ModelRowMeta
								priceId={model.id}
								plan
								selected={model.id === selectedRoute}
							/>
						</button>
						{renderFavorite?.(model.id, model.label)}
						<ModelInfoButton spec={spec} />
					</div>
				);
			})}
		</>
	);
}

function CodexModelSearch({
	favoriteIds,
	renderFavorite,
	search,
	fallbackModels,
	onSelect,
}: {
	search: string;
	fallbackModels: readonly SessionModel[];
	favoriteIds?: readonly string[];
	renderFavorite?: RenderModelFavorite;
	onSelect: (id: string) => void;
}) {
	const detail = useModelDetail();
	const catalog = useCodexCatalog();
	const models = catalog.models
		? sessionModelsFromListed(catalog.models)
		: fallbackModels;
	const results = models
		.filter(
			(model) =>
				!favoriteIds ||
				favoriteIds.includes(favoriteModelKey("codex", model.id)),
		)
		.filter(
			(model) =>
				model.label.toLowerCase().includes(search.trim().toLowerCase()) ||
				"codex".includes(search.trim().toLowerCase()),
		);
	if (!results.length) return null;
	return (
		<>
			<h3>Codex · ChatGPT subscription</h3>
			{results.map((model) => {
				const spec = {
					id: model.id,
					provider: "codex",
					label: model.label,
					logo: "codex",
					priceId: model.id,
					plan: true,
					contextTokens: model.contextWindow?.standard,
				} as const;
				return (
					<div className="model-picker-row" key={model.id}>
						<button
							type="button"
							className="model-browser-option model-browser-choice"
							data-model-option
							{...detail?.rowProps(spec)}
							onClick={() => onSelect(model.id)}
						>
							<AgentProviderMark provider="codex" size={16} />
							<span>{model.label}</span>
							<ModelRowMeta priceId={model.id} plan selected={false} />
						</button>
						{renderFavorite?.(model.id, model.label)}
						<ModelInfoButton spec={spec} />
					</div>
				);
			})}
		</>
	);
}

/**
 * The picker section a chosen model lives in, so the picker never opens on a
 * list that mixes routes (an API model under no section looked like Codex's).
 */
export function pickerViewFor(
	harnessId: string,
	modelId: string,
	connections:
		| readonly {
				readonly id: string;
				readonly provider: string;
				readonly baseUrl?: string | null;
				readonly subscription?: { readonly provider: string } | null;
		  }[]
		| undefined,
):
	| { kind: "codex" }
	| { kind: "claude" }
	| { kind: "grok" }
	| { kind: "api"; author: string } {
	if (harnessId !== "api") return { kind: "codex" };
	if (isClaudeCodeRoute(modelId)) return { kind: "claude" };
	const route = parseModelRouteId(modelId);
	const connection = connections?.find(
		(candidate) => candidate.id === route?.connectionId,
	);
	if (connection?.subscription?.provider === "xai") return { kind: "grok" };
	const id = route?.modelId ?? "";
	if (id.includes("/")) return { kind: "api", author: id.split("/")[0] };
	if (connection?.provider === "compatible")
		return {
			kind: "api",
			author: connection.baseUrl?.includes("api.x.ai") ? "x-ai" : "custom",
		};
	return { kind: "api", author: connection?.provider ?? "openai" };
}
