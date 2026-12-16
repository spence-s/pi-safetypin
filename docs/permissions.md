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
   | **Allow** (`allow`) | Run without a command approval prompt, subject to sandbox restrictions. |
   | **Ask** (`ask`) | Ask you before running. Approval does not bypass the sandbox. |
   | **Deny** (`deny`) | Block the agent's matching Bash command. |
   | **Stage on host** (`stage`) | Stop the agent and put the entire command in your editor for review and host execution **outside the sandbox**. |

5. Enter any [argument exceptions](#skip-a-rule-for-certain-arguments), or submit an empty list for none, to finish saving the rule.

Saved changes apply to the next Bash command check; no `/reload` is needed. Sandbox settings still require `/reload` or a restart.

Both scopes appear in the same list. Select a rule to edit its fields:

- **Command**, **Action**, and **Arguments** edit the selector and approval behavior. Arguments use a comma-separated list.
- **Recognized options…** → **Add option…** adds a flag or an option that takes a value. Select an option to rename it, toggle **Takes value**, or remove it.
- **Argument exceptions…** edits literal exceptions or patterns with their own **Arguments** and **Required options…**.
- **Edit rule JSON…** remains available for editing the whole rule.

Completed field edits save immediately to the selected scope. Esc cancels the current input or goes back; it does not undo saved edits. Cancelling an unfinished addition saves nothing. See [arguments and options](config-reference.md#arguments-and-options) for matching rules.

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

When adding a rule, enter a comma-separated list. For an existing rule, open **Argument exceptions…** → **Add literal exceptions…**:

```text
--help, -h, schema list
```

Select a literal exception to edit it; submit a blank value to remove it. Quote an entry containing a comma, for example `"--format=csv,json", --help`. Use **Add exception pattern…** for argument and option conditions; choose **Remove exception** to delete a pattern. A pattern must retain at least one condition.

Any matching exception skips that rule, not all permission checks. Other rules and sandbox restrictions still apply. String exceptions after a literal `--` do not count: `git --help` can skip a `git` rule with a `--help` exception; `git -- --help` cannot.

## Review a host command

**Pressing Enter runs the entire submitted command on your computer without Safety Pin's filesystem or network restrictions.** It can read host files, use credentials available to the command, modify or delete files, and send data over the network, subject to your operating-system permissions. Pipelines, substitutions, redirections, and chained commands all run outside the sandbox—not just the part that matched the rule. Other agent tool calls remain subject to their existing restrictions.

1. The matching call stops the agent run. Wait for the command to appear in Pi's input editor with a leading `!`, for example `!terraform version`.
2. Review **every part** of the command, including file paths, destinations, substitutions, and destructive operations. Press Enter only if you intend to give the whole command host access. To reject it, delete the staged text and tell the agent what to do instead.
3. Press Enter to run the reviewed command. Safety Pin never presses Enter for you.
4. Wait for Pi to record the result. The agent resumes automatically using that result, even if the command exits with an error.

Request host-routed commands one at a time. Additional matching calls are blocked, not queued for later execution. Other calls submitted alongside the matching command may finish before the editor shows it for review.

### If review or continuation fails

| What you see | What to do |
| --- | --- |
| A warning that the editor already contains text | Safety Pin leaves your draft untouched and reports the blocked command. Save or clear the draft, then ask the agent to submit just that command again. |
| You edited the command before running it | Review the new whole command before pressing Enter. After it finishes, tell the agent what changed and ask it to continue; automatic continuation requires the original command. |
| You cancelled execution or ran a different command | Tell the agent what happened and what to do next. Before retrying, check for partial changes; cancellation does not undo work already done. |
| The command finished, but the agent did not resume | Check Pi's recorded output, then send a message asking the agent to continue from it without rerunning the command. |

See [host staging and continuation](config-reference.md#host-staging-and-continuation) for the exact conditions.

## Know the limits

These rules help you review command use; **they are not a security boundary**.

Rules check literal commands in the agent's Bash tool calls. They do not reliably catch commands hidden behind aliases, variables, wrappers such as `env gh ...`, or scripts passed to `bash -c` or `eval`. They do not control commands you enter with `!` or code run directly by other extensions.

For exact supported input and matching behavior, see [command matching limits](config-reference.md#command-matching-limits).

## Move rules from Sloppi

1. Copy Sloppi's top-level `commands` array into `permissions.commands` in your Global Safety Pin file.
2. Copy each relevant `projects["/absolute/project/path"].commands` array into `permissions.commands` in that project's `.pi/safetypin.json`.
3. Disable Sloppi's standalone permissions extension to avoid duplicate prompts.
4. Run `/reload` to load the updated extensions.

See [configuration file locations](config-reference.md). Safety Pin does not move or delete Sloppi's `permissions.json` for you. Existing sandbox-only configurations need no changes.
