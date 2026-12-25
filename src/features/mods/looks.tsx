import { ArrowRight, Check } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	OPEN_CUSTOMIZE_EVENT,
	type OpenCustomizeDetail,
} from "../sessions/open-customize-card";
import { useAllMods } from "./mod-host";
import { useModChanges } from "./use-mod-changes";

/** Finished designs of the whole app (mod-looks/): each is a mod the person can use as it is, or ask to change. */
export const LOOKS = [
	{ id: "planets", name: "Planets" },
	{ id: "manga", name: "Manga" },
	{ id: "golden-plain", name: "Golden plain" },
	{ id: "pixel-village", name: "Pixel village" },
	{ id: "woodblock-sea", name: "Woodblock sea" },
	{ id: "blue-mountains", name: "Blue mountains" },
] as const;

export type LookId = (typeof LOOKS)[number]["id"] | "classic";

/**
 * Which look is on, and picking one. One is on at a time. A look the person
 * already has is only switched on, so what they changed in it stays (Reset,
 * in its row's menu, brings the first version back).
 */
export function useLooks() {
	const all = useAllMods();
	const { off, setOn, add } = useModChanges();
	const [busy, setBusy] = useState<LookId | null>(null);
	const isOn = (id: string) =>
		all.some((mod) => mod.folder === id) && !off.has(id);
	const current = LOOKS.find((look) => isOn(look.id));
	const turnOn = async (id: LookId) => {
		if (id === "classic") {
			if (current) await setOn(current.id, false);
			return;
		}
		// Only one scene is drawn, and two themes mix: what drew the app so far goes off.
		for (const mod of all)
			if (
				mod.ok &&
				!off.has(mod.folder) &&
				mod.folder !== id &&
				mod.manifest.slots.some((slot) => slot.type === "background")
			)
				await setOn(mod.folder, false);
		if (!all.some((mod) => mod.folder === id)) {
			const { lookFiles } = await import("./look-files");
			await add(id, await lookFiles(id));
		}
		if (off.has(id)) await setOn(id, true);
	};
	const pick = async (id: LookId) => {
		setBusy(id);
		try {
			await turnOn(id);
		} catch {
			toast.error("Could not change the look.");
		} finally {
			setBusy(null);
		}
	};
	return { current, busy, pick };
}

export const LOOK_CHOICES = [
	{ id: "classic", name: "Classic" },
	...LOOKS,
] as const;

/** Settings, Mods: the looks, as pictures. */
export function Looks() {
	const { current, busy, pick } = useLooks();
	const change = () => {
		if (!current) return;
		const detail: OpenCustomizeDetail = {
			request: `Change the ${current.name} look: `,
			handled: false,
		};
		window.dispatchEvent(new CustomEvent(OPEN_CUSTOMIZE_EVENT, { detail }));
		if (!detail.handled) toast.error("Could not open Customize.");
	};
	return (
		<section className="settings-group" data-mods="looks" aria-label="Looks">
			<p className="settings-row-meta mods-ideas-label">Looks</p>
			<div className="mods-looks">
				{LOOK_CHOICES.map((look) => {
					const on = look.id === (current?.id ?? "classic");
					return (
						<button
							key={look.id}
							type="button"
							className="mods-look"
							data-mods-look={look.id}
							aria-pressed={on}
							aria-busy={busy === look.id}
							disabled={busy !== null}
							onClick={() =>
								// The look that is on, pressed again, goes off.
								void pick(on ? "classic" : look.id)
							}
						>
							<img
								src={`/looks/${look.id}.webp`}
								alt=""
								width={480}
								height={300}
								loading="lazy"
								decoding="async"
							/>
							<span>
								{look.name}
								{on ? (
									<Check size={14} strokeWidth={2} aria-hidden="true" />
								) : null}
							</span>
						</button>
					);
				})}
			</div>
			{current && desktopBridge()?.mods ? (
				<button
					type="button"
					className="mods-idea"
					data-mods="change-look"
					title="Opens in the message box. Say what to change."
					onClick={change}
				>
					<span>Change something in {current.name}</span>
					<ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
				</button>
			) : null}
		</section>
	);
}
