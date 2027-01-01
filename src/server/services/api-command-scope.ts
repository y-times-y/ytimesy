import { randomUUID } from "node:crypto";
import {
	BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS,
	MEMORY_KILL_LINE,
} from "#/domain/background-command";
import {
	INSTALL_LINES,
	INSTALL_STATE_PATH,
} from "#/domain/fresh-machine-setup";
import { HEAVY_SLOTS_DIRECTORY, isHeavyJob } from "#/domain/heavy-jobs";
import { posixShellCommand } from "#/domain/posix-command";
import { SOURCE_AGENT_SECRETS } from "#/domain/project-secret";
import type { AgentToolWorkspace } from "./agent-tool-workspace";
import { CommandStopUnconfirmed } from "./finished-turn-stop";

/** A heavy command waits for a slot this long at most (or half its own time), then runs anyway. */
const HEAVY_WAIT_MAX_SECONDS = 300;

/**
 * A command inherits its launcher's memory protection (a workspace VM's exec
 * service has oom_score_adj -900), so a build that filled the machine lived
 * while the kernel killed that service, Docker and the user's own servers.
 * Measured on a 4 vCPU / 8 GiB VM, 2026-12-25: raised, only the build dies.
 */
export const COMMAND_RUN_SCRIPT = `import base64, fcntl, json, os, pathlib, signal, subprocess, sys, time
def started(pid):
    # A process's start time, to fence a recorded pid: /proc on Linux, ps elsewhere (macOS).
    if os.path.isdir('/proc/self'):
        return pathlib.Path('/proc/'+str(pid)+'/stat').read_text().rsplit(')',1)[1].split()[19]
    value=subprocess.run(['ps','-o','lstart=','-p',str(pid)],capture_output=True,text=True).stdout.strip()
    if not value: raise ProcessLookupError(pid)
    return value
root=pathlib.Path(sys.argv[1]); root.mkdir(parents=True,exist_ok=True)
try: os.chmod(root,0o1777)
except OSError: pass
def stopped(): return (root/'stopped').exists() or (root/(sys.argv[2]+'.stopped')).exists()
if stopped(): sys.exit(130)
ends=time.monotonic()+int(sys.argv[5])
def turn():
    # Held until this process exits; a machine nobody shares has no slots and never waits.
    slots=[]
    for path in sorted(pathlib.Path('${HEAVY_SLOTS_DIRECTORY}').glob('slot-*')):
        try: slots.append(open(path))
        except OSError: pass
    since=time.monotonic(); limit=min(int(sys.argv[5])/2,${HEAVY_WAIT_MAX_SECONDS})
    while slots:
        for slot in slots:
            try: fcntl.flock(slot,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except OSError: continue
            return slot, time.monotonic()-since
        if stopped(): sys.exit(130)
        if time.monotonic()-since>=limit: return None, limit
        time.sleep(.2)
    return None, 0
held,waited=turn() if 'heavy' in sys.argv[6:] else (None,0)
if waited>=1: print('[Waited '+str(round(waited))+' s for other heavy commands on this shared machine.]',file=sys.stderr,flush=True)
record=root/(sys.argv[2]+'.json')
def expendable():
    # Runs in the child: when memory runs out the kernel kills this command, not the machine's own services.
    try:
        with open('/proc/self/oom_score_adj','r+') as score:
            if int(score.read())<500: score.seek(0); score.write('500')
    except (OSError,ValueError): pass
def memory_kills():
    # How many processes the kernel ended for memory since the machine started.
    try: return int(next(line.split()[1] for line in open('/proc/vmstat') if line.startswith('oom_kill ')))
    except (OSError,StopIteration,ValueError): return None
def install_state():
    # The fresh machine's own install (fresh-machine-setup.ts); only the agent's commands speak of it.
    path=pathlib.Path('${INSTALL_STATE_PATH}')
    try: word,_,value=path.read_text().strip().partition(' '); age=time.time()-path.stat().st_mtime
    except OSError: return None
    if word=='starting' and age>600: return None
    if word=='exit': return None if value=='0' else 'failed (exit '+value+')'
    if word=='running' and value:
        try: os.kill(int(value),0)
        except ProcessLookupError: return 'did not finish'
        except (OSError,ValueError): pass
    return 'running'
def first_time(what):
    try: os.close(os.open('${INSTALL_STATE_PATH}.told-'+what,os.O_CREAT|os.O_EXCL|os.O_WRONLY)); return True
    except OSError: return False
installing=install_state() if 'agent' in sys.argv[6:] else None
kills=memory_kills()
environment=os.environ.copy()
environment.pop('FORCE_COLOR',None)
environment['NO_COLOR']='1'
environment['TERM']='dumb'
process=subprocess.Popen(['bash','-lc',base64.b64decode(sys.argv[4]).decode('utf-8')],cwd=sys.argv[3],env=environment,start_new_session=True,preexec_fn=expendable)
tick=started(process.pid)
temporary=record.with_suffix('.tmp')
temporary.write_text(json.dumps({'pid':process.pid,'start':tick})); temporary.replace(record)
def stop(*_):
    try: os.killpg(process.pid,signal.SIGTERM)
    except ProcessLookupError: pass
    try: process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        try: os.killpg(process.pid,signal.SIGKILL)
        except ProcessLookupError: pass
        process.wait()
signal.signal(signal.SIGTERM,stop); signal.signal(signal.SIGHUP,stop)
if stopped(): stop()
try:
    try: result=process.wait(timeout=max(1,ends-time.monotonic()))
    except subprocess.TimeoutExpired: stop(); result=124
finally:
    try: os.killpg(process.pid,signal.SIGKILL)
    except ProcessLookupError: pass
    record.unlink(missing_ok=True)
code=result if result>=0 else 128-result
if kills is not None and (memory_kills() or 0)>kills: print('${MEMORY_KILL_LINE}',file=sys.stderr,flush=True)
if installing:
    now=install_state()
    if now=='running':
        if first_time('running') or code: print(${JSON.stringify(INSTALL_LINES.running)},file=sys.stderr,flush=True)
    elif now:
        if first_time('failed'): print(${JSON.stringify(INSTALL_LINES.failed)}.replace('%s',now),file=sys.stderr,flush=True)
    elif first_time('finished') or code: print(${JSON.stringify(INSTALL_LINES.finished)},file=sys.stderr,flush=True)
sys.exit(code)`;

/**
 * Stops the recorded process group of one command (argv: scope root, command
 * id) or of every command in the scope (argv: scope root).
 */
export const COMMAND_STOP_SCRIPT = `import json, os, pathlib, signal, subprocess, sys, time
def started(pid):
    # A process's start time, to fence a recorded pid: /proc on Linux, ps elsewhere (macOS).
    if os.path.isdir('/proc/self'):
        return pathlib.Path('/proc/'+str(pid)+'/stat').read_text().rsplit(')',1)[1].split()[19]
    value=subprocess.run(['ps','-o','lstart=','-p',str(pid)],capture_output=True,text=True).stdout.strip()
    if not value: raise ProcessLookupError(pid)
    return value
root=pathlib.Path(sys.argv[1])
root.mkdir(parents=True,exist_ok=True)
command = sys.argv[2] if len(sys.argv)>2 else None
(root/(command+'.stopped' if command else 'stopped')).touch()
targets=[]
for record in ([root/(command+'.json')] if command else root.glob('*.json')):
    try:
        saved=json.loads(record.read_text()); pid=int(saved['pid'])
        tick=started(pid)
        if pid>1 and os.getpgid(pid)==pid and tick==saved['start']:
            targets.append(pid); os.killpg(pid,signal.SIGTERM)
    except (FileNotFoundError,ProcessLookupError): pass
deadline=time.monotonic()+2
while targets and time.monotonic()<deadline:
    alive=[]
    for pid in targets:
        try: os.killpg(pid,0); alive.append(pid)
        except ProcessLookupError: pass
    targets=alive
    if targets: time.sleep(.05)
for pid in targets:
    try: os.killpg(pid,signal.SIGKILL)
    except ProcessLookupError: pass`;

/** One scope directory per turn under here, holding `<command id>.json` process records. */
export const COMMAND_SCOPES_DIRECTORY = "/tmp/ytimesy-api-command-scopes";

export function commandScopeRoot(turnId: string) {
	if (!/^[a-zA-Z0-9-]{1,80}$/.test(turnId))
		throw new Error("Invalid command scope.");
	return `${COMMAND_SCOPES_DIRECTORY}/${turnId}`;
}
/**
 * The scope of a session's background commands: unlike a turn's scope it is
 * not stopped when a turn ends, so they keep running until they exit, are
 * stopped, the machine stops, or their own time limit ends them.
 */
export function backgroundCommandScope(sessionId: string) {
	return `bg-${sessionId.replaceAll(/[^a-zA-Z0-9-]/g, "").slice(0, 64)}`;
}

/** The longest a background command runs: YTIMESY_BACKGROUND_COMMAND_MAX_SECONDS, default six hours. */
export function backgroundCommandMaxSeconds() {
	const configured = Number(process.env.YTIMESY_BACKGROUND_COMMAND_MAX_SECONDS);
	return Number.isFinite(configured) && configured > 0
		? Math.min(86_400, Math.max(600, Math.round(configured)))
		: BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS;
}

export function scopedShellCommand(input: {
	turnId: string;
	cwd: string;
	command: string;
	seconds: number;
	commandId?: string;
	/** The agent's own command: it is told when the machine still installs the project's packages. */
	agent?: boolean;
}) {
	if (input.commandId) commandScopeRoot(input.commandId);
	return posixShellCommand([
		"python3",
		"-c",
		COMMAND_RUN_SCRIPT,
		commandScopeRoot(input.turnId),
		input.commandId ?? randomUUID(),
		input.cwd,
		// Base64 has no quotes: each shell layer around this (tmux, bash -lc,
		// docker exec) then adds a constant instead of multiplying every quote
		// in the agent's script. Quote-heavy 3 KB heredocs used to exceed the
		// VM exec limit (64 KiB) and were rejected.
		// Every agent command sees the project's environment variables and
		// runtime secrets; the turn redacts runtime values from its output.
		Buffer.from(`${SOURCE_AGENT_SECRETS}\n${input.command}`, "utf8").toString(
			"base64",
		),
		String(input.seconds),
		...(isHeavyJob(input.command) ? ["heavy"] : []),
		...(input.agent ? ["agent"] : []),
	]);
}

/** Cancel one recorded process group, fenced by its Linux PID start time. */
export async function stopApiCommand(
	workspace: AgentToolWorkspace,
	turnId: string,
	commandId: string,
) {
	commandScopeRoot(commandId);
	const result = await workspace.machines.exec(
		workspace.vm,
		posixShellCommand([
			"python3",
			"-c",
			COMMAND_STOP_SCRIPT,
			commandScopeRoot(turnId),
			commandId,
		]),
		10000,
	);
	if (result.exitCode !== 0)
		throw new Error("Could not confirm cancellation of this owned command.");
}
export async function stopApiTurnCommands(
	workspace: AgentToolWorkspace,
	turnId: string,
	timeoutMs = 10_000,
) {
	const result = await workspace.machines.exec(
		workspace.vm,
		posixShellCommand([
			"python3",
			"-c",
			COMMAND_STOP_SCRIPT,
			commandScopeRoot(turnId),
		]),
		timeoutMs,
	);
	if (result.exitCode !== 0) throw new CommandStopUnconfirmed();
}
