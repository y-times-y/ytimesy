/**
 * Where each coding agent keeps its sessions, as the places a cheap change
 * check looks at: directories walked a few levels (only the entries' size and
 * modified time are read, never a file's content) and single files. The same
 * locations the readers use, so what the check sees is what a list would read.
 * Pure: no file access here; the caller walks the targets.
 */
import os from "node:os";
import path from "node:path";
import { claudeProjectsDirectory } from "./claude.ts";
import { codexSessionsDirectory } from "./codex.ts";
import { cursorChatsDirectory } from "./cursor-agent.ts";
import { cursorUserDirectories } from "./cursor-app.ts";
import { geminiTempDirectory } from "./gemini.ts";
import { grokSessionsDirectory } from "./grok.ts";
import { legacyStorageDirectory, opencodeDatabasePath } from "./opencode.ts";
import { piSessionsDirectory } from "./pi.ts";
import type { AgentTool } from "./types.ts";

export type WatchTarget =
	| {
			readonly tool: AgentTool;
			readonly kind: "dir";
			readonly dir: string;
			/** Directory levels below `dir` that are walked (0: only its own files). */
			readonly depth: number;
			readonly accept: (name: string) => boolean;
	  }
	| {
			readonly tool: AgentTool;
			readonly kind: "file";
			readonly file: string;
	  };

const jsonl = (name: string) =>
	name.endsWith(".jsonl") || name.endsWith(".jsonl.zst");
const json = (name: string) => name.endsWith(".json");
const any = () => true;

/** A SQLite file and the two files a write-ahead log keeps beside it. */
function sqliteFiles(tool: AgentTool, file: string): WatchTarget[] {
	return [file, `${file}-wal`, `${file}-shm`].map((one) => ({
		tool,
		kind: "file" as const,
		file: one,
	}));
}

export function sessionWatchTargets(home = os.homedir()): WatchTarget[] {
	const targets: WatchTarget[] = [
		{
			tool: "claude",
			kind: "dir",
			dir: claudeProjectsDirectory(home),
			depth: 1,
			accept: jsonl,
		},
		{
			tool: "codex",
			kind: "dir",
			dir: codexSessionsDirectory(home),
			depth: 3,
			accept: jsonl,
		},
		{
			tool: "pi",
			kind: "dir",
			dir: piSessionsDirectory(home),
			depth: 1,
			accept: jsonl,
		},
		{
			tool: "grok",
			kind: "dir",
			dir: grokSessionsDirectory(home),
			depth: 2,
			accept: any,
		},
		{
			tool: "gemini",
			kind: "dir",
			dir: geminiTempDirectory(home),
			depth: 2,
			accept: (name) => json(name) || name.endsWith(".jsonl"),
		},
		{
			tool: "cursor-agent",
			kind: "dir",
			dir: cursorChatsDirectory(home),
			depth: 2,
			accept: (name) => name === "store.db" || name === "meta.json",
		},
		{
			tool: "opencode",
			kind: "dir",
			dir: path.join(legacyStorageDirectory(home), "session"),
			depth: 2,
			accept: json,
		},
		...sqliteFiles("opencode", opencodeDatabasePath(home)),
	];
	for (const user of cursorUserDirectories(home)) {
		targets.push(
			...sqliteFiles("cursor", path.join(user, "globalStorage", "state.vscdb")),
			{
				tool: "cursor",
				kind: "dir",
				dir: path.join(user, "workspaceStorage"),
				depth: 1,
				accept: (name) => name === "state.vscdb" || name === "workspace.json",
			},
		);
	}
	return targets;
}
