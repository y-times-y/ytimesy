/**
 * `gh` on a chat's VM. The machine holds no GitHub token, so a small command
 * ahead of the real gh gives it a private socket (gh's own http_unix_socket
 * setting) and passes each request, REST and GraphQL alike, to the edge with
 * the chat's short-lived machine token, the same one plain git uses. The
 * edge decides and adds the credential (src/server/edge/machine-gh.ts).
 */
/** Under /git/, so every way in that already carries git carries this too; no owner is called "-". */
export const MACHINE_GH_ROUTE = "/git/-/gh";
/** The host gh meant to reach. */
export const MACHINE_GH_HOST_HEADER = "x-ytimesy-gh-host";
/** Where the command goes on a VM: before /usr/bin, in every shell's PATH. */
export const MACHINE_GH_LINK_DIRECTORY = "/usr/local/bin";
export const MACHINE_GH_FILE = "gh";

/**
 * The command itself (python3, standard library). Run as `gh` it starts the
 * real gh behind the socket. The real gh runs `git` too, and finds this file
 * under that name: git shows a remote's rewritten URL (machineGitConfig),
 * which gh would not know as GitHub, and gh would replace the credential
 * helper with its own.
 */
export function machineGhCommand(origin: string, homeFolder: string) {
	return `#!/usr/bin/env python3
# ytimesy: the real gh, with GitHub reached through ytimesy. No token is on this machine.
import http.server, json, os, shutil, signal, socketserver, subprocess, sys, tempfile, threading
import urllib.error, urllib.request

ORIGIN = ${JSON.stringify(origin)}
ROUTE = ${JSON.stringify(MACHINE_GH_ROUTE)}
TOKENS = os.path.expanduser("~/${homeFolder}/tokens")
SELF = os.path.realpath(__file__)


def real(name):
    for folder in os.environ.get("PATH", "").split(os.pathsep) + ["/usr/bin"]:
        path = os.path.join(folder, name)
        if os.path.isfile(path) and os.access(path, os.X_OK) and os.path.realpath(path) != SELF:
            return path
    sys.stderr.write("ytimesy: %s is not installed on this machine; \`sudo apt-get install -y %s\` adds it.\\n" % (name, name))
    sys.exit(127)


def tokens():
    try:
        files = [os.path.join(TOKENS, name) for name in os.listdir(TOKENS) if not name.startswith(".")]
        files.sort(key=os.path.getmtime, reverse=True)
        return [open(path).read().strip() for path in files]
    except OSError:
        return []


def run_git(args):
    git = real("git")
    kept, index = [], 0
    while index < len(args):
        if args[index] == "-c" and args[index + 1 : index + 2] and args[index + 1].startswith("credential."):
            index += 2
            continue
        kept.append(args[index])
        index += 1
    if "remote" in kept and ("-v" in kept or "get-url" in kept):
        done = subprocess.run([git] + kept, stdout=subprocess.PIPE)
        sys.stdout.buffer.write(done.stdout.replace((ORIGIN + "/git/").encode(), b"https://github.com/"))
        sys.stdout.flush()
        sys.exit(done.returncode)
    os.execv(git, [git] + kept)


class Direct(urllib.request.HTTPErrorProcessor):
    """GitHub's refusals are answers for gh, not errors here; nothing is followed."""

    def http_response(self, request, response):
        return response

    https_response = http_response


class Forward(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def address_string(self):
        return "gh"

    def pass_on(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0)) or None
        headers = {"User-Agent": "gh", "x-ytimesy-gh-host": self.headers.get("host", "")}
        for name in ("user-agent", "accept", "content-type", "graphql-features", "x-github-api-version", "if-none-match", "time-zone"):
            if self.headers.get(name):
                headers[name.capitalize()] = self.headers[name]
        response = None
        # An expired token: another chat's on this machine may still work.
        for token in tokens():
            headers["Authorization"] = "Bearer " + token
            request = urllib.request.Request(ORIGIN + ROUTE + self.path, data=body, headers=headers, method=self.command)
            try:
                response = urllib.request.build_opener(Direct).open(request, timeout=120)
            except (OSError, urllib.error.URLError):
                return self.refuse(502, "could not reach ytimesy's GitHub service; try again")
            if response.status != 401:
                break
        if response is None:
            return self.refuse(401, "this workspace has no GitHub access right now; it arrives with the agent's next step")
        self.send_response(response.status)
        for name, value in response.headers.items():
            if name.lower() not in ("connection", "transfer-encoding", "server", "date"):
                self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            shutil.copyfileobj(response, self.wfile)

    def refuse(self, status, message):
        body = json.dumps({"message": message}).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_HEAD = do_POST = do_PATCH = do_PUT = do_DELETE = pass_on


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    request_queue_size = 64

    def handle_error(self, request, client_address):
        pass


def run_gh(args):
    gh = real("gh")
    # The person's own token, or no holder: the real gh as it is.
    if os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN") or not tokens():
        os.execv(gh, [gh] + args)
    folder = tempfile.mkdtemp(prefix="ytimesy-gh-")
    try:
        socket = os.path.join(folder, "socket")
        server = Server(socket, Forward)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with open(os.path.join(folder, "config.yml"), "w") as config:
            config.write('version: "1"\\ngit_protocol: https\\nhttp_unix_socket: %s\\n' % socket)
        os.mkdir(os.path.join(folder, "bin"))
        os.symlink(SELF, os.path.join(folder, "bin", "git"))
        env = dict(os.environ, GH_CONFIG_DIR=folder, GH_TOKEN="held-by-ytimesy", GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1")
        env["PATH"] = os.path.join(folder, "bin") + os.pathsep + os.environ.get("PATH", "")
        # A pager would wait for a key no agent presses.
        env.setdefault("GH_PAGER", "cat")
        child = subprocess.Popen([gh] + args, env=env)
        signal.signal(signal.SIGINT, lambda *_: None)
        signal.signal(signal.SIGTERM, lambda *_: child.terminate())
        code = child.wait()
        return 128 - code if code < 0 else code
    finally:
        shutil.rmtree(folder, ignore_errors=True)


if os.path.basename(sys.argv[0]) == "git":
    run_git(sys.argv[1:])
sys.exit(run_gh(sys.argv[1:]))
`;
}

/**
 * Puts the command ahead of the real gh. A gh someone installed there
 * themselves stays. Never fails: without it git still works.
 */
export function machineGhLinkScript(linkDirectory: string, homeFolder: string) {
	return `link="${linkDirectory}/${MACHINE_GH_FILE}"
case "$(readlink "$link" 2>/dev/null || true)" in
"$d/${MACHINE_GH_FILE}") ;;
*/${homeFolder}/${MACHINE_GH_FILE}) ln -sfn "$d/${MACHINE_GH_FILE}" "$link" 2>/dev/null || sudo -n ln -sfn "$d/${MACHINE_GH_FILE}" "$link" 2>/dev/null || true ;;
*) [ -e "$link" ] || [ -L "$link" ] || ln -s "$d/${MACHINE_GH_FILE}" "$link" 2>/dev/null || sudo -n ln -s "$d/${MACHINE_GH_FILE}" "$link" 2>/dev/null || true ;;
esac`;
}
