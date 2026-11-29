import { experimentalInvoiceSettlementSchemaStatements } from "./experimental-invoice-settlement-schema";

const experimentalMarker = "INSERT INTO exact_money_schema VALUES ('invoice_experimental_settlement',2)";
const supportedMarker = "INSERT INTO exact_money_schema VALUES ('invoice_supported_settlement',1)";
if (!experimentalInvoiceSettlementSchemaStatements.includes(experimentalMarker)) throw new Error("Experimental invoice marker anchor missing");

/** Supported profile reuses the reviewed settled table DDL with its own marker. */
export const supportedInvoiceSettlementSchemaStatements: readonly string[] = experimentalInvoiceSettlementSchemaStatements.map(statement =>
  statement === experimentalMarker ? supportedMarker : statement,
);
