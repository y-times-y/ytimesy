import * as Clipboard from "expo-clipboard";
import * as WebBrowser from "expo-web-browser";
import { Check, Ellipsis, Unplug } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { AppState, Platform, StyleSheet, View } from "react-native";
import type {
	SubscriptionAccount,
	SubscriptionProvider,
} from "#/domain/subscription-accounts";
import { Field } from "@/components/field";
import { openLink } from "@/components/markdown";
import { Mark } from "@/components/marks";
import { confirm, showMenu } from "@/components/menu";
import { Sheet } from "@/components/sheet";
import {
	Button,
	Card,
	ErrorNote,
	Icon,
	IconButton,
	Txt,
} from "@/components/ui";
import { UsageBars } from "@/components/usage-bars";
import { call, errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { color, mono, space } from "@/lib/theme";
import { recheckChats } from "@/stores/chat";

/** A sign-in by code: the person enters it on the maker's own page. */
type Login =
	| { readonly status: "none" | "connected" }
	| {
			readonly status: "pending";
			readonly userCode: string;
			readonly verificationUrl: string;
	  }
	| { readonly status: "failed"; readonly message: string };

const BY_CODE = [
	{
		provider: "codex",
		mark: "openai",
		title: "ChatGPT",
		start: "startChatgpt",
		poll: "pollChatgpt",
		hint: {
			text: "First turn on device code sign-in in ChatGPT's security settings.",
			url: "https://chatgpt.com/#settings/Security",
		},
	},
	{
		provider: "grok",
		mark: "grok",
		title: "Grok",
		start: "startGrok",
		poll: "pollGrok",
		hint: null,
	},
] as const;

const POLL_MS = 3_000;

/** The plans agents run on, and connecting one without a computer. */
export default function PlansSheet() {
	const [accounts, setAccounts] = useState<
		readonly SubscriptionAccount[] | null
	>(null);
	const [error, setError] = useState<string | null>(null);
	const read = useCallback(async () => {
		try {
			setAccounts(await call<SubscriptionAccount[]>("planAccounts", {}));
			setError(null);
		} catch (cause) {
			setError(errorMessage(cause));
		}
	}, []);
	useEffect(() => void read(), [read]);
	const connected = () => {
		haptic("success");
		recheckChats();
		void read();
	};
	/** What is known of a plan: its state, or null when there is none. */
	const accountOf = (provider: SubscriptionProvider) => {
		const mine = accounts?.filter((one) => one.provider === provider) ?? [];
		return mine.find((one) => one.state !== "expired") ?? mine[0];
	};
	const stateOf = (provider: SubscriptionProvider) =>
		accountOf(provider)?.state;
	const disconnect = (provider: SubscriptionProvider, title: string) => {
		const account = accountOf(provider);
		if (!account) return;
		confirm({
			title: `Disconnect ${title}?`,
			detail: "Threads can no longer run on it.",
			action: "Disconnect",
			danger: true,
			onConfirm: async () => {
				try {
					setAccounts(
						await call<SubscriptionAccount[]>("removePlanAccount", {
							provider,
							accountId: account.id,
						}),
					);
					setError(null);
					recheckChats();
				} catch (cause) {
					haptic("failure");
					setError(errorMessage(cause));
				}
			},
		});
	};
	return (
		<Sheet testID="plans" title="AI plans" typing>
			<Txt size="label" tone="secondary">
				Your agents run on a plan you already pay for.
			</Txt>
			{error ? (
				<>
					<ErrorNote message={error} />
					<Button kind="quiet" onPress={() => void read()} title="Try again" />
				</>
			) : null}
			{BY_CODE.map((plan) => (
				<CodePlan
					key={plan.provider}
					onConnected={connected}
					onDisconnect={() => disconnect(plan.provider, plan.title)}
					plan={plan}
					ready={accounts !== null}
					state={stateOf(plan.provider)}
				/>
			))}
			<ClaudePlan
				onConnected={connected}
				onDisconnect={() => disconnect("claude", "Claude")}
				ready={accounts !== null}
				state={stateOf("claude")}
			/>
		</Sheet>
	);
}

function Heading({
	mark,
	title,
	state,
	onDisconnect,
}: {
	mark: string;
	title: string;
	state: SubscriptionAccount["state"] | undefined;
	onDisconnect: () => void;
}) {
	return (
		<View style={styles.heading}>
			<Mark of={mark} />
			<Txt size="row" style={styles.grow} tone="strong" weight="600">
				{title}
			</Txt>
			{state === "valid" ? (
				<Icon of={Check} size={15} tint={color.success} />
			) : null}
			{state ? (
				<Txt size="small" tone="muted">
					{state === "valid"
						? "Connected"
						: state === "limited"
							? "Limit reached"
							: "Sign in again"}
				</Txt>
			) : null}
			{state ? (
				<IconButton
					icon={Ellipsis}
					label={`${title} plan actions`}
					onPress={() =>
						showMenu({
							items: [
								{
									title: "Disconnect",
									icon: Unplug,
									danger: true,
									onPress: onDisconnect,
								},
							],
						})
					}
				/>
			) : null}
		</View>
	);
}

function CodePlan({
	plan,
	state,
	ready,
	onConnected,
	onDisconnect,
}: {
	plan: (typeof BY_CODE)[number];
	state: SubscriptionAccount["state"] | undefined;
	ready: boolean;
	onConnected: () => void;
	onDisconnect: () => void;
}) {
	const [login, setLogin] = useState<Login>({ status: "none" });
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const pending = login.status === "pending";

	// Asks while the code waits, and at once when the person comes back.
	// biome-ignore lint/correctness/useExhaustiveDependencies: one loop per waiting code
	useEffect(() => {
		if (!pending) return;
		let over = false;
		let timer: ReturnType<typeof setTimeout>;
		let asking = false;
		const ask = async () => {
			clearTimeout(timer);
			if (asking) return;
			asking = true;
			// No answer is no news: the code still waits.
			const next = await call<Login>(plan.poll, {}).catch(() => null);
			asking = false;
			if (over) return;
			if (next && next.status !== "pending") {
				setLogin(next);
				if (next.status !== "connected") return;
				if (Platform.OS === "ios") void WebBrowser.dismissBrowser();
				return onConnected();
			}
			timer = setTimeout(ask, POLL_MS);
		};
		timer = setTimeout(ask, POLL_MS);
		const change = AppState.addEventListener("change", (now) => {
			if (now === "active") void ask();
		});
		return () => {
			over = true;
			clearTimeout(timer);
			change.remove();
		};
	}, [pending]);

	const start = async () => {
		setBusy(true);
		setError(null);
		try {
			const next = await call<Login>(plan.start, {});
			setLogin(next);
			if (next.status === "connected") onConnected();
		} catch (cause) {
			haptic("failure");
			setError(errorMessage(cause));
		} finally {
			setBusy(false);
		}
	};
	const said = error ?? (login.status === "failed" ? login.message : null);
	return (
		<Card testID={`plan-${plan.provider}`}>
			<Heading
				mark={plan.mark}
				onDisconnect={onDisconnect}
				state={state}
				title={plan.title}
			/>
			{state && state !== "expired" ? (
				<UsageBars provider={plan.provider} />
			) : null}
			{login.status === "pending" ? (
				<>
					<Txt
						accessibilityLabel={`Code ${login.userCode}`}
						selectable
						size="title"
						style={styles.code}
						tone="strong"
					>
						{login.userCode}
					</Txt>
					<Button
						onPress={async () => {
							await Clipboard.setStringAsync(login.userCode);
							haptic("tap");
							await WebBrowser.openBrowserAsync(login.verificationUrl);
						}}
						title={`Copy code and open ${plan.title}`}
					/>
					{plan.hint ? (
						<Txt
							accessibilityRole="link"
							onPress={() => openLink(plan.hint.url)}
							size="small"
							tone="link"
						>
							{plan.hint.text}
						</Txt>
					) : null}
				</>
			) : state === "valid" || state === "limited" ? null : (
				<Button
					busy={busy}
					disabled={!ready}
					kind="quiet"
					onPress={start}
					testID={`connect-${plan.provider}`}
					title={`Connect ${plan.title}`}
				/>
			)}
			{said ? <ErrorNote message={said} /> : null}
		</Card>
	);
}

/** On an iPhone, Claude is connected on the web; the account's plan works here. */
const PASTES_TOKEN = Platform.OS !== "ios";

function ClaudePlan({
	state,
	ready,
	onConnected,
	onDisconnect,
}: {
	state: SubscriptionAccount["state"] | undefined;
	ready: boolean;
	onConnected: () => void;
	onDisconnect: () => void;
}) {
	const [token, setToken] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const save = async () => {
		setBusy(true);
		setError(null);
		try {
			const view = await call<{ enabled: boolean; status?: string }>(
				"saveClaudeToken",
				{ token: token?.trim() },
			);
			if (view.status !== "connected" && view.status !== "limited")
				throw new Error("Claude refused that token. Make a new one.");
			setToken(null);
			onConnected();
		} catch (cause) {
			haptic("failure");
			setError(errorMessage(cause));
		} finally {
			setBusy(false);
		}
	};
	return (
		<Card testID="plan-claude">
			<Heading
				mark="anthropic"
				onDisconnect={onDisconnect}
				state={state}
				title="Claude"
			/>
			{state && state !== "expired" ? <UsageBars provider="claude" /> : null}
			{state === "valid" ||
			state === "limited" ||
			!PASTES_TOKEN ? null : token === null ? (
				<Button
					disabled={!ready}
					kind="quiet"
					onPress={() => setToken("")}
					testID="connect-claude"
					title="Paste a Claude token"
				/>
			) : (
				<>
					<Field
						accessibilityLabel="Claude token"
						autoFocus
						editable={!busy}
						onChangeText={setToken}
						placeholder="sk-ant-oat01-…"
						secureTextEntry
						value={token}
					/>
					<Button
						busy={busy}
						disabled={!token.trim()}
						onPress={save}
						testID="save-claude"
						title="Connect Claude"
					/>
				</>
			)}
			{state === "valid" || state === "limited" ? null : (
				<Txt size="small" tone="muted">
					{PASTES_TOKEN
						? "From a computer: run claude setup-token."
						: "Connect on your computer at ytimesy.com."}
				</Txt>
			)}
			{error ? <ErrorNote message={error} /> : null}
		</Card>
	);
}

const styles = StyleSheet.create({
	heading: { alignItems: "center", flexDirection: "row", gap: space.sm },
	grow: { flex: 1 },
	code: {
		fontFamily: mono,
		letterSpacing: 2,
		paddingVertical: space.xs,
		textAlign: "center",
	},
});
