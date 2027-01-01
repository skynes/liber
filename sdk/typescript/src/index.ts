import { z } from 'zod';
import {
  conversionInput, financeInput, financeOutput, invoiceInput, invoiceOutput,
  pairInput, priceOutput, quoteInput, quoteOutput, unavailableX402,
} from './schemas.js';

export { conversionInput, financeInput, invoiceInput, pairInput, quoteInput };

import { financePage, LiberError } from './agent.js';
export { LiberAgent, LiberError, delegatedInput, ownInput, grantInput, grantId } from './agent.js';
export { commerceTools, type CommerceAction } from './agent.js';

function validate<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) throw new LiberError('invalid_response');
  return result.data;
}

export class LiberClient {
  readonly #key?: string;

  constructor(options: { readApiKey?: string } = {}) {
    this.#key = options.readApiKey?.trim();
  }

  async #request(path: string, body?: object) {
    const headers = new Headers({ Accept: 'application/json' });
    if (body) headers.set('Content-Type', 'application/json');
    if (path === '/Project') {
      if (!this.#key) throw new LiberError('missing_read_api_key');
      headers.set('X-Api-Key', this.#key);
    }
    try {
      const response = await fetch(`https://liber.ws${path}`, {
        method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
        redirect: 'error', signal: AbortSignal.timeout(20000),
      });
      const code = response.status;
      if (code === 429) throw new LiberError('rate_limited');
      if (code === 401 || code === 403) throw new LiberError('access_denied');
      if (code === 404) throw new LiberError('not_found');
      const invoice = /^\/[a-f0-9]{24}$/.test(path);
      if (!response.ok && !(invoice && (code === 402 || code === 410))) {
        throw new LiberError(`http_${code}`);
      }
      return { code, data: await response.json() as unknown };
    } catch (error) {
      if (error instanceof LiberError) throw error;
      if (error instanceof SyntaxError) throw new LiberError('invalid_response');
      throw new LiberError(error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network_error');
    }
  }

  async getProjectFinances(input: z.input<typeof financeInput>) {
    const query = financeInput.parse(input);
    const result = validate(financeOutput, (await this.#request('/Project', query)).data);
    return financePage(query, result);
  }

  async checkInvoice(input: z.input<typeof invoiceInput>) {
    const { invoice_id } = invoiceInput.parse(input);
    const { code, data } = await this.#request(`/${invoice_id}`);
    const invoice = validate(invoiceOutput, data);
    const state = invoice.status_code === 100 ? 'paid' : invoice.status_code === -1 ? 'expired'
      : [2, 3, 50].includes(invoice.status_code) ? 'pending' : 'unpaid';
    const expectedCode = { paid: 200, expired: 410, pending: 202, unpaid: 402 }[invoice.status];
    const fallback = code === 402 && unavailableX402.safeParse(data).success;
    if (invoice.id !== invoice_id || invoice.status !== state || (code !== expectedCode && !fallback)) {
      throw new LiberError('invalid_response');
    }
    return { ...invoice, paid: state === 'paid' };
  }

  async convertCurrency(input: z.input<typeof conversionInput>) {
    const query = conversionInput.parse(input);
    const from = query.from.toUpperCase();
    const to = query.to.toUpperCase();
    const { data } = await this.#request('/ConvertPrice', { from, to, amount: query.amount });
    const { price } = validate(priceOutput, data);
    return { from, to, amount: query.amount, result: String(price), source: 'Liber',
      fetched_at: new Date().toISOString(), indicative: true };
  }

  getRates(input: z.input<typeof pairInput>) {
    return this.convertCurrency({ ...pairInput.parse(input), amount: '1' });
  }

  async swapQuote(input: z.input<typeof quoteInput>) {
    const query = quoteInput.parse(input);
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) params.set(name, value);
    }
    const { data } = await this.#request(`/api/lifi/quote?${params}`);
    const quote = validate(quoteOutput, data);
    if (quote.action.fromAmount !== query.fromAmount) throw new LiberError('invalid_response');
    return quote;
  }
}
