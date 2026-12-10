import { ClaudeSetupTokenSignIn } from "./claude-setup-token-sign-in";
import {
	claudeSubscriptionMeta,
	claudeSubscriptionUsable,
	useClaudeSubscription,
} from "./claude-subscription-settings";
import { SubscriptionConnectionRow } from "./subscription-connection-row";

/** Whether Settings > Agents lists Claude at all (the plan route is on). */
export function useClaudeSubscriptionShown() {
	const { view } = useClaudeSubscription();
	return view.data?.enabled === true;
}

/**
 * Settings > Agents: the Claude group's sign-in row. It shows only while the
 * plan is not usable; a connected plan is an account row in the group.
 */
export function ClaudeSubscriptionRow() {
	const { view, removing } = useClaudeSubscription();
	const data = view.data;
	if (!data?.enabled || claudeSubscriptionUsable(data)) return null;
	const meta = claudeSubscriptionMeta(data);
	return (
		<SubscriptionConnectionRow
			name="Sign in to Claude"
			mark={null}
			meta={meta.text}
			metaTitle={meta.tooltip}
			signedIn={false}
			badge={{ text: "Limited" }}
			signIn={<ClaudeSetupTokenSignIn />}
			onSignOut={() => removing.mutateAsync()}
		/>
	);
}
