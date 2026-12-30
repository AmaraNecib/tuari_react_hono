# Harden Alpha artifact validation and publisher actions

Base: `b1bc64a351f30b7518aeae115d0e92d2f48c7ae1` in the assigned isolated worktree. Verification mode: focused-local / CI-final-enforced. Review scope: hosted P2 corrections only.

Test the publisher's existing artifact checks one input at a time: same-size changed bytes, wrong declared size, wrong hash, and independent workflow SHA, run ID, attempt, repository, and run URL mismatches. Pin every action in the write-permission publisher job to an official full commit SHA; leave the read-only build job unchanged.

Pinned official action refs, confirmed from each repository's GitHub tag or commit API:

- `actions/checkout` v4.2.2: `11bd71901bbe5b1630ceea73d27597364c9af683`.
- `actions/setup-node` v4.4.0: `49933ea5288caeca8642d1e84afbd3f7d6820020`.
- `actions/download-artifact` v4.3.0: `d3f86a106a0bac45b974a628896c90dbdf5c8093`.

Do not change dependency files, build behavior, permissions, artifact formats, release operations, or other workflow jobs. Do not publish or dispatch. Verify the focused artifact test, workflow YAML parse, Node syntax, `git diff --check`, and unslop. Parent owns the fresh combined review and hosted gates.
