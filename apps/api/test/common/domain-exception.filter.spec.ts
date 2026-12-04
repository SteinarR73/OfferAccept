import { describe, it, expect, jest } from '@jest/globals';
import type { ArgumentsHost } from '@nestjs/common';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import * as errors from '../../src/common/errors/domain.errors';

// Runs the filter the way Nest does and returns what the client receives.
function respond(err: errors.DomainError) {
  const res = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    payload: undefined as unknown,
    set(k: string, v: string) { this.headers[k] = v; return this; },
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.payload = body; return this; },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => ({ method: 'GET', url: '/x' }),
    }),
  } as unknown as ArgumentsHost;
  const recordApiError = jest.fn();
  new DomainExceptionFilter({ recordApiError } as never).catch(err, host);
  return { res, body: res.payload as Record<string, unknown>, recordApiError };
}

const resetAt = new Date('2026-01-01T00:00:00.000Z');
const acceptedAt = new Date('2025-12-31T12:00:00.000Z');

// [error, status, code, detail]
const CASES: Array<[errors.DomainError, number, string, Record<string, unknown>?]> = [
  [new errors.OrgNotFoundError(), 404, 'ORG_NOT_FOUND'],
  [new errors.NotOrgMemberError(), 403, 'NOT_ORG_MEMBER'],
  [new errors.InsufficientOrgRoleError('ADMIN'), 403, 'INSUFFICIENT_ORG_ROLE'],
  [new errors.AlreadyOrgMemberError(), 409, 'ALREADY_ORG_MEMBER'],
  [new errors.DuplicateInviteError(), 409, 'DUPLICATE_INVITE'],
  [new errors.InviteNotFoundError(), 404, 'INVITE_NOT_FOUND'],
  [new errors.InviteExpiredError(), 410, 'INVITE_EXPIRED'],
  [new errors.CannotRemoveLastOwnerError(), 409, 'CANNOT_REMOVE_LAST_OWNER'],
  [new errors.CannotTransferToNonMemberError(), 422, 'CANNOT_TRANSFER_TO_NON_MEMBER'],
  [new errors.FileTooLargeError(10), 413, 'FILE_TOO_LARGE', { maxBytes: 10 }],
  [new errors.InvalidMimeTypeError('text/x'), 422, 'INVALID_MIME_TYPE', { mime: 'text/x' }],
  [new errors.FileHashMismatchError(), 422, 'FILE_HASH_MISMATCH'],
  [new errors.FileNotFoundError(), 404, 'FILE_NOT_FOUND'],
  [new errors.InvalidCredentialsError(), 401, 'INVALID_CREDENTIALS'],
  [new errors.SessionRevokedError(), 401, 'SESSION_REVOKED'],
  [new errors.EmailNotVerifiedError(), 403, 'EMAIL_NOT_VERIFIED'],
  [new errors.EmailAlreadyExistsError(), 409, 'EMAIL_ALREADY_EXISTS'],
  [new errors.AuthTokenInvalidError(), 400, 'AUTH_TOKEN_INVALID'],
  [new errors.TokenInvalidError(), 404, 'TOKEN_INVALID'],
  [new errors.OfferNotEditableError('SENT'), 409, 'OFFER_NOT_EDITABLE'],
  [new errors.OfferNotSentError(), 409, 'OFFER_NOT_SENT'],
  [new errors.OfferNotRevocableError('ACCEPTED'), 409, 'OFFER_NOT_REVOCABLE'],
  [new errors.OfferNotResendableError('revoked'), 409, 'OFFER_NOT_RESENDABLE'],
  [new errors.OfferIncompleteError(['title']), 422, 'OFFER_INCOMPLETE', { missingFields: ['title'] }],
  [new errors.OfferExpiredError(), 410, 'OFFER_EXPIRED'],
  [
    new errors.OfferAlreadyAcceptedError(acceptedAt, 'cert-1'),
    410,
    'OFFER_ALREADY_ACCEPTED',
    { acceptedAt: acceptedAt.toISOString(), certificateId: 'cert-1' },
  ],
  [
    new errors.OfferAlreadyAcceptedError(),
    410,
    'OFFER_ALREADY_ACCEPTED',
    { acceptedAt: undefined, certificateId: undefined },
  ],
  [new errors.SessionExpiredError(), 422, 'SESSION_EXPIRED'],
  [new errors.SessionNotVerifiedError(), 422, 'SESSION_NOT_VERIFIED'],
  [new errors.OtpAlreadyVerifiedError(), 422, 'OTP_ALREADY_VERIFIED'],
  [new errors.OtpInvalidatedError(), 422, 'OTP_INVALIDATED'],
  [new errors.OtpChallengeMismatchError(), 422, 'OTP_CHALLENGE_MISMATCH'],
  [new errors.InvalidStateTransitionError('A', 'B'), 409, 'INVALID_STATE_TRANSITION'],
  [new errors.TerminalStateError('ACCEPTED'), 409, 'INVALID_STATE_TRANSITION'],
  [new errors.ConcurrencyConflictError(), 409, 'CONCURRENCY_CONFLICT', { retryable: true }],
  [new errors.OtpRecipientLockedError(), 429, 'OTP_RECIPIENT_LOCKED'],
  [new errors.OtpExpiredError(), 400, 'OTP_EXPIRED'],
  [new errors.OtpLockedError(), 400, 'OTP_LOCKED'],
  [new errors.OtpInvalidError(2), 400, 'OTP_INVALID', { attemptsRemaining: 2 }],
  [new errors.ApiKeyInvalidError(), 401, 'API_KEY_INVALID'],
  [new errors.WebhookEndpointNotFoundError(), 404, 'WEBHOOK_ENDPOINT_NOT_FOUND'],
  [new errors.PlanLimitExceededError('FREE', 3), 402, 'PLAN_LIMIT_EXCEEDED', { plan: 'FREE', limit: 3 }],
  [new errors.BillingCustomerNotFoundError(), 404, 'BILLING_CUSTOMER_NOT_FOUND'],
  [
    new errors.RateLimitExceededError(1500, resetAt),
    429,
    'RATE_LIMITED',
    { retryAfterMs: 1500, resetAt: resetAt.toISOString() },
  ],
  [new errors.RateLimitServiceUnavailableError(), 503, 'RATE_LIMIT_UNAVAILABLE'],
];

describe('DomainExceptionFilter', () => {
  // A plain loop, not it.each: it.each passes `done` as the missing 4th argument.
  for (const [err, status, code, detail] of CASES) {
    it(`${err.name} → ${status} ${code}`, () => {
      const { res, body, recordApiError } = respond(err);
      expect(res.statusCode).toBe(status);
      expect(body).toEqual({
        statusCode: status,
        error: expect.any(String),
        message: err.message,
        code,
        detail,
      });
      expect(recordApiError).toHaveBeenCalledWith(code, status);
    });
  }

  it('gives every exported domain error its own mapping (none falls back to 500)', () => {
    const mapped = new Set(CASES.map(([err]) => err.constructor));
    const exported = Object.values(errors).filter(
      (v): v is typeof errors.DomainError =>
        typeof v === 'function' && v.prototype instanceof errors.DomainError,
    );
    expect(exported.filter((cls) => !mapped.has(cls)).map((c) => c.name)).toEqual([]);
  });

  it('hides the message of an unmapped domain error behind a generic 500', () => {
    class Unmapped extends errors.DomainError {}
    const { res, body } = respond(new Unmapped('internal detail'));
    expect(res.statusCode).toBe(500);
    expect(body).toMatchObject({ code: 'INTERNAL', message: 'An unexpected error occurred.' });
  });

  it('sets Retry-After in whole seconds on rate-limit responses', () => {
    const { res } = respond(new errors.RateLimitExceededError(1500, resetAt));
    expect(res.headers['Retry-After']).toBe('2');
  });
});
