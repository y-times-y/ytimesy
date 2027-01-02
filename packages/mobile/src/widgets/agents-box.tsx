import type { LiveBox } from "#/domain/phone-agents";

/** A box the phone shows now. */
export type ShownBox = {
	update(box: LiveBox): Promise<void>;
	end(policy: "immediate"): Promise<void>;
	getPushToken(): Promise<string | null>;
	addPushTokenListener(listener: (event: { pushToken: string }) => void): {
		remove(): void;
	};
};
export type BoxFactory = {
	start(box: LiveBox): ShownBox;
	getInstances(): ShownBox[];
};

/** Only an iPhone has one (agents-box.ios.tsx); Android has its notification. */
export const agentsBoxes: BoxFactory | null = null;
