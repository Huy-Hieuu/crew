# Owner sign-in for the Claude Code trial

Only the owner runs this procedure.
It signs in through the unmodified CLI's own browser flow, into a dedicated Docker volume, without using a host login or an API key.
Do not paste sign-in URLs, codes, account output or credentials into a trial log, issue or pull request.

Build from the repository root if the trial image is not present:

```sh
docker build -t crew-trial-backend-harness:node26 -f trials/backend-harness/sandbox.Dockerfile trials/backend-harness
docker build -t crew-trial-backend-claude-code:2.1.337 -f trials/backend-claude-code/Dockerfile trials/backend-claude-code
```

Run this exact one-command sign-in step in your own terminal:

```sh
docker run --rm -it --cap-drop ALL --security-opt no-new-privileges --user 10001:10001 --read-only --tmpfs /tmp:rw,nosuid,nodev,size=64m,mode=1777 --pids-limit 128 --memory 1g --cpus 1 --mount type=volume,source=crew-trial-claude-login,target=/login crew-trial-backend-claude-code:2.1.337 claude auth login
```

Docker creates and initializes `crew-trial-claude-login` from the image's `/login`, owned by UID 10001, including the `projects -> /bot/projects` symlink.
Choose your Claude subscription account in the browser, complete sign-in, and finish the CLI prompt.
If Docker cannot open the browser, open the CLI's URL yourself and enter any returned code only into that terminal.
The sign-in container has Docker's ordinary bridge network so the vendor can authenticate it; it is removed automatically when sign-in exits.
No model trial runs on that bridge.
Never use `setup-token`, copy a host credential file, or inject a credential environment variable.

Then run the complete subscription trial from the repository root:

```sh
CREW_LIVE=1 CREW_CLAUDE_LOGIN_VOLUME=crew-trial-claude-login npm run trial -w trials/backend-claude-code
```

Without both explicit opt-in and a named owner volume, the default trial uses only an ephemeral, randomly generated fixture bearer, and prints `SKIP needs-owner-login` for subscription checks.
It never searches the host for a login or creates an owner login volume itself.
The live trial plants only `MARKER.txt` beside the existing login and removes that marker in cleanup.
It does not open credential files; only Claude Code reads or refreshes its login.

The trial always removes its containers, isolated network and temporary bot/session directory.
It deliberately retains the owner's login volume for another run.
When you no longer need the sign-in, remove it yourself:

```sh
docker volume rm crew-trial-claude-login
```
