# Simulation testing

A test that plays thousands of random "what if" days against the real code, on a fake clock, in seconds. No browser, no server, no extra CI job. It finds order and timing bugs that a journey only hits by luck.

First one: a chat's working state (`tests/sim/working-state.sim.test.ts`).

## What it does

- Builds a small world per run: the real chat store (SQLite), the real turn guard (the watchdog), the real send queue, the real list source, the real status functions and hub store. Only the model run, the server and the page's glue are stand-ins (`tests/sim/working-state-world.ts`).
- fast-check makes a random list of events: send, tool starts and ends, a held child, finish, fail, Stop, runner dies, runner comes back, switch chat, page refresh, time moves forward (50 ms to 1 hour).
- After every event it checks the invariants. On a failure fast-check shrinks the list to the shortest one that still fails.

## Invariants

| Id | Rule |
| --- | --- |
| a | A chat whose store turn has been running 3.5 s is never shown as done (row, Stop, header), unless the runner is reconnecting or offline. With no grace at all: once the page's own list says running, a chat just opened never shows done, whatever the hub or the server list said before. |
| b | A running turn with no sign of life for the bound (10 min + one check) is ended as failed. |
| c | A turn with a running tool or a held child is never cut as silent. |
| d | Once nothing has changed for 8 s and the page refreshed, what is shown equals the store. |
| e | When a turn ends and a message waits, the next one starts. |
| f | A row or open view never goes working, done, working with nothing changing in the store. |
| g | A list read never loses a chat the store has held for a while. |
| i | A chat that ended while the person was in another chat is not shown as working when they open it (the held view is older than a fresh read and the list says it ended). |
| h | A send to a chat this computer holds is never declined as "not held" while the runner restarts. |

## Run it

```
pnpm vitest run tests/sim
```

Default: 2000 runs, fixed seed (so CI is the same every time). Options:

- `SIM_RUNS=5000` more runs.
- `SIM_SEED=7` another seed; `SIM_SEED=random` a new one (a failure prints it).
- `SIM_DEBUG=1` adds page state to a flicker message.

## Replay a failure

A failure prints the shrunk events and a line like:

```
Counterexample: [send(chat 0),advance(660000ms)]
Replay: SIM_SEED=20261220 pnpm vitest run tests/sim
```

Run that line. Same seed, same events, same failure. To debug one trace, copy the events into a test with a `World` and call the same methods in order.

## Add an event

In `working-state.sim.test.ts`, add a line to `commands`: a name and what it does to the world. Add the method on `World` if it is new. Time only moves through `advance`, so the fake clock stays in control.

## Add an invariant

Write a plain `if` in `World.check` (what the page shows) or `World.checkMachine` (what the machine does) that pushes a message to `this.violations`. Keep the rule about the user-visible outcome, not about how the code is built.

Staleness is allowed where the app allows it: the list is cached for 3 s, the open chat is read every 2 s, the server hears of a turn up to 3 s late. Rules that depend on fresh data wait for that (the 3.5 s and 8 s numbers above).

## Prove a new invariant works

Mutation check: put the old bug back in the real code (not in the test), run the simulation, see it fail with a short trace, then restore. Do not merge an invariant you have not seen fail.

## What it does not cover

`World.switchTo` calls `openedTurnStatus` (src/domain/chat-switch-view.ts), the same function `showChatView` in `workspace-home.tsx` calls, so the status of an opened chat cannot drift. The inputs the page gathers (the list, the hub, the held view's age) are rebuilt in `World`. Drawing, layout and real model runs stay with journeys.

## CI

It is a normal `tests/**/*.test.ts` file, so the existing unit-test shards run it. There is no new job.
