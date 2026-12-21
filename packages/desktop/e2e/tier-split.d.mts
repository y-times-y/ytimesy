export interface Tiers {
	gate: { journeys: string[] };
	advisory: {
		journeys: {
			journey: string;
			owner?: string;
			evidence?: string;
			reason?: string;
		}[];
	};
	macos: Record<string, string>;
	[k: string]: unknown;
}
export function loadTiers(path?: string): Tiers;
export function journeyName(file: string): string;
export function advisoryNames(tiers: Tiers): Set<string>;
export function allJourneyFiles(dir?: string): string[];
export function shardsFor(count: number): number[];
export function split(
	tiers: Tiers,
	files: string[],
): {
	gate_files: string;
	gate_shards: string;
	advisory_files: string;
	advisory_shards: string;
};
