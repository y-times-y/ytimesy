import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import {
	createIdleWatch,
	messageCountStorage,
	readMessagesSent,
	STAR_PROMPT_IDLE_MS,
	STAR_REPOSITORY_URL,
	starPromptBusy,
	starPromptEligible,
} from "#/domain/star-prompt";
import { authClient } from "../auth/client";
import {
	dismissStarPromptFn,
	openedStarPageFn,
	readStarPromptFn,
	starRepositoryFn,
} from "./star-prompt.fn";
import { StarPromptCard, type StarPromptCardState } from "./star-prompt-card";

const SESSION_KEY = "ytimesy.star-prompt.asked";
const THANKS_MS = 2500;
const FADE_MS = 200;
const INPUTS = ["pointerdown", "keydown", "wheel", "scroll", "touchstart"];

let askedInMemory = false;
/** One ask per app session: this window's session storage (a reload keeps it). */
function askedThisSession() {
	try {
		return askedInMemory || sessionStorage.getItem(SESSION_KEY) === "1";
	} catch {
		return askedInMemory;
	}
}
function markAsked() {
	askedInMemory = true;
	try {
		sessionStorage.setItem(SESSION_KEY, "1");
	} catch {
		// The in-memory flag still holds for this page.
	}
}

/**
 * "Enjoying ytimesy? Star it on GitHub", bottom right, after six sent messages
 * and 30 s without input, once per app session; never again once the account
 * dismissed it or starred. Client-only and lazy: nothing of it is in the
 * server HTML, and it appears only later, so there is no first-paint snap.
 */
export default function StarPrompt() {
	const session = authClient.useSession();
	const userId = session.data?.user.id;
	const read = useServerFn(readStarPromptFn);
	const star = useServerFn(starRepositoryFn);
	const opened = useServerFn(openedStarPageFn);
	const dismiss = useServerFn(dismissStarPromptFn);
	const [state, setState] = useState<StarPromptCardState | null>(null);
	const [canStar, setCanStar] = useState(false);
	const [leaving, setLeaving] = useState(false);
	const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

	useEffect(() => {
		if (!userId || askedThisSession()) return;
		let live = true;
		const watch = createIdleWatch({
			idleMs: STAR_PROMPT_IDLE_MS,
			blocked: () =>
				starPromptBusy(document) ||
				!starPromptEligible({
					messagesSent: readMessagesSent(messageCountStorage()),
					shownThisSession: askedThisSession(),
					decided: false,
				}),
			onIdle: () => {
				markAsked();
				read()
					.then((answer) => {
						if (!live || !answer.due) return;
						setCanStar(answer.canStar);
						setState("ask");
					})
					.catch(() => {
						// Not shown this session; nothing else depends on it.
					});
			},
		});
		const input = () => watch.input();
		for (const name of INPUTS)
			window.addEventListener(name, input, { capture: true, passive: true });
		return () => {
			live = false;
			watch.stop();
			for (const name of INPUTS)
				window.removeEventListener(name, input, { capture: true });
		};
	}, [userId, read]);

	useEffect(
		() => () => {
			for (const timer of timers.current) clearTimeout(timer);
		},
		[],
	);

	const leave = (after = 0) => {
		timers.current.push(
			setTimeout(() => setLeaving(true), after),
			setTimeout(() => setState(null), after + FADE_MS),
		);
	};

	if (!state) return null;
	return (
		<StarPromptCard
			state={state}
			leaving={leaving}
			href={canStar ? undefined : STAR_REPOSITORY_URL}
			onDismiss={() => {
				void dismiss({ data: {} }).catch(() => {});
				leave();
			}}
			onStar={() => {
				if (!canStar) {
					// The link opens the page itself; the visit counts as done.
					void opened({ data: {} }).catch(() => {});
					leave();
					return;
				}
				setState("starring");
				star({ data: {} })
					.then(({ result }) => {
						if (result === "starred") {
							setState("thanks");
							leave(THANKS_MS);
							return;
						}
						window.open(STAR_REPOSITORY_URL, "_blank", "noopener,noreferrer");
						leave();
					})
					.catch(() => {
						window.open(STAR_REPOSITORY_URL, "_blank", "noopener,noreferrer");
						leave();
					});
			}}
		/>
	);
}
