import { afterEach, expect, it, vi } from "vitest"

import { getAuthClient } from "./auth-client"

vi.mock("./runtime-config", () => ({ resolveApiBaseUrl: () => "http://127.0.0.1:4318" }))

afterEach(() => vi.unstubAllGlobals())

it("sends phone sign-in through the real auth client", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ token: "fixture-session" }))
  vi.stubGlobal("fetch", fetch)

  const result = await getAuthClient().signIn.phoneNumber({
    phoneNumber: "0550000000",
    password: "fixture-only",
  })

  expect(fetch).toHaveBeenCalledTimes(1)
  const [input, init] = fetch.mock.calls[0]!
  const request = new Request(input, init)
  expect(request.url).toBe("http://127.0.0.1:4318/api/auth/sign-in/phone-number")
  expect(request.method).toBe("POST")
  await expect(request.json()).resolves.toEqual({ phoneNumber: "0550000000", password: "fixture-only" })
  expect(result.error).toBeNull()
  expect(result.data).toMatchObject({ token: "fixture-session" })
})
