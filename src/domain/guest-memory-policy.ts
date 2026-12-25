/** The service in a Freestyle VM that runs every command we send it. */
const EXEC_SERVICE = "freestyle-vms-agent.service";

/**
 * Root shell, idempotent and one file test when in place: systemd stops a
 * whole service when the kernel kills any process in it for memory
 * (OOMPolicy=stop, the default), and every agent command is a process of the
 * exec service. So one build that filled the machine ended every other
 * command with "unknown exec id". With `continue` only that build dies.
 * Measured on a real 8 GiB VM, 2026-12-25: 3 of 5 such builds took the
 * service down before, 0 of 8 after. Never fails: a turn runs without it.
 */
export function guestMemoryPolicyScript(units = "/etc/systemd/system") {
	const folder = `${units}/${EXEC_SERVICE}.d`;
	const file = `${folder}/10-ytimesy-memory.conf`;
	return `[ -e '${file}' ] || {
  systemctl cat ${EXEC_SERVICE} >/dev/null 2>&1 && mkdir -p '${folder}' &&
  printf '[Service]\\nOOMPolicy=continue\\n' > '${file}' && systemctl daemon-reload || rm -f '${file}'
} >/dev/null 2>&1 || true`;
}
