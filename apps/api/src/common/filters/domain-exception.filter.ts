import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { MetricsService } from '../metrics/metrics.service';
import { Request, Response } from 'express';
import * as E from '../errors/domain.errors';
import { DomainError } from '../errors/domain.errors';

// ─── DomainExceptionFilter ─────────────────────────────────────────────────────
// Maps domain errors to HTTP responses.
//
// Anti-enumeration rule: errors that could leak the existence of a resource
// (token not found vs token expired) use the same HTTP status and body.
// See TokenInvalidError — it is used for both cases in the token service.
//
// All public-facing error messages are designed to avoid revealing internal state.

interface ErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  code?: string;
  // Extra fields for specific error types (e.g., OTP attempts remaining)
  detail?: Record<string, unknown>;
}

// One row per domain error: [error class, HTTP status, machine-readable code, public detail].
// Every DomainError subclass needs a row (enforced by domain-exception.filter.spec.ts);
// anything without one becomes a generic 500 so internal messages never leak.
type ErrorClass<T extends DomainError> = abstract new (...args: never[]) => T;
type Mapping<T extends DomainError = DomainError> = [
  ErrorClass<T>,
  HttpStatus,
  string,
  ((err: T) => Record<string, unknown>)?,
];
const row = <T extends DomainError>(...m: Mapping<T>) => m as unknown as Mapping;

const MAPPINGS: Mapping[] = [
  // Org
  row(E.OrgNotFoundError, HttpStatus.NOT_FOUND, 'ORG_NOT_FOUND'),
  row(E.NotOrgMemberError, HttpStatus.FORBIDDEN, 'NOT_ORG_MEMBER'),
  row(E.InsufficientOrgRoleError, HttpStatus.FORBIDDEN, 'INSUFFICIENT_ORG_ROLE'),
  row(E.AlreadyOrgMemberError, HttpStatus.CONFLICT, 'ALREADY_ORG_MEMBER'),
  row(E.DuplicateInviteError, HttpStatus.CONFLICT, 'DUPLICATE_INVITE'),
  row(E.InviteNotFoundError, HttpStatus.NOT_FOUND, 'INVITE_NOT_FOUND'),
  row(E.InviteExpiredError, HttpStatus.GONE, 'INVITE_EXPIRED'),
  row(E.CannotRemoveLastOwnerError, HttpStatus.CONFLICT, 'CANNOT_REMOVE_LAST_OWNER'),
  row(E.CannotTransferToNonMemberError, HttpStatus.UNPROCESSABLE_ENTITY, 'CANNOT_TRANSFER_TO_NON_MEMBER'),

  // File storage
  row(E.FileTooLargeError, HttpStatus.PAYLOAD_TOO_LARGE, 'FILE_TOO_LARGE', (e) => ({ maxBytes: e.maxBytes })),
  row(E.InvalidMimeTypeError, HttpStatus.UNPROCESSABLE_ENTITY, 'INVALID_MIME_TYPE', (e) => ({ mime: e.mime })),
  row(E.FileHashMismatchError, HttpStatus.UNPROCESSABLE_ENTITY, 'FILE_HASH_MISMATCH'),
  row(E.FileNotFoundError, HttpStatus.NOT_FOUND, 'FILE_NOT_FOUND'),

  // Auth
  row(E.InvalidCredentialsError, HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS'),
  row(E.SessionRevokedError, HttpStatus.UNAUTHORIZED, 'SESSION_REVOKED'),
  row(E.EmailNotVerifiedError, HttpStatus.FORBIDDEN, 'EMAIL_NOT_VERIFIED'),
  row(E.EmailAlreadyExistsError, HttpStatus.CONFLICT, 'EMAIL_ALREADY_EXISTS'),
  row(E.AuthTokenInvalidError, HttpStatus.BAD_REQUEST, 'AUTH_TOKEN_INVALID'),

  // Signing token: one status for "not found" and "expired" (anti-enumeration)
  row(E.TokenInvalidError, HttpStatus.NOT_FOUND, 'TOKEN_INVALID'),

  // Offer (sender side)
  row(E.OfferNotEditableError, HttpStatus.CONFLICT, 'OFFER_NOT_EDITABLE'),
  row(E.OfferNotSentError, HttpStatus.CONFLICT, 'OFFER_NOT_SENT'),
  row(E.OfferNotRevocableError, HttpStatus.CONFLICT, 'OFFER_NOT_REVOCABLE'),
  row(E.OfferNotResendableError, HttpStatus.CONFLICT, 'OFFER_NOT_RESENDABLE'),
  row(E.OfferIncompleteError, HttpStatus.UNPROCESSABLE_ENTITY, 'OFFER_INCOMPLETE', (e) => ({
    missingFields: e.missingFields,
  })),

  // Offer (recipient side): valid once, permanently unavailable now
  row(E.OfferExpiredError, HttpStatus.GONE, 'OFFER_EXPIRED'),
  row(E.OfferAlreadyAcceptedError, HttpStatus.GONE, 'OFFER_ALREADY_ACCEPTED', (e) => ({
    acceptedAt: e.acceptedAt?.toISOString(),
    certificateId: e.certificateId,
  })),

  // Signing session / OTP
  row(E.SessionExpiredError, HttpStatus.UNPROCESSABLE_ENTITY, 'SESSION_EXPIRED'),
  row(E.SessionNotVerifiedError, HttpStatus.UNPROCESSABLE_ENTITY, 'SESSION_NOT_VERIFIED'),
  row(E.OtpAlreadyVerifiedError, HttpStatus.UNPROCESSABLE_ENTITY, 'OTP_ALREADY_VERIFIED'),
  row(E.OtpInvalidatedError, HttpStatus.UNPROCESSABLE_ENTITY, 'OTP_INVALIDATED'),
  row(E.OtpChallengeMismatchError, HttpStatus.UNPROCESSABLE_ENTITY, 'OTP_CHALLENGE_MISMATCH'),
  row(E.OtpRecipientLockedError, HttpStatus.TOO_MANY_REQUESTS, 'OTP_RECIPIENT_LOCKED'),
  row(E.OtpExpiredError, HttpStatus.BAD_REQUEST, 'OTP_EXPIRED'),
  row(E.OtpLockedError, HttpStatus.BAD_REQUEST, 'OTP_LOCKED'),
  row(E.OtpInvalidError, HttpStatus.BAD_REQUEST, 'OTP_INVALID', (e) => ({
    attemptsRemaining: e.attemptsRemaining,
  })),

  // State machine / concurrency
  row(E.InvalidStateTransitionError, HttpStatus.CONFLICT, 'INVALID_STATE_TRANSITION'),
  row(E.TerminalStateError, HttpStatus.CONFLICT, 'INVALID_STATE_TRANSITION'),
  row(E.ConcurrencyConflictError, HttpStatus.CONFLICT, 'CONCURRENCY_CONFLICT', () => ({ retryable: true })),

  // Enterprise
  row(E.ApiKeyInvalidError, HttpStatus.UNAUTHORIZED, 'API_KEY_INVALID'),
  row(E.WebhookEndpointNotFoundError, HttpStatus.NOT_FOUND, 'WEBHOOK_ENDPOINT_NOT_FOUND'),

  // Billing
  row(E.PlanLimitExceededError, HttpStatus.PAYMENT_REQUIRED, 'PLAN_LIMIT_EXCEEDED', (e) => ({
    plan: e.plan,
    limit: e.limit,
  })),
  row(E.BillingCustomerNotFoundError, HttpStatus.NOT_FOUND, 'BILLING_CUSTOMER_NOT_FOUND'),

  // Rate limiting (503: Redis down on a fail-closed endpoint)
  row(E.RateLimitExceededError, HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', (e) => ({
    retryAfterMs: e.retryAfterMs,
    resetAt: e.resetAt.toISOString(),
  })),
  row(E.RateLimitServiceUnavailableError, HttpStatus.SERVICE_UNAVAILABLE, 'RATE_LIMIT_UNAVAILABLE'),
];

// @Injectable is required because this filter is registered as APP_FILTER in
// AppModule, which means NestJS resolves it through the DI container.
@Injectable()
@Catch(DomainError)
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(DomainExceptionFilter.name);

  // MetricsService is @Optional so the filter works in test environments where
  // MetricsModule is not loaded. When absent, metrics recording is skipped.
  constructor(@Optional() private readonly metrics?: MetricsService) {}

  catch(exception: DomainError, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { statusCode, body } = this.resolve(exception);

    if (statusCode >= 500) {
      this.logger.error(
        `${exception.name}: ${exception.message} [${request.method} ${request.url}]`,
        exception.stack,
      );
    }

    // Set Retry-After on rate-limit responses so clients can back off correctly.
    if (exception instanceof E.RateLimitExceededError) {
      response.set('Retry-After', String(Math.ceil(exception.retryAfterMs / 1000)));
    }

    // Increment api_error_rate counter for observability dashboards and alerting.
    // Uses the machine-readable code (e.g. RATE_LIMITED, OFFER_NOT_FOUND) as the
    // primary label so alert rules target specific error types, not just status codes.
    this.metrics?.recordApiError(body.code ?? 'UNKNOWN', statusCode);

    response.status(statusCode).json(body);
  }

  private resolve(err: DomainError): { statusCode: number; body: ErrorResponse } {
    const mapping = MAPPINGS.find(([cls]) => err instanceof cls);
    if (!mapping) {
      return this.make(HttpStatus.INTERNAL_SERVER_ERROR, 'An unexpected error occurred.', 'INTERNAL');
    }
    const [, statusCode, code, detail] = mapping;
    return this.make(statusCode, err.message, code, detail?.(err));
  }

  private make(
    statusCode: number,
    message: string,
    code: string,
    detail?: Record<string, unknown>,
  ): { statusCode: number; body: ErrorResponse } {
    return {
      statusCode,
      body: { statusCode, error: HttpStatus[statusCode] ?? 'ERROR', message, code, detail },
    };
  }
}
