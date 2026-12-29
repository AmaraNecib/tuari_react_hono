import type { FinancialClient } from "@tuari/contracts"

import { forwardNamespace, type NamespaceKeysAreComplete } from "./orpc-client"

type DebtNamespace = FinancialClient["debts"]
type Assert<T extends true> = T

// @ts-expect-error the type-level completeness check rejects a missing method
export type MissingDebtMethodIsRejected = Assert<NamespaceKeysAreComplete<
  DebtNamespace,
  readonly ["summary", "detail"]
>>

const completeDebtKeys = [
  "summary", "detail", "create", "post", "pay", "correct", "void", "settle",
] as const satisfies readonly (keyof DebtNamespace)[]

export function verifyForwardNamespaceKeyTypes(source: DebtNamespace) {
  forwardNamespace(source, completeDebtKeys)

  // @ts-expect-error literal missing-method tuples cannot satisfy the helper
  forwardNamespace(source, ["summary", "detail"] as const)

  const widenedPartialKeys: readonly (keyof DebtNamespace)[] = ["summary"]
  // @ts-expect-error widened arrays cannot prove that their runtime keys are complete
  forwardNamespace(source, widenedPartialKeys)
}

export function verifyForwardNamespaceUnionTypes(
  source: DebtNamespace,
  completeOrPartialKeys: typeof completeDebtKeys | readonly ["summary", "detail"],
) {
  // @ts-expect-error unions with any incomplete member must be rejected
  forwardNamespace(source, completeOrPartialKeys)
}
