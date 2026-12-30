import { afterEach, describe, expect, it } from "vitest";

import {
  attachPortableRequestHandler,
  reservePortableListener,
  type PortableListener,
} from "./portable-listener";

const listeners: PortableListener[] = [];
afterEach(async () => {
  await Promise.all(listeners.splice(0).map(({ server }) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe("Portable listener", () => {
  it("retains distinct OS-selected loopback sockets and serves through the owned socket", async () => {
    const first = await reservePortableListener();
    const second = await reservePortableListener();
    listeners.push(first, second);
    expect(first.port).toBeGreaterThan(0);
    expect(second.port).toBeGreaterThan(0);
    expect(first.port).not.toBe(second.port);

    attachPortableRequestHandler(first, () => new Response("first-root", { status: 200 }), "127.0.0.1");
    attachPortableRequestHandler(second, () => new Response("second-root", { status: 200 }), "127.0.0.1");
    const [firstResponse, secondResponse] = await Promise.all([
      fetch(`http://127.0.0.1:${first.port}/health`),
      fetch(`http://127.0.0.1:${second.port}/health`),
    ]);
    expect(await firstResponse.text()).toBe("first-root");
    expect(await secondResponse.text()).toBe("second-root");
  });
});
