# Contributing to Crew

Crew is at the design stage.
Right now the most useful contributions are reviews of the [design](docs/design.md), the [plan](docs/plan.md) and the [decision records](docs/decisions/README.md).

## Development setup

Install Node.js 26 (at least 26.13.0), then run `npm ci` from the repository root.
Run `npm run check` to check formatting, lint, types and tests.

## How the plan works

- The plan is a list of phases ordered by dependency.
  It has no dates, durations or effort estimates, and none should be added.
- Work belongs to exactly one phase.
  A change that does not serve the current phase waits for its phase.
- Every acceptance criterion in the plan is an automated test.
- A fault case added in one phase stays in the test suite for all later phases.

## The phase exit-gate rule

A phase is finished only when its exit gate is met.
Scope that does not fit moves to a later phase.
The gate does not move.
No phase starts before the exit gate of every phase it depends on is met.

## How decision records work

- Each major choice has one record in `docs/decisions/`, named `NNNN-short-title.md`.
- A record has five parts: context, options, decision, consequences, and "revisit when".
- A record has one of three statuses:
  - `Proposed - default, awaiting owner confirmation`: the working default, which the design and the plan are written against.
  - `Accepted`: the decision stands.
  - `Superseded by NNNN`: a later record replaced it.
- The project owner (Huy-Hieuu) confirms proposed records.
- An accepted record is not rewritten.
  To change a decision, add a new record that supersedes the old one, and update the design and the plan in the same pull request.
- Add a record when a change picks one option over real alternatives and would be costly to reverse.
  Update the index in `docs/decisions/README.md` in the same pull request.

## Writing style

- Put each full sentence on its own line in Markdown.
- Use the plain dash, not the em dash.
- Use the full component names from the design, such as Task Service and Tool Gateway.
- Do not commit secrets or private details of any person or organization.

## Pull requests

- Never push to `main`.
  Open a pull request from a branch.
- Keep one topic per pull request.
- Diagrams are written in Mermaid and must render on GitHub.

## License

By contributing, you agree that your contributions are licensed under [Apache-2.0](LICENSE).
