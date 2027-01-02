import { Image } from "expo-image";
import {
	CircleCheck,
	CircleDashed,
	CircleDot,
	CircleMinus,
	CircleX,
	GitMerge,
	GitPullRequest,
	GitPullRequestClosed,
	GitPullRequestDraft,
} from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import type {
	PullRequestCheck,
	PullRequestDetail,
	PullRequestPerson,
} from "#/domain/pull-request-review";
import type { StatusLine } from "@/lib/pulls";
import { color } from "@/lib/theme";
import { Icon, Txt } from "./ui";

const STATE = {
	open: { icon: GitPullRequest, tint: color.success },
	draft: { icon: GitPullRequestDraft, tint: color.muted },
	merged: { icon: GitMerge, tint: color.merged },
	closed: { icon: GitPullRequestClosed, tint: color.failure },
} as const;

/** Open, draft, merged or closed, in GitHub's colours. */
export function PullIcon({
	state,
	size = 19,
}: {
	state: PullRequestDetail["state"];
	size?: number;
}) {
	return <Icon of={STATE[state].icon} size={size} tint={STATE[state].tint} />;
}

const MARK = {
	passed: { icon: CircleCheck, tint: color.success },
	failed: { icon: CircleX, tint: color.failure },
	pending: { icon: CircleDot, tint: color.pending },
	skipped: { icon: CircleMinus, tint: color.faint },
	none: { icon: CircleDashed, tint: color.muted },
} as const;

/** How a check, or a line of the status, stands. */
export function StateMark({
	state,
	size = 18,
}: {
	state: PullRequestCheck["state"] | StatusLine["state"];
	size?: number;
}) {
	return <Icon of={MARK[state].icon} size={size} tint={MARK[state].tint} />;
}

/** The person's picture on GitHub, or their first letter. */
export function Avatar({
	person,
	size = 22,
}: {
	person: Pick<PullRequestPerson, "login" | "avatarUrl">;
	size?: number;
}) {
	return (
		<View
			style={[
				styles.avatar,
				{ borderRadius: size / 2, height: size, width: size },
			]}
		>
			{person.avatarUrl ? (
				<Image
					source={person.avatarUrl}
					style={{ height: size, width: size }}
				/>
			) : (
				<Txt
					maxFontSizeMultiplier={1}
					size="tiny"
					tone="secondary"
					weight="600"
				>
					{person.login.slice(0, 1).toUpperCase()}
				</Txt>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	avatar: {
		alignItems: "center",
		backgroundColor: color.bubble,
		justifyContent: "center",
		overflow: "hidden",
	},
});
