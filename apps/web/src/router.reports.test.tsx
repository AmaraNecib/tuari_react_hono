// @vitest-environment jsdom
import type { ReactNode } from "react"
import { cleanup, render, screen } from "@testing-library/react"
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router"
import { afterEach, expect, it, vi } from "vitest"
import { router } from "@/router"

vi.mock("@/providers/app-providers", () => ({ AppProviders: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock("@/features/app-shell/home-view", () => ({
  HomeView: (props: Record<string, unknown>) => <output data-testid="home-view-props">{JSON.stringify(props)}</output>,
}))

afterEach(cleanup)

it("mounts the reports workspace from a direct URL", async () => {
  const instance = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: ["/reports"] }),
    defaultNotFoundComponent: router.options.defaultNotFoundComponent,
  })

  render(<RouterProvider router={instance} />)

  const props = JSON.parse((await screen.findByTestId("home-view-props")).textContent!) as Record<string, unknown>
  expect(props).toEqual({ page: "reports" })
})
