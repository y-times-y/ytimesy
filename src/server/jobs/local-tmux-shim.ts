/**
 * The agent's shell tool runs each command in a tmux session
 * (api-agent-command-tools.ts): `new-session -d -s NAME bash SCRIPT`,
 * `has-session`, `kill-session` and `send-keys`. A cloud VM has tmux; a
 * user's Mac often does not. On a computer without it, the local machine
 * (local-workspace-machines.ts) puts this stand-in first on the agent's PATH:
 * a session is a detached process group whose stdin is a named pipe, so the
 * same four commands behave the same. Python, like the command runner itself.
 *
 * On Windows (Git Bash) there are no named pipes or process groups: a small
 * relay process holds each session's command and feeds it what `send-keys`
 * appends to the session's input file, liveness is asked of Windows itself
 * (never `os.kill(pid, 0)`, which there ends the process), and a session is
 * stopped with its whole process tree (`taskkill /T`).
 *
 * Not supported: `send-keys C-d` (end of input) to a running command; a
 * command reading its stdin to the end never sees it here.
 */
export const LOCAL_TMUX_SHIM = `#!/usr/bin/env python3
# ytimesy: a stand-in for the tmux commands the agent's tools use (local chats).
import json, os, pathlib, signal, subprocess, sys

args = sys.argv[1:]
socket = 'default'
if len(args) >= 2 and args[0] == '-L':
    socket, args = args[1], args[2:]
root = pathlib.Path(os.environ.get('YTIMESY_TMUX_DIR') or pathlib.Path.home() / '.ytimesy' / 'tmux') / socket
root.mkdir(parents=True, exist_ok=True)

def target():
    for flag in ('-t', '-s'):
        if flag in args:
            return args[args.index(flag) + 1]
    sys.exit(2)

WINDOWS = os.name == 'nt'
# Sessions fed through a relay and an input file (Windows has no named pipes;
# YTIMESY_TMUX_RELAY=1 selects it elsewhere, for tests).
RELAY = WINDOWS or os.environ.get('YTIMESY_TMUX_RELAY') == '1'

def alive(name):
    try:
        pid = json.loads((root / (name + '.json')).read_text())['pid']
    except (FileNotFoundError, ValueError, KeyError):
        return None
    if WINDOWS:
        import ctypes
        kernel = ctypes.windll.kernel32
        # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION; still running = WAIT_TIMEOUT.
        handle = kernel.OpenProcess(0x00100000 | 0x1000, False, pid)
        if not handle:
            return None
        try:
            return pid if kernel.WaitForSingleObject(handle, 0) == 0x102 else None
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return pid
    except (ProcessLookupError, PermissionError):
        return None

def session_words(rest):
    name, words = None, []
    while rest:
        word = rest.pop(0)
        if word == '-d':
            continue
        if word in ('-s', '-c', '-x', '-y', '-n'):
            value = rest.pop(0)
            if word == '-s':
                name = value
            continue
        words = [word] + rest
        break
    return name, words

command = args[0] if args else ''
if command == '__relay':
    # Windows: runs the session's command, feeding it the input file's new bytes.
    import time
    name, words = args[1], args[2:]
    inbox = root / (name + '.in')
    process = subprocess.Popen(
        words if len(words) > 1 else ['bash', '-c', words[0]],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    offset = 0
    while process.poll() is None:
        try:
            with open(inbox, 'rb') as handle:
                handle.seek(offset)
                data = handle.read()
            if data:
                offset += len(data)
                process.stdin.write(data)
                process.stdin.flush()
        except (FileNotFoundError, BrokenPipeError, OSError):
            pass
        time.sleep(0.1)
    sys.exit(0)
if command == 'new-session' and RELAY:
    name, words = session_words(args[1:])
    if not name or not words:
        sys.exit(2)
    if alive(name):
        print('duplicate session: ' + name, file=sys.stderr)
        sys.exit(1)
    (root / (name + '.in')).write_bytes(b'')
    detached = (
        # CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP: it outlives this call. With no
        # console at all (DETACHED_PROCESS) each program it starts would open a window.
        {'creationflags': 0x08000000 | 0x00000200}
        if WINDOWS
        else {'start_new_session': True}
    )
    relay = subprocess.Popen(
        [sys.executable, os.path.abspath(sys.argv[0]), '-L', socket, '__relay', name] + words,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        close_fds=True, **detached,
    )
    (root / (name + '.json')).write_text(json.dumps({'pid': relay.pid}))
    sys.exit(0)
if command == 'new-session':
    name, words, rest = None, [], args[1:]
    while rest:
        word = rest.pop(0)
        if word == '-d':
            continue
        if word in ('-s', '-c', '-x', '-y', '-n'):
            value = rest.pop(0)
            if word == '-s':
                name = value
            continue
        words = [word] + rest
        break
    if not name or not words:
        sys.exit(2)
    if alive(name):
        print('duplicate session: ' + name, file=sys.stderr)
        sys.exit(1)
    pipe = root / (name + '.in')
    if pipe.exists():
        pipe.unlink()
    os.mkfifo(pipe, 0o600)
    stdin = os.open(pipe, os.O_RDWR)
    process = subprocess.Popen(
        words if len(words) > 1 else ['bash', '-c', words[0]],
        stdin=stdin, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True, close_fds=True,
    )
    (root / (name + '.json')).write_text(json.dumps({'pid': process.pid}))
    sys.exit(0)
if command == 'has-session':
    sys.exit(0 if alive(target()) else 1)
if command == 'kill-session':
    name = target()
    pid = alive(name)
    for suffix in ('.json', '.in'):
        try:
            (root / (name + suffix)).unlink()
        except FileNotFoundError:
            pass
    if not pid:
        sys.exit(1)
    if WINDOWS:
        subprocess.run(['taskkill', '/PID', str(pid), '/T', '/F'], capture_output=True)
        sys.exit(0)
    try:
        os.killpg(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    sys.exit(0)
if command == 'send-keys':
    name = target()
    if not alive(name):
        sys.exit(1)
    words = args[args.index('-t') + 2:]
    literal = '-l' in words
    words = [word for word in words if word not in ('-l', '--')]
    text = ''.join(words) if literal else ''.join('\\n' if word == 'Enter' else '' if word.startswith('C-') else word for word in words)
    if text and RELAY:
        with open(root / (name + '.in'), 'ab') as handle:
            handle.write(text.encode('utf-8'))
        sys.exit(0)
    if text:
        pipe = os.open(root / (name + '.in'), os.O_WRONLY | os.O_NONBLOCK)
        os.write(pipe, text.encode('utf-8'))
        os.close(pipe)
    sys.exit(0)
if command in ('-V', 'start-server', 'list-sessions'):
    sys.exit(0)
print('ytimesy tmux stand-in: unsupported command: ' + ' '.join(args), file=sys.stderr)
sys.exit(2)
`;
