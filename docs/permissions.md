# Command permissions

Open `/safetypin` → **Command Permissions**. Add rules, choose Global or Local, change actions, edit argument exceptions, or remove a rule after confirmation. Both scopes appear together; edits affect only the selected source. Cancelling an unfinished addition saves nothing.

The exceptions editor uses the same **comma-separated list** input as network settings: enter `--help, -h, schema list`. Existing entries are prefilled; edit the full list to replace it, or leave it blank to remove all exceptions. Quote entries containing a literal comma, for example `"--format=csv,json", --help`. Any one matching exception skips that rule; other rules and sandbox restrictions still apply.

There is no separate `/permissions` command.

## Configuration

Command permissions live entirely under the top-level `permissions` object in the existing Safety Pin files:

- Global: `~/.pi/agent/safetypin.json` (or `$PI_CODING_AGENT_DIR/safetypin.json`).
- Local: `<project>/.pi/safetypin.json`.

```json
{
  "permissions": {
    "commands": [
      {
        "command": "git push",
        "action": "ask"
      },
      {
        "command": "terraform",
        "action": "stage",
        "passthrough": ["--help", "-h"]
      },
      {
        "command": "gh repo delete",
        "action": "deny"
      }
    ]
  },
  "sandbox": {}
}
```

Rules require a literal executable name and optionally literal arguments, separated by spaces. Use `git push`, not an executable path, glob, regular expression, or shell expression. Repeated spaces are normalized; duplicate normalized selectors within one scope are rejected. Unknown permission fields, invalid actions, and malformed exceptions are rejected.

Saved command permissions apply at the next Bash permission check without `/reload`. Filesystem and network sandbox changes still require `/reload` or restarting Pi. Invalid configuration blocks Bash tool calls rather than silently disabling the gate.

## Actions

| Action | Behavior |
| --- | --- |
| `allow` | Continue without a command approval prompt. Sandbox restrictions still apply. |
| `ask` | Ask to allow once, allow the exact submitted command for the session, deny and steer, or deny. |
| `deny` | Block matching agent Bash tool calls. |
| `stage` | Block the call, stop automatic follow-up when the batch can terminate, and stage the entire command in the editor as `!command` for host execution. |

Unmatched commands are allowed by this gate, but remain subject to the sandbox. `ask` fails closed when confirmation UI is unavailable. `stage` requires interactive TUI mode. Session approvals are cleared on session replacement/reload; new denials are checked before cached approvals.

### Scope and matching precedence

- Local replaces an identical Global selector unless the Global action is `deny`.
- Global denials are checked independently: a more-specific Local `allow` cannot override them.
- Within each invocation, the longest matching selector wins.
- When a submitted command contains multiple matching invocations, the strongest action wins: `deny` → `stage` → `ask` → `allow`.
- A rule's `passthrough` sequences skip that rule when found among literal arguments after its selector and before a literal `--`. Other matching rules may still apply.

For example, a `git` rule with `passthrough: ["--help"]` does not match `git --help`, but still matches `git -- --help`.

## Host staging and automatic continuation

**Stage runs the whole submitted command outside the sandbox**, including pipelines, substitutions, and chained commands. It does not extract or execute just the matching invocation. Review the entire command before pressing Enter.

Safety Pin never executes a staged command itself and never overwrites existing editor text. Only the first staged call is retained; additional staged calls are reported as blocked. Submit host-routed commands one at a time. Pi's termination hint takes effect only when every finalized tool result in the batch is terminating; mixed batches can keep running until the agent settles.

After the user runs the unchanged staged command, Safety Pin observes its new `bashExecution` entry through Pi's read-only session API. It resumes the agent once, only after the output is recorded in context. Nonzero exits also resume, so the agent can inspect the failure. A small, session-scoped observer checks the session leaf every 100 ms; it does not intercept user Bash, change shell operations, or rely on Sloppi's Zsh extension/event bus.

Edited or unrelated commands, cancelled execution, context-excluded `!!` commands, session changes, and a new agent run do not trigger that continuation. Resume manually after editing a staged command. If an execution fails before Pi records a result, there is no automatic continuation. The observer is cleared on session shutdown, tree navigation, a new run, or the next Bash result.

## Limits

These rules are a **literal-command workflow gate, not a shell security boundary**. The sandbox remains the enforcement boundary for managed tools.

The parser inspects literal executable positions, including nested substitutions, using `unbash` 6. It does not evaluate expansions, aliases, dynamically constructed command names, wrapper command arguments such as `env gh ...`, or scripts passed to `bash -c`/`eval`. Executable paths match by basename. As in Sloppi, malformed input, multiline/control-containing input (except tabs), and commands over 64 KiB produce no matches rather than being evaluated.

The gate applies to Pi's agent `bash` tool calls, including nested calls dispatched through Pi. It does not gate user-entered `!` commands, arbitrary extension code, direct `SafetyPin.spawn()` calls, or CLI/MCP subprocesses. It cannot prevent another trusted extension from changing or bypassing execution.

## Moving from Sloppi

1. Copy Sloppi's top-level `commands` array into `permissions.commands` in the Global Safety Pin file.
2. Copy each relevant `projects["/absolute/project/path"].commands` array into `permissions.commands` in that project's `.pi/safetypin.json`.
3. Disable Sloppi's standalone permissions extension before using the integrated gate; loading both causes duplicate gates/prompts.
4. Run `/reload` to load the updated Safety Pin extension.

Safety Pin does not read, modify, migrate, or delete Sloppi's `permissions.json` automatically. Existing sandbox-only configurations remain valid and enable no command rules by default.
