import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AppError, type ErrorCode } from '../../srv/lib/errors';
import { parsePaymentRequest } from '../../srv/lib/payment/parse-payment-request';

const KEY = '3f1c2a4e-8b7d-4c6e-9a1b-2d3e4f5a6b7c'; // a valid UUID v4

const item = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  companyCode: '1010',
  fiscalYear: '2026',
  accountingDocument: '1800000002',
  lineItem: '001',
  amount: '500.00',
  ...overrides,
});

// `count` distinct valid items
const items = (count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, i) => item({ accountingDocument: String(1800000000 + i) }));

// Checks the error class, the catalog code and the target (and the args when given)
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

describe('parsePaymentRequest (spec 7.3 steps 1–2)', () => {
  it('parses a valid request into cents', () => {
    const result = parsePaymentRequest(KEY, [
      item(),
      item({ accountingDocument: '1800000004', amount: 150 }),
    ]);

    assert.deepEqual(result, {
      idempotencyKey: KEY,
      items: [
        {
          companyCode: '1010',
          fiscalYear: '2026',
          accountingDocument: '1800000002',
          lineItem: '001',
          amountCents: 50000,
        },
        {
          companyCode: '1010',
          fiscalYear: '2026',
          accountingDocument: '1800000004',
          lineItem: '001',
          amountCents: 15000,
        },
      ],
    });
  });

  it('rejects an idempotency key that is not a UUID v4 (BR-12)', () => {
    const uuidV1 = 'c232ab00-9414-11ec-b3c8-9f6bdeced846';
    for (const key of ['abc', 123, undefined, uuidV1]) {
      expectAppError(
        () => parsePaymentRequest(key, [item()]),
        'IDEMPOTENCY_KEY_INVALID',
        'idempotencyKey',
      );
    }
  });

  it('requires 1 to 50 items (BR-06)', () => {
    for (const value of [undefined, {}, []]) {
      expectAppError(() => parsePaymentRequest(KEY, value), 'ITEMS_REQUIRED', 'items');
    }
    expectAppError(() => parsePaymentRequest(KEY, items(51)), 'ITEMS_TOO_MANY', 'items');
    assert.doesNotThrow(() => parsePaymentRequest(KEY, items(50)));
  });

  it('rejects an item that is not an object', () => {
    for (const value of [null, 'x']) {
      expectAppError(() => parsePaymentRequest(KEY, [value]), 'VALIDATION_FAILED', 'items/0');
    }
  });

  it('rejects malformed key fields and points at the row', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ companyCode: '101' }, 'companyCode'],
      [{ fiscalYear: '26' }, 'fiscalYear'],
      [{ accountingDocument: '18000' }, 'accountingDocument'],
      [{ lineItem: '1' }, 'lineItem'],
      [{ lineItem: undefined }, 'lineItem'],
    ];
    for (const [overrides, field] of cases) {
      // the bad item is second, so the target must name index 1
      expectAppError(
        () => parsePaymentRequest(KEY, [item(), item(overrides)]),
        'VALIDATION_FAILED',
        'items/1',
        [field],
      );
    }
  });

  it('rejects invalid amounts (BR-08)', () => {
    for (const amount of [undefined, null, '10.005', 'abc', 0, '0.00', '-1.00', -1]) {
      expectAppError(
        () => parsePaymentRequest(KEY, [item({ amount })]),
        'AMOUNT_INVALID',
        'items/0',
      );
    }
  });

  it('rejects a duplicate item and points at the second one', () => {
    expectAppError(
      () => parsePaymentRequest(KEY, [item(), item({ amount: '1.00' })]),
      'ITEM_DUPLICATE',
      'items/1',
      ['1800000002', '001'],
    );
  });
});
