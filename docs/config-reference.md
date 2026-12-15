# Configuration reference

Safety Pin reads JSON settings from two files:

| Scope | File | Applies to |
| --- | --- | --- |
| Global | `~/.pi/agent/safetypin.json` | All projects |
| Project | `.pi/safetypin.json` | The current project |

If `PI_CODING_AGENT_DIR` is set, the global file is `safetypin.json` inside that directory instead.

Neither file is required. Omitted settings use the defaults below. You can edit these files directly or use `/safetypin` in Pi. **Run `/reload` or restart Pi after saving sandbox changes.** Command permissions are reloaded at the next check.

## Example

This configuration allows reading Git configuration, reading and writing the npm cache, and connecting to the npm registry. It also prevents writes to the project's `.env` file.

```json
{
  "sandbox": {
    "filesystem": {
      "allowRead": ["~/.gitconfig", "~/.npm"],
      "allowWrite": ["~/.npm"],
      "denyWrite": ["./.env"]
    },
    "network": [
      {"destination": "https://registry.npmjs.org", "access": "allow"}
    ]
  }
}
```

These rules add to the defaults; they do not replace project access or remove existing restrictions. `denyWrite` prevents modification, not reading. Use `denyRead` as well to hide a file's contents.

## Defaults

Without any settings files:

- The current project is readable and writable.
- The rest of your home directory is blocked for reading, except for configured skill/package locations and required runtime files.
- Other paths are generally readable, but not writable. **Filesystem access is not a read allowlist.**
- Private temporary storage is writable. Sandboxed commands receive its location through `TMPDIR` and `CLAUDE_CODE_TMPDIR`.
- No network destinations are allowed.
- `HOME` points to your normal home directory, but that does not grant access to its contents.

**Do not start Pi from your home directory if you want it protected:** the current project is an allowed workspace. Built-in protections can also prevent changes to sensitive files inside otherwise writable directories, such as Git hooks and shell startup files.

## Command permissions

Use `permissions.commands` to configure rules for the agent's Bash tool calls. For setup steps and approval workflows, see [Command permissions](permissions.md). These rules are separate from `sandbox` and do not replace sandbox enforcement.

### Fields and example

`permissions` is a top-level object. Its optional `commands` field is an array of rules; omitting it or using `[]` defines no rules in that file. No command rules are enabled by default.

```json
{
  "permissions": {
    "commands": [
      {"command": "git push", "action": "ask"},
      {"command": "terraform", "action": "stage", "passthrough": ["--help", "-h"]},
      {"command": "gh repo delete", "action": "deny"}
    ]
  }
}
```

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `command` | String | Yes | Executable name and optional leading arguments, such as `git push`. Matches that command with any additional arguments. |
| `action` | String | Yes | One of `allow`, `ask`, `deny`, or `stage`; see below. |
| `passthrough` | Array of strings | No | Argument sequences that skip this rule, such as `["--help", "schema list"]`. Defaults to no exceptions. |

Selectors (`command` values) and exceptions use literal words separated by spaces, not shell syntax, globs, or regular expressions. Words may contain letters, digits, underscores, and `%+,-.:=@`; `/` is also accepted in argument words, but not in the executable name. Quotes and control characters are not accepted in these settings. Leading/trailing spaces are removed and repeated spaces are collapsed.

Duplicate normalized selectors within a file are rejected. Duplicate exceptions are removed. Unknown permission fields, invalid actions, and malformed exceptions are rejected. Invalid configuration blocks Bash calls until corrected.

Saved command permissions apply at the next Bash permission check without `/reload`. This does not change the reload requirement for sandbox settings.

### Actions

| Value | Effect |
| --- | --- |
| `allow` | Continue without command approval. Sandbox restrictions still apply. |
| `ask` | Offer approval once, approval for the exact submitted command for the session, denial with steering, or denial. Block if confirmation UI is unavailable. |
| `deny` | Block the matching agent Bash tool call. |
| `stage` | Block agent execution and put the entire submitted command in the editor as `!command` for user-reviewed host execution outside the sandbox. Requires interactive terminal mode. |

Unmatched commands continue without command approval and remain subject to the sandbox. Session approvals are cleared on session replacement or reload. Denials and host-staging rules are checked before session approvals.

For review steps, whole-command host access warnings, and automatic-continuation conditions, see [Review a host command](permissions.md#review-a-host-command).

### Matching and precedence

1. Global denials are checked independently. No Local rule, including a more-specific `allow`, can override a matching Global `deny`.
2. Local rules replace Global rules with identical normalized selectors, except Global denials.
3. For each command invocation, the longest matching selector wins. For example, `git push` takes precedence over `git` for `git push origin main`.
4. If the submitted shell command contains multiple matching invocations, the strongest resulting action applies to the whole tool call: `deny` → `stage` → `ask` → `allow`.

Selectors match consecutive literal words starting with the executable. `git push` matches `git push origin main`, but not `git -C repo push`. Executable paths in submitted commands match by basename, so `/usr/bin/git push` matches `git push`.

A `passthrough` entry skips its rule if that consecutive sequence appears among literal arguments after the selector and before a literal `--`. Any one exception is sufficient. Other matching rules can still apply; an exception is not an approval.

For example, a `git` rule with `passthrough: ["--help"]` is skipped for `git --help`, but not for `git -- --help`.

### Command matching limits

Matching covers literal executable positions, including commands inside nested substitutions. It does not evaluate expansions, resolve aliases or dynamically constructed command names, inspect wrapper arguments such as `env gh ...`, or inspect scripts passed as strings to `bash -c` or `eval`.

Malformed shell input, multiline input, input containing control characters other than tabs, and input longer than 65,536 JavaScript string code units produce no matches. Such input does **not** trigger a permission denial merely because it could not be matched; sandbox restrictions still apply.

Rules apply to agent `bash` tool calls, including nested calls dispatched through Pi. They do not apply to user-entered `!` commands, arbitrary extension code, direct `SafetyPin.spawn()` calls, or CLI/MCP subprocesses. Another trusted extension can change or bypass execution. Do not use these rules as a shell security boundary.

## Filesystem

`sandbox.filesystem` is an object containing path lists:

| Field | Type | Effect |
| --- | --- | --- |
| `allowRead` | Array of paths | Reopens read access inside a denied region. It does not restrict reading elsewhere. |
| `denyRead` | Array of paths | Blocks reading files or directories. A narrower `allowRead` can reopen part of a blocked directory; a still narrower `denyRead` remains blocked. |
| `allowWrite` | Array of paths | Allows creating, modifying, and deleting files. Does not by itself reopen a read restriction. |
| `denyWrite` | Array of paths | Blocks writes, including inside an allowed directory. Takes precedence over `allowWrite`. |

For example, to make a directory under your home readable and writable, add it to **both** `allowRead` and `allowWrite`.

### Paths

- Absolute paths name files or directories directly.
- `~` refers to your normal home directory, even with `isolatedHome` enabled.
- Relative paths resolve against Pi's working directory, not the directory containing the settings file. This also applies to global settings.
- A directory path covers its descendants.
- String entries can be interpreted as glob patterns. For a literal name containing characters such as `*`, `?`, or brackets, use an object instead:

```json
{
  "sandbox": {
    "filesystem": {
      "denyRead": [{"path": "./secrets[private]", "literal": true}]
    }
  }
}
```

### Additional filesystem settings

| Field | Default | Effect |
| --- | --- | --- |
| `allowGitConfig` | `false` | Allows writes to `.git/config` within writable locations. Git hooks remain protected. |
| `disabled` | `false` | Disables filesystem isolation, including path restrictions and built-in write protections. Network restrictions still apply. **Grants full host filesystem access; use only for trusted commands.** |

## Network

`sandbox.network` is an array of destination rules. Unlisted destinations are blocked.

```json
{
  "sandbox": {
    "network": [
      {"destination": "https://registry.npmjs.org", "access": "allow"},
      {"destination": "https://example.com", "access": "block"}
    ]
  }
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `destination` | Yes | An exact HTTP or HTTPS origin: scheme, hostname, and optional port. |
| `access` | Yes | `"allow"` or `"block"`. |
| `requests` | No | An array of request filters for an allowed destination. Without it, all requests to that origin are allowed. Filters on blocked rules are retained but inactive. |

Destinations cannot contain credentials, wildcards, query strings, fragments, or paths other than `/`. HTTP and HTTPS are separate destinations, as are different ports. Subdomains need their own entries.

A missing scheme defaults to HTTPS, except `localhost` (with an optional port), which defaults to HTTP. For example, `example.com` means `https://example.com`, and `localhost:3000` means `http://localhost:3000`.

A string is shorthand for an unrestricted allow rule:

```json
{
  "sandbox": {
    "network": ["registry.npmjs.org", "localhost:3000"]
  }
}
```

Equivalent spellings, such as `https://EXAMPLE.com:443` and `https://example.com`, refer to the same destination. Duplicate destinations within one file are rejected; put alternative request filters in one rule instead.

### Request filters

Use `requests` to allow only certain requests to a destination:

```json
{
  "sandbox": {
    "network": [
      {
        "destination": "https://api.github.com",
        "access": "allow",
        "requests": [
          {"methods": ["GET"], "pathPrefixes": ["/repos/my-org"]}
        ]
      }
    ]
  }
}
```

This allows GET requests to `/repos/my-org` and its descendants, but not `/repos/my-organization`.

| Filter | Meaning |
| --- | --- |
| `methods` | Allowed HTTP methods, such as `["GET", "HEAD"]`. Normalized to uppercase. |
| `paths` | Exact URL pathnames, such as `["/health"]`. |
| `pathPrefixes` | URL pathname prefixes matched at segment boundaries, such as `["/repos/my-org"]`. |
| `headers` | Header names mapped to accepted exact values, such as `{"Accept": ["application/json"]}`. Names are case-insensitive; values are case-sensitive. Every listed header must match. |

- Every condition in a filter must match. If both `paths` and `pathPrefixes` are present, matching either satisfies the path condition.
- Matching any filter in `requests` is enough for that rule.
- Omitted conditions impose no restriction. Each filter must contain at least one condition; empty lists and `requests: []` are invalid.
- Paths must start with `/`. Use encoded URL pathnames, not full URLs, query strings, or fragments.
- Query parameters and request bodies are not checked. A matching path does not guarantee a safe operation.
- Header filters check headers; they do not supply credentials. Avoid putting secrets in filters: their values are visible in the settings file and editor.

### Connection limits

HTTPS access requires TLS inspection, including unrestricted allow rules. Certificate-pinned clients, mutual TLS (mTLS), and tools that ignore proxy or certificate settings may fail. Raw TCP, SSH, and opaque tunnels are not supported by these rules.

## Home directory

| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `sandbox.isolatedHome` | Boolean | `false` | When `true`, sets `HOME` to the private temporary directory instead of your normal home directory. |

Changing `HOME` affects where tools look for configuration and caches. It does not grant filesystem access. With the default `false`, explicitly allow any configuration or cache paths a tool needs.

`TMPDIR` and `CLAUDE_CODE_TMPDIR` use private temporary storage in either mode.

## Combining global and project settings

Settings combine in this order: defaults, global settings, project settings.

- **Path lists are additive.** Global and project entries are added to the default lists. An empty array does not clear inherited entries. Read exceptions and write restrictions still follow the filesystem rules above.
- **Boolean settings use the most specific value.** A project value overrides a global value; a global value overrides the default.
- **Network rules from both files apply.** An allow in either file grants a destination unless it is blocked in either file. A block always wins.
- **Network filters combine across files.** A request must satisfy the filters in both files. An unrestricted project allow does not remove a global filter.
- **Command permissions resolve by selector.** Project rules replace equal global selectors, except global denials. A global denial cannot be overridden by a more-specific project selector either.

For example, a global GET-only rule and a project `/repos/my-org`-only rule allow only GET requests within that path. An empty project network array does not remove global access; add a project block rule to block a globally allowed destination.

To remove an inherited path entry, edit the file that defines it. Removing a project rule leaves global rules and defaults in place.
