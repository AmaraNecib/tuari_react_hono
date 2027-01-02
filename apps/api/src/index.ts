export {};

// No application, observability or config import may run before Portable LEASED
// and private provisioning. Installed startup retains its own entry.
async function start() {
  if (process.env.TUARI_PORTABLE_RUNTIME !== "1") {
    await import("./installed-entry");
    return;
  }
  const { installPortableCreationMask } = await import("./portable-permissions");
  installPortableCreationMask();
  const { startPortableBootstrap } = await import("./portable-lease");
  const session = await startPortableBootstrap({
    identity: {
      userSidHex: process.env.TUARI_PORTABLE_USER ?? "",
      rootId: process.env.TUARI_PORTABLE_ROOT_ID ?? "",
      token: process.env.TUARI_PORTABLE_STARTUP_TOKEN ?? "",
    },
    input: process.stdin,
    output: process.stdout,
    timeoutMs: 15000,
  });
  const { reservePortableListener } = await import("./portable-listener");
  const listener = await reservePortableListener();
  process.env.API_HOST = "127.0.0.1";
  process.env.API_PORT = String(listener.port);
  process.env.BETTER_AUTH_URL = `http://127.0.0.1:${listener.port}`;
  const { startPortableApplication } = await import("./portable-application");
  await startPortableApplication(session, listener);
}
void start().catch((error: unknown) => {
  console.error("API startup failed", error instanceof Error ? error.message : "unknown failure");
  process.exit(1);
});
