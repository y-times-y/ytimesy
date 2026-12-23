import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
	ArrowDown,
	ArrowUp,
	MoreHorizontal,
	Pencil,
	Plus,
	Trash2,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type FormEvent, type ReactNode, useState } from "react";
import { MenuSelect } from "#/components/ui/menu-select";
import {
	accountChip,
	lastUsedLabel,
	type SubscriptionProvider,
} from "#/domain/subscription-accounts";
import { shownError } from "#/lib/shown-error";
import type { PublicSubscriptionAccount } from "#/server/adapters/subscription-accounts";
import { ChatgptSignIn } from "./chatgpt-sign-in";
import { CodexMark } from "./codex-mark";
import { ModelProviderLogo } from "./model-provider-logo";
import type { PlanUsageLine } from "./plan-usage";
import { useGrokPlanUsageLine, usePlanUsageLine } from "./plan-usage";
import {
	addClaudeAccountFn,
	getChatAccountPinFn,
	getSubscriptionAccounts,
	pinChatAccountFn,
	removeSubscriptionAccountFn,
	renameSubscriptionAccountFn,
	reorderSubscriptionAccountsFn,
} from "./subscription-accounts.fn";
import { XaiSubscriptionSignIn } from "./xai-subscription-sign-in";

export const SUBSCRIPTION_ACCOUNTS_KEY = ["subscription-accounts"];

const PROVIDER_NAME: Record<"codex" | "claude" | "grok", string> = {
	codex: "Codex",
	claude: "Claude",
	grok: "Grok",
};

/** The accounts, and every change to them; one list is shared by Settings and the picker. */
export function useSubscriptionAccounts() {
	const queryClient = useQueryClient();
	const read = useServerFn(getSubscriptionAccounts);
	const rename = useServerFn(renameSubscriptionAccountFn);
	const remove = useServerFn(removeSubscriptionAccountFn);
	const reorder = useServerFn(reorderSubscriptionAccountsFn);
	const addClaude = useServerFn(addClaudeAccountFn);
	const accounts = useQuery({
		queryKey: SUBSCRIPTION_ACCOUNTS_KEY,
		queryFn: () => read(),
		staleTime: 30_000,
	});
	const refresh = (data: PublicSubscriptionAccount[]) => {
		queryClient.setQueryData(SUBSCRIPTION_ACCOUNTS_KEY, data);
		void queryClient.invalidateQueries({ queryKey: ["agent-model-catalog"] });
	};
	return {
		accounts,
		reload: () =>
			queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_ACCOUNTS_KEY }),
		rename: useMutation({
			mutationFn: (input: {
				provider: SubscriptionProvider;
				accountId: string;
				label: string;
			}) => rename({ data: input as never }),
			onSuccess: refresh,
		}),
		remove: useMutation({
			mutationFn: (input: {
				provider: SubscriptionProvider;
				accountId: string;
			}) => remove({ data: input as never }),
			onSuccess: refresh,
		}),
		reorder: useMutation({
			mutationFn: (input: {
				provider: SubscriptionProvider;
				order: string[];
			}) => reorder({ data: input as never }),
			onSuccess: refresh,
		}),
		addClaude: useMutation({
			mutationFn: (input: { token: string; label: string }) =>
				addClaude({ data: input }),
			onSuccess: refresh,
		}),
	};
}

/** "3:24 AM" today, "Mon 3:24 AM" later: a reset days away needs its day. */
const formatReset = (epochMs: number, now: number) =>
	new Date(epochMs).toLocaleString([], {
		...(epochMs - now > 18 * 3_600_000 ? { weekday: "short" as const } : {}),
		hour: "numeric",
		minute: "2-digit",
	});

/** "5h 62% · Week 18% · resets 3:24 AM": the provider's windows, next reset last. */
function usageLine(
	windows: PublicSubscriptionAccount["windows"],
	now: number,
): string | null {
	if (!windows.length) return null;
	const parts = windows.map((w) => `${w.label} ${w.usedPercent}%`);
	const next = Math.min(
		...windows.map((w) => w.resetsAt ?? Number.POSITIVE_INFINITY),
	);
	if (Number.isFinite(next)) parts.push(`resets ${formatReset(next, now)}`);
	return parts.join(" · ");
}

const formatClock = (epochMs: number) =>
	new Date(epochMs).toLocaleTimeString([], {
		hour: "numeric",
		minute: "2-digit",
	});

type PlanProvider = "codex" | "claude" | "grok";

/**
 * Settings > Agents: each plan provider once, with its accounts. `connect`
 * lists the providers to show even without an account, each with the rows
 * that sign in (or sign in again); a provider with accounts always shows.
 */
export function SubscriptionAccountsSection({
	connect = {},
}: {
	connect?: Partial<Record<PlanProvider, ReactNode>>;
}) {
	const hub = useSubscriptionAccounts();
	const all = hub.accounts.data ?? [];
	const has = (provider: PlanProvider) =>
		all.some((a) => a.provider === provider);
	const providers = (["codex", "claude", "grok"] as const).filter(
		(provider) => provider in connect || has(provider),
	);
	// The account in use is read live where the provider allows it for free
	// (account-scoped usage endpoints with the stored token; never a new
	// sign-in). Other accounts keep their last reading or wait to be opened.
	const codexLive = usePlanUsageLine(has("codex"));
	const grokLive = useGrokPlanUsageLine(has("grok"), has("grok"));
	const live = { codex: codexLive, grok: grokLive };
	if (!providers.length) return null;
	const now = Date.now();
	return (
		<section className="settings-section" aria-label="Subscription accounts">
			<header className="settings-section-head">
				<div>
					<h3>Subscriptions</h3>
					<p title="Chats use your accounts in this order and move to the next one when a plan is used up.">
						Chats use them in this order, then move on.
					</p>
				</div>
			</header>
			{providers.map((provider) => (
				<ProviderAccounts
					key={provider}
					provider={provider}
					accounts={all.filter((a) => a.provider === provider)}
					hub={hub}
					now={now}
					connect={connect[provider]}
					live={
						provider === "codex"
							? live.codex
							: provider === "grok"
								? live.grok
								: undefined
					}
				/>
			))}
			<p className="account-note">
				Use accounts you own; follow each provider's terms.
			</p>
		</section>
	);
}

function ProviderAccounts({
	provider,
	accounts,
	hub,
	now,
	live,
	connect,
}: {
	provider: PlanProvider;
	accounts: PublicSubscriptionAccount[];
	hub: ReturnType<typeof useSubscriptionAccounts>;
	now: number;
	/** The sign-in rows, while not connected or after the sign-in expired. */
	connect?: ReactNode;
	/** The account in use, read live (Codex, Grok). */
	live?: PlanUsageLine;
}) {
	const move = (index: number, by: -1 | 1) => {
		const order = accounts.map((a) => a.id);
		const target = index + by;
		if (target < 0 || target >= order.length) return;
		[order[index], order[target]] = [
			order[target] as string,
			order[index] as string,
		];
		hub.reorder.mutate({ provider, order });
	};
	return (
		<div className="account-provider">
			<div className="account-provider-head">
				{provider === "claude" ? (
					<ModelProviderLogo provider="anthropic" size={16} />
				) : provider === "grok" ? (
					<ModelProviderLogo provider="grok" size={16} />
				) : (
					<CodexMark size={16} />
				)}
				<span>{PROVIDER_NAME[provider]}</span>
				{accounts.length > 1 ? (
					<span className="account-count">{accounts.length}</span>
				) : null}
			</div>
			<ul className="settings-group account-list">
				{accounts.map((account, index) => (
					<AccountRow
						key={account.id}
						account={account}
						now={now}
						first={index === 0}
						last={index === accounts.length - 1}
						onMove={(by) => move(index, by)}
						hub={hub}
						live={account.active ? live : undefined}
					/>
				))}
				{connect}
				{accounts.length ? <AddAccount provider={provider} hub={hub} /> : null}
			</ul>
			{hub.reorder.error ? (
				<p role="alert" className="account-error">
					{shownError(hub.reorder.error)}
				</p>
			) : null}
		</div>
	);
}

function AccountRow({
	account,
	now,
	first,
	last,
	onMove,
	hub,
	live,
}: {
	live?: PlanUsageLine;
	account: PublicSubscriptionAccount;
	now: number;
	first: boolean;
	last: boolean;
	onMove: (by: -1 | 1) => void;
	hub: ReturnType<typeof useSubscriptionAccounts>;
}) {
	const [renaming, setRenaming] = useState(false);
	const [name, setName] = useState(account.label);
	const [confirming, setConfirming] = useState(false);
	const chip = accountChip(account, now, formatClock);
	// The account in use shows its live reading; the others their last one, or
	// wait quietly to be opened: reading theirs would need their sign-in.
	const liveBars = live?.bars.length ? live.bars : null;
	const usageText = liveBars
		? usageLine(liveBars, now)
		: live?.pending
			? "Reading usage…"
			: (usageLine(account.windows, now) ??
				(account.state === "expired"
					? account.message
					: account.provider === "claude" || !account.active
						? "Open to refresh"
						: null));
	const meta = [
		account.planType ? `${account.planType} plan` : null,
		account.email,
		usageText,
		// "Not used yet" says nothing; show it only once it has served a turn.
		account.lastUsedAt === null ? null : lastUsedLabel(account.lastUsedAt, now),
	]
		.filter(Boolean)
		.join(" · ");
	const save = (event: FormEvent) => {
		event.preventDefault();
		if (!name.trim()) return;
		hub.rename.mutate(
			{ provider: account.provider, accountId: account.id, label: name },
			{ onSuccess: () => setRenaming(false) },
		);
	};
	return (
		<li className="settings-row account-row" aria-label={account.label}>
			<div className="settings-row-main">
				<span className="account-avatar" aria-hidden="true">
					{account.label.trim().charAt(0).toUpperCase()}
				</span>
				<div className="settings-row-text">
					{renaming ? (
						<form className="account-rename" onSubmit={save}>
							<input
								// Opened by the Rename choice, never on load.
								// biome-ignore lint/a11y/noAutofocus: the field the menu asked for.
								autoFocus
								aria-label="Account name"
								maxLength={60}
								value={name}
								onChange={(event) => setName(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Escape") setRenaming(false);
								}}
							/>
							<button type="submit" className="settings-secondary">
								Save
							</button>
						</form>
					) : (
						<span className="settings-row-title">
							{account.label}
							{account.active ? (
								<span className="account-inuse">In use</span>
							) : null}
						</span>
					)}
					{meta ? <span className="settings-row-meta">{meta}</span> : null}
				</div>
			</div>
			<div className="settings-row-actions account-actions">
				{confirming ? (
					<>
						<span className="account-confirm">Disconnect {account.label}?</span>
						<button
							type="button"
							className="settings-secondary"
							onClick={() => setConfirming(false)}
						>
							Cancel
						</button>
						<button
							type="button"
							className="settings-danger"
							disabled={hub.remove.isPending}
							onClick={() =>
								hub.remove.mutate({
									provider: account.provider,
									accountId: account.id,
								})
							}
						>
							Disconnect
						</button>
					</>
				) : (
					<>
						<span
							className="settings-badge"
							data-tone={chip.tone === "ok" ? "ok" : undefined}
							data-state={chip.tone}
						>
							{chip.text}
						</span>
						<DropdownMenu.Root>
							<DropdownMenu.Trigger asChild>
								<button
									type="button"
									className="account-menu-trigger"
									aria-label={`Options for ${account.label}`}
								>
									<MoreHorizontal size={16} aria-hidden="true" />
								</button>
							</DropdownMenu.Trigger>
							<DropdownMenu.Portal>
								<DropdownMenu.Content
									className="recovery-menu account-menu"
									sideOffset={6}
									align="end"
								>
									<DropdownMenu.Item
										onSelect={() => {
											setName(account.label);
											setRenaming(true);
										}}
									>
										<Pencil size={16} aria-hidden="true" />
										Rename
									</DropdownMenu.Item>
									<DropdownMenu.Item
										disabled={first}
										onSelect={() => onMove(-1)}
									>
										<ArrowUp size={16} aria-hidden="true" />
										Try earlier
									</DropdownMenu.Item>
									<DropdownMenu.Item disabled={last} onSelect={() => onMove(1)}>
										<ArrowDown size={16} aria-hidden="true" />
										Try later
									</DropdownMenu.Item>
									<DropdownMenu.Separator />
									<DropdownMenu.Item onSelect={() => setConfirming(true)}>
										<Trash2 size={16} aria-hidden="true" />
										Disconnect
									</DropdownMenu.Item>
								</DropdownMenu.Content>
							</DropdownMenu.Portal>
						</DropdownMenu.Root>
					</>
				)}
			</div>
			{hub.rename.error && renaming ? (
				<p role="alert" className="account-error">
					{shownError(hub.rename.error)}
				</p>
			) : null}
		</li>
	);
}

/** The last row of a provider's card: the same connect flow as the first account, with a name. */
function AddAccount({
	provider,
	hub,
}: {
	provider: "codex" | "claude" | "grok";
	hub: ReturnType<typeof useSubscriptionAccounts>;
}) {
	const [open, setOpen] = useState(false);
	const [label, setLabel] = useState("");
	const [token, setToken] = useState("");
	const close = () => {
		setOpen(false);
		setLabel("");
		setToken("");
	};
	if (!open)
		return (
			<li className="settings-row account-add-row">
				<button
					type="button"
					className="account-add"
					onClick={() => setOpen(true)}
				>
					<Plus size={14} aria-hidden="true" />
					Add another account
				</button>
			</li>
		);
	const named = label.trim().length > 0;
	return (
		<li className="settings-row account-add-flow">
			<input
				// Opened by the click on "Add another account".
				// biome-ignore lint/a11y/noAutofocus: the field the click asked for.
				autoFocus
				aria-label="Name for this account"
				placeholder="Name, for example Work"
				maxLength={60}
				value={label}
				onChange={(event) => setLabel(event.target.value)}
			/>
			{provider === "claude" ? (
				<form
					className="account-add-form"
					onSubmit={(event) => {
						event.preventDefault();
						if (named && token.trim())
							hub.addClaude.mutate(
								{ token: token.trim(), label: label.trim() },
								{ onSuccess: close },
							);
					}}
				>
					<input
						type="password"
						autoComplete="off"
						spellCheck={false}
						aria-label="Claude setup token"
						placeholder="sk-ant-oat01-…"
						value={token}
						disabled={hub.addClaude.isPending}
						onChange={(event) => setToken(event.target.value)}
					/>
					<button
						type="submit"
						className="settings-secondary"
						disabled={!named || !token.trim() || hub.addClaude.isPending}
					>
						{hub.addClaude.isPending ? "Checking…" : "Add"}
					</button>
					<button type="button" className="settings-secondary" onClick={close}>
						Cancel
					</button>
				</form>
			) : named ? (
				<div className="account-add-form">
					{provider === "grok" ? (
						<XaiSubscriptionSignIn
							addAs={label.trim()}
							label="Sign in with xAI"
							onConnected={() => {
								void hub.reload();
								close();
							}}
						/>
					) : (
						<ChatgptSignIn
							addAs={label.trim()}
							label="Sign in with ChatGPT"
							showHint={false}
							onConnected={() => {
								void hub.reload();
								close();
							}}
						/>
					)}
					<button type="button" className="settings-secondary" onClick={close}>
						Cancel
					</button>
				</div>
			) : (
				<div className="account-add-form">
					<small>
						Name it, then sign in with that{" "}
						{provider === "grok" ? "xAI" : "ChatGPT"} account.
					</small>
					<button type="button" className="settings-secondary" onClick={close}>
						Cancel
					</button>
				</div>
			)}
			<small className="account-add-hint">
				{provider === "claude"
					? "Run claude setup-token while signed in to that account, then paste the token it prints."
					: provider === "grok"
						? "xAI will ask you to approve a code."
						: "ChatGPT will ask you to approve a code."}
			</small>
			{hub.addClaude.error ? (
				<p role="alert" className="account-error">
					{shownError(hub.addClaude.error)}
				</p>
			) : null}
		</li>
	);
}

/**
 * In the model picker: which account of the plan this chat uses, or Auto.
 * Shown only with two or more accounts of the provider and a saved chat; the
 * picker still lists the provider once.
 */
export function AccountPin({
	provider,
	sessionId,
}: {
	provider: "codex" | "claude" | "grok";
	sessionId: string | null | undefined;
}) {
	const queryClient = useQueryClient();
	const { accounts } = useSubscriptionAccounts();
	const readPin = useServerFn(getChatAccountPinFn);
	const writePin = useServerFn(pinChatAccountFn);
	const key = ["chat-account-pin", sessionId];
	const mine = (accounts.data ?? []).filter((a) => a.provider === provider);
	const pin = useQuery({
		queryKey: key,
		queryFn: () => readPin({ data: { sessionId: sessionId as string } }),
		enabled: Boolean(sessionId) && mine.length > 1,
		staleTime: 30_000,
	});
	const change = useMutation({
		mutationFn: (accountId: string | null) =>
			writePin({ data: { sessionId: sessionId as string, accountId } }),
		onSuccess: (data) => queryClient.setQueryData(key, data),
	});
	if (!sessionId || mine.length < 2) return null;
	const now = Date.now();
	const value = pin.data?.accountId ?? "";
	return (
		<div className="account-pin">
			<span>Account</span>
			<MenuSelect
				aria-label={`${PROVIDER_NAME[provider]} account for this chat`}
				value={mine.some((a) => a.id === value) ? value : ""}
				disabled={change.isPending}
				onValueChange={(next) => change.mutate(next || null)}
				options={[
					{ value: "", label: "Auto" },
					...mine.map((a) => {
						const text = `${a.label} · ${accountChip(a, now, formatClock).text}`;
						return { value: a.id, label: text, textValue: a.label };
					}),
				]}
			/>
		</div>
	);
}
