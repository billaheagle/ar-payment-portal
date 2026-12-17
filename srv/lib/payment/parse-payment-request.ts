import { AppError } from '../errors';
import { toCents } from '../money';
import { isUuidV4 } from './references';
import { keyOf } from '../datasource/shared';

const COMPANY_CODE_RE = /^[A-Za-z0-9]{4}$/;
const FISCAL_YEAR_RE = /^[0-9]{4}$/;
const ACCOUNTING_DOCUMENT_RE = /^[0-9]{10}$/;
const LINE_ITEM_RE = /^[0-9]{3}$/;
const MAX_ITEMS = 50;

export interface PaymentItemRequest {
  companyCode: string;
  fiscalYear: string;
  accountingDocument: string;
  lineItem: string;
  amountCents: number; // always positive here; the sign comes later from the item type
}

export interface PaymentRequest {
  idempotencyKey: string;
  items: PaymentItemRequest[];
}

// Reads one key field of items[n]; anything missing or malformed is VALIDATION_FAILED for that row
const readKeyField = (item: object, field: string, pattern: RegExp, n: number): string => {
  const value: unknown = (item as Record<string, unknown>)[field];
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new AppError('VALIDATION_FAILED', [field], `items/${String(n)}`);
  }
  return value;
};

export const parsePaymentRequest = (idempotencyKey: unknown, items: unknown): PaymentRequest => {
  if (typeof idempotencyKey !== 'string' || !isUuidV4(idempotencyKey)) {
    throw new AppError('IDEMPOTENCY_KEY_INVALID', [], 'idempotencyKey');
  }

  if (!Array.isArray(items) || items.length < 1) {
    throw new AppError('ITEMS_REQUIRED', [], 'items');
  }

  if (items.length > MAX_ITEMS) {
    throw new AppError('ITEMS_TOO_MANY', [], 'items');
  }

  const list: unknown[] = items;

  const result: PaymentItemRequest[] = [];
  const seen = new Set<string>();

  for (const [n, item] of list.entries()) {
    if (typeof item !== 'object' || item === null) {
      throw new AppError('VALIDATION_FAILED', ['items'], `items/${String(n)}`);
    }

    const companyCode = readKeyField(item, 'companyCode', COMPANY_CODE_RE, n);
    const fiscalYear = readKeyField(item, 'fiscalYear', FISCAL_YEAR_RE, n);
    const accountingDocument = readKeyField(item, 'accountingDocument', ACCOUNTING_DOCUMENT_RE, n);
    const lineItem = readKeyField(item, 'lineItem', LINE_ITEM_RE, n);

    const amount: unknown = (item as Record<string, unknown>).amount;
    if (typeof amount !== 'string' && typeof amount !== 'number') {
      throw new AppError('AMOUNT_INVALID', [], `items/${String(n)}`);
    }

    let amountCents: number;
    try {
      amountCents = toCents(amount);
    } catch {
      throw new AppError('AMOUNT_INVALID', [], `items/${String(n)}`);
    }

    if (amountCents <= 0) {
      throw new AppError('AMOUNT_INVALID', [], `items/${String(n)}`);
    }

    const key = keyOf(companyCode, fiscalYear, accountingDocument, lineItem);
    if (seen.has(key)) {
      throw new AppError('ITEM_DUPLICATE', [accountingDocument, lineItem], `items/${String(n)}`);
    }
    seen.add(key);

    result.push({ companyCode, fiscalYear, accountingDocument, lineItem, amountCents });
  }

  return { idempotencyKey, items: result };
};
