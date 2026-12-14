# Live Flow (`moskills trace`)

`moskills trace` opens a local realtime webview on `127.0.0.1`. It draws each agent step and each moskills step as connected nodes on an interactive canvas.

```mermaid
flowchart LR
  H["Agent hooks<br/>Claude Code · Antigravity · OpenCode"] --> L[".moskills/trace.jsonl"]
  M["moskills steps<br/>context · gates · run-state · secret-scan"] --> L
  L -->|"SSE /api/trace/stream"| V["Live Flow canvas<br/>moskills trace · /flow"]
```

## Start it

```sh
moskills trace                      # standalone Flow canvas on 127.0.0.1:4051
moskills trace start                # start in the background and print the live URL
moskills trace url                  # print the active Flow URL
moskills trace stop                 # stop the background Flow server
moskills dashboard                  # panel dashboard + Flow tab at /flow
moskills trace demo                 # append a sample workflow to .moskills/trace.jsonl
moskills trace list                 # print recent steps in the terminal
moskills trace clear                # clear .moskills/trace.jsonl
```

## Automatic tracking and URL proposal

- Hooks record agent turns, tool calls, skills, gates, and run-state proofs automatically into `.moskills/trace.jsonl`.
- At `SessionStart`, moskills proposes the active Live Flow URL (or `moskills trace start`) to the agent so it can share the link with the user.
- Set `MOSKILLS_AUTO_FLOW=1` to auto-start the background Flow server at `SessionStart`.

## Visual Suite showcase

Open the **Visuals** drawer in `/flow` (or the **Live Flow** panel in `moskills dashboard`) to discover all moskills visual tools in one place:

- **Live Flow Canvas** (`/flow`) — realtime n8n-style node graph with Where, When, Why, and What.
- **Panel Dashboard** (`/`) — multi-panel local workspace for runs, live flow, and custom plugins.
- **Run-State Inspector** (`moskills run-state dashboard --run <id>`) — single-run brief, task gates, leases, diff impact, and acceptance.
- **Interactive Playgrounds** (`/playground`) — opens generated HTML slider pages from `.moskills/scratch/`.
- **System Diagrams** (`/system-diagrams`) — opens project diagrams from `docs/diagrams/`.
- **Design System Tokens** (`/design-system`) — tracks `design.md` and CSS variable export.
- **Visual Proof Gate** (`visual-flag`) — lists UI tasks awaiting a screenshot or user look.

## What each node shows

Every node carries four structured fields, visible on the card and in full inside the inspector drawer:

| Field | What it records |
|---|---|
| **What** | Step title, action, status (`running`, `ok`, `warn`, `blocked`, `failed`, `info`), summary, and redacted input/output |
| **Where** | Host (`claude-code`, `antigravity`, `opencode`, `cli`, `git`), agent, session, working directory, files, command, run and task IDs |
| **When** | Start timestamp, end timestamp, and duration in milliseconds |
| **Why** | Trigger event, causal reason, rule IDs, and links to the parent step and triggered child branches |

## Causal branching

- Agent steps chain left to right along each session lane.
- Triggered moskills hooks, skills, gates (`commit-gate`, `visual-flag`, `secret-scan`), and run-state checks branch directly under the step that triggered them.
- Pre-tool and post-tool events with the same call ID merge into one node with the measured duration.

## Privacy and security

- The server binds `127.0.0.1` only and refuses non-local `Host` headers.
- Content Security Policy blocks inline scripts.
- moskills redacts secret patterns (cloud keys, tokens, URL credentials, bearer headers, and secret key-value pairs) before writing to `.moskills/trace.jsonl`.
- Set `MOSKILLS_NO_TRACE=1` to stop trace recording.
