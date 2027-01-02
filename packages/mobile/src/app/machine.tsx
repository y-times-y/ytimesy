import { router, useLocalSearchParams } from "expo-router";
import { MachineSizes } from "@/components/machine-sizes";
import { Sheet } from "@/components/sheet";
import { chatFor, useMachineSize } from "@/stores/chat";

/** How large the thread's own machine in the cloud is. */
export default function MachineSheet() {
	const { projectId, chatId } = useLocalSearchParams<{
		projectId: string;
		chatId?: string;
	}>();
	const chat = chatFor(projectId, chatId || null);
	const size = useMachineSize(chat);
	return (
		<Sheet testID="machine-sizes" title="Machine size">
			<MachineSizes
				atLeast={chatId ? size : null}
				onPick={(id) => {
					if (id !== size) void chat.pickMachine(id);
					router.back();
				}}
				size={size}
			/>
		</Sheet>
	);
}
