# V1 Alpha trial release

`.github/workflows/alpha.yml` builds and publishes a dedicated GitHub Alpha prerelease. It creates only `v<version>` and refuses to proceed if that tag or release already exists. The publish job records `/releases/latest`, creates the new ref with one API POST at the requested source SHA, creates a draft prerelease bound to that ref, verifies the uploaded files, then publishes it. It never deletes, replaces, or moves an existing tag or release.

Dispatch the reviewed workflow from `main`. Supply a full source commit SHA that is reachable from `develop` and has a successful current-SHA `CI acceptance` check from GitHub Actions app 15368. The source commit is a separate input from the workflow revision. Do not dispatch an older source commit as the workflow ref; it may not contain this workflow.

```bash
gh workflow run alpha.yml \
  --repo AmaraNecib/tuari_react_hono \
  --ref main \
  -f source_sha=<full-develop-commit-sha> \
  -f version=1.0.0-alpha.1
```

The Windows build checks the exact source, develop ancestry, and CI acceptance before it installs dependencies or builds. It patches the app version only in the temporary runner checkout, builds the desktop app and portable package, runs the SQLCipher proof and installer smoke test, then transfers the installer, portable ZIP, and checksum manifest to a separate publish job. The publish job rechecks run identity, artifact names, sizes, and hashes. It creates a draft prerelease at the requested source SHA, verifies the created tag and downloaded release assets, then marks the release as a non-latest prerelease and confirms `/releases/latest` did not change.

The Windows installer is unsigned. The installer smoke test checks the portable app process, sidecar health, fresh trial database, and trial license handoff. It does not test the WebView2 UI or install the NSIS installer. The encrypted-database path requires a signed license with the `encrypted_db` entitlement and is not proven by this artifact. The release is a V1 Alpha trial, not completed V1 or production acceptance. No update package or auto-update trust is included.

The run-scoped transfer artifact expires after seven days. The published release is public. Neither is confidential; do not include secrets or customer data.
