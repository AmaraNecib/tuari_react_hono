import type { FinancialClient } from "@tuari/contracts"

import type { NamespaceKeysAreComplete } from "./orpc-client"

type Assert<T extends true> = T

// @ts-expect-error an omitted contract method must make the completeness check false
export type MissingDebtMethodIsRejected = Assert<NamespaceKeysAreComplete<
  FinancialClient["debts"],
  readonly ["summary", "detail"]
>>
