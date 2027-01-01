import { z } from 'zod';

const symbol = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/);
const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const positive = z.string().max(64).regex(/^\d+(?:\.\d+)?$/).refine(value => Number(value) > 0);
const timestamp = z.iso.datetime({ offset: true });
const integer = z.int().nonnegative();
const invoiceStatus = z.enum(['created', 'paid', 'canceled']);
const withdrawalStatus = z.enum(['pending', 'completed', 'rejected']);
const asset = { currency: z.string(), net: z.string().nullable() };

export const financeInput = z.strictObject({
  action: z.enum(['balance', 'transactions', 'withdrawals', 'invoices', 'fees']),
  from: timestamp.optional().describe('Inclusive ISO timestamp'),
  to: timestamp.optional().describe('Exclusive ISO timestamp'),
  status: z.enum([...invoiceStatus.options, ...withdrawalStatus.options]).optional(),
  limit: z.int().min(1).max(500).optional(),
  offset: integer.optional(),
}).refine(query => {
  if (query.from && query.to && Date.parse(query.from) >= Date.parse(query.to)) return false;
  if (query.action === 'balance' || query.action === 'fees') return Object.keys(query).length === 1;
  if (!query.status) return true;
  if (query.action === 'invoices') return invoiceStatus.safeParse(query.status).success;
  return query.action === 'withdrawals' && withdrawalStatus.safeParse(query.status).success;
}, 'Check date range and filters for this action');

const project = { status: z.literal(1), project_id: z.string().min(1) };
const page = { ...project, limit: integer, offset: integer, total: integer, next_offset: integer.nullable() };
const band = z.object({
  percent: decimal.nullable(), min_amount: decimal.nullable(), min_currency: z.string().nullable(),
  charged_to: z.enum(['project', 'payer']),
}).nullable();
const cost = z.object({ percent: decimal, fixed: decimal.nullable(), network_fee: z.string().optional() });

export const financeOutput = z.discriminatedUnion('action', [
  z.object({
    ...project, action: z.literal('balance'), calculated_at: timestamp, total_usd: decimal,
    unpriced_currencies: z.array(z.string()),
    balances: z.array(z.object({
      ...asset, available: decimal, hold: decimal, total: decimal, usd: decimal.nullable(),
      source: z.enum(['ledger', 'wallet']),
    })),
  }),
  z.object({
    ...page, action: z.literal('transactions'),
    items: z.array(z.object({
      ...asset, id: z.string(), date: timestamp.nullable(), seq: integer,
      type: z.enum(['payment', 'fee', 'withdrawal', 'withdrawal_fee']),
      amount: decimal, balance_after: decimal, invoice_id: z.string().nullable(),
      withdrawal_id: z.string().nullable(), status: withdrawalStatus.optional(),
    })),
  }),
  z.object({
    ...page, action: z.literal('withdrawals'),
    items: z.array(z.object({
      ...asset, id: z.string(), status: withdrawalStatus, amount: decimal,
      created_at: timestamp.nullable(), executed_at: timestamp.nullable(), rejected_at: timestamp.nullable(),
      fee: decimal.nullable(), fee_currency: z.string().nullable(), fee_in_amount_currency: z.boolean(),
      tx_hash: z.string().nullable(),
    })),
  }),
  z.object({
    ...page, action: z.literal('invoices'),
    items: z.array(z.object({
      ...asset, id: z.string(), status: invoiceStatus, amount: decimal.nullable(),
      created_at: timestamp.nullable(), paid_at: timestamp.nullable(), paid_amount: decimal.nullable(),
      paid_currency: z.string().nullable(), credited: decimal.nullable(), fee: decimal.nullable(),
    })),
  }),
  z.object({
    ...project, action: z.literal('fees'), receive: z.object({ fiat: band, crypto: band }),
    withdrawal: z.object({ fiat_card: cost, crypto: cost }),
  }),
]);

export const invoiceInput = z.strictObject({ invoice_id: z.string().regex(/^[a-f0-9]{24}$/) });
export const unavailableX402 = z.object({
  error: z.literal('x402_unavailable'),
  payment_options: z.object({ x402: z.object({ enabled: z.literal(false) }) }),
});
export const invoiceOutput = z.object({
  id: z.string(), status: z.enum(['paid', 'pending', 'unpaid', 'expired']), status_code: z.int(),
  amount: z.union([decimal, z.number()]).nullable(), currency: z.string().nullable(),
});
export const pairInput = z.strictObject({ from: symbol, to: symbol });
export const conversionInput = pairInput.extend({ amount: positive.describe('Positive decimal string') });
export const priceOutput = z.object({ status: z.literal(1), price: z.union([positive, z.number().positive()]) });

const identifier = z.string().max(256).regex(/^[a-zA-Z0-9._:-]+$/);
const baseUnits = z.string().max(128).regex(/^[1-9]\d*$/);
export const quoteInput = z.strictObject({
  fromChain: identifier.max(64), toChain: identifier.max(64), fromToken: identifier, toToken: identifier,
  fromAddress: identifier, toAddress: identifier.optional(),
  fromAmount: baseUnits.describe('Integer string in smallest source token units'),
});
const token = z.object({ symbol: z.string(), decimals: integer, chainId: integer, address: z.string() });
export const quoteOutput = z.object({
  tool: z.string(), action: z.object({ fromToken: token, toToken: token, fromAmount: baseUnits }),
  estimate: z.object({ toAmount: baseUnits, toAmountMin: baseUnits, executionDuration: z.number().optional() }),
});
