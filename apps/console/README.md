# Crew Console

The Crew Console shows a Crew as a 3D office.
You see the Chief of Staff, every bot, the tasks moving between them, the approvals that wait for you, and the Crews you are paired with.

![One open office of a Crew: the Chief of Staff, four Agent Bots, a Workflow Bot, the Crew Gateway and a paired Crew](docs/overview.jpg)

This first version runs on a simulated Crew.
The office has no backend yet, so any goal you type plays the same scripted plan.
The [task page](#the-task-page) reads a real Crew server.
The simulation sits behind one interface, so the real Crew API can replace it without touching the scene or the panels.

## Run it

You need Node.js 22.12 or newer.

The Console is part of the repository's workspace, so `npm install` at the root installs it.

```sh
npm install
npm run dev -w apps/console
```

Open the address that Vite prints, usually http://localhost:5173.
The Console starts the sample goal on its own.
Use `Pause` and `Replay` in the top bar to watch a moment again.

## The task page

The task page shows the tasks of a real Crew, read from the Crew API, next to the simulated office.
Switch between them with `Office` and `Tasks` in the top bar, or open `?view=tasks`.

On the left is every task, newest first, with its title, its bot, its state, when it was created and its hand-off time.
On the right is the selected task: its contract, with the intent exactly as written, the spec and the checks that say when it is done, then its usage, its artifacts and its timeline.
The timeline lists every event of the task in sequence order, marks each state change, and shows the tool and the Tool Gateway overhead of each tool call.
The page follows the event stream, so it fills in while the task runs, and after a dropped connection it resumes from the last event it saw.
The selected task is in the address, for example `?view=tasks&task=task_01`, so a reload shows the same task and the same history.

### Run it against a local Crew server

1. Start the Crew server with `npm start` at the root of the repository. Its API listens on http://127.0.0.1:4400.
2. Start the Console with `npm run dev -w apps/console`.
3. Open http://localhost:5173/?view=tasks.

The Console's dev server forwards `/api` to the Crew API, and so does `npm run preview -w apps/console`.
Set `CREW_API_URL` to forward it to another address, for example `CREW_API_URL=http://127.0.0.1:4410 npm run dev -w apps/console`.
The page reads the Crew `crew_local` unless the address names another one with `crew=<id>`.
If the server does not answer, the page says so and keeps trying.

The end-to-end test reads these attributes, so keep them when you change the page:

- Each task in the list has `data-task-id` and `data-state`.
- Each timeline row has `data-seq` and `data-type`, the event type.
- The selected task's state has `data-testid="task-state"` and `data-state`.

## What you see

The whole Crew works in one large open office.
Soft floor areas mark where the Agent Bots sit, where the Workflow Bots run, where the Chief plans, the lounge and the Crew Gateway.

- **Chief of Staff**, with the white head and the halo, plans the goal and hands out tasks. The plan table next to it shows one chip per task.
- **Agent Bots**, the blue walkers, reason with a model. They type at their desks and slump when a run is lost. Atlas and Mira are already part of the Crew when the goal starts, and the Chief creates the others.
- **Workflow Bots**, the ochre machines, run fixed steps on a belt and light one lamp per step. They stay where they are.
- **Crew Gateway**, the barrier at the east door, is the only way out to another Crew. It opens only after you approve.
- **Paired Crew**, the second office behind the walkway, does delegated work over A2A and sends a result back.

### Bots walk

Nobody is fixed to a desk.

- A bot with nothing to do strolls from one area of the office to another.
- The Chief walks to a bot to hand over each task that starts.
- A bot that finished walks to the plan table with its result.
- The Chief waits next to the Crew Gateway from the moment a delegation needs your approval until its result is back.
- A bot you pick comes back to its desk, so you can look at it.

A walker plans its way around the furniture and around whoever stands still.
If its way would cross another walker, it waits until that one has passed.
Nobody walks between the Crew Gateway and the viewer, and while a delegation is at the door the others keep to the rest of the office, so the gate is never hidden when it asks you something.

### Name plates and panels

- Two name plates never overlap. A plate eases out of the way when another one comes close, and hops to the other side when their bots pass each other.
- Next to a panel a plate slides inwards, so it stays whole.
- The scene fades into the backdrop under the panels, so no bot is cut off by a panel or by the edge of the window.
- A close-up keeps what it shows clear of the panels and of the goal bar.

### States

The ring under each station, the lane to it and the tag in the panels carry the state.
Every state has its own color, its own icon and its own ring shape, so you never have to tell states apart by color alone.

| State | Color | Icon | Ring on the floor |
| --- | --- | --- | --- |
| Standing by | Grey | Circle | Whole and thin |
| Queued | Light grey | Circle with a dot | Whole |
| Running | Blue | Play | One open arc that turns |
| Waiting, for you or for a peer | Orange | Pause | Four dashes that pulse |
| Completed | Green | Check | Whole and wide |
| Failed, or a lost run | Red | Cross | Three dashes |
| Recovering on a new attempt | Violet | Turn arrow | Two arcs that turn |

Click a bot or its name plate to inspect it.
Click the floor to go back to the whole office.
Drag to orbit and scroll to zoom.

## The scenario

The sample goal plays the MVP scenario from the Crew design.

1. You state a goal, and the Chief creates three bots and four tasks.
2. Scout and Ledger work in parallel.
3. Scout loses its run, and a second attempt recovers on the same volume.
4. The Chief wants to send a contract review to the paired Crew, and the Crew Gateway asks you first.
5. After you approve, the task crosses the walkway to the paired Crew, and the result comes back the same way.
6. Quill writes the recommendation and the Chief reports the outcome.

If you deny the approval, nothing is sent and the goal finishes with an open item.

| A bot you picked, recovering after a lost run | The approval that waits for you | The task delegated to the paired Crew |
| --- | --- | --- |
| ![Scout selected while it recovers on attempt 2, with its mission, permissions and budget](docs/bot.jpg) | ![The Crew Gateway is closed, the Chief waits next to it, and the approval card asks to approve or deny](docs/approval.jpg) | ![The gate is open and the guest bot of the paired Crew works on the task](docs/delegation.jpg) |

## How it is built

The stack is Vite, React, TypeScript and three.js through react-three-fiber and drei.

- `src/crew/types.ts` holds the data model of the design: Crew, Bot, Task, Run, Event, Approval and Peer Crew.
- `src/crew/reducer.ts` folds events onto a snapshot. State is always rebuilt from events, and a terminal task state is written once.
- `src/crew/client.ts` is the `CrewClient` interface, the one seam between the Console and a Crew server.
- `src/crew/scenario.ts` and `src/crew/mockClient.ts` are the simulated Crew behind that interface.
- `src/store.ts` holds the Console state and decides where the camera looks.
- `src/scene/` is the 3D office, and `src/hud/` is the panels over it.
- `src/scene/layout.ts` is the floor plan: desks, furniture, the places bots walk to and the camera shots.
- `src/scene/walk.ts` finds a way around the furniture, and `src/scene/crowd.ts` decides who walks where.
- `src/scene/plates.ts` keeps the name plates apart, and `src/hud/metrics.ts` says how much of the window the panels cover.
- `src/tasks/` is the task page: `api.ts` is its client of the Crew API, `timeline.ts` folds events into what the page shows, and `TaskPage.tsx` is the page.
- `src/route.ts` keeps the page and the selected task in the address.
- `src/theme.ts` holds the palette. The CSS custom properties in `src/styles.css` mirror it.

### Connect a real Crew

Write an HTTP client that implements `CrewClient`, and create it in `src/store.ts` in place of `createMockCrewClient()`.
Each method names the Crew API call it stands for.
The store also calls `setPaused` and `dispose`, which exist only on the simulation, so drop `Pause` and `Replay` for a live Crew.

### Performance and motion

The scene aims for 60 frames per second and starts at the full pixel ratio of the screen, up to 2.
It times the display first.
If the frame rate then stays well under what the display can show, capped at 60, it first lowers the pixel ratio step by step and then turns off post-processing.
A 30, 48 or 50 Hz display that runs at full speed keeps full quality.
With `prefers-reduced-motion` set, the camera cuts instead of moving, nobody walks, each bot simply stands where its task puts it, and the name plates and the fade under the panels change without animation.
Under 1080 px wide, the panels move into a drawer below the scene.

### Colors

The palette is a graphite backdrop, a warm stone office and brass as the one accent.
Nothing is fully saturated.
The state colors are light enough to read on the dark panels and differ in lightness as well as hue.

## Checks

```sh
npm run check
```

This runs the type check, the linter, the unit tests and a production build.
The tests cover the event stream and the reducer, the walking (ways around furniture, nobody walking into anybody, the whole scenario with several random seeds), the name plates and the quality bound.
For the task page they cover the timeline fold and the Crew API client against a small local server, including a dropped event stream.

## Credits

The idea of showing agents as an office you can look into comes from [Hermes3D](https://github.com/iamlukethedev/Hermes3D) by iamlukethedev, MIT license.
No Hermes3D code is used here.

The flat colored floor, the blocky bots and the dark name plates are inspired by the look of [economy-v1.com](https://economy-v1.com/).
No code and no assets from that site are used here.

The typefaces are Archivo, Archivo Black and Martian Mono, under the SIL Open Font License, installed through Fontsource.
