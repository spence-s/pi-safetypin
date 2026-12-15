# Command permissions

Choose which agent Bash commands need your approval, should be blocked, or should wait for you to run them on the host.

Command permissions do not replace sandbox protection. Allowing a command does not grant it extra filesystem or network access. No command rules are enabled by default.

## Add or change a rule

1. Open `/safetypin` → **Command Permissions**.
2. Add a rule for a command, such as `git push` or `terraform`.
3. Choose **Global** for all projects or **Local** for this project.
4. Choose an action:

   | Action | What happens |
   | --- | --- |
   | `allow` | Run without a command approval prompt, subject to sandbox restrictions. |
   | `ask` | Ask you before running. Approval does not bypass the sandbox. |
   | `deny` | Block the agent's matching Bash command. |
   | `stage` | Put the entire command in your editor for review and host execution **outside the sandbox**. |

5. Enter any [argument exceptions](#skip-a-rule-for-certain-arguments), or submit an empty list for none, to finish saving the rule.

Saved changes apply to the next Bash command check; no `/reload` is needed. Sandbox settings still require `/reload` or a restart.

Both scopes appear in the same list. Select a rule to change its action, edit its argument exceptions, or remove it after confirmation. Edits affect only the selected scope. Cancelling an unfinished addition saves nothing.

Use an executable name with optional arguments, such as `git push`, not a path, wildcard, or shell expression. A Global `deny` cannot be overridden by a Local rule. See the [configuration reference](config-reference.md#command-permissions) for exact matching and precedence rules.

## Respond to an approval request

With `ask`, you can:

- **Allow once:** approve this attempt.
- **Allow for this session:** approve the exact submitted command for the rest of this session. This does not approve every use of the executable.
- **Deny and steer…:** block the command and tell the agent what to do instead.
- **Deny:** block the command.

Session approvals are cleared when the session is replaced or Pi reloads. A new deny rule still blocks a previously approved command. If approval prompts are unavailable, the command is blocked.

## Skip a rule for certain arguments

Use argument exceptions for commands you do not want that rule to catch. For example, add `--help` and `-h` to a `terraform` rule to skip it when requesting help.

Enter a comma-separated list:

```text
--help, -h, schema list
```

The editor shows the existing list. Edit the full list to replace it, or leave it blank to remove all exceptions. Quote an entry containing a comma, for example `"--format=csv,json", --help`.

Any matching exception skips that rule, not all permission checks. Other rules and sandbox restrictions still apply. Exceptions after a literal `--` do not count: `git --help` can skip a `git` rule with a `--help` exception; `git -- --help` cannot.

## Review a host command

**`stage` runs the whole submitted command outside the sandbox**, not just the part that matched your rule. This includes pipelines, substitutions, and chained commands. Use it only when you intend to grant host access.

1. Wait for the command to appear in the editor with a leading `!`.
2. Review the entire command. Delete it if you do not want to run it.
3. Press Enter to run it on the host.
4. Pi resumes the agent after the result is recorded, even if the command exits with an error.

Request host-routed commands one at a time. Additional staged commands are blocked, not queued for execution. If the agent submitted other calls alongside the command, it may finish those before presenting the command for review.

Safety Pin never submits the command for you or replaces text already in your editor. If the editor is occupied, it reports the blocked command instead.

If you edit the staged command, resume the agent manually afterward. Automatic continuation also does not happen after cancellation, a different command, a context-excluded `!!` command, a session change, or a new agent run. If Pi cannot record a result, resume manually. Host staging requires Pi's interactive terminal mode.

## Know the limits

These rules help you review command use; **they are not a security boundary**. Keep sandbox restrictions for access you need to prevent.

Rules check literal commands in the agent's Bash tool calls. They do not reliably catch commands hidden behind aliases, variables, wrappers such as `env gh ...`, or scripts passed to `bash -c` or `eval`. They do not control commands you enter with `!` or code run directly by other extensions.

For exact supported input and matching behavior, see [command matching limits](config-reference.md#command-matching-limits).

## Move rules from Sloppi

1. Copy Sloppi's top-level `commands` array into `permissions.commands` in your Global Safety Pin file.
2. Copy each relevant `projects["/absolute/project/path"].commands` array into `permissions.commands` in that project's `.pi/safetypin.json`.
3. Disable Sloppi's standalone permissions extension to avoid duplicate prompts.
4. Run `/reload` to load the updated extensions.

See [configuration file locations](config-reference.md). Safety Pin does not move or delete Sloppi's `permissions.json` for you. Existing sandbox-only configurations need no changes.
