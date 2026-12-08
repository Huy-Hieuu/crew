# Crew Console

The Crew Console shows a Crew as a 3D office.
You see the Chief of Staff, every bot, the tasks moving between them, the approvals that wait for you, and the Crews you are paired with.

![The office of a Crew: the Chief of Staff, two Agent Bots, a Workflow Bot, the Crew Gateway and a paired Crew](docs/overview.jpg)

This first version runs on a simulated Crew.
There is no backend yet, so any goal you type plays the same scripted plan.
The simulation sits behind one interface, so the real Crew API can replace it without touching the scene or the panels.

## Run it

You need Node.js 22.12 or newer.

```sh
cd apps/console
npm install
npm run dev
```

Open the address that Vite prints, usually http://localhost:5173.
The Console starts the sample goal on its own.
Use `Pause` and `Replay` in the top bar to watch a moment again.

## What you see

- **Chief of Staff**, in white with a halo, plans the goal and hands out tasks. The plan table next to it shows one chip per task.
- **Agent Bots**, the blue walkers, reason with a model. They look around, type and slump when a run is lost.
- **Workflow Bots**, the yellow machines, run fixed steps on a belt and light one lamp per step.
- **Crew Gateway**, the barrier at the east door, is the only way out to another Crew. It opens only after you approve.
- **Paired Crew**, the second office behind the walkway, does delegated work over A2A and sends a result back.

The ring under each station and the lane to it carry the state.

| Color | State |
| --- | --- |
| Grey | Standing by or queued |
| Blue | Running |
| Orange | Waiting, for you or for a peer |
| Green | Completed |
| Red | Failed, or a lost run |
| Violet | Recovering on a new attempt |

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
| ![Scout selected while it recovers on attempt 2, with its mission, permissions and budget](docs/bot.jpg) | ![The Crew Gateway is closed and the approval card asks to approve or deny](docs/approval.jpg) | ![The gate is open and the paired Crew works on the task](docs/delegation.jpg) |

## How it is built

The stack is Vite, React, TypeScript and three.js through react-three-fiber and drei.

- `src/crew/types.ts` holds the data model of the design: Crew, Bot, Task, Run, Event, Approval and Peer Crew.
- `src/crew/reducer.ts` folds events onto a snapshot. State is always rebuilt from events, and a terminal task state is written once.
- `src/crew/client.ts` is the `CrewClient` interface, the one seam between the Console and a Crew server.
- `src/crew/scenario.ts` and `src/crew/mockClient.ts` are the simulated Crew behind that interface.
- `src/store.ts` holds the Console state and decides where the camera looks.
- `src/scene/` is the 3D office, and `src/hud/` is the panels over it.

### Connect a real Crew

Write an HTTP client that implements `CrewClient`, and create it in `src/store.ts` in place of `createMockCrewClient()`.
Each method names the Crew API call it stands for.
The store also calls `setPaused` and `dispose`, which exist only on the simulation, so drop `Pause` and `Replay` for a live Crew.

### Performance and motion

The scene starts at the full pixel ratio of the screen, up to 2.
If the frame rate stays under about 50 frames per second, it first lowers the pixel ratio step by step and then turns off post-processing.
With `prefers-reduced-motion` set, the camera cuts instead of moving and the scene shows states without animating.
Under 1080 px wide, the panels move into a drawer below the scene.

## Checks

```sh
npm run check
```

This runs the type check, the linter, the unit tests of the event stream and the reducer, and a production build.

## Credits

The idea of showing agents as an office you can look into comes from [Hermes3D](https://github.com/iamlukethedev/Hermes3D) by iamlukethedev, MIT license.
No Hermes3D code is used here.

The flat colored floor, the blocky bots and the dark name plates are inspired by the look of [economy-v1.com](https://economy-v1.com/).
No code and no assets from that site are used here.

The typefaces are Archivo, Archivo Black and Martian Mono, under the SIL Open Font License, installed through Fontsource.
