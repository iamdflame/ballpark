// Every way a trade can fail, in plain words (BRAND.md voice: plain, numerate, warm). Each error says whether money
// moved, what to do next, and whether a retry makes sense. The screen shows `title` and `detail`; nothing else
// should ever reach a trader as raw text.
import { parseProgramError } from '@ballpark/sdk/program/errors';
import { NetworkError } from './net.ts';

export type TradeErrorCode =
  | 'WalletNotConnected'
  | 'WalletDeclined'
  | 'WalletCannotSign'
  | 'WalletError'
  | 'InsufficientUsdc'
  | 'InsufficientSol'
  | 'PriceMoved'
  | 'PoolFull'
  | 'PriceTooHigh'
  | 'TooSmall'
  | 'TooLarge'
  | 'NotEnoughShares'
  | 'MarketClosed'
  | 'MarketPaused'
  | 'MarketNotOpen'
  | 'NotSettled'
  | 'QuoteUnavailable'
  | 'QuoteRefused'
  | 'Expired'
  | 'NetworkDown'
  | 'RateLimited'
  | 'Busy'
  | 'ProgramError'
  | 'Unknown';

export interface TradeErrorInit {
  title: string;
  detail?: string;
  retryable?: boolean;
  /** True when we know no money moved (refused before sending, or expired unsent). */
  nothingCharged?: boolean;
  data?: Record<string, unknown>;
  cause?: unknown;
}

export class TradeError extends Error {
  readonly code: TradeErrorCode;
  readonly title: string;
  readonly detail: string;
  readonly retryable: boolean;
  readonly nothingCharged: boolean;
  readonly data: Record<string, unknown>;
  constructor(code: TradeErrorCode, init: TradeErrorInit) {
    super(`${code}: ${init.title}${init.detail ? ` ${init.detail}` : ''}`);
    this.name = 'TradeError';
    this.code = code;
    this.title = init.title;
    this.detail = init.detail ?? '';
    this.retryable = init.retryable ?? false;
    this.nothingCharged = init.nothingCharged ?? false;
    this.data = init.data ?? {};
    if (init.cause !== undefined) (this as { cause?: unknown }).cause = init.cause;
  }
}

/** $12.34 from USDC base units (6 decimals); rounds up when asked, so a shortfall is never understated. */
export function usd(units: bigint, roundUp = false): string {
  const cents = roundUp ? (units + 9_999n) / 10_000n : units / 10_000n;
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, '0');
  return `$${whole.toLocaleString('en-US')}.${frac}`;
}

export function sol(lamports: bigint | number): string {
  const v = Number(lamports) / 1e9;
  return `${v < 0.01 ? v.toFixed(4) : v.toFixed(3)} SOL`;
}

const nothing = 'Nothing was charged.';

/** A named program error (from simulation, or from a landed transaction that failed). */
export function fromProgramErrorName(name: string, ctx: { range?: string } = {}): TradeError {
  const range = ctx.range ? ` ${ctx.range}` : '';
  switch (name) {
    case 'CostAboveMax':
      return new TradeError('PriceMoved', { title: 'The price moved past your limit.', detail: `${nothing} Here is the new price.`, retryable: true, nothingCharged: true });
    case 'ProceedsBelowMin':
      return new TradeError('PriceMoved', { title: 'The price moved below your limit.', detail: `${nothing} Here is the new price.`, retryable: true, nothingCharged: true });
    case 'CapExceeded':
      return new TradeError('PoolFull', { title: `The pool can't take more on${range} right now.`, detail: 'Try a smaller amount or a wider range.', nothingCharged: true });
    case 'PriceTooHigh':
      return new TradeError('PriceTooHigh', { title: 'That range is close to certain.', detail: "The pool doesn't sell above 99¢ a share. Narrow it a little.", nothingCharged: true });
    case 'TradeTooSmall':
      return new TradeError('TooSmall', { title: 'That trade is below the minimum.', nothingCharged: true });
    case 'TradeTooLarge':
      return new TradeError('TooLarge', { title: 'That trade is above the maximum for this market.', nothingCharged: true });
    case 'InsufficientShares':
      return new TradeError('NotEnoughShares', { title: "You don't hold that many shares of this range.", nothingCharged: true });
    case 'MarketClosed':
      return new TradeError('MarketClosed', { title: 'Trading on this market has closed.', detail: 'It settles when the result is in.', nothingCharged: true });
    case 'Paused':
      // Raised both when buying is paused everywhere and when this market is paused (buys and sells), so it promises
      // nothing about selling. Settling and collecting are never paused (programs/ballpark/src/instructions/*.rs).
      return new TradeError('MarketPaused', { title: 'Trading is paused on this market for now.', detail: `${nothing} Collecting winnings is never paused.`, nothingCharged: true, data: { name } });
    case 'NotClosedYet':
      return new TradeError('NotSettled', { title: "This market hasn't closed yet.", detail: `${nothing} It can settle once it closes and the result is in.`, nothingCharged: true, data: { name } });
    case 'ResultNotFinal':
      return new TradeError('NotSettled', { title: "The result isn't final yet.", detail: `${nothing} Jupiter's result is still settling. A split or refund can only void the market 72 hours after it lands.`, retryable: true, nothingCharged: true, data: { name } });
    case 'ResultIsNo':
      return new TradeError('ProgramError', { title: 'That bracket resolved NO.', detail: `${nothing} The market settles from the bracket that resolved YES.`, nothingCharged: true, data: { name } });
    case 'ResultWrongAccount':
    case 'ResultWrongOwner':
    case 'ResultBadData':
      return new TradeError('ProgramError', { title: "That isn't this market's result.", detail: `${nothing} Each bracket settles only from the Jupiter result account recorded when the market opened.`, nothingCharged: true, data: { name } });
    case 'ResultPredatesMarket':
      return new TradeError('ProgramError', { title: 'That result is older than this market.', detail: `${nothing} A market settles only from a result written after it opened.`, nothingCharged: true, data: { name } });
    case 'DeadlineNotReached':
      return new TradeError('NotSettled', { title: "This market's deadline hasn't passed yet.", detail: `${nothing} If no result settles it by then, anyone can refund it at cost.`, nothingCharged: true, data: { name } });
    case 'RangeInvalid':
      return new TradeError('ProgramError', { title: "That range isn't on this market.", detail: nothing, nothingCharged: true, data: { name } });
    case 'WrongMint':
      return new TradeError('ProgramError', { title: "That token account doesn't hold USDC.", detail: nothing, nothingCharged: true, data: { name } });
    case 'MarketNotOpen':
      return new TradeError('MarketNotOpen', { title: 'This market is no longer open.', detail: 'If it has settled, you can collect from your positions.', nothingCharged: true });
    case 'NotSettled':
      return new TradeError('NotSettled', { title: "This market hasn't settled yet.", nothingCharged: true });
    case 'QuoteStale':
    case 'QuoteOutOfOrder':
    case 'QuoteFromFuture':
      return new TradeError('Expired', { title: 'That price expired before it reached the network.', detail: nothing, retryable: true, nothingCharged: true });
    case 'QuoteWrongSigner':
    case 'QuoteWrongMarket':
    case 'QuoteBadLayout':
    case 'QuoteBadSum':
    case 'QuoteBucketCount':
    case 'QuoteMissing':
    case 'QuoteBadProgram':
    case 'QuoteNotUnique':
      return new TradeError('QuoteRefused', { title: "The program didn't accept that price.", detail: `${nothing} Try again for a fresh one.`, retryable: true, nothingCharged: true, data: { name } });
    default:
      return new TradeError('ProgramError', { title: 'The trade was refused.', detail: `${nothing} (${name})`, nothingCharged: true, data: { name } });
  }
}

/** The token program's own refusal when a token account is short. */
function isTokenInsufficient(logs: readonly string[] | null | undefined): boolean {
  return !!logs?.some((l) => /Error: insufficient funds/i.test(l));
}

/** Simulation or confirmation failure -> TradeError. `logs` may be null on confirmation. */
export function fromTransactionError(err: unknown, logs: readonly string[] | null | undefined, ctx: { range?: string } = {}): TradeError {
  if (isTokenInsufficient(logs)) {
    return new TradeError('InsufficientUsdc', { title: "Your wallet doesn't have enough USDC for this.", detail: nothing, nothingCharged: true });
  }
  const parsed = parseProgramError({ logs, err });
  if (parsed?.name === 'InsufficientFundsForRent' || parsed?.name === 'InsufficientFundsForFee' || /AccountNotFound/.test(parsed?.name ?? '')) {
    return new TradeError('InsufficientSol', { title: 'Your wallet needs a little SOL for network fees.', detail: nothing, nothingCharged: true });
  }
  if (parsed?.name === 'BlockhashNotFound') {
    return new TradeError('Expired', { title: 'That price expired before it reached the network.', detail: nothing, retryable: true, nothingCharged: true });
  }
  if (parsed) return fromProgramErrorName(parsed.name, ctx);
  return new TradeError('Unknown', { title: 'The trade was refused.', detail: nothing, nothingCharged: true, data: { err: safeJson(err) } });
}

/** Errors thrown by a wallet while signing. */
export function fromWalletError(e: unknown): TradeError {
  const err = e as { name?: string; message?: string; code?: number; error?: { code?: number; message?: string } };
  const text = `${err?.message ?? ''} ${err?.error?.message ?? ''}`;
  const code = err?.code ?? err?.error?.code;
  if (code === 4001 || /reject|declin|cancel|denied|closed|user (abort|refus)/i.test(text)) {
    return new TradeError('WalletDeclined', { title: 'You declined in your wallet.', detail: 'Nothing was sent, and your range is still here.', retryable: true, nothingCharged: true });
  }
  if (err?.name === 'WalletNotConnectedError') {
    return new TradeError('WalletNotConnected', { title: 'Connect a wallet to trade.', nothingCharged: true });
  }
  return new TradeError('WalletError', { title: "Your wallet couldn't sign that.", detail: `Nothing was sent.${text.trim() ? ` It said: "${text.trim().slice(0, 140)}"` : ''}`, retryable: true, nothingCharged: true });
}

/** Errors thrown by RPC calls (after resilientFetch gave up, or a JSON-RPC error). */
export function fromRpcError(e: unknown): TradeError {
  if (e instanceof TradeError) return e;
  if (e instanceof NetworkError) {
    if (e.status === 429) return new TradeError('RateLimited', { title: 'The network is busy.', detail: 'Try again in a few seconds.', retryable: true });
    return new TradeError('NetworkDown', { title: "Can't reach the Solana network.", detail: 'Check your connection; we kept trying for a while.', retryable: true });
  }
  const msg = (e as Error)?.message ?? String(e);
  if (/429|too many requests/i.test(msg)) return new TradeError('RateLimited', { title: 'The network is busy.', detail: 'Try again in a few seconds.', retryable: true });
  if (/failed to fetch|network|timeout|ECONN|ENOTFOUND|socket/i.test(msg)) {
    return new TradeError('NetworkDown', { title: "Can't reach the Solana network.", detail: 'Check your connection and try again.', retryable: true });
  }
  return new TradeError('Unknown', { title: 'Something went wrong talking to the network.', detail: msg.slice(0, 160), retryable: true });
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)).slice(0, 300);
  } catch {
    return String(v);
  }
}
