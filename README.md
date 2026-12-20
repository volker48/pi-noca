# pi-noca

Use the model selected in [Pi](https://pi.dev) to drive a [NOCA Lite](https://docs.nvidia.com/noca/docs/docs/managed#lite) desktop, browser, or terminal. Pi handles inference, authentication, and conversation history. NVIDIA's `noca` CLI sends actions through OpenShell to a linked target. There is no second planner, model proxy, or NOCA inference key.

## Control this Mac (Apple Silicon)

This gives the controllers access to the logged-in desktop and a shell as your user. The sandbox isolates NOCA's runtime, **not** the apps and files you let it operate. Use a separate account for sensitive work. For a separate target instead, see the next section.

Install [NOCA](https://docs.nvidia.com/noca/docs/quickstart/installation), Docker, Cosign and Chrome or Chromium. Start Docker. For OrbStack, export `DOCKER_HOST="$(docker context inspect orbstack --format '{{.Endpoints.docker.Host}}')"` in the shell running NOCA and Pi. Check that no other services, including VM port forwards, occupy ports 8000–8002.

One-time provisioning:

```sh
noca gateway start
noca vm add local --name pi-mac
noca sandbox create --name pi-noca-mac --lite
noca sandbox link pi-noca-mac pi-mac
```

In **System Settings → Privacy & Security**, add the installed `computer_controller` executable to **Accessibility** and **Screen & System Audio Recording** (Screen Recording). Use the path from `vm add local`, e.g. `~/.noca/services/0.0.1/computer_controller`. Recheck grants after upgrades. Keep the Mac unlocked.

```sh
noca vm services restart pi-mac
noca vm services status pi-mac
```

Check that `computer` is **READY**, not just listening. From this checkout, launch:

```sh
PI_NOCA_SANDBOX=pi-noca-mac pi --no-session --no-mcp --no-extensions -e ./index.ts --no-builtin-tools
```

Select a vision model with `/model`. Use `/noca status` and `/noca start` if needed. Close sensitive windows before approving screenshots. Try: “Use NOCA to open Calculator via Spotlight, enter 17 + 25 and verify the result. Do not use the terminal.” Review each action, or use `/noca trust` before submitting the task. `/noca stop` does not stop host services; use `noca vm services stop pi-mac` to stop them.

## First run with an isolated target

1. On the operator host, follow NVIDIA's [requirements](https://docs.nvidia.com/noca/docs/quickstart/requirements) and [quickstart](https://docs.nvidia.com/noca/docs/quickstart) to install `noca`, start the gateway, and register an **isolated test target**. You'll need Docker and Cosign. Stop before creating a native sandbox. The target must not already be linked. No local inference GPU is needed with a hosted Pi provider.
2. Create a Lite sandbox once. Replace `desktop-1` with your registered target name:

   ```sh
   noca sandbox create --name lite-1 --lite
   noca sandbox link lite-1 desktop-1
   noca sandbox tools lite-1
   ```

   On OrbStack, if NOCA cannot reach `/var/run/docker.sock`, run `export DOCKER_HOST="$(docker context inspect orbstack --format '{{.Endpoints.docker.Host}}')"` before starting the gateway and Pi.

3. From this checkout, start Pi with only this extension and no built-in or MCP tools (tested on Pi 1.10.0):

   ```sh
   PI_NOCA_SANDBOX=lite-1 pi --no-session --no-mcp --no-extensions -e ./index.ts --no-builtin-tools
   ```

   No build or dependency installation is required. Without `PI_NOCA_SANDBOX` the extension registers nothing. For persistent installation, use `pi install "$PWD"` from this directory and launch with `PI_NOCA_SANDBOX=lite-1 pi`. That **also enables your normal tools**; local shell access can bypass extension approvals.

4. Use `/model` to select a tool-capable OpenRouter model or another Pi provider. Configure credentials in Pi as usual (e.g. `OPENROUTER_API_KEY` in your environment). Choose an image-capable model for desktop screenshots. Provider usage may cost money.
5. Run `/noca start`, then try:

   > Use NOCA to report the target terminal's working directory using GET /command/working-directory. Don't execute any shell commands.

   Approve the request after checking the sandbox, action, and provider. Then try:

   > Use NOCA to open example.com in a new browser session, report its heading, and clean up that browser session.

   > Use noca_view to describe the target desktop without clicking or typing.

`/noca status` shows the running or most recent Lite session. A sandbox has one running session; reuse it rather than starting another. `/noca stop` interrupts that session after confirmation, even if another client started it. Exiting Pi does not terminate it. To record successful completion instead, run `noca task session terminate lite-1 --status succeeded` from the operator shell.

## Tools and boundaries

- `noca_routes` lists the deployed route catalog without touching the target. See NVIDIA's [controller schemas](https://docs.nvidia.com/noca/reference/controllers) for request bodies.
- `noca_view` returns a PNG plus the original dimensions and `state_id`. Observe again after changes. If Pi resizes the image, use original capture coordinates for actions.
- `noca_send` accepts a service, method, path, optional JSON-encoded object, `key=value` query parameters and a 1–600 second timeout. Browser session IDs are separate from Lite sessions. Text is limited to 24,000 characters; use `noca_view` rather than raw screenshot routes for images.

**Approve once for a desktop task:** in the Pi TUI, run `/noca trust`, confirm, then submit your prompt. Screenshots, computer actions and browser requests run without further prompts for one agent run or 15 minutes, whichever comes first. The footer shows the deadline. Use `/noca revoke` to restore prompts for future requests; press Esc to interrupt an active task. Changing model, leaving the session or starting/stopping Lite clears the grant. It is not saved.

This allows control of **all apps** on the linked desktop, including typing into a shell. Direct NOCA terminal requests still prompt. Do not relink the sandbox or change targets while trusted.

By default each capture or controller request prompts for confirmation in the TUI. In RPC mode, the client decides whether to approve; use only trusted clients. Headless requests without a UI are denied. Requests run sequentially. Cancellation stops the local CLI, not necessarily a remote action. **Check target state before retrying.** If the CLI fails, check `noca sandbox tools lite-1` and `noca task session status lite-1` outside Pi.

The controls apply only to these tools, not other clients, tools or extensions. Use a dedicated target with no sensitive files, accounts or credentials. Target text and images can contain malicious instructions and enter Pi's conversation, including history sent after switching providers. Arguments can appear in process listings. Lite records requests and saves screenshots even with Pi's `--no-session`. Never put secrets in requests.

## Development

With Node 24 and pnpm 10: `corepack pnpm install --frozen-lockfile` then `corepack pnpm check`. The tests use Pi's real extension loader and argument validator with a temporary CLI fixture and simulated model/UI contexts. They don't call providers or require a live target. The first-run example above is the live smoke test. CLI contract: [NVIDIA/NOCA ccf20b8](https://github.com/NVIDIA/NOCA/blob/ccf20b8/docs/cli-protocol-spec.md).
