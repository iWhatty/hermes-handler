# Publishing

HermesHandler is published to npm as `hermes-handler`.

## Release Checklist

1. Review the [migration guide](MIGRATION.md) against the Unreleased entries.
   Confirm the approved version, then update the guide, `package.json` and
   `CHANGELOG.md` before packaging.
2. Install the locked dependencies with `corepack pnpm install --frozen-lockfile`.
3. Run `corepack pnpm run verify` for a fresh build, tests and packaging checks.
   For messaging changes, follow the [browser setup](../CONTRIBUTING.md#browser-checks)
   and run `corepack pnpm run test:browser chromium firefox webkit`. For Chrome
   runtime changes also run `corepack pnpm run test:extension`.
4. Inspect the package contents with `corepack pnpm pack --dry-run`, then create
   the release archive with `corepack pnpm pack --pack-destination "path/to/staging"`.
5. Run `corepack pnpm run check:packed "path/to/staging/hermes-handler-<version>.tgz"`.
   Use only a trusted local archive. This command uses `tar` to check the file list,
   compares packaged files with the checkout and build, then runs the JavaScript
   and TypeScript consumer checks in a temporary directory. It executes the packaged
   JavaScript. Record the printed SHA-256 in the release handoff, keep that archive
   for publishing and commit the release changes.
6. After explicit publish approval, upload the verified archive with
   `corepack pnpm publish "path/to/hermes-handler-<version>.tgz" --access public`.
7. Verify the published version, dist-tag, and tarball checksum in the registry.

The publish command accepts a prepared `.tgz` archive. [pnpm publish reference](https://pnpm.io/cli/publish)

## Versioning Notes

- Patch: bug fixes and documentation-only package polish.
- Minor: backward-compatible API additions such as new options.
- Major: changed defaults, changed response envelopes, or removed APIs.

The `dist/` directory is generated during build and included in the npm package, but it is not tracked in git.

