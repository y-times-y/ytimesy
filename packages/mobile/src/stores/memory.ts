import { create } from "zustand";
import type { MemoryEdit } from "#/domain/memory-edit";
import type { MemoryFiles } from "#/domain/memory-repo";
import { call } from "@/lib/api";
import { useApp } from "./app";

type Memory = {
	/** Null until it has been read. */
	readonly files: MemoryFiles | null;
	readonly available: boolean;
	readonly on: boolean;
};

const UNREAD: Memory = { files: null, available: true, on: true };

/** What cloud threads remember about the person and their projects. */
export const useMemory = create<Memory>(() => UNREAD);

export async function readMemory() {
	const { available, mode, files } = await call<{
		available: boolean;
		mode: string;
		files: readonly { path: string; content: string }[];
	}>("memory", {});
	if (!useApp.getState().signedIn) return;
	useMemory.setState({
		available,
		on: mode !== "off",
		files: Object.fromEntries(
			files.map(({ path, content }) => [path, content]),
		),
	});
}

/** Throws the server's reason when the edit was not made. */
export async function editMemory(edit: MemoryEdit) {
	const answer = await call<{ ok: boolean; error?: string }>(
		"editMemory",
		edit,
	);
	if (!answer.ok) throw new Error(answer.error ?? "Not saved. Try again.");
	await readMemory().catch(() => undefined);
}

export async function turnMemory(on: boolean) {
	const before = useMemory.getState().on;
	useMemory.setState({ on });
	try {
		await call("saveMemoryMode", { mode: on ? "spec" : "off" });
	} catch (error) {
		useMemory.setState({ on: before });
		throw error;
	}
}

useApp.subscribe((state, before) => {
	if (before.signedIn && !state.signedIn) useMemory.setState(UNREAD);
});
