import { posixShellQuoted as quote } from "./posix-command";
import {
	AGENT_SECRETS_ENV_PATH,
	LEGACY_AGENT_SECRETS_DIRECTORY,
	REDACTED,
} from "./project-secret";

/**
 * Runtime secrets redacted on the chat's VM itself, for the workspace tools a
 * Claude runner box serves (docs/claude-code-placement.md, "Workspace tools
 * on the box"). The values are already on the VM, in the env file every
 * command sources (AGENT_SECRETS_ENV_PATH, `export NAME='value'` lines and
 * YTIMESY_REDACTED_SECRETS naming the runtime ones); the box must never hold
 * them, nor a hash of them. So each command the box runs is wrapped: its
 * stdout and stderr go to private temporary files on the VM, and a filter
 * there replaces every runtime value, in the same forms as the edge's
 * `secretForms` (project-secret.ts), with the same placeholder before
 * anything is sent back. The box learns only how many were replaced.
 */

/** Ends the redacted stderr: the replacement count. Missing means the filter did not run. */
const MARKER = "ytimesy-vm-redaction:";

/**
 * Python shared by the filter and by every script on the VM that shows a part
 * of a command's output or of a file. Output is cut there (a page, the last
 * lines, what a running command has written so far), and a cut can run
 * through a secret, whose rest no filter recognises afterwards. So the
 * values are masked before the cut:
 *
 * - `secret_forms(values)`: the forms of the edge's `secretForms`
 *   (project-secret.ts), lengths in UTF-16 units as in JavaScript. Tool
 *   helpers print JSON (some with ASCII escapes), which the edge decodes
 *   before redacting, so each form is also matched JSON-escaped.
 * - `vm_secret_forms()`: those of this VM's env file, and of the variables a
 *   local chat's commands get instead of a file; none when this user has none. It fails, and with it the script, when the file is there
 *   and cannot be used.
 * - `masked(chunks, forms)`: a text stream with every match replaced. It holds
 *   back as much as the longest form, so nothing is passed on that may still
 *   become one, and never keeps more than that and one chunk.
 * - `window(handle, start, size, forms, margin, goes_on)`: `size` characters of
 *   a text file from `start`, masked with what lies on either side of the cuts,
 *   and those sides (`margin` characters, masked too) for a caller that knows
 *   more secrets than this VM. `goes_on`: the file is still being written or
 *   was stopped in the middle, so a tail that begins a secret is held back.
 */
export const VM_SECRETS_PYTHON = String.raw`import base64, json, os, subprocess, urllib.parse
def units(s): return len(s.encode('utf-16-le', 'surrogatepass')) // 2
def secret_forms(values):
    b64 = lambda b: base64.b64encode(b).decode()
    found = []
    for s in values:
        if units(s) < 6: continue
        out = [s]
        if units(s) >= 8:
            b = s.encode('utf-8', 'surrogateescape')
            out += [json.dumps(s, ensure_ascii=False)[1:-1], urllib.parse.quote(b, safe="!'()*-._~"), b.hex(), b.hex().upper()]
            p = b64(b); encoded = [p, p.rstrip('=')]
            for o in (0, 1, 2):
                a = 4 if o else 0
                m = b64(bytes(o) + b)[a:a + (len(b) - (3 - o if o else 0)) // 3 * 4]
                if len(m) >= 8: encoded.append(m)
            for f in encoded: out += [f, f.replace('+', '-').replace('/', '_')]
        for f in out:
            if units(f) >= 6: found += [f, json.dumps(f, ensure_ascii=False)[1:-1], json.dumps(f)[1:-1]]
    return sorted(set(found), key=len, reverse=True)
def env_secrets(): return [os.environ[n] for n in os.environ.get('YTIMESY_REDACTED_SECRETS', '').split() if os.environ.get(n)]
def vm_secret_forms():
    values = env_secrets()
    for path in [os.environ['YTIMESY_AGENT_SECRETS_ENV']] if os.environ.get('YTIMESY_AGENT_SECRETS_ENV') else ${JSON.stringify([AGENT_SECRETS_ENV_PATH, `${LEGACY_AGENT_SECRETS_DIRECTORY}/agent.env`])}:
        if not os.access(path, os.R_OK): continue
        read = subprocess.run(['bash', '-c', '. "$1" && for n in $YTIMESY_REDACTED_SECRETS; do printf "%s\\0" "$'+'{!n}"; done', 'secrets', path], capture_output=True, check=True, stdin=subprocess.DEVNULL).stdout
        values += [v.decode('utf-8', 'surrogateescape') for v in read.split(b'\0') if v]; break
    return secret_forms(values)
def spans(text, forms):
    found, out = [], []
    for f in forms:
        at = text.find(f)
        while at >= 0: found.append((at, at + len(f))); at = text.find(f, at + 1)
    for a, b in sorted(found):
        if out and a < out[-1][1]: out[-1][1] = max(out[-1][1], b)
        else: out.append([a, b])
    return out
def held_from(text, forms, found):
    end = len(text)
    for f in forms:
        for size in range(min(len(f) - 1, len(text)), len(text) - end, -1):
            if text.endswith(f[:size]): end = len(text) - size; break
    for a, b in found:
        if a <= end < b: end = b
    return end
REDACTED = ${JSON.stringify(REDACTED)}
MARGIN = int(os.environ.get('YTIMESY_CUT_MARGIN') or 0)
def may_go_on(status, stopped): return not isinstance(status, int) or status < 0 or status >= 124 or bool(stopped)
def cover(text, found, start, end):
    out, at = [], start
    for a, b in found:
        if b <= start or a >= end: continue
        out += [text[at:max(at, a)], REDACTED]; at = min(b, end)
    return ''.join(out) + text[at:end]
def masked(chunks, forms, lines=False, count=None, goes_on=False):
    if not forms:
        for chunk in chunks: yield chunk
        return
    keep, text, inside = len(forms[0]) - 1, '', 0
    def ready(size):
        # Every match that starts before size is complete in text.
        nonlocal text, inside
        out, at, rest = [], min(inside, size), 0
        if lines: out.append('\n' * text.count('\n', 0, at))
        for a, b in spans(text, forms):
            if a >= size: break
            if a >= at and a >= inside:
                out += [text[at:a], REDACTED]
                if count is not None: count[0] += 1
            start = max(at, min(a, size)); at = max(at, min(b, size)); rest = max(rest, b - size)
            if lines: out.append('\n' * text.count('\n', start, at))
        out.append(text[at:size])
        inside = max(rest, inside - size, 0); text = text[size:]
        return ''.join(out)
    for chunk in chunks:
        text += chunk
        if len(text) > 2 * keep: yield ready(len(text) - keep)
    yield ready(held_from(text, forms, spans(text, forms)) if goes_on else len(text))
def skip(handle, size):
    while size > 0:
        passed = len(handle.read(min(size, 1048576)))
        if not passed: break
        size -= passed
def tail_window(open_file, start, size, forms, margin=0, goes_on=False):
    # The last size characters after start; counted first, so the file is never held whole.
    with open_file() as handle:
        skip(handle, start); total = lines = 0; last = ''
        for chunk in iter(lambda: handle.read(1048576), ''): total += len(chunk); lines += chunk.count('\n'); last = chunk[-1]
    first = max(0, total - size)
    with open_file() as handle: shown = window(handle, start + first, total - first, forms, margin, goes_on)
    return dict(shown, first=first, total=total, lines=lines + (1 if last not in ('', '\n') else 0))
def window(handle, start, size, forms, margin=0, goes_on=False):
    reach = max(margin, len(forms[0]) - 1 if forms else 0)
    lead = min(start, reach); skip(handle, start - lead)
    text = handle.read(lead + size + max(reach, 1))
    lead = min(lead, len(text)); end = min(len(text), lead + size); more = len(text) > end
    found = spans(text, forms)
    if goes_on and not more: end = max(lead, held_from(text, forms, found))
    near = lambda a, b: cover(text, found, a, b) if margin else ''
    return {'text': cover(text, found, lead, end), 'end': start + end - lead, 'more': more, 'around': [near(max(0, lead - margin), lead), near(end, min(len(text), end + margin)) if more else '']}
`;

/**
 * The filter (argv: the directory holding `o` and `e`): streams both files
 * through `masked` and ends with the count. Bytes that are not UTF-8 pass
 * unchanged.
 */
export const VM_REDACTION_SCRIPT = String.raw`${VM_SECRETS_PYTHON}
import sys
forms = secret_forms(env_secrets())
replaced = [0]
for name, stream in (('o', sys.stdout.buffer), ('e', sys.stderr.buffer)):
    with open(os.path.join(sys.argv[1], name), encoding='utf-8', errors='surrogateescape', newline='') as handle:
        for text in masked(iter(lambda: handle.read(65536), ''), forms, count=replaced): stream.write(text.encode('utf-8', 'surrogateescape'))
    stream.flush()
sys.stderr.buffer.write(b'\n${MARKER}%d\n' % replaced[0]); sys.stderr.flush()`;

/** What the box shows when the filter could not run: the output stays on the VM. */
export const VM_REDACTION_FAILED =
	"ytimesy could not redact this output on the workspace, so it is not shown.";

/** The command never ran: there was nowhere to keep its output until it is redacted. */
export const VM_COMMAND_NOT_RUN =
	"The workspace has no room for this command's output, so the command did not run.";

/** On disk, or in memory when the disk is full, so that a command can still free it. */
const PRIVATE_DIRECTORY =
	"mktemp -d 2>/dev/null || mktemp -d -p /dev/shm 2>/dev/null";

/**
 * `command` with its output redacted on the VM before it leaves. Its exit
 * status is kept; when the filter cannot run (no env file, no python3) the
 * output is dropped and the status is 125. The env file is sourced only in
 * the filter's subshell, as SOURCE_AGENT_SECRETS does for commands.
 */
export function vmRedactedCommand(
	command: string,
	envPath: string = AGENT_SECRETS_ENV_PATH,
) {
	const scripts =
		envPath === AGENT_SECRETS_ENV_PATH
			? ""
			: `export YTIMESY_AGENT_SECRETS_ENV=${quote(envPath)}\n`;
	return `ytimesy_vm_redaction=$(${PRIVATE_DIRECTORY}) || { echo ${quote(VM_COMMAND_NOT_RUN)} >&2; exit 125; }
(
${scripts}${command}
) >"$ytimesy_vm_redaction/o" 2>"$ytimesy_vm_redaction/e"
ytimesy_vm_status=$?
( . ${quote(envPath)} && export YTIMESY_REDACTED_SECRETS && exec python3 -c ${quote(VM_REDACTION_SCRIPT)} "$ytimesy_vm_redaction" ) || { ytimesy_vm_status=125; echo ${quote(VM_REDACTION_FAILED)} >&2; }
rm -rf "$ytimesy_vm_redaction"
exit $ytimesy_vm_status`;
}

/**
 * The redacted output's stderr without the filter's marker, and how many
 * values it replaced; null when the marker is missing (the filter did not
 * run or was cut off), so the output must not be trusted as redacted.
 */
export function unwrapVmRedaction(
	stderr: string,
): { stderr: string; replaced: number } | null {
	const found = /\nytimesy-vm-redaction:(\d+)\n$/.exec(stderr);
	if (!found) return null;
	return {
		stderr: stderr.slice(0, found.index),
		replaced: Number(found[1]),
	};
}

/**
 * Run by the edge before granting box tools to a turn with runtime secrets:
 * succeeds (exit 0, with the marker) only when the env file is readable by
 * the command user, names runtime secrets, and the filter runs. Prints no
 * value.
 */
export function vmRedactionProbe(envPath: string = AGENT_SECRETS_ENV_PATH) {
	return `( . ${quote(envPath)} && [ -n "$YTIMESY_REDACTED_SECRETS" ] ) >/dev/null 2>&1 || exit 3
${vmRedactedCommand(":", envPath)}`;
}

/** Whether a probe's result shows the VM can redact runtime secrets itself. */
export function vmRedactionReady(result: {
	readonly exitCode: number;
	readonly stderr: string;
}) {
	return result.exitCode === 0 && unwrapVmRedaction(result.stderr) !== null;
}
