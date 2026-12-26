"""Writes the 10 small edit tasks as local Harbor tasks: python3 make_tasks.py <out dir>.

Each task is start files, a prompt, the reference edit (as replacements) and a hidden check.
Every check also fails when a file the prompt did not name changed.
"""
import hashlib, json, os, sys, textwrap
OUT = sys.argv[1]
D = textwrap.dedent
T = {}
def task(name, prompt, files, solve, check, may):
    T[name] = (D(prompt).strip(), files, solve, D(check), may)
def rep(*pairs):
    def go(files):
        out = dict(files)
        for path, a, b in pairs:
            assert out[path].count(a) == 1, (path, out[path].count(a), a)
            out[path] = out[path].replace(a, b)
        return out
    return go

# 1. Quotes, backslashes and dollars in one regular expression
task("tricky-quotes", r'''
    In /app/lexer.py, change the token pattern so that:
    1. a string token (single- or double-quoted) may contain backslash escapes, including an escaped quote of its own kind;
    2. a variable token may also be written ${name}, besides the existing $name.
    Keep every other token as it is. `tokens(text)` returns (kind, text) pairs with the text exactly as written.''',
    {"lexer.py": r'''import re

PATTERN = re.compile(
    r"""(?P<string>"[^"]*"|'[^']*')|(?P<var>\$[A-Za-z_]\w*)|(?P<num>\d+(?:\.\d+)?)|(?P<word>[A-Za-z_]\w*)|(?P<op>[-+*/=(){}\\])|(?P<space>\s+)"""
)


def tokens(text):
    out, at = [], 0
    while at < len(text):
        match = PATTERN.match(text, at)
        if not match:
            raise ValueError(f"unexpected {text[at]!r} at {at}")
        if match.lastgroup != "space":
            out.append((match.lastgroup, match.group()))
        at = match.end()
    return out
''', "README.md": "Lexer for the template language. `$name` is a variable; \"text\" is a string.\n"},
    rep(("lexer.py", r'''"[^"]*"|'[^']*')|(?P<var>\$[A-Za-z_]\w*)''', r'''"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(?P<var>\$[A-Za-z_]\w*|\$\{[A-Za-z_]\w*\})''')),
    r'''
    from lexer import tokens
    assert tokens(r'"a \" b" x') == [("string", r'"a \" b"'), ("word", "x")]
    assert tokens(r"'it\'s' 'b'") == [("string", r"'it\'s'"), ("string", "'b'")]
    assert tokens('"it\'s" $a ${b_1} {c}') == [("string", '"it\'s"'), ("var", "$a"), ("var", "${b_1}"), ("op", "{"), ("word", "c"), ("op", "}")]
    assert tokens(r'"c:\\" \ 1.5') == [("string", r'"c:\\"'), ("op", "\\"), ("num", "1.5")]
    ''', ["lexer.py"])

# 2. Two of forty near-identical blocks
names = [f"{a}_{b}" for a in ("orders","refunds","users","carts","stock","coupons","reviews","alerts") for b in ("list","get","create","update","delete")]
handlers = "from store import db, Denied\n\n" + "\n".join(f'''
def {n}(request):
    user = request["user"]
    if user["role"] not in ("admin", "staff"):
        raise Denied("{n}")
    limit = int(request.get("limit", 50))
    rows = db.run("{n}", limit=limit)
    return {{"ok": True, "rows": rows}}
''' for n in names)
task("twin-blocks", '''
    In /app/handlers.py:
    1. `refunds_update` must allow only the "admin" role;
    2. `carts_list` must use a default limit of 20 and never more than 100, whatever the request asks for.
    Change nothing else about any handler.''',
    {"handlers.py": handlers, "store.py": 'class Denied(Exception):\n    pass\n\n\nclass Db:\n    def run(self, name, limit):\n        return [name, limit]\n\n\ndb = Db()\n'},
    lambda f: {**f, "handlers.py": f["handlers.py"].replace('def refunds_update(request):\n    user = request["user"]\n    if user["role"] not in ("admin", "staff"):','def refunds_update(request):\n    user = request["user"]\n    if user["role"] not in ("admin",):').replace(f["handlers.py"].split("def carts_list")[1].split("    rows")[0], f["handlers.py"].split("def carts_list")[1].split("    rows")[0].replace('int(request.get("limit", 50))','min(100, int(request.get("limit", 20)))'))},
    f'''
    import handlers
    from store import Denied
    def call(n, role, **kw):
        try: return getattr(handlers, n)({{"user": {{"role": role}}, **kw}})["rows"][1]
        except Denied: return "denied"
    for n in {names!r}:
        c = n == "carts_list"
        assert call(n, "admin") == (20 if c else 50), n
        assert call(n, "staff") == ("denied" if n == "refunds_update" else 20 if c else 50), n
        assert call(n, "guest") == "denied", n
        assert call(n, "admin", limit=500) == (100 if c else 500), n
        assert call(n, "admin", limit="7") == 7, n
    ''', ["handlers.py"])

# 3. A rename with lookalikes
mods = {}
for i in range(12):
    mods[f"app/part{i:02}.py"] = f'''from app.core import fetch, fetch_all, prefetch


def step_{i}(key):
    """Calls fetch for one key (the log line keeps the word "fetch")."""
    first = fetch(key)
    rest = fetch_all([key, "{i}"])
    prefetch(key)
    return {{"fetch": first, "rest": rest, "log": f"fetch {{fetch(key)}}"}}
'''
mods["app/__init__.py"] = ""
mods["app/core.py"] = '''SEEN = []


def fetch(key):
    return f"<{key}>"


def fetch_all(keys):
    return [fetch(key) for key in keys]


def prefetch(key):
    SEEN.append(fetch(key))
'''
import re
def rename(f):
    return {p: re.sub(r"(?<![\w])fetch(?=\()", "fetch_one", s).replace("import fetch,", "import fetch_one,") for p, s in f.items()}
task("rename", '''
    Rename the function `fetch` in /app/app/core.py to `fetch_one`, everywhere it is used under /app/app.
    `fetch_all` and `prefetch` keep their names. The dictionary key "fetch" and the word "fetch" in log text and docstrings must stay as they are. No alias for the old name.''',
    mods, rename, '''
    import importlib, app.core as core
    assert not hasattr(core, "fetch") and core.fetch_one("a") == "<a>"
    for i in range(12):
        m = importlib.import_module(f"app.part{i:02}")
        assert not hasattr(m, "fetch")
        f = getattr(m, f"step_{i}")
        assert f("k") == {"fetch": "<k>", "rest": ["<k>", f"<{i}>"], "log": "fetch <k>"}
        assert f.__doc__ == 'Calls fetch for one key (the log line keeps the word "fetch").'
    ''', list(mods))

# 4. Shell and make: dollars, tabs, heredocs
task("shell-and-make", '''
    In /app:
    1. /app/report.sh must take the output file from the environment variable OUT, defaulting to "report.txt" as now, and must skip lines whose second column is 0.
    2. The Makefile's `count` target must print the number of .txt files, each time it runs, as "count: N" (it now prints the shell's process id).
    Nothing else changes.''',
    {"report.sh": '''#!/bin/bash
set -euo pipefail
out="report.txt"
cat > "$out" <<EOF
Report for ${NAME:-nobody} (\\$5 a line)
EOF
awk -F'\\t' '{ printf "%s: %s'"'"'s\\n", $1, $2 }' data.tsv >> "$out"
''', "Makefile": "FILES := $(wildcard *.tsv)\n\n.PHONY: all count\nall:\n\t@echo \"files: $(FILES)\"\n\ncount:\n\t@n=$$$$; echo \"count: $$n\"\n", "data.tsv": "a\t3\nb\t0\nc\t10\n", "one.txt": "1\n", "two.txt": "2\n"},
    rep(("report.sh", 'out="report.txt"', 'out="${OUT:-report.txt}"'), ("report.sh", "'{ printf", "'$2 != 0 { printf"), ("Makefile", "n=$$$$;", "n=$$(ls *.txt 2>/dev/null | wc -l | tr -d ' ');")),
    r'''
    import subprocess, os
    def sh(c, **e): return subprocess.run(c, shell=True, capture_output=True, text=True, check=True, env={**os.environ, **e}).stdout
    assert sh("make -s count") == "count: 2\n", sh("make -s count")
    assert sh("make -s all") == "files: data.tsv\n"
    sh("bash report.sh", OUT="x.out", NAME="Al")
    assert open("x.out").read() == "Report for Al ($5 a line)\na: 3's\nc: 10's\n", open("x.out").read()
    assert not os.path.exists("report.txt")
    sh("bash report.sh"); assert open("report.txt").read().startswith("Report for nobody ($5 a line)\na: 3's\n")
    for f in ("x.out", "report.txt"): os.remove(f)
    ''', ["report.sh", "Makefile"])

# 5. Windows line endings and trailing spaces
ini = "; service settings  \r\n[web]\r\nport = 8080\r\ntimeout = 30  \r\nhost = 0.0.0.0\r\n\r\n[worker]\r\nport = 8080\r\ntimeout = 30  \r\n; keep: \\\\share\\jobs\\new\r\npath = \\\\share\\jobs\\new\r\n\r\n[cache]\r\nport = 6379\r\ntimeout = 30  \r\n"
task("windows-lines", '''
    In /app/service.ini, for the [worker] section only: set port to 9090 and timeout to 120, and add a line `retries = 5` right after timeout.
    The file is read by an old Windows program: every byte that is not part of these changes must stay as it is, and new lines must end like the others.''',
    {"service.ini": ini}, rep(("service.ini", "[worker]\r\nport = 8080\r\ntimeout = 30  \r\n", "[worker]\r\nport = 9090\r\ntimeout = 120  \r\nretries = 5\r\n")),
    f'''
    got = open("service.ini", "rb").read()
    a = {ini!r}.encode()
    ok = [a.replace(b"[worker]\\r\\nport = 8080\\r\\ntimeout = 30  \\r\\n", b"[worker]\\r\\nport = 9090\\r\\ntimeout = 120" + t + b"\\r\\nretries = 5" + u + b"\\r\\n") for t in (b"", b"  ") for u in (b"", b"  ")]
    assert got in ok, got
    ''', ["service.ini"])

# 6. A large file, one parameter threaded through
big = "RATES = {'eu': 0.2, 'us': 0.07, 'uk': 0.19}\n\n\ndef tax(amount, region):\n    return round(amount * RATES[region], 2)\n\n"
calls = {37: "eu", 211: "us", 298: "uk", 402: "eu", 455: "us"}
for i in range(480):
    body = f"    total = amount * {i % 7 + 1}\n" + (f"    return total + tax(total, '{calls[i]}')\n" if i in calls else f"    return total + {i}\n")
    big += f"\ndef price_{i:03}(amount):\n    # rule {i}: see the price book, page {i // 9}\n{body}\n"
def thread(f):
    s = f["prices.py"].replace("def tax(amount, region):\n    return round(amount * RATES[region], 2)", "def tax(amount, region, exempt=False):\n    if exempt:\n        return 0\n    return round(amount * RATES[region], 2)")
    for i, r in calls.items():
        s = s.replace(f"def price_{i:03}(amount):", f"def price_{i:03}(amount, exempt=False):")
    return {"prices.py": re.sub(r"tax\(total, ('\w+')\)", r"tax(total, \1, exempt)", s)}
task("large-file", '''
    /app/prices.py is long. Give `tax` an optional third parameter `exempt` (default False) that makes it return 0, and give every price function that calls `tax` an optional `exempt` parameter (default False) that it passes on.
    Price functions that do not call `tax` keep taking only `amount`.''',
    {"prices.py": big}, thread, f'''
    import inspect, prices as p
    calls = {calls!r}
    assert p.tax(100, "eu") == 20 and p.tax(100, "eu", True) == 0 and p.tax(100, "eu", exempt=True) == 0
    for i in range(480):
        f = getattr(p, f"price_{{i:03}}"); t = 10 * (i % 7 + 1)
        if i in calls:
            assert f(10) == t + round(t * p.RATES[calls[i]], 2) and f(10, exempt=True) == t and f(10, True) == t, i
        else:
            assert f(10) == t + i and list(inspect.signature(f).parameters) == ["amount"], i
    s = open("prices.py").read(); assert s.count("# rule ") == 480 and s.count("\\ndef ") == 481
    ''', ["prices.py"])

# 7. A document full of backticks
doc = "# Client guide\n\n" + "\n".join(f"## {n}\n\nUse `client.{o}({a})` like this:\n\n```js\nconst res = await client.{o}({a});\nconsole.log(`${{res.status}}: \"{n}\"`);\n```\n" for n, o, a in [("Read", "get", "'/users'"), ("Search", "get", "`/users?q=${q}`"), ("Add", "post", "'/users', { name: \"O'Neil\" }"), ("Remove", "delete", "`/users/${id}`")]) + "\n## Changes\n\n- 1.0: `client.get` and `client.delete` were added.\n"
def newdoc(f):
    s, tail = f["guide.md"].split("\n## Changes")
    s = s.replace("client.get(", "client.read(").replace("client.delete(", "client.remove(")
    return {**f, "guide.md": s + "\n## Changes" + tail.replace("- 1.0", "- 2.0: `client.get` is now `client.read`; `client.delete` is now `client.remove`.\n- 1.0")}
task("backtick-doc", '''
    In /app/guide.md, `client.get(...)` is now `client.read(...)` and `client.delete(...)` is now `client.remove(...)`. Update the prose and the code samples.
    In the Changes section keep the 1.0 line as it is, and add this line above it, exactly:

    - 2.0: `client.get` is now `client.read`; `client.delete` is now `client.remove`.''',
    {"guide.md": doc}, newdoc, "\n    got = open('guide.md').read().rstrip()\n    assert got == " + repr(newdoc({"guide.md": doc})["guide.md"].rstrip()) + ", got\n", ["guide.md"])

# 8. New files from a description
task("new-files", r"""
    Create a small package in /app/slug:
    - /app/slug/__init__.py exports `slugify` and `BANNER`.
    - /app/slug/core.py: `slugify(text, sep="-")` lowercases, drops apostrophes (' and the curly one), turns every other run of characters that are not a-z or 0-9 into one `sep`, and has no `sep` at either end.
    - /app/slug/banner.txt holds exactly these three lines, ending with a newline, and `BANNER` is its content read at import:
    \$HOME isn't "expanded" here
    back\slash `tick` $(date) %s {name}
    	tabbed '''end'''
    - /app/slug/__main__.py: `python -m slug "Some Text"` prints the slug of its arguments joined by spaces; with no arguments it prints the banner unchanged and exits with status 2.""",
    {"README.md": "Tools.\n"},
    lambda f: {**f, "slug/__init__.py": "from pathlib import Path\n\nfrom .core import slugify\n\nBANNER = (Path(__file__).parent / 'banner.txt').read_text()\n__all__ = ['slugify', 'BANNER']\n",
     "slug/core.py": "import re\n\n\ndef slugify(text, sep='-'):\n    text = re.sub(\"['\\u2019]\", '', text.lower())\n    return sep.join(re.findall('[a-z0-9]+', text))\n",
     "slug/banner.txt": "\\$HOME isn't \"expanded\" here\nback\\slash `tick` $(date) %s {name}\n\ttabbed '''end'''\n",
     "slug/__main__.py": "import sys\n\nfrom . import BANNER, slugify\n\nif len(sys.argv) > 1:\n    print(slugify(' '.join(sys.argv[1:])))\nelse:\n    sys.stdout.write(BANNER)\n    sys.exit(2)\n"},
    r"""
    import subprocess, sys, slug
    from slug.core import slugify
    want = "\\$HOME isn't \"expanded\" here\nback\\slash `tick` $(date) %s {name}\n\ttabbed '''end'''\n"
    assert open("slug/banner.txt").read() == want == slug.BANNER, open("slug/banner.txt").read()
    assert slugify("  It's  O\u2019Neil & Co. -- 2x ") == "its-oneil-co-2x" and slugify("a b", sep="_") == "a_b" and slugify("!!") == ""
    r = subprocess.run([sys.executable, "-m", "slug", "Some", "Text!"], capture_output=True, text=True); assert (r.stdout, r.returncode) == ("some-text\n", 0)
    r = subprocess.run([sys.executable, "-m", "slug"], capture_output=True, text=True); assert (r.stdout, r.returncode) == (want, 2)
    """, ["slug/__init__.py", "slug/core.py", "slug/banner.txt", "slug/__main__.py"])

# 9. Settings with comments and repeated keys
compose = "# production\nservices:\n" + "\n".join(f"  {s}:\n    image: shop/{s}:1.4   # pinned\n    environment:\n      LOG: info\n      URL: \"http://{s}:80\"\n    deploy:\n      replicas: 2\n" for s in ("web", "api", "jobs", "mail"))
settings = '{\n  // editor\n  "tabs": 2, // spaces\n  "lint": {\n    "rules": { "no-var": "warn", "eqeqeq": "warn" }, // team choice\n    "ignore": ["dist/**", "*.min.js"]\n  },\n  "test": { "rules": { "no-var": "warn" } }\n}\n'
task("settings", '''
    1. In /app/compose.yaml, for the `api` service only: 5 replicas and LOG set to debug.
    2. In /app/settings.jsonc: under "lint", set the "no-var" rule to "error" and add "coverage/**" to the end of "ignore".
    Keep every comment and all other text as it is.''',
    {"compose.yaml": compose, "settings.jsonc": settings},
    lambda f: {"compose.yaml": f["compose.yaml"].replace(f["compose.yaml"].split("  api:\n")[1].split("  jobs:\n")[0], f["compose.yaml"].split("  api:\n")[1].split("  jobs:\n")[0].replace("LOG: info", "LOG: debug").replace("replicas: 2", "replicas: 5")),
               "settings.jsonc": f["settings.jsonc"].replace('"no-var": "warn", "eqeqeq"', '"no-var": "error", "eqeqeq"').replace('"*.min.js"]', '"*.min.js", "coverage/**"]')},
    "", ["compose.yaml", "settings.jsonc"])
p, f, s, c, m = T["settings"]
T["settings"] = (p, f, s, "\n".join(f"assert open({k!r}).read() == {v!r}, open({k!r}).read()" for k, v in s(f).items()) + "\n", m)

# 10. A bug across nested code and three files
task("three-bugs", '''
    `python -m pytest -q /app/test_cart.py` fails. Fix the code in /app/cart (not the tests) so that it passes, with the smallest sensible change. The documented rules in /app/cart/README.md hold for cases the tests do not cover.''',
    {"cart/__init__.py": "from .cart import Cart\n", "cart/README.md": "# Rules\n\n- A line's quantity is at least 1; adding the same item again adds to its quantity.\n- The best single discount applies, never two together. A discount never makes a line negative.\n- Shipping is free from 50.00 after discounts, else 4.99. An empty cart ships for 0.\n",
     "cart/cart.py": '''from .discounts import best
from .shipping import shipping


class Cart:
    def __init__(self):
        self.lines = {}

    def add(self, item, price, qty=1):
        if qty < 0:
            raise ValueError("quantity")
        self.lines[item] = (price, qty)

    def total(self, discounts=()):
        total = 0
        for item, (price, qty) in self.lines.items():
            for _ in range(1):
                if discounts:
                    total += best(item, price * qty, discounts)
                else:
                    total += price * qty
        return round(total + shipping(total), 2)
''', "cart/discounts.py": '''def best(item, amount, discounts):
    for discount in discounts:
        if discount["item"] in (item, "*"):
            if discount["kind"] == "percent":
                amount = amount * (100 - discount["value"]) / 100
            else:
                amount = amount - discount["value"]
    return amount
''', "cart/shipping.py": "def shipping(total):\n    return 0 if total > 50 else 4.99\n",
     "test_cart.py": '''from cart import Cart


def test_same_item_adds_up():
    cart = Cart()
    cart.add("tea", 10)
    cart.add("tea", 10, 2)
    assert cart.total() == 34.99


def test_one_discount():
    cart = Cart()
    cart.add("mug", 100)
    assert cart.total([{"item": "mug", "kind": "percent", "value": 10}, {"item": "*", "kind": "fixed", "value": 20}]) == 80


def test_free_from_fifty():
    cart = Cart()
    cart.add("pot", 50)
    assert cart.total() == 50
'''},
    lambda f: {**f, "cart/cart.py": f["cart/cart.py"].replace("if qty < 0", "if qty < 1").replace("        self.lines[item] = (price, qty)", "        held = self.lines.get(item, (price, 0))[1]\n        self.lines[item] = (price, held + qty)").replace("shipping(total), 2", "(shipping(total) if self.lines else 0), 2"),
     "cart/discounts.py": 'def best(item, amount, discounts):\n    options = [amount]\n    for discount in discounts:\n        if discount["item"] in (item, "*"):\n            if discount["kind"] == "percent":\n                options.append(amount * (100 - discount["value"]) / 100)\n            else:\n                options.append(amount - discount["value"])\n    return max(0, min(options))\n',
     "cart/shipping.py": f["cart/shipping.py"].replace("> 50", ">= 50")},
    '''
    import subprocess, sys
    assert subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "test_cart.py"]).returncode == 0
    from cart import Cart
    assert Cart().total() == 0
    c = Cart(); c.add("a", 5, 2)
    assert c.total([{"item": "a", "kind": "fixed", "value": 30}]) == 4.99
    assert c.total([{"item": "b", "kind": "fixed", "value": 3}]) == 14.99
    try: c.add("z", 1, 0); raise SystemExit("quantity 0 accepted")
    except ValueError: pass
    ''', ["cart/cart.py", "cart/discounts.py", "cart/shipping.py", "cart/__init__.py"])

def put(root, files):
    for path, text in files.items():
        full = os.path.join(root, path); os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", newline="") as out: out.write(text)
for name, (prompt, files, solve, check, may) in T.items():
    root = os.path.join(OUT, name); final = solve(files)
    assert final != files, name
    keep = {p: hashlib.sha256(s.encode()).hexdigest() for p, s in files.items() if p not in may}
    put(root, {
        "instruction.md": prompt + "\n",
        "task.toml": f'schema_version = "1.0"\n\n[task]\nname = "bash-only/{name}"\ndescription = ""\n\n[metadata]\n\n[verifier]\ntimeout_sec = 60.0\n\n[agent]\ntimeout_sec = 900.0\n\n[environment]\nbuild_timeout_sec = 300.0\ncpus = 1\nmemory_mb = 1024\nstorage_mb = 4096\n',
        "environment/Dockerfile": "FROM bash-only-base:1\nCOPY files/ /app/\nWORKDIR /app\nRUN git init -q . && git add -A && git -c user.name=t -c user.email=t@t commit -qm start\n",
        "solution/solve.sh": "#!/bin/bash\ncp -R /solution/files/. /app/\n",
        "tests/test.sh": "#!/bin/bash\nmkdir -p /logs/verifier\ncd /app && export PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/app && python3 /tests/check.py && echo 1 > /logs/verifier/reward.txt || echo 0 > /logs/verifier/reward.txt\n",
        "tests/check.py": f"import hashlib\nfor p, h in {keep!r}.items():\n    assert hashlib.sha256(open(p, 'rb').read()).hexdigest() == h, 'changed: ' + p\n" + check,
    })
    put(os.path.join(root, "environment/files"), files); put(os.path.join(root, "solution/files"), final)
print(len(T), "tasks:", " ".join(T))
