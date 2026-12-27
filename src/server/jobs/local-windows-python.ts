/**
 * ytimesy's own Python on Windows (local chats).
 *
 * Every tool the agent uses reaches the machine as `python3 -c <script>` in a
 * POSIX shell. Those scripts are written for a cloud VM: process groups,
 * `flock`, `O_NOFOLLOW`, `/tmp`, `bash -c`. Windows' Python has none of them,
 * so instead of a second copy of each script, the `python3` that Git Bash finds
 * (`~/.ytimesy/bin/python3`, windowsPythonShim) starts ytimesy's own scripts
 * through one launcher (WINDOWS_PYTHON_LAUNCHER) that supplies them:
 *
 * - A process group is a Windows job object named by its first process: every
 *   process started under it belongs to it, so stopping it ends all of them,
 *   also one whose parent has already ended (`taskkill /T` misses those), and
 *   nothing outlives the runner that made it.
 * - `bash` is Git Bash, by its full path. Windows looks in System32 first, where
 *   `bash.exe` is WSL's, another machine with other files.
 * - Shell text travels in a file. Windows allows 32,767 characters for a whole
 *   command line, and Git Bash expands `*` and re-reads quotes in one that a
 *   Windows program wrote.
 * - Files are written as they are given (no `\r\n`), in UTF-8.
 *
 * Only ytimesy's own scripts run through it: those started with
 * YTIMESY_RUNTIME_PYTHON set (the command runner clears it for the agent's
 * command) and the files under `~/.ytimesy`. The agent's own `python3 x.py` is
 * the user's Python, untouched.
 */

/** Marks a command as ytimesy's own; the runner removes it from the agent's (api-command-scope.ts). */
export const RUNTIME_PYTHON_VARIABLE = "YTIMESY_RUNTIME_PYTHON";

const forward = (file: string) => file.replaceAll("\\", "/");
const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** The `python3` on the agent's PATH. Paths are native Windows ones. */
export function windowsPythonShim(input: {
	readonly python: string;
	readonly launcher: string;
	readonly bash: string;
	/** What `/tmp` is in Git Bash. */
	readonly temporary: string;
}) {
	return `#!/usr/bin/env bash
# ytimesy: the user's Python 3. ytimesy's own scripts go through its launcher.
python=${quoted(forward(input.python))}
case "\${${RUNTIME_PYTHON_VARIABLE}:-}|\${1:-}" in
  1\\|*|*[/\\\\].ytimesy[/\\\\]*) ;;
  *) exec "$python" "$@" ;;
esac
words=${quoted(forward(input.temporary))}/ytimesy-words-$$-$RANDOM$RANDOM
(umask 077; set -C; printf '%s\\0' "$@" >"$words") || exit 126
exec "$python" -X utf8 ${quoted(forward(input.launcher))} ${quoted(forward(input.bash))} ${quoted(forward(input.temporary))} "$words"
`;
}

export const WINDOWS_PYTHON_LAUNCHER = String.raw`# ytimesy: runs ytimesy's own scripts on Windows (local-windows-python.ts).
# argv: Git Bash, what /tmp is there, a file holding the script's words (NUL-separated).
import builtins, ctypes, io, msvcrt, os, re, runpy, shutil, signal, subprocess, sys, types, uuid
from ctypes import wintypes

BASH, TMP, WORDS = sys.argv[1:4]
LAUNCHER = os.path.abspath(__file__)

def native(value):
    # Git Bash's /tmp/x and /c/x, as Windows names them.
    if not isinstance(value, str): return value
    if value == '/tmp' or value.startswith('/tmp/'): return TMP + value[4:]
    drive = re.match(r'/([A-Za-z])(/.*)?\Z', value, re.S)
    return drive.group(1) + ':' + (drive.group(2) or '/') if drive else value

# ---- files: bytes as given, POSIX flags, folder descriptors

FLAGS = {'O_NOFOLLOW': 1 << 28, 'O_DIRECTORY': 1 << 29, 'O_NONBLOCK': 0, 'O_CLOEXEC': 0}
for name, value in FLAGS.items(): setattr(os, name, value)
folders = {}
real_open, real_os_open, real_close = io.open, os.open, os.close

def is_link(path):
    return os.path.islink(path) or getattr(os.path, 'isjunction', os.path.islink)(path)

def os_open(path, flags, mode=0o777, *, dir_fd=None):
    path = native(os.fspath(path))
    if dir_fd is not None: path = os.path.join(folders[dir_fd], path)
    if flags & os.O_NOFOLLOW and is_link(path): raise OSError(40, 'Too many levels of symbolic links', path)
    if flags & os.O_DIRECTORY:
        if not os.path.isdir(path): raise NotADirectoryError(20, 'Not a directory', path)
        token = 1 << 30 | len(folders); folders[token] = path
        return token
    return real_os_open(path, flags & ~(os.O_NOFOLLOW | os.O_DIRECTORY) | os.O_BINARY | os.O_NOINHERIT, mode)

def close(descriptor):
    if descriptor not in folders: real_close(descriptor)

def text_open(file, mode='r', buffering=-1, encoding=None, errors=None, newline=None, closefd=True, opener=None):
    if newline is None and 'b' not in mode and not mode.startswith('r'): newline = '\n'
    return real_open(native(file), mode, buffering, encoding, errors, newline, closefd, opener)

os.open, os.close, io.open, builtins.open = os_open, close, text_open, text_open
for stream in (sys.stdout, sys.stderr): stream.reconfigure(encoding='utf-8', newline='\n')
home = native(os.environ.get('HOME') or '')
if home:
    real_expand = os.path.expanduser
    def expand(path):
        text = os.fspath(path)
        return home + text[1:] if isinstance(text, str) and (text == '~' or text[:2] in ('~/', '~\\')) else real_expand(path)
    os.path.expanduser = expand

# ---- fcntl.flock

class Overlapped(ctypes.Structure):
    _fields_ = [('Internal', ctypes.c_size_t), ('InternalHigh', ctypes.c_size_t), ('Offset', wintypes.DWORD), ('OffsetHigh', wintypes.DWORD), ('hEvent', wintypes.HANDLE)]

kernel = ctypes.WinDLL('kernel32', use_last_error=True)
ntdll = ctypes.WinDLL('ntdll')
def declare(name, result, *arguments):
    function = getattr(kernel, name); function.restype, function.argtypes = result, arguments
    return function
HANDLE, BOOL, DWORD, POINTER = wintypes.HANDLE, wintypes.BOOL, wintypes.DWORD, ctypes.c_void_p
LockFileEx = declare('LockFileEx', BOOL, HANDLE, DWORD, DWORD, DWORD, DWORD, POINTER)
UnlockFileEx = declare('UnlockFileEx', BOOL, HANDLE, DWORD, DWORD, DWORD, POINTER)
OpenProcess = declare('OpenProcess', HANDLE, DWORD, BOOL, DWORD)
CloseHandle = declare('CloseHandle', BOOL, HANDLE)
GetProcessTimes = declare('GetProcessTimes', BOOL, HANDLE, POINTER, POINTER, POINTER, POINTER)
WaitForSingleObject = declare('WaitForSingleObject', DWORD, HANDLE, DWORD)
CreateJobObject = declare('CreateJobObjectW', HANDLE, POINTER, wintypes.LPCWSTR)
OpenJobObject = declare('OpenJobObjectW', HANDLE, DWORD, BOOL, wintypes.LPCWSTR)
SetInformationJobObject = declare('SetInformationJobObject', BOOL, HANDLE, ctypes.c_int, POINTER, DWORD)
QueryInformationJobObject = declare('QueryInformationJobObject', BOOL, HANDLE, ctypes.c_int, POINTER, DWORD, POINTER)
AssignProcessToJobObject = declare('AssignProcessToJobObject', BOOL, HANDLE, HANDLE)
TerminateJobObject = declare('TerminateJobObject', BOOL, HANDLE, wintypes.UINT)
ntdll.NtResumeProcess.argtypes = [HANDLE]

fcntl = types.ModuleType('fcntl')
fcntl.LOCK_SH, fcntl.LOCK_EX, fcntl.LOCK_NB, fcntl.LOCK_UN = 1, 2, 4, 8
def flock(file, operation):
    descriptor = file if isinstance(file, int) else file.fileno()
    handle = msvcrt.get_osfhandle(descriptor)
    # A byte far past the end: the lock is advisory, reads and writes go on.
    place = Overlapped(Offset=0, OffsetHigh=0x7fffffff)
    if operation & fcntl.LOCK_UN: done = UnlockFileEx(handle, 0, 1, 0, ctypes.byref(place))
    else: done = LockFileEx(handle, (2 if operation & fcntl.LOCK_EX else 0) | (1 if operation & fcntl.LOCK_NB else 0), 0, 1, 0, ctypes.byref(place))
    if not done:
        if operation & fcntl.LOCK_NB: raise BlockingIOError(11, 'Resource temporarily unavailable')
        raise ctypes.WinError(ctypes.get_last_error())
fcntl.flock = flock
sys.modules['fcntl'] = fcntl

# ---- process groups

class BasicLimits(ctypes.Structure):
    _fields_ = [('PerProcessUserTimeLimit', ctypes.c_int64), ('PerJobUserTimeLimit', ctypes.c_int64), ('LimitFlags', DWORD), ('MinimumWorkingSetSize', ctypes.c_size_t), ('MaximumWorkingSetSize', ctypes.c_size_t), ('ActiveProcessLimit', DWORD), ('Affinity', ctypes.c_size_t), ('PriorityClass', DWORD), ('SchedulingClass', DWORD)]
class ExtendedLimits(ctypes.Structure):
    _fields_ = [('Basic', BasicLimits), ('Io', ctypes.c_uint64 * 6), ('ProcessMemoryLimit', ctypes.c_size_t), ('JobMemoryLimit', ctypes.c_size_t), ('PeakProcessMemoryUsed', ctypes.c_size_t), ('PeakJobMemoryUsed', ctypes.c_size_t)]
class Accounting(ctypes.Structure):
    _fields_ = [('Times', ctypes.c_int64 * 4), ('TotalPageFaultCount', DWORD), ('TotalProcesses', DWORD), ('ActiveProcesses', DWORD), ('TotalTerminatedProcesses', DWORD)]
KILL_ON_CLOSE, TERMINATE, QUERY = 0x2000, 0x8, 0x4
CREATE_SUSPENDED, CREATE_NO_WINDOW = 0x4, 0x08000000

def group_name(pid): return 'Local\\ytimesy-group-%d' % pid
def new_group(pid, process):
    group = CreateJobObject(None, group_name(pid))
    if not group: raise ctypes.WinError(ctypes.get_last_error())
    limits = ExtendedLimits(); limits.Basic.LimitFlags = KILL_ON_CLOSE
    if not SetInformationJobObject(group, 9, ctypes.byref(limits), ctypes.sizeof(limits)) or not AssignProcessToJobObject(group, process):
        error = ctypes.WinError(ctypes.get_last_error()); CloseHandle(group)
        raise error
    return group

def with_group(pid, use):
    group = OpenJobObject(TERMINATE | QUERY, False, group_name(pid))
    if not group: raise ProcessLookupError(3, 'No such process')
    try:
        counts = Accounting()
        if not QueryInformationJobObject(group, 1, ctypes.byref(counts), ctypes.sizeof(counts), None): raise ctypes.WinError(ctypes.get_last_error())
        if not counts.ActiveProcesses: raise ProcessLookupError(3, 'No such process')
        return use(group)
    finally: CloseHandle(group)

def killpg(pid, number):
    # Windows cannot ask a console program to end from outside: any signal ends the group at once.
    with_group(pid, lambda group: TerminateJobObject(group, 128 + number) if number else None)

def with_process(pid, use):
    process = OpenProcess(0x00100000 | 0x1000, False, pid)
    if not process: raise ProcessLookupError(3, 'No such process')
    try:
        if WaitForSingleObject(process, 0) != 0x102: raise ProcessLookupError(3, 'No such process')
        return use(process)
    finally: CloseHandle(process)

def process_start_time(pid):
    # Also of one that has just ended and is still held, as /proc shows a zombie.
    process = OpenProcess(0x1000, False, pid)
    if not process: raise ProcessLookupError(3, 'No such process')
    try:
        times = [ctypes.c_uint64() for _ in range(4)]
        if not GetProcessTimes(process, *map(ctypes.byref, times)): raise ctypes.WinError(ctypes.get_last_error())
        return str(times[0].value)
    finally: CloseHandle(process)

real_kill, real_signal = os.kill, signal.signal
def kill(pid, number):
    # Windows' own os.kill(pid, 0) ends the process instead of asking after it.
    if number: real_kill(pid, number)
    else: with_process(pid, lambda process: None)
def handle_signal(number, handler):
    try: return real_signal(number, handler)
    except ValueError: return None
signal.SIGHUP, signal.SIGKILL, signal.signal = 1, 9, handle_signal
os.killpg, os.getpgid, os.kill, os.process_start_time = killpg, lambda pid: with_group(pid, lambda group: pid), kill, process_start_time
os.getuid = os.geteuid = lambda: 1000

# ---- starting programs

def shell_quote(word): return "'" + word.replace("'", "'\\''") + "'"
def temporary(name, content):
    file = os.path.join(TMP, name + '-' + uuid.uuid4().hex)
    with real_open(file, 'xb') as handle: handle.write(content)
    return file.replace('\\', '/')
def shell_words(text, words=(), login=False):
    # The text in a file, its own words set first; '-c' semantics otherwise.
    begin = 'set -- ' + ' '.join(map(shell_quote, words)) + '\n' if words else ''
    script = temporary('ytimesy-script', (begin + text + '\n').encode('utf-8', 'surrogateescape'))
    return [BASH] + (['-l'] if login else []) + [script], script
def resolve(words, search):
    """What to start for these words, and a file to remove once it has ended."""
    program, rest = words[0], words[1:]
    if program in ('bash', 'sh', '/bin/bash', '/bin/sh', '/usr/bin/bash'):
        if len(rest) > 1 and rest[0] in ('-c', '-lc'): return shell_words(rest[1], rest[3:], rest[0] == '-lc')
        return [BASH] + rest, None
    if program in ('python3', sys.executable):
        listed = temporary('ytimesy-words', b''.join(word.encode('utf-8', 'surrogateescape') + b'\0' for word in rest))
        return [sys.executable, '-X', 'utf8', LAUNCHER, BASH, TMP, listed], listed
    found = shutil.which(native(program), path=search) or native(program)
    if re.search(r'\.(exe|com)\Z', found, re.I): return [found] + rest, None
    # A script (a repository's git hook, an npm shim): Git Bash reads its first line.
    if os.path.isfile(found): return shell_words('exec ' + ' '.join(map(shell_quote, [found.replace('\\', '/')] + rest)))
    return [found] + rest, None

def own_stream(descriptor):
    # A program with no console inherits only the streams it is handed.
    try: msvcrt.get_osfhandle(descriptor)
    except OSError: return subprocess.DEVNULL
    return descriptor

real_popen = subprocess.Popen
class Popen(real_popen):
    def __init__(self, args, **options):
        self.group = self.file = None
        options.pop('preexec_fn', None)
        grouped = options.pop('start_new_session', False)
        if options.pop('shell', False): words, self.file = shell_words(args if isinstance(args, str) else args[0])
        else:
            environment = options.get('env') or os.environ
            search = next((value for name, value in environment.items() if name.upper() == 'PATH'), None)
            words, self.file = resolve([args] if isinstance(args, str) else [os.fspath(word) for word in args], search)
        flags = options.pop('creationflags', 0) | CREATE_NO_WINDOW
        for name, descriptor in (('stdin', 0), ('stdout', 1), ('stderr', 2)):
            if options.get(name) is None: options[name] = own_stream(descriptor)
        try:
            # Held at its first instruction until it is in its group: Git Bash starts a second process at once.
            super().__init__(words, creationflags=flags | (CREATE_SUSPENDED if grouped else 0), **options)
        except BaseException:
            self.clean(); raise
        if grouped:
            try: self.group = new_group(self.pid, int(self._handle))
            except OSError:
                self.kill(); raise
            ntdll.NtResumeProcess(int(self._handle))
    def clean(self):
        if self.file:
            try: os.unlink(self.file)
            except OSError: pass
            self.file = None
    def poll(self):
        code = super().poll()
        if code is not None: self.clean()
        return code
    def wait(self, timeout=None):
        code = super().wait(timeout)
        self.clean()
        return code
subprocess.Popen = Popen

def execv(file, words):
    sys.stdout.flush(); sys.stderr.flush()
    sys.exit(subprocess.Popen([file] + list(words[1:])).wait())
os.execv = execv

# ---- the script

with real_open(WORDS, 'rb') as handle: words = handle.read().decode('utf-8', 'surrogateescape').split('\0')[:-1]
os.unlink(WORDS)
sys.path.pop(0)
if words[0] == '-c':
    sys.argv = ['-c'] + [native(word) for word in words[2:]]
    exec(compile(words[1], '<string>', 'exec'), {'__name__': '__main__', '__builtins__': builtins})
else:
    sys.argv = [native(word) for word in words]
    runpy.run_path(sys.argv[0], run_name='__main__')
`;
