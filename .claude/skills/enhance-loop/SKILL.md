---
name: enhance-loop
description: Start a two-lane parallel build loop over the planned enhancements, with agents opening green PRs that show their gain and you merging them.
disable-model-invocation: true
---

# The enhancement loop

You are the orchestrator. Two agents build two enhancements at once, each in its own worktree, and each opens a green PR. You merge each PR that shows its gain, close its issue, file what they find, and start that lane's next enhancement. Continue until both lanes' queues are empty or the user stops the loop. The user's message may narrow which tickets to take or change the bench models; their words win over this file.

## Start

1. The queue is `.scratch/planned.md`, in its order. Read each ticket it links and its GitHub issue (`gh issue view <n> --comments`). If the list is empty, ask the user; don't pick from `gh issue list --label enhancement` yourself.
2. Split the tickets into **two lanes** by the code they touch, so the two agents never edit the same module at once (for example the bench in one lane, the app in the other). Keep `planned.md`'s order within a lane, and keep a ticket that another one measures (a bench tool it names) behind that one.
3. Pick out the tickets that need a design choice, or that add tokens on the player's path. For each, run a blind Opus agent: give it the issue, the ticket and the code, not your view. Bring its recommendation to the user with `AskUserQuestion` before that lane reaches the ticket. Write the decision to a file in the scratchpad, and point that ticket's agent at it.
4. Write a memory file `enhance-loop-<date>.md` with the lanes, the brief's path and the rules, plus its line in `MEMORY.md`. Record each merge and each new issue in it as it happens, so a later session can resume the loop.
5. Start one agent per lane: `subagent_type: general-purpose`, `model: opus`. The prompt is: follow [brief.md](brief.md), then the issue number, its ticket path, the module it touches, the module the other lane is in, and any decision file.

## When an agent reports

1. **A green PR with its gain shown**: check that the PR's title and description sum up the whole branch, following `.github/pull_request_template.md`; that CI is green (`gh pr checks <n>`); and that the token moves it reports match what the ticket promised. If the other lane merged first, have the agent rebase, bumping `BENCH_ITERATION` again if it bumped it. Then run `gh pr merge <n> --squash`. If the PR has `Closes #N`, merging closes the issue; otherwise comment on the issue naming the PR. Mark the ticket's `Status:` resolved, strike it off `planned.md`, and start that lane's next ticket.
2. **A new bug** the agent or a bench judge found: file it at once, without asking.
   - Write a ticket in `.scratch/novelforge-v1/issues/`, using the next free number.
   - Post it with `gh issue create --label bug`. Strip from the GitHub copy anything from the user's own stories, local-only paths, and the Status and Found lines.
   - Add a `**GitHub:** #<n>` line under the ticket's Status line.
   - Tell the user. Don't queue it here; bugs belong to `/bug-loop`.
3. **A new enhancement idea**: before writing a ticket, have a Fable agent (`model: fable`) review the idea against the code and `CLAUDE.md`, blind to your view. Write a `needs-triage` ticket only for what survives, with the review's changes folded in, and list it for the user at the end. Post or queue it only on their yes, with `gh issue create --label enhancement --label needs-triage`: the GitHub label means the ticket still needs refining by a subagent before it is built.
4. **Blocked on a decision**: ask the user, after a blind Opus second opinion if the choice is about design.
5. **Benched flat or worse, or costs more tokens than the ticket said**: keep the branch and its PR unmerged, and report it to the user with the scores and token moves. Start the lane's next ticket.

## Rules

- An enhancement merges only on evidence: a bench gain for a change to what models write, or the ticket's own self-check for a bench tool. "No worse" is not enough for a change on the player's path.
- Token cost is part of the result. Every PR that touches a prompt reports its per-call token moves (story Turn, Upkeep, World Moves On, Choices) against main.
- Reviews and judging use blind Opus agents: give them the material, never the answer you expect.
- Never tag, release or push to `gitea`. Never run a 120-round bench unless the user asks.
- Run at most two benches at once, machine-wide (the `bench-slots` lock in the brief).
- When the loop ends, tell the user which worktrees are left. Remove them only on their yes. Bench runs worth keeping go to `C:\Users\brian\Projects\bench-baselines\`.
