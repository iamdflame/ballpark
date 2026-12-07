// Error-name map: every refusal the Ballpark program can return, by code and name, plus Anchor's
// framework errors (e.g. AccountNotInitialized for a second redeem of a closed position), and a
// parser that turns transaction logs or an error object into a name.
import { BALLPARK_IDL } from './idl/idl.ts';

export interface ProgramErrorInfo {
  code: number;
  name: string;
  msg: string;
  source: 'ballpark' | 'anchor';
}

export const BALLPARK_ERRORS: readonly ProgramErrorInfo[] = BALLPARK_IDL.errors.map((e) => ({
  code: e.code,
  name: e.name,
  msg: e.msg,
  source: 'ballpark' as const,
}));

// Anchor 1.2 framework error codes (anchor-lang-error ErrorCode): each group starts at the
// given number and counts up.
const ANCHOR_ERROR_GROUPS: [number, string[]][] = [
  [100, ['InstructionMissing', 'InstructionFallbackNotFound', 'InstructionDidNotDeserialize', 'InstructionDidNotSerialize']],
  [1000, ['IdlInstructionStub', 'IdlInstructionInvalidProgram', 'IdlAccountNotEmpty']],
  [1500, ['EventInstructionStub']],
  [
    2000,
    [
      'ConstraintMut', 'ConstraintHasOne', 'ConstraintSigner', 'ConstraintRaw', 'ConstraintOwner', 'ConstraintRentExempt', 'ConstraintSeeds',
      'ConstraintExecutable', 'ConstraintState', 'ConstraintAssociated', 'ConstraintAssociatedInit', 'ConstraintClose', 'ConstraintAddress',
      'ConstraintZero', 'ConstraintTokenMint', 'ConstraintTokenOwner', 'ConstraintMintMintAuthority', 'ConstraintMintFreezeAuthority',
      'ConstraintMintDecimals', 'ConstraintSpace', 'ConstraintAccountIsNone', 'ConstraintTokenTokenProgram', 'ConstraintMintTokenProgram',
      'ConstraintAssociatedTokenTokenProgram',
    ],
  ],
  [2500, ['RequireViolated', 'RequireEqViolated', 'RequireKeysEqViolated', 'RequireNeqViolated', 'RequireKeysNeqViolated', 'RequireGtViolated', 'RequireGteViolated']],
  [
    3000,
    [
      'AccountDiscriminatorAlreadySet', 'AccountDiscriminatorNotFound', 'AccountDiscriminatorMismatch', 'AccountDidNotDeserialize',
      'AccountDidNotSerialize', 'AccountNotEnoughKeys', 'AccountNotMutable', 'AccountOwnedByWrongProgram', 'InvalidProgramId',
      'InvalidProgramExecutable', 'AccountNotSigner', 'AccountNotSystemOwned', 'AccountNotInitialized', 'AccountNotProgramData',
      'AccountNotAssociatedTokenAccount', 'AccountSysvarMismatch', 'AccountReallocExceedsLimit', 'AccountDuplicateReallocs',
    ],
  ],
  [4100, ['DeclaredProgramIdMismatch', 'TryingToInitPayerAsProgramAccount', 'InvalidNumericConversion']],
  [5000, ['Deprecated']],
];

export const ANCHOR_ERRORS: readonly ProgramErrorInfo[] = ANCHOR_ERROR_GROUPS.flatMap(([start, names]) =>
  names.map((name, i) => ({ code: start + i, name, msg: name, source: 'anchor' as const })),
);

const BY_CODE = new Map<number, ProgramErrorInfo>([...ANCHOR_ERRORS, ...BALLPARK_ERRORS].map((e) => [e.code, e]));
const BY_NAME = new Map<string, ProgramErrorInfo>([...ANCHOR_ERRORS, ...BALLPARK_ERRORS].map((e) => [e.name, e]));

export function errorByCode(code: number): ProgramErrorInfo | undefined {
  return BY_CODE.get(code);
}

export function errorByName(name: string): ProgramErrorInfo | undefined {
  return BY_NAME.get(name);
}

/** The program's own error code for a name in SPEC.md's list (throws on a typo). */
export function ballparkErrorCode(name: string): number {
  const e = BY_NAME.get(name);
  if (!e || e.source !== 'ballpark') throw new Error(`unknown Ballpark error ${name}`);
  return e.code;
}

export interface ParsedProgramError {
  code?: number;
  name: string;
  msg?: string;
  /** Which top-level instruction failed, when the error object says so. */
  instructionIndex?: number;
}

const ANCHOR_LOG = /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*?)\.?$/;
const CUSTOM_LOG = /custom program error: (0x[0-9a-fA-F]+)/;

/**
 * Name the error from transaction logs (Anchor's "Error Code: X. Error Number: N" line, or
 * "custom program error: 0x..."), falling back to an RPC-style error object
 * ({ InstructionError: [index, { Custom: n }] } or a string such as "SignatureFailure").
 */
export function parseProgramError(input: { logs?: readonly string[] | null; err?: unknown }): ParsedProgramError | null {
  let instructionIndex: number | undefined;
  let customCode: number | undefined;
  const err = input.err as { InstructionError?: [number, unknown] } | string | null | undefined;
  if (err && typeof err === 'object' && Array.isArray(err.InstructionError)) {
    instructionIndex = err.InstructionError[0];
    const inner = err.InstructionError[1] as { Custom?: number } | string;
    if (inner && typeof inner === 'object' && typeof inner.Custom === 'number') customCode = inner.Custom;
    else if (typeof inner === 'string' && !input.logs?.length) return { name: inner, instructionIndex };
  }
  for (const line of input.logs ?? []) {
    const m = ANCHOR_LOG.exec(line);
    if (m) {
      const code = Number(m[2]);
      return { code, name: m[1], msg: m[3], instructionIndex };
    }
  }
  for (const line of input.logs ?? []) {
    const m = CUSTOM_LOG.exec(line);
    if (m) customCode ??= Number.parseInt(m[1], 16);
  }
  if (customCode !== undefined) {
    const e = errorByCode(customCode);
    return { code: customCode, name: e?.name ?? `Custom(${customCode})`, msg: e?.msg, instructionIndex };
  }
  if (typeof err === 'string') return { name: err };
  if (err && typeof err === 'object' && Array.isArray(err.InstructionError)) {
    return { name: JSON.stringify(err.InstructionError[1]), instructionIndex };
  }
  return null;
}
