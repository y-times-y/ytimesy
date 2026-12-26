# Bash only

The test behind [Bash is the only tool a coding agent needs](https://ytimesy.com/blog/bash-only).

- `make_tasks.py` writes the ten editing tasks. Each has its start files, the prompt, a reference solution and a hidden check. The check also fails a run that changed any other file.
- `count_history.py` counts how each model changed files in your own Claude Code history. It reads files on your computer, sends nothing and prints only totals.

## Results

Four models did every task three times with read, write, edit and bash, and three times with only bash: 240 runs. Every run passed.

| Model | Input tokens per run, all four → bash only | Change |
|---|---|---|
| GPT-6 Astra | 24,091 → 14,899 | −38% |
| GPT-6.3 Astra | 18,360 → 12,368 | −33% |
| Opus 5.5 | 25,674 → 20,398 | −21% |
| Opus 5.6 | 21,064 → 16,945 | −20% |

## Run it

Create the tasks as [Harbor](https://github.com/harbor-framework/harbor) tasks:

```bash
python3 evals/bash-only/make_tasks.py ./bash-only-tasks
```

They start from one image, which you build once:

```bash
docker build -t bash-only-base:1 - <<'EOF'
FROM python:3.12
RUN apt-get update && apt-get install -y git tmux ripgrep make curl procps && pip install --no-cache-dir pytest
EOF
```

Then run your agent on that folder twice: once with all its tools, and once with only bash.

To count your own history:

```bash
python3 evals/bash-only/count_history.py
```
