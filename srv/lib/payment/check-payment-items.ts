import type { OpenItem } from '../datasource/types';
import { keyOf } from '../datasource/shared';
import { permissionsFor, type UserScope } from '../authz/scope';
import { AppError } from '../errors';
import type { PaymentRequest } from './parse-payment-request';
import { fromCents } from '../money';

export interface PaymentLine {
  companyCode: string;
  fiscalYear: string;
  accountingDocument: string;
  lineItem: string;
  itemType: OpenItem['itemType'];
  reference: string | null;
  openAmountCents: number; // signed, as SAP has it
  paidAmountCents: number; // signed: negative for a credit memo
  isPartial: boolean;
}

export interface PaymentPlan {
  businessPartner: string;
  companyCode: string;
  currency: string;
  totalCents: number;
  lines: PaymentLine[];
}

export const checkPaymentItems = (
  request: PaymentRequest,
  openItems: OpenItem[], // re-read from the DataSource, already limited to the user's VIEW scope
  scope: UserScope,
  disputedKeys: Set<string>,
): PaymentPlan => {
  const openItemsByKey = new Map(
    openItems.map(
      (openItem) =>
        [
          keyOf(
            openItem.companyCode,
            openItem.fiscalYear,
            openItem.accountingDocument,
            openItem.lineItem,
          ),
          openItem,
        ] as const,
    ),
  );

  // Loop over request.items with their index n. For each:
  const lines: PaymentLine[] = [];
  let businessPartner: string | undefined;
  let companyCode: string | undefined;
  let currency: string | undefined;

  for (const [n, item] of request.items.entries()) {
    const key = keyOf(item.companyCode, item.fiscalYear, item.accountingDocument, item.lineItem);
    const openItem = openItemsByKey.get(key);

    if (openItem === undefined) {
      throw new AppError(
        'ITEM_NOT_FOUND',
        [item.accountingDocument, item.lineItem],
        `items/${String(n)}`,
      );
    }

    if (!permissionsFor(scope, openItem.businessPartner)?.canPay) {
      throw new AppError('NO_PAY_PERMISSION', [openItem.businessPartner], `items/${String(n)}`);
    }

    if (businessPartner === undefined) {
      businessPartner = openItem.businessPartner;
      companyCode = openItem.companyCode;
      currency = openItem.currency;
    } else if (
      openItem.businessPartner !== businessPartner ||
      openItem.companyCode !== companyCode ||
      openItem.currency !== currency
    ) {
      throw new AppError('MIXED_SCOPE', [], `items/${String(n)}`);
    }

    let paidAmountCents: number;
    if (openItem.itemType === 'INVOICE' || openItem.itemType === 'RESIDUAL') {
      if (item.amountCents > openItem.amountCents) {
        throw new AppError(
          'AMOUNT_EXCEEDS_OPEN',
          [openItem.accountingDocument, openItem.lineItem, fromCents(openItem.amountCents)],
          `items/${String(n)}`,
        );
      }
      paidAmountCents = item.amountCents;
    } else {
      if (item.amountCents !== Math.abs(openItem.amountCents)) {
        throw new AppError(
          'PARTIAL_NOT_ALLOWED',
          [openItem.accountingDocument, openItem.lineItem],
          `items/${String(n)}`,
        );
      }
      paidAmountCents = -item.amountCents;
    }

    if (disputedKeys.has(key)) {
      throw new AppError(
        'ITEM_IN_DISPUTE',
        [openItem.accountingDocument, openItem.lineItem],
        `items/${String(n)}`,
      );
    }

    // build the PaymentLine (isPartial = paid !== open)
    lines.push({
      companyCode: openItem.companyCode,
      fiscalYear: openItem.fiscalYear,
      accountingDocument: openItem.accountingDocument,
      lineItem: openItem.lineItem,
      itemType: openItem.itemType,
      reference: openItem.reference,
      openAmountCents: openItem.amountCents,
      paidAmountCents,
      isPartial: paidAmountCents !== openItem.amountCents,
    });
  }

  const totalCents = lines.reduce((sum, line) => sum + line.paidAmountCents, 0);
  if (totalCents <= 0) {
    throw new AppError('TOTAL_NOT_POSITIVE', [], 'items');
  }

  if (businessPartner === undefined || companyCode === undefined || currency === undefined) {
    throw new Error('checkPaymentItems: no items to build a payment plan from');
  }

  // return the plan
  return {
    businessPartner,
    companyCode,
    currency,
    totalCents,
    lines,
  };
};
