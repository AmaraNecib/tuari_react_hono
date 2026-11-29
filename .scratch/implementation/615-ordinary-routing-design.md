# #615 ordinary invoice routing slice

Status: implementation design for the bounded route/navigation task. Base: `8e3799ef545d101231795fc01de1f22f105778c0` on `local/615-validator-e6bbc4d6-r1`. Worktree: `D:/worktrees/tuari_react_hono/t3-b993df79-4180205bff9ed0cb`.

## Scope

Add `/ordinary-invoices` and `/ordinary-invoices/$invoiceId` as owner-facing routes for the existing typed `financial.experimentalInvoices` client. Keep the server-provided `experimentalInvoiceSettlement === true` check as the hard gate before list, detail or payment reads. The old `/experimental/invoices` paths remain compatibility aliases to the same gated view; they do not activate or bypass the capability.

Route the inventory page's ordinary-invoice entry point, ordinary-invoice breadcrumbs/back links, and invoice-source links in settlement UI to the new ordinary paths. Keep `/invoices` and `/invoices/$invoiceId` on the inventory client. Keep invoice identifiers and approved PAID/SETTLED, actual-paid, settled and remaining semantics unchanged. Replace experimental wording on the supported owner-facing read-only view with ordinary invoice wording in English and Arabic.

## Exclusions and verification

No startup/composition, capability, RPC, schema, permission, contract, mutation, financial semantics, backup/recovery, or publication changes. The capability remains fail-closed on both the new routes and legacy aliases. Add failing-first navigation assertions and rendered tests proving the ordinary labels, typed client reads, and explicit-false capability refusal. Run focused web tests, lint, web typecheck and diff checks. This is runtime-routing work and remains on the repository's three-lens review path; no lighter review classification is claimed.
