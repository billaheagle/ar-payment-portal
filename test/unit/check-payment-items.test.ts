import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PartnerPermission, UserScope } from '../../srv/lib/authz/scope';
import { keyOf } from '../../srv/lib/datasource/shared';
import type { OpenItem } from '../../srv/lib/datasource/types';
import { AppError, type ErrorCode } from '../../srv/lib/errors';
import { checkPaymentItems } from '../../srv/lib/payment/check-payment-items';
import type {
  PaymentItemRequest,
  PaymentRequest,
} from '../../srv/lib/payment/parse-payment-request';

const baseItem = (overrides: Partial<OpenItem> = {}): OpenItem => ({
  companyCode: '1010',
  fiscalYear: '2026',
  accountingDocument: '1800000001',
  lineItem: '001',
  businessPartner: '1000001',
  businessPartnerName: 'ACME GmbH',
  itemType: 'INVOICE',
  billingDocument: '90000001',
  reference: 'INV-2026-0001',
  invoiceReference: null,
  postingDate: '2026-09-01',
  documentDate: '2026-09-01',
  netDueDate: '2026-10-01',
  amountCents: 120000,
  currency: 'EUR',
  ...overrides,
});

// Open items as the DataSource would return them
const invoice = baseItem(); // 1200.00 EUR, BP 1000001
const partlyPaidInvoice = baseItem({
  accountingDocument: '1800000002',
  reference: 'INV-2026-0002',
  amountCents: 85050,
});
const creditMemo = baseItem({
  accountingDocument: '1800000004',
  itemType: 'CREDIT_MEMO',
  reference: 'CM-2026-0001',
  amountCents: -15000,
});
const otherCurrency = baseItem({ accountingDocument: '1800000010', currency: 'USD' });
const otherCompanyCode = baseItem({ accountingDocument: '1800000011', companyCode: '1710' });
const otherPartner = baseItem({ accountingDocument: '1800000012', businessPartner: '1000003' });
const viewOnlyItem = baseItem({ accountingDocument: '1800000007', businessPartner: '1000002' });

const OPEN_ITEMS = [
  invoice,
  partlyPaidInvoice,
  creditMemo,
  otherCurrency,
  otherCompanyCode,
  otherPartner,
  viewOnlyItem,
];

const permission = (businessPartner: string, canPay: boolean): PartnerPermission => ({
  businessPartner,
  canView: true,
  canPay,
  canDispute: canPay,
});

const SCOPE: UserScope = [
  permission('1000001', true),
  permission('1000002', false), // view only
  permission('1000003', true),
];

const NO_DISPUTES = new Set<string>();

// One requested line for an open item, with the amount the customer typed (always positive)
const pay = (item: OpenItem, amountCents: number): PaymentItemRequest => ({
  companyCode: item.companyCode,
  fiscalYear: item.fiscalYear,
  accountingDocument: item.accountingDocument,
  lineItem: item.lineItem,
  amountCents,
});

const request = (...items: PaymentItemRequest[]): PaymentRequest => ({
  idempotencyKey: '3f1c2a4e-8b7d-4c6e-9a1b-2d3e4f5a6b7c',
  items,
});

const keyOfItem = (item: OpenItem): string =>
  keyOf(item.companyCode, item.fiscalYear, item.accountingDocument, item.lineItem);

const expectAppError = (
  fn: () => unknown,
  code: ErrorCode,
  target: string,
  args?: (string | number)[],
): void => {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof AppError, 'throws an AppError');
    assert.equal(err.code, code);
    assert.equal(err.target, target);
    if (args) assert.deepEqual(err.args, args);
    return true;
  });
};

describe('checkPaymentItems (spec 7.3 steps 6–10)', () => {
  it('builds the plan for a partial invoice plus a credit memo (AT-07)', () => {
    const plan = checkPaymentItems(
      request(pay(partlyPaidInvoice, 50000), pay(creditMemo, 15000)),
      OPEN_ITEMS,
      SCOPE,
      NO_DISPUTES,
    );

    assert.deepEqual(plan, {
      businessPartner: '1000001',
      companyCode: '1010',
      currency: 'EUR',
      totalCents: 35000,
      lines: [
        {
          companyCode: '1010',
          fiscalYear: '2026',
          accountingDocument: '1800000002',
          lineItem: '001',
          itemType: 'INVOICE',
          reference: 'INV-2026-0002',
          openAmountCents: 85050,
          paidAmountCents: 50000,
          isPartial: true,
        },
        {
          companyCode: '1010',
          fiscalYear: '2026',
          accountingDocument: '1800000004',
          lineItem: '001',
          itemType: 'CREDIT_MEMO',
          reference: 'CM-2026-0001',
          openAmountCents: -15000,
          paidAmountCents: -15000,
          isPartial: false,
        },
      ],
    });
  });

  it('marks a fully paid invoice as not partial', () => {
    const plan = checkPaymentItems(request(pay(invoice, 120000)), OPEN_ITEMS, SCOPE, NO_DISPUTES);
    assert.equal(plan.lines[0]?.isPartial, false);
    assert.equal(plan.totalCents, 120000);
  });

  it('rejects an item that is not in the open items (BR-11)', () => {
    const missing = baseItem({ accountingDocument: '1899999999' });
    expectAppError(
      () =>
        checkPaymentItems(
          request(pay(invoice, 100), pay(missing, 100)),
          OPEN_ITEMS,
          SCOPE,
          NO_DISPUTES,
        ),
      'ITEM_NOT_FOUND',
      'items/1',
      ['1899999999', '001'],
    );
  });

  it('rejects an item of a business partner the user may only view (BR-11)', () => {
    expectAppError(
      () => checkPaymentItems(request(pay(viewOnlyItem, 100)), OPEN_ITEMS, SCOPE, NO_DISPUTES),
      'NO_PAY_PERMISSION',
      'items/0',
      ['1000002'],
    );
  });

  it('rejects items that differ in only one of business partner, company code or currency (BR-07)', () => {
    for (const other of [otherPartner, otherCompanyCode, otherCurrency]) {
      expectAppError(
        () =>
          checkPaymentItems(
            request(pay(invoice, 100), pay(other, 100)),
            OPEN_ITEMS,
            SCOPE,
            NO_DISPUTES,
          ),
        'MIXED_SCOPE',
        'items/1',
      );
    }
  });

  it('accepts exactly the open amount and rejects one cent more (BR-08)', () => {
    assert.doesNotThrow(() =>
      checkPaymentItems(request(pay(invoice, 120000)), OPEN_ITEMS, SCOPE, NO_DISPUTES),
    );
    expectAppError(
      () => checkPaymentItems(request(pay(invoice, 120001)), OPEN_ITEMS, SCOPE, NO_DISPUTES),
      'AMOUNT_EXCEEDS_OPEN',
      'items/0',
      ['1800000001', '001', '1200.00'],
    );
  });

  it('rejects a partial credit memo (BR-09)', () => {
    expectAppError(
      () =>
        checkPaymentItems(
          request(pay(invoice, 50000), pay(creditMemo, 10000)),
          OPEN_ITEMS,
          SCOPE,
          NO_DISPUTES,
        ),
      'PARTIAL_NOT_ALLOWED',
      'items/1',
      ['1800000004', '001'],
    );
  });

  it('rejects a payment whose total is not positive (BR-10, AT-13)', () => {
    expectAppError(
      () => checkPaymentItems(request(pay(creditMemo, 15000)), OPEN_ITEMS, SCOPE, NO_DISPUTES),
      'TOTAL_NOT_POSITIVE',
      'items',
    );
  });

  it('rejects an item with an open dispute (BR-11)', () => {
    expectAppError(
      () =>
        checkPaymentItems(
          request(pay(invoice, 100)),
          OPEN_ITEMS,
          SCOPE,
          new Set([keyOfItem(invoice)]),
        ),
      'ITEM_IN_DISPUTE',
      'items/0',
      ['1800000001', '001'],
    );
  });

  it('reports the missing permission before the dispute (order of spec 7.3)', () => {
    expectAppError(
      () =>
        checkPaymentItems(
          request(pay(viewOnlyItem, 100)),
          OPEN_ITEMS,
          SCOPE,
          new Set([keyOfItem(viewOnlyItem)]),
        ),
      'NO_PAY_PERMISSION',
      'items/0',
    );
  });
});
