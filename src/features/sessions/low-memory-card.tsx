import { useQuery } from "@tanstack/react-query";
import { CloudIcon } from "lucide-react";
import { useRef, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	asksBeforeStartingHere,
	type LowMemoryAnswer,
	type MemoryLoad,
	memoryParts,
	memorySize,
} from "#/domain/low-memory";
import "./low-memory-card.css";

/** Off until it is switched on in this app (it is being tried out). */
const SWITCH = "ytimesy.low-memory-card";
const ANSWER = "ytimesy.low-memory-answer";

const stored = (key: string) => {
	try {
		return globalThis.localStorage?.getItem(key) ?? null;
	} catch {
		return null;
	}
};

function readAnswer(): LowMemoryAnswer | null {
	try {
		return JSON.parse(stored(ANSWER) ?? "null") as LowMemoryAnswer | null;
	} catch {
		return null;
	}
}

/**
 * The question a new chat on this computer asks while memory is low. It is
 * read when the chat opens and again while the message is written, so a send
 * never waits for it. `here`: a new chat that starts on this computer.
 */
export function useLowMemoryQuestion(
	here: boolean,
	writing: boolean,
	folder: string | null,
) {
	const read = desktopBridge()?.local?.memoryLoad;
	const reading = useQuery({
		queryKey: ["local-memory-load", folder],
		queryFn: () => read?.(folder ?? undefined) ?? null,
		enabled: here && Boolean(read) && stored(SWITCH) === "1",
		refetchInterval: writing ? 30_000 : false,
		staleTime: 5_000,
		gcTime: 30_000,
		retry: false,
	});
	const [asked, setAsked] = useState<MemoryLoad | null>(null);
	const answered = useRef<LowMemoryAnswer | null>(null);
	const load = here ? (reading.data ?? null) : null;
	return {
		/** The question on screen, with the numbers it was asked with. */
		shown: here && writing ? asked : null,
		/** At a send: true when it must wait for the person's answer. */
		holds() {
			if (
				!asksBeforeStartingHere({
					load,
					answered: answered.current ?? readAnswer(),
					now: Date.now(),
				})
			)
				return false;
			setAsked(load);
			return true;
		},
		close: () => setAsked(null),
		/** Run here anyway: the question rests for a while. */
		runHere() {
			answered.current = { at: Date.now(), level: asked?.level ?? "warning" };
			try {
				globalThis.localStorage?.setItem(
					ANSWER,
					JSON.stringify(answered.current),
				);
			} catch {
				// Storage refused: the next page asks again.
			}
			setAsked(null);
		},
	};
}

export function LowMemoryCard({
	load,
	onCloud,
	onRunHere,
}: {
	load: MemoryLoad;
	/** Absent when no project holds the folder's repository. */
	onCloud?: () => void;
	onRunHere: () => void;
}) {
	const parts = memoryParts(load);
	return (
		<section className="low-memory-card" aria-label="Low memory">
			<div className="low-memory-head">
				<strong>Your Mac is low on memory</strong>
				<span>
					{memorySize(load.usedBytes).replace(" GB", "")} of{" "}
					{memorySize(load.totalBytes)}
				</span>
			</div>
			<div className="low-memory-bar" aria-hidden="true">
				{parts.map((part) => (
					<i
						key={part.id}
						data-part={part.id}
						style={{ flexGrow: part.bytes / load.totalBytes }}
					/>
				))}
			</div>
			<ul className="low-memory-parts">
				{parts.map((part) => (
					<li key={part.id} data-part={part.id}>
						{part.label}
						<span>
							{part.about ? "about " : ""}
							{memorySize(part.bytes)}
						</span>
					</li>
				))}
			</ul>
			<div className="low-memory-actions">
				{onCloud ? (
					<button type="button" data-primary="true" onClick={onCloud}>
						<CloudIcon size={15} aria-hidden="true" />
						Start in the cloud
					</button>
				) : null}
				<button type="button" onClick={onRunHere}>
					Run here anyway
				</button>
				<span>
					{onCloud
						? "Starts from what is on GitHub"
						: "The cloud needs this folder on GitHub"}
				</span>
			</div>
		</section>
	);
}
