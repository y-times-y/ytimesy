import * as Haptics from "expo-haptics";

const FEEL = {
	tap: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
	send: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft),
	select: () => Haptics.selectionAsync(),
	success: () =>
		Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
	failure: () =>
		Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
} as const;

export function haptic(feel: keyof typeof FEEL) {
	void FEEL[feel]().catch(() => undefined);
}
