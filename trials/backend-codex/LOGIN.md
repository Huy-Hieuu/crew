# Owner sign-in for the Codex trial

Run this command from a terminal after the trial image has been built:

```sh
docker run --rm -it --network bridge --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,size=64m,mode=1777 --pids-limit 128 --memory 1g --cpus 1 --mount type=volume,source=crew-trial-codex-login,target=/home/crew/login crew-trial-backend-codex:0.174.0 node /trial/run.ts --login
```

The unmodified Codex CLI runs `codex -c 'cli_auth_credentials_store="file"' login --device-auth` as uid 10001.
Only the owner should run this command and complete the device-code flow in their browser.
Enable device-code login in ChatGPT security settings first if the CLI asks for it.
The login volume is created and populated only by this owner command, separately from every bot volume.
Do not paste the device code, login output, or any login file into a ticket, event, note, or chat.
Do not copy a host login into Docker.
The sign-in container has temporary Internet access for the vendor's own authentication flow and is removed when it exits.
Trial containers use the closed P0-03 network instead.

Then run from the repository root:

```sh
CREW_LIVE=1 npm run trial -w trials/backend-codex
```

Without `CREW_LIVE=1`, the trial uses a local Responses fixture, mounts only a fresh empty login volume, and prints `SKIP needs-owner-login` for every subscription check.
The fixture sends no request to OpenAI and needs no API key.
The trial never imports host authentication variables or mounts a host home directory.
It deletes its temporary bot and empty login volumes, marker staging directory, containers, and network in `finally`.
It never removes the owner's login volume.

A failed built-in-tools check gates all subscription execution, even after sign-in.
The plan's fallback requires the supervisor's decision before using Codex with a subscription login.
Signing in alone does not establish backend conformance.

See the [trial note](../../docs/trials/backend-codex.md) for the current results and the [official authentication documentation](https://developers.openai.com/codex/auth/) for the device-code flow.
