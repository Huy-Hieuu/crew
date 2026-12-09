# 0011 - Model payment: the owner's subscriptions, through the vendors' own CLIs

Status: Superseded by [0016](0016-model-gateway.md)

## Context

Every Chief turn and every Agent Bot run calls a model, and model use is the main cost of a Crew.
Claude Code and the Codex CLI can be used with pay-per-use API keys or with a subscription login.
The project owner already pays for subscriptions and wants Crew to run on them, with API keys kept for small decision models only.
The design promises hard caps on usage and that no secret is ever within reach of a bot.

What the vendors say today, to be checked again before each phase that depends on it:

- Signed in with a Claude plan, headless Claude Code (`claude -p`) and the Agent SDK draw from the plan's usage limits ([Claude help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)).
  `claude setup-token` creates a long-lived login token for scripts ([authentication](https://code.claude.com/docs/en/authentication)).
- Anthropic's terms say a plan login is for the plan's purchaser and for ordinary use of Claude Code.
  A product may not offer Claude sign-in, route requests through plan logins on behalf of its users, or collect, store or relay those logins.
  The same page says nothing prevents a person from signing in to the unmodified Claude Code with their own plan, and that the advertised plan limits assume ordinary, individual use ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- `codex exec` reuses the saved ChatGPT sign-in.
  OpenAI recommends API keys for automation and describes the ChatGPT sign-in as a path for trusted, private automation ([authentication](https://learn.chatgpt.com/docs/auth), [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)).

## Options

| Option | For | Against |
| --- | --- | --- |
| The owner's subscription logins, used by the vendors' own CLIs | Uses plans the owner already pays for. No price per call. The owner signs in the way the vendor intends. | Caps count tokens, not money. The plan's limits are shared by the whole Crew and by the owner's own use. The login must sit where the CLI runs. A hosted service cannot use its users' plan logins under today's terms. |
| API keys held by the LLM Gateway | Cost is real, measured and capped in money. The key never leaves the gateway. It works for a hosted service. | The owner pays per token on top of the plans they already have. |
| A subscription login held by the LLM Gateway, which adds it to each call | The login never enters a sandbox. | The gateway would store and relay a plan login, which Anthropic's terms do not allow a product to do. The Codex login is renewed by the CLI itself, which a gateway would have to imitate. |

## Decision

1. The Chief and every Agent Bot run on Claude Code or the Codex CLI in headless mode, signed in with the owner's own subscription.
2. The owner signs in through the vendor's own sign-in flow.
   Crew runs the unmodified CLI and never reads, copies, stores or relays a login.
3. Each vendor's login lives in a login directory on the server, outside the database and outside every bot's volume.
   It is mounted only into the sandbox that runs the CLI.
4. The CLI runs with its built-in tools switched off, so the model has no tool that reads the sandbox's files or environment ([decision 0004](0004-agent-runtime.md), [decision 0005](0005-sandbox.md)).
5. Model traffic still leaves a sandbox only through the LLM Gateway.
   The gateway passes it to the vendor unchanged, does not keep the login, and counts usage.
6. API keys are used only for decision models.
   A decision model is a small model that server code calls once, with no tools and no session, to answer one bounded question.
   Its key is held by the LLM Gateway and its use is capped in money.
   The design requires no decision model, so a Crew runs with no API key at all.

## Consequences

- Budgets for model use count tokens at the Crew, goal, task and peer levels, because a plan has no price per call.
- The plan's own limit is a new reason to wait.
  When the vendor says the limit is reached, the affected tasks move to `waiting` on `quota` and continue after the limit resets.
- The owner signs in once per vendor on the server, and signs in again when a login expires.
- Every run of a Crew uses the same login, so the concurrency cap of the Crew also protects the plan's limit.
- The vendors' own shell and file tools are not used.
  A bot that needs a shell and files gets them as workspace tools behind the Tool Gateway, in a workspace that holds no login.
- A plain LLM API backend for bots needs an API key, so it is not one of the first backends.
- Subscription logins fit a Crew whose owner operates the server.
  A service that hosts Crews for other people cannot use their plan logins under today's terms, and needs the API key option or an agreement with the vendor.
- The vendors can change their terms, their limits or how headless use is counted at any time.
  Phase 0 of the [plan](../plan.md) writes down what each vendor says before anything is built on it.

## Revisit when

- The backend trial in Phase 0 shows that a CLI cannot run with its built-in tools off, or that a login can reach the model.
- A vendor changes its terms or its billing so that unattended use on a subscription is not allowed or not practical.
- The plan's limits keep a Crew from finishing ordinary goals.
- A hosted service for other people becomes a target.
  The API key option is then added beside subscription logins.

## Phase 0 result

The [vendor terms note](../trials/vendor-terms.md) records what each vendor says today, and changes no decision.
The subscription checks of the backend trials were not run and wait on the owner's sign-in; see the [Phase 0 exit note](../trials/phase-0-exit.md#owner-decisions).
