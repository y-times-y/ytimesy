import os, pty, select, subprocess, sys, time, re, signal, tempfile

def run(extra, label, warm=False):
    d = tempfile.mkdtemp(prefix="ademark-tui-")
    pid, fd = pty.fork()
    t0 = time.monotonic()
    if pid == 0:
        os.chdir(d)
        os.environ["TERM"] = "xterm-256color"
        os.execvp("claude", ["claude"] + extra)
    buf = b""
    ready = None
    end = t0 + 20
    while time.monotonic() < end:
        r, _, _ = select.select([fd], [], [], 0.01)
        if r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            buf += data
            if ready is None and re.search(rb"shortcuts|\xe2\x9d\xaf|bypass|Try \"", buf):
                ready = time.monotonic() - t0
    # footprint of the tree
    def tree(root):
        out = subprocess.run(["ps", "-axo", "pid=,ppid="], capture_output=True, text=True).stdout.split("\n")
        pp = {}
        for l in out:
            p = l.split()
            if len(p) == 2:
                pp.setdefault(int(p[1]), []).append(int(p[0]))
        res, st = [], [root]
        while st:
            x = st.pop(); res.append(x); st += pp.get(x, [])
        return res
    pids = tree(pid)
    total = 0.0
    for p in pids:
        o = subprocess.run(["footprint", "-p", str(p), "--noCategories"], capture_output=True, text=True).stdout
        m = re.search(r"Footprint:\s+([\d.]+)\s*(KB|MB|GB)", o)
        if m:
            v = float(m.group(1)); total += v / 1024 if m.group(2) == "KB" else v * 1024 if m.group(2) == "GB" else v
    def cpu():
        o = subprocess.run(["ps", "-o", "pid=,time=", "-p", ",".join(map(str, pids))], capture_output=True, text=True).stdout
        s = 0.0
        for l in o.split("\n"):
            m = re.match(r"\s*\d+\s+(?:(\d+):)?(\d+):([\d.]+)", l)
            if m: s += int(m.group(1) or 0) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
        return s
    c0 = cpu(); w0 = time.monotonic()
    time.sleep(30)
    c1 = cpu()
    print(label, "ready_s", ready, "footprint_MB", round(total, 1), "procs", len(pids), "idle_cpu_pct", round((c1 - c0) / (time.monotonic() - w0) * 100, 2), flush=True)
    os.kill(pid, signal.SIGKILL)
    try: os.waitpid(pid, 0)
    except Exception: pass

flags = ["--setting-sources", "project,local", "--strict-mcp-config", "--disable-slash-commands"]
for i in range(3):
    run(flags, f"run{i}")
