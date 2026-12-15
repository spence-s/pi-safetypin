# Integration tests

- `npm test`: offline package/build/pack/consumer, configuration stores, scripted settings UI, command permission decisions and recorded-result continuation, and registered-tool diagnostic delivery. Node's test runner, native TypeScript, no extra dependencies.
- `npm run test:enforcement`: real SRT filesystem, environment, subprocess, network/TLS, Pi extension/tools, CLI, and MCP scenarios. **Run from an unsandboxed terminal or CI.** Each scenario runs in a fresh process. Missing prerequisites fail; nothing silently skips.
- `npm run check && npm run lint && npm test && npm run test:enforcement && npm run build`: release gates. CI runs macOS and Linux with Node 24 and 26.

Prerequisites: ripgrep, curl, OpenSSL with `req -addext`; Linux also needs bubblewrap, socat, and capability-bearing user namespaces. See SRT's platform prerequisites. CI configures these on disposable runners only, including unloading Ubuntu 26.04's separate `bwrap-userns-restrict` AppArmor profile so SRT's seccomp helper can create its namespaces. SRT's own filesystem, network, and seccomp enforcement stays enabled.

Fixtures use `os.tmpdir()` (`$TMPDIR`), disposable configuration and certificates, local servers, synthetic credentials, and bounded subprocesses. Package tests reuse installed dependencies offline but import and type-check the actual tarball from a temporary consumer. Enforcement checks command results **and filesystem/server side effects**; diagnostic tests inject observations separately because OS denial delivery is best effort.

## Remaining verification

Enforcement tests have not been run from the development Safety Pin sandbox: nesting is unsupported. A green `npm test` alone is **not** evidence of protection; coverage remains incomplete until the enforcement matrix passes.

Manually verify `/safetypin`, scope labels, Esc/back, reload, command approval dialogs, host staging/automatic continuation, and actual denial presentation in Pi. Pathless ripgrep with open stdin is a separate regression investigation; explicit-path ripgrep is covered here. OAuth, browser automation, subagents, and unimplemented permission-review workflows are out of scope.
