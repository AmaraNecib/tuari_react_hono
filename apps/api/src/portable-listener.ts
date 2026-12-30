import {
  getRequestListener,
  type Http2Bindings,
  type HttpBindings,
} from "@hono/node-server";
import { createServer, type Server } from "node:http";

type PortableFetch = (
  request: Request,
  env: HttpBindings | Http2Bindings,
) => Promise<unknown> | unknown;

export type PortableListener = {
  port: number;
  server: Server;
};

export async function reservePortableListener(): Promise<PortableListener> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
    server.close();
    throw new Error("Portable API did not receive a loopback socket address");
  }
  return { port: address.port, server };
}

export function attachPortableRequestHandler(
  listener: PortableListener,
  fetch: PortableFetch,
  hostname: string,
): void {
  listener.server.on("request", getRequestListener(fetch, { hostname }));
}
