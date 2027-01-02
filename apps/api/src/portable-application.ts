import type { ServerType } from "@hono/node-server";
import type { PortableSession } from "./portable-lease";
import { attachPortableRequestHandler, type PortableListener } from "./portable-listener";
import { createApp } from "./app/create-app";
import { createSupportedInvoiceSettlementAppDependencies } from "./app/fresh-exact-dependencies";
import { createShutdownHandler } from "./app/shutdown";
import { drainPortableWorkers } from "./app/portable-workers";
import { createAppConfig } from "./config";
import { createStartupBackup } from "./modules/backup/backup.scheduler";
import { createRuntimeSink, installRuntimeEvents } from "./infrastructure/observability/runtime-events";

// This whole graph is dynamically evaluated only after private provisioning
// and retained loopback reservation have installed the final environment.
export async function startPortableApplication(session: PortableSession, listener: PortableListener) {
  const eventSink = createRuntimeSink();
  installRuntimeEvents(eventSink);
  const config = createAppConfig(process.env);
  eventSink.emit({ severity: "info", source: "api", message: "database initialization started", lifecycle: true });
  const dependencies = await createSupportedInvoiceSettlementAppDependencies({}, config);
  const app = createApp(dependencies, {
    allowedOrigins: config.allowedOrigins,
    trustProxyHeaders: config.trustProxyHeaders,
    authRateLimitMaxRequests: config.authRateLimitMaxRequests,
  });
  const backup = createStartupBackup(dependencies.backupService);
  const fetch = (request: Request, env: Parameters<typeof app.fetch>[1]) => {
    const response = app.fetch(request, env);
    if (new URL(request.url).pathname === "/health") backup.onHealthServed();
    return response;
  };
  attachPortableRequestHandler(listener, fetch, config.host);
  const server = listener.server as ServerType;
  const shutdown = createShutdownHandler({
    stopServer: () => new Promise<void>((resolve) => {
      listener.server.closeIdleConnections();
      server.close(() => resolve());
    }),
    close: async () => {
      await backup.stop();
      await drainPortableWorkers();
      dependencies.close();
    },
  }, {
    log: (message) => eventSink.emit({ severity: "info", source: "api", message, lifecycle: true }),
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, shutdown);
  session.onParentLoss(shutdown);
  session.announceBound(listener.port);
  backup.onServerListening();
}
