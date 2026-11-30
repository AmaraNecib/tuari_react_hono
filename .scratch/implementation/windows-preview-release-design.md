# Windows preview release route

## Scope

Add support for publishing `v1.0.0-preview.1` through GitHub Actions from an ancestor of `main`. The release must remain a prerelease, use a separate `preview` environment and update-metadata channel, and publish assets whose names identify that channel. Stable tags must keep their existing channel and publication behavior.

## Risk and verification mode

Review tier: elevated CI/release policy. The reachable failure is a preview tag entering the stable environment, writing stable updater metadata, or appearing as the latest stable release. Verification mode: focused-local / CI-final-pending.

## Interface and design

The tag name selects `preview` only when the version contains `-preview.`. Other `v*` releases retain `stable`. The release workflow patches the runner's Tauri version from the tag, sets the GitHub prerelease flag, prevents preview from becoming latest, chooses the preview environment, and names its signed package, portable archive, installer, and metadata channel accordingly. The metadata workflow recognizes preview tags before beta and stable tags and writes only the `preview` entry. The metadata CLI accepts that channel.

No updater deployment or stable metadata write is added. The release still uses the existing smoke gate before publishing. When production signing secrets are absent, the workflow's existing temporary signing-key fallback remains; its update package must not be represented as signed by the product's production key.

## Changed paths

- `.github/workflows/release.yml`
- `.github/workflows/release-metadata.yml`
- `scripts/update-channel-metadata.mjs`
- `docs/release.md`
- `tests/update-channel-metadata.test.mjs`
- `tests/workflow-assets.test.mjs`
- `.scratch/implementation/windows-preview-release-design.md`

## Proof

Run the focused metadata and workflow-asset test files. Inspect the rendered workflow diff for both preview and stable paths. GitHub Actions must later run the exact reviewed commit and produce a prerelease with Windows assets before a download is reported.

## Exclusions

No local build, tag creation, release publication, update-server deployment, production-channel change, source version change, dependency change, user-data access, or data upload occurs in this implementation review.