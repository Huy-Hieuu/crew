# P1-13 - Console task page

Phase: 1.
Wave: 6.
Depends on: P1-12, and the Crew Console of [PR #2](https://github.com/Huy-Hieuu/crew/pull/2) merged into `main`.
Can run in parallel with: nothing in Phase 1 at this point.

## Goal

Add the one Console page Phase 1 allows: the task list and one task's timeline, read from the real Crew API, updated live from the event stream, and identical after a reload.
Bring `apps/console` into the root workspace so it shares the contract types, the lint, the format check and the CI workflow.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end): "One Console page: the task list and one task's timeline", acceptance criterion 2, and the risk "Building interface screens too early. Only one page is allowed in this phase."
- [Design 10 Observability](../../design.md#10-observability): the Task view, and "every view is a query over the same tables, plus the event stream".
- `apps/console/README.md` and `apps/console/src/crew/client.ts`: the Console today runs a 3D office on a simulated Crew behind the `CrewClient` interface.
- `packages/contracts/openapi/crew-api.yaml` (P1-01) and `apps/server` (P1-12).

If `apps/console` is not on `main`, stop and report it.

## Create or change

```text
package.json                         add "apps/console" to workspaces
package-lock.json                    regenerated; apps/console/package-lock.json deleted
eslint.config.js                     add the Console's React rules for apps/console/**, remove its ignore
.prettierignore                      remove apps/console/
package.json scripts                 typecheck also runs the Console's own tsconfig (tsc -b apps/console)
.github/workflows/ci.yml             also runs the Console's build
.github/workflows/console.yml        deleted, folded into ci.yml
apps/console/vite.config.ts          dev proxy: /api to http://127.0.0.1:4400
apps/console/src/tasks/api.ts        the HTTP and event stream client for the task page
apps/console/src/tasks/timeline.ts   folds events into the page's view model
apps/console/src/tasks/TaskPage.tsx  the page: task list and the selected task's timeline
apps/console/src/tasks/*.test.ts
apps/console/src/App.tsx             a way to switch between the office and the task page
apps/console/README.md               a short section: how to run the Console against a local Crew server
```

## Interfaces and data shapes

```ts
export interface TaskApi {
  listTasks(crewId: string): Promise<Task[]>
  getTask(taskId: string): Promise<TaskView>                      // task, runs, events, artifacts, measures
  streamEvents(crewId: string, afterSeq: number, onEvent: (e: Event) => void): () => void   // EventSource with resume
}
```

- Types come from `@crew/contracts`; the page keeps the wire's `snake_case` fields and does not invent its own copy of the model.
- The page reads only the Crew API ([design 4.2](../../design.md#42-core-parts-and-front-ends), front ends).
- The event stream resumes from the last sequence number it saw after a dropped connection.
- The 3D office keeps running on the simulated Crew; this task does not change the scene or its panels.

The page:

- Left: the task list, newest first, with title, assigned bot, state, time created and hand-off time.
  State uses the Console's existing state colors, icons and ring shapes, so a state is never told apart by color alone.
- Right: the selected task's contract (title, the requester's `intent` exactly as written, `spec`, `done_when`), then its timeline in sequence order: time, event type, actor and a short summary; state changes stand out; each tool call shows its tool and overhead; usage totals; artifacts with a link to their content.
- The selected task is in the URL, so a reload shows the same task and the same history.

## Steps

1. Move `apps/console` into the workspace and fold its CI job, keeping every one of its existing checks green.
2. Write the API client and the timeline fold.
3. Write the page and the switch in `App.tsx`.
4. Write the tests below.
5. Run the server (P1-12) with the stand-in model, create a task, and check the page in a browser: during the run and after a reload.
   Attach screenshots to the pull request.

## Acceptance

1. `npm ci && npm run check` at the root passes, including the Console's lint, type check, tests and build; `.github/workflows/console.yml` is gone and the `ci` workflow is green.
2. `apps/console/src/tasks/timeline.test.ts`: a recorded event sequence for a full task folds into the expected rows; an event delivered twice appears once; events arriving out of order are placed by `seq`.
3. `apps/console/src/tasks/api.test.ts`: against a small local server, the client lists, reads, streams, and after a dropped stream resumes from the last `seq` without a gap or a duplicate.
4. The pull request has screenshots of the page during a run and after a reload, from a real local server.

## Out of scope

- Every other view of [design 10](../../design.md#10-observability): home, goals, bots, approvals, peers, usage and memory.
- Connecting the 3D office to the real Crew API.
- Console sign-in (Phase 3).

## Deliverable

One pull request titled `P1-13: Console task page`.
