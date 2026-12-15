# Agent guidelines

This is a Pi extension and Node.js 24+ TypeScript library using pure ESM and native type stripping.

- Always consult the installed Pi documentation in `node_modules/@earendil-works/pi-coding-agent/` for Pi APIs and behavior: start with `README.md`, `docs/extensions.md`, and the relevant files in `docs/` and `examples/`. Do not rely on memory for Pi APIs.

- Keep changes focused and follow the existing code style.
- Use `.ts` extensions for local imports and `import type` for type-only imports.
- Use erasable TypeScript syntax; do not add CommonJS.
- Add or update tests for behavior changes.
- Run `npm run lint -- --fix` to format code
- Run `npm run check && npm run lint && npm test` before finishing.

## Text Output and Conversational Guidelines

- Be extremely concise in your responses.
- Sacrifice grammar for the sake of concision.
