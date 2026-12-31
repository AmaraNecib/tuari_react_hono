// Keep the installed application graph out of Portable bootstrap evaluation.
// Portable is deliberately unavailable until the desktop can supply a retained
// TrustedPortableRoot and complete post-LEASED provisioning. Do not restore the
// legacy one-byte gate or fall through to the installed environment path.
if (process.env.TUARI_PORTABLE_RUNTIME === "1") {
  process.stderr.write("Portable startup unavailable: trusted-root validation and two-phase provisioning are not implemented. No application state was opened.\\n");
  process.exit(1);
}

void import("./installed-entry");
