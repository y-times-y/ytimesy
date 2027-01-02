import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import {
	DEFAULT_MACHINE_SIZE,
	type MachineSizeId,
} from "#/domain/machine-size";
import { MachineSizes } from "@/components/machine-sizes";
import { Sheet } from "@/components/sheet";
import { ErrorNote, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { useApp } from "@/stores/app";
import { saveMachineSize } from "@/stores/project-settings";

/** The machine a project's new threads get. */
export default function ProjectMachineSheet() {
	const { projectId } = useLocalSearchParams<{ projectId: string }>();
	const saved = useApp(
		(state) =>
			state.projects.find(({ id }) => id === projectId)?.machineSize ??
			DEFAULT_MACHINE_SIZE,
	);
	const [asked, setAsked] = useState<MachineSizeId | null>(null);
	const [error, setError] = useState<string | null>(null);
	const pick = async (size: MachineSizeId) => {
		if (asked) return;
		if (size === saved) return router.back();
		setAsked(size);
		setError(null);
		try {
			await saveMachineSize(projectId, size);
			router.back();
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
			setAsked(null);
		}
	};
	return (
		<Sheet testID="project-machine" title="Machine size">
			<MachineSizes onPick={(size) => void pick(size)} size={asked ?? saved} />
			<Txt size="small" tone="muted">
				For new threads. Ones at work keep theirs.
			</Txt>
			{error ? <ErrorNote message={error} /> : null}
		</Sheet>
	);
}
