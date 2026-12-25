import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check } from "lucide-react";
import { computerHasModels } from "#/domain/desktop-sign-in-rows";
import type { ComposerSendBlock } from "#/domain/send-blocked";
import { useInDesktopApp } from "../analytics/usage-choice";
import { authClient } from "../auth/client";
import { useLocalChats } from "../local-devices/use-local-chats";
import { GithubOptions, ModelOptions } from "../onboarding/setup-options";
import { getSetupState } from "../onboarding/setup-state.fn";
import { requestJson } from "../projects/api";
import { DesktopSignInRows } from "./desktop-sign-in";
import { SendBlockNotice } from "./send-block-notice";

/**
 * Under the composer when a send cannot go. For a missing model or GitHub the
 * step to fix it opens right here, with the message kept in the box, instead
 * of a line pointing at Settings. Other reasons keep the plain notice.
 */
export function SendBlockStep({
	block,
	onFix,
	onComputer = false,
	onUseCloud,
}: {
	block: ComposerSendBlock;
	onFix?: (block: ComposerSendBlock) => void;
	/** The chat runs on this computer: a missing model is about this computer, not the cloud. */
	onComputer?: boolean;
	/** Moves the draft to the cloud (the card's "Use the cloud instead"). */
	onUseCloud?: () => void;
}) {
	if (block.kind !== "no_model" && block.kind !== "github")
		return <SendBlockNotice block={block} onFix={onFix} />;
	return (
		<MissingStep
			kind={block.kind}
			onComputer={onComputer}
			onUseCloud={onUseCloud}
			onChooseModel={onFix ? () => onFix(block) : undefined}
		/>
	);
}

function MissingStep({
	kind,
	onComputer,
	onUseCloud,
	onChooseModel,
}: {
	kind: "no_model" | "github";
	onComputer: boolean;
	onUseCloud?: () => void;
	onChooseModel?: () => void;
}) {
	const desktop = useInDesktopApp();
	const local = useLocalChats();
	const session = authClient.useSession();
	const userId = session.data?.user.id;
	const readState = useServerFn(getSetupState);
	const state = useQuery({
		queryKey: ["setup-state", userId],
		queryFn: () => readState(),
		enabled: Boolean(userId),
	});
	const repositories = useQuery({
		queryKey: ["github", "repositories"],
		queryFn: () =>
			requestJson<{ installationUrl: string }>("/api/github/repositories"),
		retry: false,
		enabled: kind === "github" && Boolean(userId),
	});
	return (
		<section
			aria-label={kind === "github" ? "Connect GitHub" : "Choose a model"}
			className="mx-auto mb-3 flex w-full flex-col gap-3 rounded-xl bg-card p-4 text-xs text-card-foreground ring-1 ring-foreground/10"
		>
			<div>
				<h2 className="text-[0.8125rem] font-semibold">
					{kind === "github"
						? "Connect GitHub to run it"
						: desktop && onComputer && !computerHasModels(local)
							? "Set up a model on this computer"
							: "Connect a plan to run it"}
				</h2>
				<p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
					<Check size={12} aria-hidden="true" />
					Your message goes by itself after that.
				</p>
			</div>
			{kind === "github" ? (
				<GithubOptions
					signedIn={Boolean(state.data?.githubConnected)}
					checking={state.isPending}
					installationUrl={repositories.data?.installationUrl}
				/>
			) : desktop && onComputer ? (
				// A chat on this computer: what this computer can do, nothing about the cloud.
				<>
					<DesktopSignInRows onChooseModel={onChooseModel} />
					{onUseCloud ? (
						<p className="flex justify-end text-muted-foreground">
							<button
								type="button"
								className="underline underline-offset-2 hover:text-foreground"
								onClick={onUseCloud}
							>
								Use the cloud instead
							</button>
						</p>
					) : null}
				</>
			) : (
				// A cloud chat: the cloud's own ways in (ChatGPT, a key, Claude and Grok plans where offered).
				<ModelOptions
					ready={Boolean(state.data?.modelReady)}
					xaiSubscription={state.data?.xaiSubscription}
					claudeSubscription={state.data?.claudeSubscription}
					continueOnConnect
					// A full load, so the page starts with the model ready.
					onDone={() => window.location.reload()}
				/>
			)}
		</section>
	);
}
