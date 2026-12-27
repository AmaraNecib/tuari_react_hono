import type { ComponentProps } from "react"

import { Link } from "@tanstack/react-router"

type WorkspaceTabSearch = { tab: string }
export type EmployeeEarningReturnTo = "employee-finance" | "salaries"
type EmployeeEarningSearch = { returnTo: EmployeeEarningReturnTo }

export type WorkspaceRouteTarget =
  | { to: "/" }
  | { to: "/employees" }
  | { to: "/employees/create" }
  | { to: "/employees/$employeeId"; params: { employeeId: string }; search?: WorkspaceTabSearch }
  | { to: "/employees/$employeeId/edit"; params: { employeeId: string } }
  | { to: "/employees/$employeeId/earnings/new"; params: { employeeId: string }; search?: EmployeeEarningSearch }
  | { to: "/debts" }
  | { to: "/debts/create" }
  | { to: "/expenses" }
  | { to: "/reports" }
  | { to: "/externals" }
  | { to: "/externals/create" }
  | { to: "/externals/$externalId"; params: { externalId: string } }
  | { to: "/projects" }
  | { to: "/projects/create" }
  | { to: "/projects/$projectId"; params: { projectId: string }; search?: WorkspaceTabSearch }
  | { to: "/projects/$projectId/edit"; params: { projectId: string } }
  | { to: "/salaries"; search?: { tab: "recent" | "workers" | "earnings"; page?: number; pageSize?: number } }
  | { to: "/warehouses" }
  | { to: "/warehouses/create" }
  | { to: "/warehouses/$warehouseId"; params: { warehouseId: string }; search?: WorkspaceTabSearch }
  | { to: "/warehouses/$warehouseId/edit"; params: { warehouseId: string } }
  | { to: "/inventory" }
  | { to: "/invoices" }
  | { to: "/invoices/create" }
  | { to: "/invoices/$invoiceId"; params: { invoiceId: string } }
  | { to: "/ordinary-invoices" }
  | { to: "/ordinary-invoices/$invoiceId"; params: { invoiceId: string } }
  | { to: "/experimental/invoices" }
  | { to: "/experimental/invoices/$invoiceId"; params: { invoiceId: string } }
  | { to: "/outbound-transfers" }
  | { to: "/outbound-transfers/create" }
  | { to: "/outbound-transfers/create-v2" }
  | { to: "/transfer-history" }
  | { to: "/transactions" }
  | { to: "/roles" }
  | { to: "/settings" }

type InternalWorkspaceRouteTarget = {
  to: never
  params?: never
  search?: never
}

type WorkspaceLinkProps = Omit<ComponentProps<typeof Link>, "to" | "params" | "search" | "target"> & {
  target: WorkspaceRouteTarget
}

/** Route path builders for workspace pages. */
export const workspaceRoutes = {
  dashboard: (): WorkspaceRouteTarget => ({ to: "/" }),
  employees: (): WorkspaceRouteTarget => ({ to: "/employees" }),
  employeeCreate: (): WorkspaceRouteTarget => ({ to: "/employees/create" }),
  employeeDetails: (employeeId: string): WorkspaceRouteTarget => ({
    to: "/employees/$employeeId",
    params: { employeeId },
  }),
  employeeEdit: (employeeId: string): WorkspaceRouteTarget => ({
    to: "/employees/$employeeId/edit",
    params: { employeeId },
  }),
  employeeEarningCreate: (employeeId: string, returnTo: EmployeeEarningReturnTo): WorkspaceRouteTarget => ({
    to: "/employees/$employeeId/earnings/new",
    params: { employeeId },
    search: { returnTo },
  }),
  employeeTab: (employeeId: string, tab: string): WorkspaceRouteTarget => ({
    to: "/employees/$employeeId",
    params: { employeeId },
    search: { tab },
  }),
  debts: (): WorkspaceRouteTarget => ({ to: "/debts" }),
  debtCreate: (): WorkspaceRouteTarget => ({ to: "/debts/create" }),
  expenses: (): WorkspaceRouteTarget => ({ to: "/expenses" }),
  reports: (): WorkspaceRouteTarget => ({ to: "/reports" }),
  externals: (): WorkspaceRouteTarget => ({ to: "/externals" }),
  externalCreate: (): WorkspaceRouteTarget => ({ to: "/externals/create" }),
  externalDetails: (externalId: string): WorkspaceRouteTarget => ({
    to: "/externals/$externalId",
    params: { externalId },
  }),
  projects: (): WorkspaceRouteTarget => ({ to: "/projects" }),
  projectCreate: (): WorkspaceRouteTarget => ({ to: "/projects/create" }),
  projectDetails: (projectId: string): WorkspaceRouteTarget => ({
    to: "/projects/$projectId",
    params: { projectId },
  }),
  projectEdit: (projectId: string): WorkspaceRouteTarget => ({
    to: "/projects/$projectId/edit",
    params: { projectId },
  }),
  projectTab: (projectId: string, tab: string): WorkspaceRouteTarget => ({
    to: "/projects/$projectId",
    params: { projectId },
    search: { tab },
  }),
  salaries: (): WorkspaceRouteTarget => ({ to: "/salaries" }),
  salaryEarnings: (): WorkspaceRouteTarget => ({ to: "/salaries", search: { tab: "earnings", page: 1, pageSize: 10 } }),
  salaryWorkers: (): WorkspaceRouteTarget => ({ to: "/salaries", search: { tab: "workers", page: 1, pageSize: 10 } }),
  warehouses: (): WorkspaceRouteTarget => ({ to: "/warehouses" }),
  warehouseCreate: (): WorkspaceRouteTarget => ({ to: "/warehouses/create" }),
  inventory: (): WorkspaceRouteTarget => ({ to: "/inventory" }),
  invoices: (): WorkspaceRouteTarget => ({ to: "/invoices" }),
  invoiceCreate: (): WorkspaceRouteTarget => ({ to: "/invoices/create" }),
  invoiceDetails: (invoiceId: string): WorkspaceRouteTarget => ({ to: "/invoices/$invoiceId", params: { invoiceId } }),
  ordinaryInvoices: (): WorkspaceRouteTarget => ({ to: "/ordinary-invoices" }),
  ordinaryInvoiceDetails: (invoiceId: string): WorkspaceRouteTarget => ({ to: "/ordinary-invoices/$invoiceId", params: { invoiceId } }),
  experimentalInvoices: (): WorkspaceRouteTarget => ({ to: "/experimental/invoices" }),
  experimentalInvoiceDetails: (invoiceId: string): WorkspaceRouteTarget => ({ to: "/experimental/invoices/$invoiceId", params: { invoiceId } }),
  outboundTransfers: (): WorkspaceRouteTarget => ({ to: "/outbound-transfers" }),
  outboundTransferCreate: (): WorkspaceRouteTarget => ({ to: "/outbound-transfers/create" }),
  outboundTransferCreateV2: (): WorkspaceRouteTarget => ({ to: "/outbound-transfers/create-v2" }),
  transferHistory: (): WorkspaceRouteTarget => ({ to: "/transfer-history" }),
  warehouseDetails: (warehouseId: string): WorkspaceRouteTarget => ({
    to: "/warehouses/$warehouseId",
    params: { warehouseId },
  }),
  warehouseEdit: (warehouseId: string): WorkspaceRouteTarget => ({
    to: "/warehouses/$warehouseId/edit",
    params: { warehouseId },
  }),
  warehouseTab: (warehouseId: string, tab: string): WorkspaceRouteTarget => ({
    to: "/warehouses/$warehouseId",
    params: { warehouseId },
    search: { tab },
  }),
  transactions: (): WorkspaceRouteTarget => ({ to: "/transactions" }),
  roles: (): WorkspaceRouteTarget => ({ to: "/roles" }),
  settings: (): WorkspaceRouteTarget => ({ to: "/settings" }),
} as const

function castWorkspaceRouteTarget(target: WorkspaceRouteTarget): InternalWorkspaceRouteTarget {
  return target as never
}

/**
 * getWorkspaceLinkProps(target component.
 */
export function getWorkspaceLinkProps(target: WorkspaceRouteTarget) {
/**
 * createWorkspaceNavigator(navigate component.
 */
  return castWorkspaceRouteTarget(target)
/**
 * navigateToWorkspaceRoute( component.
 */
}

export function createWorkspaceNavigator(navigate: (options: InternalWorkspaceRouteTarget) => unknown) {
  return (target: WorkspaceRouteTarget) => navigate(castWorkspaceRouteTarget(target))
}

export function navigateToWorkspaceRoute(
  navigate: (options: InternalWorkspaceRouteTarget) => unknown,
/**
 * WorkspaceLink({ target, ...props } component.
 */
  target: WorkspaceRouteTarget,
) {
  return createWorkspaceNavigator(navigate)(target)
}

/** Navigation link component for workspace routes. */
/**
 * @description Component
 */
export function WorkspaceLink({ target, ...props }: WorkspaceLinkProps) {
  return <Link {...props} {...getWorkspaceLinkProps(target)} />
}
