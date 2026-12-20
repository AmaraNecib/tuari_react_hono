# Repair inherited high and critical dependency findings

- Base: `6eb1c25e3462e3866724528c55ca3165522740fd` on `develop`.
- Verification: focused-local / CI-final-enforced. Active `develop` ruleset 26837184 requires strict CI acceptance without bypass. No hosted result yet for this branch.
- Review tier: high-assurance. A lockfile change can affect runtime transports, authentication dependencies, and tooling that executes build commands.

## Scope

Change only the workspace overrides and the pnpm-generated lockfile. The same unchanged audit command reports six high or critical findings on the base and zero after this change. It still reports 18 low or moderate findings. Do not change the audit, exceptions, CI, app source, or manifests.

- Pin `cross-spawn@7.1.1` within major 7. It resolves GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, and GHSA-w3gc-668g-rf8f.
- Pin `ws@8.23.0` within major 8. It resolves GHSA-37g9-w4hg-h9qr and fits oRPC's peer range.
- Set the MongoDB major-7 override to `7.9.1`, above the reported thresholds. pnpm no longer resolves the optional MongoDB peer in this workspace, so no MongoDB package is added. The app uses Better Auth's existing Drizzle adapter and has no MongoDB adapter caller. Auth integration and peer-graph changes still need focused proof.

## Provenance and caller checks

The two installed package versions are the only additions by package/version identity. Neither reports npm build provenance. The registry SHA-512 digests match their archives, and every published file matches the public Git tag commit byte for byte: nine files for `cross-spawn`, 19 for `ws`. Both versions have been available for at least three weeks; each has one listed maintainer and hundreds of millions of weekly package downloads. The MongoDB fallback pin has a registry provenance record and is not installed. OSV, deps.dev, and GitHub reported no known finding for the selected versions when checked. These checks do not guarantee future safety.

Regenerate with pnpm 12.23.0 without lifecycle scripts. Check frozen installation, the unchanged CI audit, the actual package identities picked by ESLint and oRPC, and normal command spawning and loopback WebSocket behavior under Node 22. Check Better Auth instantiation and focused RPC middleware behavior because the regenerated peer graph removes the unused MongoDB adapter peer and normalizes some existing development-tool peer resolutions. CI owns full coverage.
