import { fork, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { createRequire } from "node:module"
import { performance } from "node:perf_hooks"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { expect, test } from "@playwright/test"
import { BOOTSTRAP_SETUP_KEY, bootstrapOrSignIn } from "./helpers/session"

const root = resolve(process.cwd())
const webRoot = resolve(root, "apps/web")
const configFile = resolve(webRoot, "vite.config.ts")
const routeModule = "/src/features/inventory/inventory-exact-page.tsx"
const expectedBuildTarget = ["chrome107", "edge107", "firefox104", "safari16"]
const apiPort = 18438
const webPort = 18437
test.use({ baseURL: `http://127.0.0.1:${webPort}` })
let fixture: Awaited<ReturnType<typeof prepareVite8ProductionSmoke>> | undefined

test.beforeAll(async () => {
  // API startup alone may take 90 seconds; this hook also builds the frontend.
  // Keep the setup budget local so the default CI config applies it too.
  test.setTimeout(180_000)
  fixture = await prepareVite8ProductionSmoke()
})
test.afterAll(async () => {
  await fixture?.close()
})

test("production inventory route loads its lazy chunk only after navigation", async ({ page, baseURL }) => {
  expect(baseURL).toBe(fixture?.webUrl)
  const routeChunkFile = process.env.VITE8_ROUTE_CHUNK
  expect(routeChunkFile, "build capture must identify the inventory module chunk").toBeTruthy()

  const requestedAssets: string[] = []
  const browserErrors: string[] = []
  const failedResponses: string[] = []
  page.on("request", (request) => requestedAssets.push(new URL(request.url()).pathname))
  page.on("pageerror", (error) => browserErrors.push(error.message))
  page.on("response", (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
  })
  page.on("console", (message) => {
    if (message.type() !== "error") return
    const text = message.text()
    // Query observers abort stale dashboard requests when the route unmounts.
    if (text.startsWith("[web oRPC] AbortError: signal is aborted without reason")) return
    browserErrors.push(`${text} (${message.location().url})`)
  })
  await page.route("**/favicon.ico", (route) => route.fulfill({ status: 204, body: "" }))

  const startedAt = performance.now()
  await bootstrapOrSignIn(page)
  await expect(page.getByRole("heading", { name: "لوحة التحكم", exact: true })).toBeVisible()
  await page.waitForLoadState("networkidle")

  const routeAssetPath = `/${routeChunkFile.replace(/^\/+/, "")}`
  expect(
    requestedAssets,
    "the production entry must not fetch the inventory route chunk before navigation",
  ).not.toContain(routeAssetPath)

  const routeChunkResponse = page.waitForResponse(
    (response) => {
      const url = new URL(response.url())
      return url.origin === new URL(fixture!.webUrl).origin && url.pathname === routeAssetPath
    },
    { timeout: 15_000 },
  )
  await page.getByRole("link", { name: "دليل العناصر", exact: true }).click()
  await expect(page).toHaveURL(/\/inventory$/)
  await expect(page.getByRole("heading", { name: "المخزون والمشتريات", exact: true })).toBeVisible()
  expect(new URL(page.url()).origin).toBe(new URL(fixture!.webUrl).origin)

  const loadedRouteChunk = await routeChunkResponse
  expect(loadedRouteChunk.status()).toBe(200)
  expect(requestedAssets).toContain(routeAssetPath)
  expect(browserErrors, "the production route must render without JavaScript console errors").toEqual([])
  expect(failedResponses, "the production page must not receive HTTP errors").toEqual([])

  console.log(
    `PASS target=${expectedBuildTarget.join(",")} routeChunk=${routeChunkFile} ` +
      `initialFetch=absent navigationFetch=${loadedRouteChunk.status()} ` +
      `route=inventory durationMs=${Math.round(performance.now() - startedAt)}`,
  )
})

// Keep production build metadata and runtime wiring local to this one-case
// proof. The Playwright page uses the real app/API login against a fresh test DB.
export async function prepareVite8ProductionSmoke() {
  const webRequire = createRequire(resolve(webRoot, "package.json"))
  const { build, preview, resolveConfig } = await import(pathToFileURL(webRequire.resolve("vite")).href)
  await assertPortAvailable(apiPort)
  await assertPortAvailable(webPort)
  const apiUrl = `http://127.0.0.1:${apiPort}`
  const webUrl = `http://127.0.0.1:${webPort}`
  const previousEnv = new Map<string, string | undefined>()
  const setEnv = (name: string, value: string) => {
    previousEnv.set(name, process.env[name])
    process.env[name] = value
  }
  const unsetEnv = (name: string) => {
    previousEnv.set(name, process.env[name])
    delete process.env[name]
  }
  let managedApi: ChildProcess | undefined
  let previewServer: Awaited<ReturnType<typeof preview>> | undefined
  const databasePath = resolve(root, "apps/api/data", `tuari.vite8-production-${randomUUID()}.sqlite`)
  if (existsSync(databasePath)) throw new Error(`Refusing to reuse synthetic database ${databasePath}`)
  mkdirSync(resolve(root, "apps/api/data"), { recursive: true })
  const outDir = mkdtempSync(join(tmpdir(), "tuari-vite8-production-"))
  const close = async () => {
    try {
      if (previewServer) await previewServer.close()
    } finally {
      try {
        if (managedApi) await stopSyntheticApi(managedApi)
      } finally {
        try {
          rmSync(outDir, { recursive: true, force: true })
        } finally {
          for (const [name, value] of previousEnv) {
            if (value === undefined) delete process.env[name]
            else process.env[name] = value
          }
        }
      }
    }
  }
  try {
    setEnv("E2E_API_MANAGED", "1")
    setEnv("API_HOST", "127.0.0.1")
    setEnv("API_PORT", String(apiPort))
    setEnv("WEB_PORT", String(webPort))
    setEnv("VITE_API_URL", apiUrl)
    setEnv("BETTER_AUTH_URL", apiUrl)
    setEnv("BETTER_AUTH_SECRET", "vite8-production-smoke-secret-0123456789")
    setEnv("BOOTSTRAP_SETUP_KEY", BOOTSTRAP_SETUP_KEY)
    setEnv("TUARI_LICENSE_STATUS", "trial")
    setEnv("ALLOWED_ORIGINS", webUrl)
    const configPath = resolve(root, ".scratch/reviews/vite8/smoke-config.json")
    setEnv("TUARI_CONFIG_FILE", configPath)
    setEnv("E2E_TUARI_CONFIG_FILE", configPath)
    unsetEnv("AUTH_DB_PATH")
    unsetEnv("DATABASE_URL")
    setEnv("APP_DB_PATH", databasePath)
    managedApi = await startSyntheticApi(databasePath)

    const resolved = await resolveConfig({ root: webRoot, configFile }, "build")
    expect(resolved.build.target).toEqual(expectedBuildTarget)

    const capturedChunks: Array<{
      name: string
      fileName: string
      isEntry: boolean
      imports: string[]
      dynamicImports: string[]
      modules: string[]
    }> = []
    await build({
      root: webRoot,
      configFile,
      build: { outDir },
      plugins: [{
        name: "capture-vite8-production-route-graph",
        generateBundle(_options, bundle) {
          for (const output of Object.values(bundle)) {
            if (output.type === "chunk") {
              capturedChunks.push({
                name: output.name,
                fileName: output.fileName,
                isEntry: output.isEntry,
                imports: output.imports,
                dynamicImports: output.dynamicImports,
                modules: Object.keys(output.modules),
              })
            }
          }
        },
      }],
    })

    const normalizeModuleId = (id: string) => id.replaceAll("\\", "/")
    const routeChunk = capturedChunks.find((chunk) =>
      chunk.modules.some((id) => normalizeModuleId(id).endsWith(routeModule)),
    )
    expect(routeChunk, "the production bundle must contain the inventory module").toBeDefined()
    const entryChunk = capturedChunks.find((chunk) => chunk.isEntry && chunk.name === "index")
    expect(entryChunk, "the production bundle must contain the app entry").toBeDefined()
    const byFileName = new Map(capturedChunks.map((chunk) => [chunk.fileName, chunk]))
    const staticClosure = new Set<string>()
    const visitStatic = (fileName: string) => {
      if (staticClosure.has(fileName)) return
      staticClosure.add(fileName)
      for (const imported of byFileName.get(fileName)?.imports ?? []) visitStatic(imported)
    }
    visitStatic(entryChunk!.fileName)
    expect(
      staticClosure.has(routeChunk!.fileName),
      "the inventory module must stay outside the initial app's static import closure",
    ).toBe(false)

    const dynamicallyReached = new Set<string>()
    const visitAll = (fileName: string) => {
      if (dynamicallyReached.has(fileName)) return
      dynamicallyReached.add(fileName)
      const chunk = byFileName.get(fileName)
      for (const imported of [...(chunk?.imports ?? []), ...(chunk?.dynamicImports ?? [])]) visitAll(imported)
    }
    visitAll(entryChunk!.fileName)
    expect(dynamicallyReached.has(routeChunk!.fileName)).toBe(true)
    setEnv("VITE8_ROUTE_CHUNK", routeChunk!.fileName)

    previewServer = await preview({
      root: webRoot,
      configFile,
      build: { outDir },
      preview: { host: "127.0.0.1", port: webPort, strictPort: true },
    })
    expect(previewServer.httpServer.listening).toBe(true)
    const ready = await fetch(webUrl)
    expect(ready.status).toBe(200)
    return { webUrl, close }
  } catch (error) {
    await close()
    throw error
  }
}

async function startSyntheticApi(databasePath: string) {
  const apiRoot = resolve(root, "apps/api")
  const apiRequire = createRequire(resolve(apiRoot, "package.json"))
  const child = fork(resolve(root, "tests/e2e/helpers/managed-api-entry.mts"), [], {
    cwd: apiRoot,
    execArgv: ["--import", pathToFileURL(apiRequire.resolve("tsx")).href],
    env: { ...process.env, E2E_API_MANAGED: "1", APP_DB_PATH: databasePath },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  })
  try {
    await new Promise<void>((resolveReady, reject) => {
      const timer = setTimeout(() => reject(new Error("Synthetic API startup exceeded 90 seconds")), 90_000)
      child.once("error", (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once("exit", (code) => {
        clearTimeout(timer)
        reject(new Error(`Synthetic API exited before ready with code ${code}`))
      })
      child.once("message", (message: unknown) => {
        clearTimeout(timer)
        const ready = message as { ready?: boolean; pid?: number; database?: string }
        if (ready.ready && ready.pid === child.pid && ready.database === databasePath) resolveReady()
        else reject(new Error("Synthetic API readiness identity did not match its owned child and database"))
      })
    })
    return child
  } catch (error) {
    if (child.exitCode === null) {
      child.kill()
      await new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()))
    }
    throw error
  }
}

async function stopSyntheticApi(child: ChildProcess) {
  if (child.exitCode !== null) {
    if (child.exitCode !== 0) throw new Error(`Synthetic API exited ${child.exitCode}`)
    return
  }
  if (!child.connected) throw new Error("Synthetic API IPC closed before owned shutdown")
  await new Promise<void>((resolveExit, reject) => {
    const timer = setTimeout(() => reject(new Error(`Synthetic API ${child.pid} did not stop within 15 seconds`)), 15_000)
    child.once("exit", (code) => {
      clearTimeout(timer)
      if (code === 0) resolveExit()
      else reject(new Error(`Synthetic API exited with code ${code}`))
    })
    child.send("close")
  })
}

async function assertPortAvailable(port: number) {
  const net = await import("node:net")
  const server = net.createServer()
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolveListen)
  })
  await new Promise<void>((resolveClose, reject) => {
    server.close((error) => error ? reject(error) : resolveClose())
  })
}
