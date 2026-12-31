import process from "node:process";

/** Called by the sterile entry before any Portable application import/writer. */
export function installPortableCreationMask(): void {
  if (process.env.TUARI_PORTABLE_RUNTIME === "1" && process.platform !== "win32") {
    process.umask(0o077);
  }
}
