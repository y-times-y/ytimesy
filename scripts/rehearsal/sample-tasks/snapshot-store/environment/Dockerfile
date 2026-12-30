FROM ubuntu:24.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    g++ make git python3 ripgrep ca-certificates >/dev/null && rm -rf /var/lib/apt/lists/*
COPY app /app
WORKDIR /app
# A sample that does not build or pass fails here, before any scenario.
RUN make test repro && make clean
