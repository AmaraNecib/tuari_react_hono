import { serve, type ServerType } from "@hono/node-server";
import {
  attachPortableRequestHandler,
  reservePortableListener,
  type PortableListener,
} from "./portable-listener";

import { createApp } from "./app/create-app";
import { createSupportedInvoiceSettlementAppDependencies } from "./app/fresh-exact-dependencies";
import { installShutdownHook } from "./app/shutdown";
import { createAppConfig } from "./config";
import { createStartupBackup } from "./modules/backup/backup.scheduler";

import { createRuntimeSink, installRuntimeEvents } from "./infrastructure/observability/runtime-events";

const eventSink = createRuntimeSink();
installRuntimeEvents(eventSink);
let portableListener: PortableListener | undefined;

async function waitForPortableStartupGate() {
  if (process.env.TUARI_PORTABLE_RUNTIME !== "1") return;
  for await (const chunk of process.stdin) {
    if (chunk.length > 0 && chunk[0] === 1) return;
    throw new Error("Portable API startup gate received an invalid signal");
  }
  throw new Error("Portable API parent exited before releasing the startup gate");
}

async function main() {
  await waitForPortableStartupGate();
  eventSink.emit({ severity: "info", source: "api", message: "startup", lifecycle: true });
  // Portable reserves an OS-selected loopback socket before building auth or
  // database dependencies. The same bound socket is handed to Hono below.
  let configSource = process.env;
  if (process.env.TUARI_PORTABLE_RUNTIME === "1") {
    portableListener = await reservePortableListener();
    configSource = {
      ...process.env,
      API_HOST: "127.0.0.1",
      API_PORT: String(portableListener.port),
      BETTER_AUTH_URL: `http://127.0.0.1:${portableListener.port}`,
    };
  }

  // Single validated config — env + optional TUARI_CONFIG_FILE merge. Every
  // consumer (server bind, transport security, dependencies) reads from this
  // one injected AppConfig instead of separate env singletons.
  const config = createAppConfig(configSource);

  // Ordinary startup creates or opens the supported invoice-settlement profile.
  // Unsupported or incompatible databases fail closed; startup never falls back.
  eventSink.emit({ severity: "info", source: "api", message: "database initialization started", lifecycle: true });
  const appDependencies = await createSupportedInvoiceSettlementAppDependencies({}, config);
  eventSink.emit({ severity: "info", source: "api", message: "database initialization complete", lifecycle: true });

  const app = createApp(appDependencies, {
    allowedOrigins: config.allowedOrigins,
    trustProxyHeaders: config.trustProxyHeaders,
    authRateLimitMaxRequests: config.authRateLimitMaxRequests,
  });

  // Daily local backup (#430): the snapshot copies the whole database on a
  // dedicated connection in a worker thread, so it never blocks the event loop
  // or the readiness probe. It is still deferred to a later turn and gated on
  // the first `/health` response so the copy never competes with boot.
  // `createStartupBackup` owns that timing. It never throws, so a failure only
  // shows up on the `backupStatus` read and the app stays usable.
  const startupBackup = createStartupBackup(appDependencies.backupService);

  const fetchRequest = (request: Request, env: Parameters<typeof app.fetch>[1]) => {
    const response = app.fetch(request, env);
    if (new URL(request.url).pathname === "/health") {
      startupBackup.onHealthServed();
    }
    return response;
  };
  let server: ServerType;
  if (portableListener) {
    attachPortableRequestHandler(portableListener, fetchRequest, config.host);
    server = portableListener.server;
    const startupToken = process.env.TUARI_PORTABLE_STARTUP_TOKEN;
    if (!startupToken || !/^[a-fA-F0-9]{32}$/.test(startupToken)) {
      throw new Error("Portable API startup token is missing or invalid");
    }
    console.log(`TUARI_PORTABLE_BOUND_PORT=${portableListener.port}:${startupToken}`);
    console.log(`API listening on http://127.0.0.1:${portableListener.port}`);
    startupBackup.onServerListening();
  } else {
    server = serve(
      {
        fetch: fetchRequest,
        port: config.port,
        hostname: config.host,
      },
      (info) => {
        console.log(`API listening on http://${info.address}:${info.port}`);
        startupBackup.onServerListening();
      },
    );
  }

  // Graceful shutdown (issue #265): stop accepting requests (dropping idle
  // keep-alive connections so close() does not hang on them), then close the
  // shared database connection (better-sqlite3 checkpoints the WAL on
  // last-connection close) before exiting. A force-exit timer guards against
  // a stuck in-flight request keeping the process alive forever.
  installShutdownHook({
    stopServer: () =>
      new Promise<void>((resolve) => {
        // closeIdleConnections is present on the underlying http.Server but
        // not declared on the hono ServerType — guard with a cast.
        (server as unknown as { closeIdleConnections?: () => void }).closeIdleConnections?.()
        server.close(() => resolve())
      }),
    close: appDependencies.close,
  }, {
    log: (message) => {
      eventSink.emit({
        severity: message.startsWith("Failed") || message.startsWith("Shutdown timed out") ? "error" : "info",
        source: "api",
        message,
        lifecycle: true,
      });
      if (eventSink.degraded) {
        try { console.error(message); } catch { /* Shutdown must continue if stderr is unavailable. */ }
      }
    },
  });
}

main().catch((error) => {
  portableListener?.server.close();
  eventSink.emit({ severity: "error", source: "api", message: "startup failed", attributes: { error: error instanceof Error ? error.stack : String(error) } });
  console.error("Failed to start API", error);
  process.exit(1);
});
