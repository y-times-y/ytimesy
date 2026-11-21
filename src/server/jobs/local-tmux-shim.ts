/**
 * The agent's shell tool runs each command in a tmux session
 * (api-agent-command-tools.ts): `new-session -d -s NAME bash SCRIPT`,
 * `has-session`, `kill-session` and `send-keys`. A cloud VM has tmux; a
 * user's Mac often does not. On a computer without it, the local machine
 * (local-workspace-machines.ts) puts this stand-in first on the agent's PATH:
 * a session is a detached process group whose stdin is a named pipe, so the
 * same four commands behave the same. Python, like the command runner itself.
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

def alive(name):
    try:
        pid = json.loads((root / (name + '.json')).read_text())['pid']
        os.kill(pid, 0)
        return pid
    except (FileNotFoundError, ValueError, KeyError, ProcessLookupError, PermissionError):
        return None

command = args[0] if args else ''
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
