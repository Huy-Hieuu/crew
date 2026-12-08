# P0-06 - Vendor terms notes

Phase: 0.
Wave: 1.
Depends on: none.
Can run in parallel with: every other Phase 0 task.
Needs: web access.

## Goal

Write down what Anthropic and OpenAI say today about running their CLIs headless on a subscription login, so the project owner can read it before anything is built on [decision 0011](../../decisions/0011-model-payment.md).
This is a record of what the vendors' pages say, with links and dates.
It is not legal advice and it does not decide anything.

## Read first

- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): "A check of the vendors' terms".
- [Decision 0011: Model payment](../../decisions/0011-model-payment.md).
- [Design 13.4](../../design.md#134-facts-about-the-public-protocols-that-shaped-the-design): the facts the design already relies on, each of which must be checked again.

## Create

```text
docs/trials/vendor-terms.md
```

## Steps

For each vendor (Anthropic for Claude Code, OpenAI for the Codex CLI), answer each question below from the vendor's own pages: terms of service, usage policies, plan pages, help center articles and the CLI documentation.
For each answer, give a short quote (one or two sentences at most), the link, and the date you read it.
If a page does not answer a question, write "not stated" and list the pages you checked.

1. May a person run the unmodified CLI headless, unattended, on their own server, signed in with their own subscription?
2. May that run be started by other software the same person operates, such as Crew?
3. What does the vendor say about products that offer the vendor's sign-in, or that route other people's requests through a user's plan login?
4. Are there limits on concurrent sessions per login?
5. What are the plan's usage limits (for example a rolling window and a weekly cap), and how does the CLI report that a limit was reached and when it resets?
6. Does headless use count against the same limits as interactive use?
7. May the CLI's model calls go through a proxy or gateway the user operates?
8. What does the vendor recommend for automation (for example API keys), and under what conditions does it accept a subscription login?

Then add:

- A one-paragraph summary per vendor of what the answers mean for [decision 0011](../../decisions/0011-model-payment.md), written as facts with links.
- A list of the facts in [design 13.4](../../design.md#134-facts-about-the-public-protocols-that-shaped-the-design) about these two vendors, each marked "still true", "changed" (with the new text and link) or "could not confirm".

## Acceptance

1. Every question has an answer or "not stated" for both vendors.
2. Every answer has a link and a date.
3. No quote is longer than two sentences.
4. The note contains no opinion on what the owner should decide.
5. The note follows the writing style in [CONTRIBUTING.md](../../../CONTRIBUTING.md).

## Out of scope

- Changing decision 0011 or the design.
  If a fact has changed in a way that breaks the decision, say so in the pull request description; P0-09 and the owner act on it.
- Any vendor other than Anthropic and OpenAI.

## Deliverable

One pull request titled `P0-06: Vendor terms notes` with `docs/trials/vendor-terms.md`.
