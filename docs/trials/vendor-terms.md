# Vendor terms notes

Read on 2026-12-08.
This records the vendors' published terms and documentation for [P0-06](../implementation/phase-0/06-vendor-terms.md) and [decision 0011](../decisions/0011-model-payment.md).
It is not legal advice and makes no decision for the owner.
Quoted fragments are verbatim; the surrounding text summarizes the linked pages.
Documentation of a supported workflow is recorded separately from general terms, without treating it as permission for every use of that workflow.
No signed-in CLI was run for this note.

## Anthropic: Claude Code

### 1. Own subscription, headless and unattended on an own server

Anthropic documents `claude -p` for non-interactive scripts and CI/CD, and subscription authentication for those runs.
Its authentication guide describes a one-year OAuth token for "CI pipelines, scripts, or other environments" without interactive browser login.
The token uses a Pro, Max, Ultra, Team, or Enterprise subscription.
The Consumer Terms restrict automated access except through an API key or where Anthropic explicitly permits it; there is no separate blanket statement approving every unattended server deployment.
Sources checked, read 2026-12-08: [programmatic CLI](https://code.claude.com/docs/en/headless), [authentication](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token), [Consumer Terms, section 3](https://www.anthropic.com/legal/consumer-terms), and [Usage Policy](https://www.anthropic.com/legal/aup).

### 2. Started by other software operated by the same person

The CLI documentation supports programmatic invocation, and the help center explicitly includes third-party app usage in subscription metering.
The legal page limits subscription OAuth to purchasers and "ordinary use of Claude Code"; it does not name Crew or grant unrestricted automation.
Sources checked, read 2026-12-08: [programmatic CLI](https://code.claude.com/docs/en/headless), [Agent SDK and plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), and [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

### 3. Products offering sign-in or serving other people's requests

Developers cannot offer their own Claude.ai login flow, route users' requests through consumer plan credentials, or collect, store, or intermediate those credentials or session tokens.
The same page now permits hosted Claude Code under Commercial Terms: the binary "must not be modified", all built-in authentication methods must remain available, each end user authenticates with their own credential and is billed directly, and the host cannot pay for, resell, or intermediate usage on users' behalf.
This distinguishes hosting the vendor's binary from lending one account to other people.
Consumer Terms also forbid account sharing.
Sources checked, read 2026-12-08: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) and [Consumer Terms, section 2](https://www.anthropic.com/legal/consumer-terms).

### 4. Concurrent sessions per login

A numerical per-login cap on concurrent local CLI sessions is **not stated** in the pages checked.
The legal page says advertised limits assume "ordinary, individual usage"; the costs page says multiple instances and automation affect consumption.
Neither establishes an unlimited concurrency entitlement.
Pages checked, read 2026-12-08: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance#acceptable-use), [authentication](https://code.claude.com/docs/en/authentication), [plan help](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan), and [costs](https://code.claude.com/docs/en/costs).

### 5. Usage limits, limit reporting, and reset times

The individual-plan help page says Pro and Max have a "five-hour session limit and a weekly limit".
Verified Ultra accounts have no five-hour limit; Ultra retains a weekly limit, and Max and Ultra also have a separate weekly Fable limit.
The five-hour period starts with the first message and resets in full five hours later; the weekly reset is a fixed day and time assigned to the account.
Allowances depend on plan, model, effort, conversation size, and features, rather than a guaranteed number of CLI tasks.
The checked pages do not state a fixed numerical token or task allowance for every plan.
Sources checked, read 2026-12-08: [plan help](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan) and [usage windows](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work).

Claude Code displays session or weekly limit messages with the reset time; `/usage` shows plan usage bars, and Settings > Usage shows the next reset.
An in-progress response may finish its current step within a small capped wrap-up allowance, with a limit warning, subject to plan and rollout conditions.
For programmatic consumers, the SDK documents `rate_limit_event`, a status of `allowed`, `allowed_warning`, or `rejected`, and an optional `resetsAt`.
The optional field is not a guarantee of a reset timestamp on every rejection or a separately documented `claude -p` quota contract.
Sources checked, read 2026-12-08: [costs and limit messages](https://code.claude.com/docs/en/costs#help-developers-recognize-which-limit-they-hit), [plan help](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan), and [SDK rate-limit event](https://code.claude.com/docs/en/agent-sdk/typescript#sdkratelimitevent).

### 6. Headless and interactive usage sharing limits

Yes, when signed in with a Claude plan.
The help center says the Agent SDK and `claude -p` "still draw from your subscription limits".
The same account's Claude product surfaces share usage; an API key instead uses API billing, including linked monthly API credits where applicable.
Sources checked, read 2026-12-08: [Agent SDK and plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) and [shared usage limits](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work).

### 7. Model calls through a user-operated proxy or gateway

The gateway documentation explicitly supports this configuration: with only `ANTHROPIC_BASE_URL` set, "a saved claude.ai login remains the active credential".
Requests pass through the gateway and retain subscription limits and billing.
The gateway must forward `Authorization` and the OAuth capability in `anthropic-beta`.
An active gateway credential variable or `apiKeyHelper` replaces the subscription credential and changes billing to the owner of the upstream credential.
This configuration guidance does not remove the credential-use restrictions in answer 3.
Sources checked, read 2026-12-08: [subscriptions and gateways](https://code.claude.com/docs/en/llm-gateway#subscriptions-and-gateways) and [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

### 8. Recommended automation authentication and subscription conditions

For developers building products or services, Anthropic says they "should use API key authentication" or a supported cloud provider.
The authentication guide also documents subscription OAuth for scripts and CI, while the help center confirms subscription metering for `claude -p` and the SDK.
The subscription belongs to its purchaser and the unmodified CLI uses Anthropic's sign-in flow.
Bare mode is a separate case: `--bare` never reads OAuth credentials or the system keychain, so it cannot use the subscription login.
Sources checked, read 2026-12-08: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use), [authentication](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token), [plan help for the SDK](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), and [bare mode](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode).

### Facts relevant to decision 0011

Anthropic documents subscription-backed `claude -p` and SDK usage, sharing the owner's plan allowance, and a gateway route that retains the saved subscription credential when no replacement credential is configured ([plan metering](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), [gateway configuration](https://code.claude.com/docs/en/llm-gateway#subscriptions-and-gateways); read 2026-12-08).
Its legal page retains purchaser and credential-intermediation restrictions but now describes conditional hosting of the unmodified CLI with each end user's own authentication ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance); read 2026-12-08).
This qualifies decision 0011's categorical hosted-service consequence; the note changes neither that decision nor Crew's authentication behavior.
Bare mode excludes subscription authentication, and a guaranteed concurrency allowance is not published in the checked pages ([bare mode](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode); read 2026-12-08).

## OpenAI: Codex CLI

### 1. Own subscription, headless and unattended on an own server

OpenAI documents ChatGPT sign-in on a "remote or headless environment", non-interactive `codex exec`, and account authentication on trusted private CI runners.
That runner workflow requires a specific need to run as the Codex account, preserving refreshed auth, and one machine or serialized job stream per auth-file copy.
The general Terms of Use also prohibit programmatic extraction of data or output and bypassing limits; the documentation describes specific supported CLI workflows rather than a blanket exemption for automated access.
Sources checked, read 2026-12-08: [authentication](https://learn.chatgpt.com/docs/auth#login-on-headless-devices), [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [trusted CI account auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth), [Terms of Use](https://openai.com/policies/row-terms-of-use/), and [Usage Policies](https://openai.com/policies/usage-policies/).

### 2. Started by other software operated by the same person

The documented path is `codex exec` from scripts, pipelines, and scheduled jobs.
The guide says "`codex exec` reuses saved CLI authentication by default."
It also describes account-based CI for users needing ChatGPT/Codex limits, with the private-runner conditions in answer 8.
Crew itself is not named.
Sources checked, read 2026-12-08: [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode#authenticate-in-automation) and [trusted CI account auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth).

### 3. Products offering sign-in or serving other people's requests

The Terms say users "may not share your account credentials" or make the account available to anyone else.
The account-sharing policy says another person must use their own account.
The checked pages do **not state** a general third-party product right to offer ChatGPT subscription sign-in or serve multiple users through one purchaser's plan.
The documented gateway path preserves each user's own credential and attribution; it does not describe pooling other people's requests under one login.
Sources checked, read 2026-12-08: [Terms of Use, registration and access](https://openai.com/policies/row-terms-of-use/), [account-sharing policy](https://help.openai.com/en/articles/10471989-openai-account-sharing-policy), [authentication](https://learn.chatgpt.com/docs/auth), and [gateway credential handling](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway#handle-credentials-at-the-gateway).

### 4. Concurrent sessions per login

A numerical per-login cap on concurrent CLI sessions is **not stated** in the checked pages.
OpenAI permits an individual's account on multiple devices, subject to usage limits.
For the copied-auth CI workflow, the guidance is explicit: "Do not share the same file across concurrent jobs" or multiple machines.
That is a credential-refresh constraint for that workflow, not a published numerical session cap for all CLI use.
Pages checked, read 2026-12-08: [account-sharing policy](https://help.openai.com/en/articles/10471989-openai-account-sharing-policy), [pricing and limits](https://learn.chatgpt.com/docs/pricing), [authentication](https://learn.chatgpt.com/docs/auth), and [CI operational rules](https://learn.chatgpt.com/docs/auth/ci-cd-auth#operational-rules-that-matter).

### 5. Usage limits, limit reporting, and reset times

The pricing page publishes model-dependent estimates per five-hour period for Plus and Standard Business, and says Pro currently has no five-hour limit.
It says "Weekly limits may also apply."
For example, the current GPT-6.2 Sol estimate is 17-180 local messages per five hours on Plus and Standard Business; this is not a fixed task allowance or a guaranteed message limit.
Actual limits and reset times are account-specific in the usage dashboard; the page does not give one fixed numerical weekly cap for all subscriptions.
Flexible Enterprise/Edu plans use credits rather than fixed rate limits.
Sources checked, read 2026-12-08: [usage allowances](https://learn.chatgpt.com/docs/pricing#included-usage) and [current limits](https://learn.chatgpt.com/docs/pricing#where-can-i-see-my-current-usage-limits).

The CLI's `/status` shows remaining limits, and the dashboard shows current reset times.
An active turn may continue after a limit is reached, subject to fair use; credits or API-key usage can fund additional work.
In `codex exec --json`, failures are represented through events including `turn.failed` and `error`, but the checked non-interactive guide does **not state** a quota-specific error schema or promise a reset timestamp on every failure.
The separate App Server protocol documents `account/rateLimits/read`, `account/rateLimits/updated`, and `resetsAt` as Unix seconds; these are not a documented `codex exec --json` contract.
Sources checked, read 2026-12-08: [limit handling and status](https://learn.chatgpt.com/docs/pricing), [non-interactive events](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable), and [App Server rate limits](https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt).

### 6. Headless and interactive usage sharing limits

The documented account-auth automation path uses ChatGPT/Codex limits, and the pricing page says "Local messages and cloud chats share your plan's usage allowance."
Together with saved-auth reuse in `codex exec`, this supports shared metering for the same account's local CLI work, rather than a separate headless allowance.
This is an inference from those pages; a separate explicit headless-versus-interactive accounting statement is **not stated** there.
API-key authentication instead uses API billing.
Sources checked, read 2026-12-08: [automation authentication](https://learn.chatgpt.com/docs/non-interactive-mode#authenticate-in-automation), [usage allowances](https://learn.chatgpt.com/docs/pricing), and [authentication](https://learn.chatgpt.com/docs/auth).

### 7. Model calls through a user-operated proxy or gateway

Yes, as documented for a custom model provider using `requires_openai_auth = true` and a gateway `base_url`.
OpenAI says "ChatGPT sign-in is supported only for first-party OpenAI inference."
The gateway forwards `/models` and `/responses` to `https://chatgpt.com/backend-api/codex`, preserving the user's `Authorization` and any `ChatGPT-Account-ID` header so OpenAI can attribute usage.
Gateway authentication uses a separate header or cookie; credentials and sensitive request data are redacted from logs.
This does not authorize sharing a purchaser's account with other users.
Sources checked, read 2026-12-08: [alternative providers](https://learn.chatgpt.com/docs/auth#alternative-model-providers) and [ChatGPT sign-in through a gateway](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway#sign-in-with-chatgpt-through-a-gateway).

### 8. Recommended automation authentication and subscription conditions

OpenAI recommends API keys for programmatic CLI workflows and most CI/CD.
Its account-auth guide is for "trusted private automation" needing ChatGPT-managed auth when login cannot run on the remote runner.
The runner must preserve the refreshed auth file and use it on only one machine or serialized job stream.
The same guide says "Do not use this workflow for public or open-source repositories."
Codex handles refresh itself; the guide does not support reimplementing refresh calls outside Codex.
Sources checked, read 2026-12-08: [automation authentication](https://learn.chatgpt.com/docs/auth#sign-in-with-an-api-key), [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode#authenticate-in-automation), and [CI account-auth conditions](https://learn.chatgpt.com/docs/auth/ci-cd-auth).

### Facts relevant to decision 0011

OpenAI documents headless ChatGPT sign-in, saved-auth reuse by `codex exec`, and gateway forwarding with the user's credential unchanged ([authentication](https://learn.chatgpt.com/docs/auth), [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [gateway routing](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway#sign-in-with-chatgpt-through-a-gateway); read 2026-12-08).
API keys remain its recommended automation default, while its copied-account-auth workflow requires trusted private infrastructure, persistent refreshed auth, and serialized use of each copy, and excludes public or open-source repositories ([CI guidance](https://learn.chatgpt.com/docs/auth/ci-cd-auth); read 2026-12-08).
Those conditions qualify decision 0011's use of one login across runs; they do not establish a universal numerical session cap or validate Crew's planned concurrent mounting arrangement.
Account sharing remains prohibited, and the published documentation does not provide a general permission to route other people's work through the owner's subscription ([Terms of Use](https://openai.com/policies/row-terms-of-use/), [account-sharing policy](https://help.openai.com/en/articles/10471989-openai-account-sharing-policy); read 2026-12-08).

## Recheck of the vendor facts in design 13.4

These are the seven Anthropic and OpenAI bullets in [design 13.4](../design.md#134-facts-about-the-public-protocols-that-shaped-the-design), in their original order.
The protocol facts about other organizations are outside this brief.

1. **Still true: Anthropic's secure-deployment proxy guidance.**
   It describes a proxy outside the agent's container that injects credentials, keeping credentials outside the agent boundary.
   This is deployment guidance, not permission to intermediate other users' subscription credentials.
   Source: [secure deployment](https://code.claude.com/docs/en/agent-sdk/secure-deployment#the-proxy-pattern), read 2026-12-08.
2. **Still true: Agent SDK sessions persist conversation, not filesystem state.**
   The session guide retains that distinction and documents persisting or moving transcript files across hosts.
   A persistent workspace is Crew's design consequence, rather than a vendor requirement to use one particular volume layout.
   Source: [sessions](https://code.claude.com/docs/en/agent-sdk/sessions), read 2026-12-08.
3. **Still true: Codex non-interactive JSON events and resume.**
   `codex exec --json` emits JSONL events and `codex exec resume` continues a saved session.
   Source: [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), read 2026-12-08.
4. **Still true: Claude plan limits cover headless Claude Code and the Agent SDK.**
   The help center's October 7 update preserves subscription metering when signed in with the plan, and distinguishes linked API-key credits.
   Source: [Agent SDK and plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), read 2026-12-08.
5. **Still true, with a hosting qualification: Anthropic's product and sign-in restrictions.**
   Purchaser-only subscription use and restrictions on credential intermediation remain, while the current page also permits hosting the unmodified Claude Code under Commercial Terms with each end user's own authentication and direct billing.
   The design bullet remains supported; decision 0011's broader hosted-service consequence does not include this qualification.
   Source: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), read 2026-12-08.
6. **Still true: Claude Code gateway routing can retain the saved login.**
   Setting only `ANTHROPIC_BASE_URL` preserves subscription authentication; setting a gateway credential changes the active credential and billing.
   Source: [subscriptions and gateways](https://code.claude.com/docs/en/llm-gateway#subscriptions-and-gateways), read 2026-12-08.
7. **Still true, with explicit conditions: Codex saved sign-in and private automation.**
   Saved authentication is reused, API keys are recommended, and the account-auth CI guide restricts its workflow to trusted private runners with one machine or serialized stream per auth copy and no public or open-source repositories.
   Sources: [non-interactive authentication](https://learn.chatgpt.com/docs/non-interactive-mode#authenticate-in-automation), [authentication](https://learn.chatgpt.com/docs/auth), and [CI account auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth), read 2026-12-08.
