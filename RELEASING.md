# Releasing

A release publishes two npm packages built from this repository, `llmflow` (`apps/server`) and
`llmflow-sdk` (`packages/sdk`), plus the `helgesverre/llmflow` Docker image, and creates a GitHub
Release. Both packages always carry the same version.

## Flow

1. Make sure `release-notes/UNRELEASED.md` lists the user-visible changes (everyone adds to it as
   they go; see `AGENTS.md`).
2. On an up-to-date `main` with a clean working tree, preview and then cut the release:

   ```bash
   just release 0.5.0 --dry-run   # shows what will change; changes nothing
   just release 0.5.0
   ```

   This bumps `apps/server/package.json` and `packages/sdk/package.json` to 0.5.0, updates
   `bun.lock`, turns `release-notes/UNRELEASED.md` into `release-notes/v0.5.0.md` and resets it,
   commits `Release v0.5.0` and creates the annotated tag `v0.5.0`. It does not push. It refuses to
   run off `main`, with uncommitted changes, with an empty `UNRELEASED.md`, or for a version that is
   not newer than the current one.

3. Push the commit and the tag:

   ```bash
   git push origin main v0.5.0
   ```

4. The tag starts [`.github/workflows/release.yml`](.github/workflows/release.yml):
   - **prepare** checks that the tag matches both `package.json` versions and that the notes file
     exists;
   - **checks** runs the full CI suite (`checks.yml`);
   - **npm** packs each package in its workspace directory with `bun pm pack` (which runs
     `prepack` and rewrites `workspace:`/`catalog:` specifiers) and publishes the tarballs with
     `npm publish --access public` through npm trusted publishing (no token; npm adds provenance
     itself). A version that is already on npm is skipped;
   - **docker** builds `linux/amd64` and `linux/arm64` and pushes `helgesverre/llmflow:0.5.0` and
     `:latest`;
   - **github-release** creates the `v0.5.0` release from `release-notes/v0.5.0.md` and marks it
     Latest.

   Nothing is published unless the checks pass. If a job fails after npm has published, fix the
   cause and re-run the failed jobs from the Actions page: the npm job skips what is already
   published, since npm never accepts the same version twice.

## Rehearsing

Run the workflow by hand (Actions → Release → Run workflow). With `dry_run` on (the default) it
runs the checks, packs both packages, runs `npm publish --dry-run` and builds the multi-arch
image without pushing, and skips the GitHub Release. The version defaults to the current
`package.json` version.

## npm trusted publishing

CI holds no npm token. Each package trusts `.github/workflows/release.yml` in this repository
instead: the workflow's OIDC token (`id-token: write`) authenticates the publish, which needs npm
11.5.1 or newer (the workflow installs it). Both `package.json` files carry the `repository` field
`github.com/HelgeSverre/llmflow` that npm checks against the workflow.

A trusted publisher can only be configured for a package that already exists on npm, so it is a
one-time setup per package:

- **`llmflow`** is already published. Configure it on npmjs.com (package → Settings → Trusted
  publishing → GitHub Actions; repository `HelgeSverre/llmflow`, workflow `release.yml`) or with
  `npm trust github llmflow --repo HelgeSverre/llmflow --file release.yml --allow-publish`.
- **`llmflow-sdk`** has never been published, so its first version is published by hand. After
  `just release <version>` and before pushing the tag, from a machine logged in with `npm login`:

  ```bash
  cd packages/sdk && bun pm pack
  npm publish llmflow-sdk-<version>.tgz --access public
  ```

  Then configure its trusted publisher the same way (`npm trust github llmflow-sdk …`). When the tag
  is pushed, the workflow skips `llmflow-sdk` because that version is already on npm, and publishes
  it from CI from the next release on.

## Required secrets

Set these in the repository settings (Settings → Secrets and variables → Actions):

| Secret               | Used by | Value                                               |
| -------------------- | ------- | --------------------------------------------------- |
| `DOCKERHUB_USERNAME` | docker  | Docker Hub user that can push `helgesverre/llmflow` |
| `DOCKERHUB_TOKEN`    | docker  | Docker Hub access token for that user               |

## First release after the 2026 cleanup

Published artifacts drifted before this flow existed: npm has 0.3.1, 0.3.2 and 0.4.1; pushed git
tags stopped at v0.3.2; GitHub's Latest release is v0.2.2; Docker tags mix `0.4.1` and `v0.3.2`;
and `release-notes/v0.4.0.md` was never published. Version 0.4.1 is taken on npm, so `0.5.0` was
prepared for the breaking API renames: both package manifests are at `0.5.0`,
`release-notes/v0.5.0.md` is committed, and the annotated tag `v0.5.0` exists locally,
pending npm trusted-publisher setup (and initial `llmflow-sdk` publish) plus Docker Hub secrets.
Once published, confirm:

- `npm view llmflow version` and `npm view llmflow-sdk version` show the new version, and the
  README screenshot renders on npmjs.com;
- `docker run -p 127.0.0.1:1337:1337 helgesverre/llmflow:latest` answers on
  `http://127.0.0.1:1337/api/health`;
- the GitHub release for the new tag is marked Latest.
