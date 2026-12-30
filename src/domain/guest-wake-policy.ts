/** Services systemd restarts when they stay silent for 3 minutes. */
const WATCHED_SERVICES = [
	"systemd-journald",
	"systemd-udevd",
	"systemd-resolved",
] as const;

/** Daily chores of a long-lived server; a missed one runs as the machine wakes. */
const DAILY_CHORES = ["man-db.timer", "dpkg-db-backup.timer"] as const;

/**
 * Root shell, idempotent and one file test when in place. A paused machine,
 * and every copy of a project's snapshot, wakes with its clock jumped ahead
 * (15 days, on a chat of 2026-12-30). systemd takes the jump for silence, so
 * it killed and restarted these services at each wake, 16 times on that
 * machine, while the chat's first commands waited. Without the limit they
 * just go on; a service that crashes is still restarted. The files hold after
 * a cold boot; the switch is for now, since a reload leaves a running
 * service's limit as it was. It comes last: any reload, also the one inside
 * `disable`, turns it back on. Never fails: a turn runs without it.
 */
export function guestWakePolicyScript(units = "/etc/systemd/system") {
	const file = (service: string) =>
		`${units}/${service}.service.d/90-ytimesy-wake.conf`;
	// Written last, so a half-done attempt is made again.
	const done = file(WATCHED_SERVICES[WATCHED_SERVICES.length - 1]);
	const write = WATCHED_SERVICES.map(
		(service) =>
			`mkdir -p '${units}/${service}.service.d' && printf '[Service]\\nWatchdogSec=0\\n' > '${file(service)}'`,
	).join(" &&\n  ");
	return `[ -e '${done}' ] || {
  systemctl disable --now ${DAILY_CHORES.join(" ")}
  command -v systemctl && ${write} &&
  systemctl daemon-reload && systemctl service-watchdogs no || rm -f '${done}'
} >/dev/null 2>&1 || true`;
}
