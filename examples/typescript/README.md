# TypeScript example

This compile-only example derives client types from a handler map. Compare
the default client's optional payloads with [strict per-route payload checks](../../docs/TYPESCRIPT.md#require-payloads-by-route).

Build the package first so package self-references resolve to `dist`, then type-check the example:

```sh
corepack pnpm run build
corepack pnpm exec tsc -p examples/typescript/tsconfig.json
```

The example is not executed; its transport is only a declaration-compatible stub.
