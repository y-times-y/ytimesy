import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import {
	type ComputerProjectPlace,
	computerProjects,
	computerThreadRows,
} from "#/domain/computer-sidebar";
import type { ListedComputer } from "#/domain/local-capabilities";
import type { LocalThreadRow } from "#/domain/local-thread-list";
import type { Project } from "#/domain/projects";
import type { SidebarChat } from "#/domain/sidebar-chats";
import { noteComputerChat } from "#/features/sessions/session-source";
import {
	COMPUTER_LIST_REFRESH_MS,
	computerListQuery,
} from "./computer-list-query";

type Devices =
	| {
			readonly enabled: boolean;
			readonly localOnly?: boolean;
			readonly devices: readonly (ListedComputer & {
				readonly remoteReads?: boolean;
			})[];
	  }
	| null
	| undefined;

const NONE: readonly LocalThreadRow[] = [];
const NO_PROJECTS: readonly Project[] = [];

/**
 * A local-only user's computers in the browser's sidebar: each computer's
 * projects (with their Super agents) and chats, read live from it, as the same
 * projects and thread rows the app on it shows (src/domain/computer-sidebar.ts),
 * and where a new chat of each of those projects starts. The page learns which computer holds each
 * listed chat, so a click opens it from there like any other chat. Nothing is
 * asked in the desktop app or for anyone else (`devices` is null then).
 */
export function useComputerSidebar(devices: Devices) {
	const listed = useMemo(
		() =>
			devices?.enabled && devices.localOnly ? (devices.devices ?? []) : [],
		[devices],
	);
	const lists = useQueries({
		queries: listed.map((device) =>
			computerListQuery(device.id, {
				enabled: device.online && device.remoteReads !== false,
				refetchInterval: COMPUTER_LIST_REFRESH_MS,
			}),
		),
	});
	const signature = lists.map((list) => list.dataUpdatedAt).join(",");
	// biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt when a computer's list is read again.
	const sidebar = useMemo(() => {
		const rows: LocalThreadRow[] = [];
		const projects: Project[] = [];
		const chats = new Map<string, readonly SidebarChat[]>();
		const places = new Map<string, ComputerProjectPlace>();
		listed.forEach((device, index) => {
			const answer = lists[index]?.data;
			if (!answer) return;
			rows.push(...computerThreadRows(device, answer));
			const ofDevice = computerProjects(device, answer);
			for (const project of ofDevice.projects) {
				// The same folder on two computers is two projects only in name: the first one listed keeps it.
				if (chats.has(project.id)) continue;
				projects.push(project);
				chats.set(project.id, ofDevice.chats.get(project.id) ?? []);
				const place = ofDevice.places.get(project.id);
				if (place) places.set(project.id, place);
			}
		});
		return {
			rows: rows.length ? rows : NONE,
			projects: projects.length ? projects : NO_PROJECTS,
			chats,
			places,
		};
	}, [listed, signature]);
	// Once per chat and computer: noting again would reset what the page read of the chat since.
	const noted = useRef(new Map<string, string>());
	useEffect(() => {
		const all = [
			...sidebar.rows.map((row) => row.chat),
			...[...sidebar.chats.values()].flat(),
		];
		// A chat its computer no longer lists (it moved to the cloud) is noted again if it comes back.
		const ids = new Set(all.map((chat) => chat.id));
		for (const id of noted.current.keys())
			if (!ids.has(id)) noted.current.delete(id);
		for (const chat of all) {
			const deviceId = chat.deviceId;
			if (!deviceId || noted.current.get(chat.id) === deviceId) continue;
			noted.current.set(chat.id, deviceId);
			void noteComputerChat(chat.id, deviceId);
		}
	}, [sidebar]);
	return sidebar;
}
