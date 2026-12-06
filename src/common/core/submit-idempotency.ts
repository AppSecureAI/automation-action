// src/common/core/submit-idempotency.ts

import { randomUUID } from 'node:crypto'
import axios from 'axios'

/**
 * Idempotent submit contract shared with the API gateway.
 *
 * Every submit carries one `Idempotency-Key`, reused on every resend of that
 * submit. A server that honours the key creates at most one run per key: a
 * repeat returns the run the first request created (`idempotent_replay:
 * true`), a repeat while the first is still running answers 409
 * `IDEMPOTENCY_REQUEST_IN_PROGRESS` with `Retry-After`, and the same key with a
 * different request answers 422 `IDEMPOTENCY_KEY_REUSED`.
 *
 * The CLI implements the same contract in its shared API client
 * (`src/common/core/submit-idempotency.ts`); keep the two in step.
 */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key'

/** Request form field the server accepts as an alternative to the header. */
export const IDEMPOTENCY_KEY_FORM_FIELD = 'idempotency_key'

/** Response field set on every submit response by a server that honours the key. */
export const IDEMPOTENT_REPLAY_RESPONSE_FIELD = 'idempotent_replay'

/**
 * Server error codes for a key that is held by another request with the
 * same key. Resending with the same key is safe and is what the server asks
 * for.
 */
export const IDEMPOTENCY_RETRY_WITH_SAME_KEY_CODES: ReadonlySet<string> =
  new Set(['IDEMPOTENCY_REQUEST_IN_PROGRESS', 'IDEMPOTENCY_ATTEMPT_SUPERSEDED'])

/**
 * Network error codes raised before any byte of the request is sent: the
 * host name did not resolve, or the TCP connection was never established.
 * Resending after one of these cannot create a second run, whatever the
 * server supports.
 *
 * Deliberately excluded: ECONNRESET, EPIPE and ERR_NETWORK (the body may
 * have been written), and ECONNABORTED/ETIMEDOUT (this client's own timeout,
 * which can fire while the server is still creating the run).
 */
const PRE_SEND_NETWORK_ERROR_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH'
])

/** A new random key for one logical submission. */
export function createSubmitIdempotencyKey(): string {
  return randomUUID()
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function networkErrorCode(error: unknown): string | undefined {
  if (!isObject(error)) return undefined
  if (typeof error.code === 'string') return error.code
  return isObject(error.cause) && typeof error.cause.code === 'string'
    ? error.cause.code
    : undefined
}

/** True when the request provably never reached the server. */
export function isPreSendNetworkError(error: unknown): boolean {
  if (!axios.isAxiosError(error) || error.response) return false
  const code = networkErrorCode(error)
  return code !== undefined && PRE_SEND_NETWORK_ERROR_CODES.has(code)
}

/** The `detail.code` of a gateway error body, when it has one. */
export function submitErrorCode(error: unknown): string | undefined {
  if (!axios.isAxiosError(error)) return undefined
  const data: unknown = error.response?.data
  if (!isObject(data) || !isObject(data.detail)) return undefined
  return typeof data.detail.code === 'string' ? data.detail.code : undefined
}

/**
 * True for a 409 that asks the client to resend with the same key: another
 * request with this key is still running, or a newer one took over.
 */
export function isRetryWithSameKeyError(error: unknown): boolean {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) {
    return false
  }
  const code = submitErrorCode(error)
  return code !== undefined && IDEMPOTENCY_RETRY_WITH_SAME_KEY_CODES.has(code)
}

/** True when the error is one only a server that honours the key returns. */
export function isIdempotencyContractError(error: unknown): boolean {
  const code = submitErrorCode(error)
  return code !== undefined && code.startsWith('IDEMPOTENCY_')
}

/**
 * True when a failed submit may still have created a run: no response
 * arrived although the request may have been sent (including this client's
 * own timeout), the server answered 408 or 5xx, or it answered that another
 * request with the same key is still running.
 */
export function submitMayHaveCreatedRun(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false
  if (!error.response) return !isPreSendNetworkError(error)
  const status = error.response.status
  return status === 408 || status >= 500 || isRetryWithSameKeyError(error)
}

/**
 * Parses an HTTP `Retry-After` value (delta-seconds or an HTTP date) into
 * seconds from `now`. Undefined when the header is absent or malformed.
 */
export function parseRetryAfterHeader(
  value: unknown,
  now: number = Date.now()
): number | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed)
  // An HTTP date names its month and zone ("Thu, 03 Dec 2026 20:00:00 GMT").
  // Requiring letters keeps values such as "-1" or "1.5", which Date.parse
  // would read as years, from being taken for dates.
  if (!/[A-Za-z]/.test(trimmed)) return undefined
  const date = Date.parse(trimmed)
  if (Number.isNaN(date)) return undefined
  return Math.max(0, Math.ceil((date - now) / 1000))
}

/**
 * Seconds to wait before resending, from the `Retry-After` header or the
 * body's `error_detail.retry_after_seconds`. Undefined when the server gave
 * neither.
 */
export function retryAfterSeconds(error: unknown): number | undefined {
  if (!axios.isAxiosError(error) || !error.response) return undefined
  const headers: unknown = error.response.headers
  const fromHeader = isObject(headers)
    ? parseRetryAfterHeader(headers['retry-after'])
    : undefined
  if (fromHeader !== undefined) return fromHeader
  const data: unknown = error.response.data
  if (!isObject(data) || !isObject(data.detail)) return undefined
  const errorDetail = data.detail.error_detail
  if (
    isObject(errorDetail) &&
    typeof errorDetail.retry_after_seconds === 'number' &&
    Number.isFinite(errorDetail.retry_after_seconds) &&
    errorDetail.retry_after_seconds >= 0
  ) {
    return errorDetail.retry_after_seconds
  }
  return undefined
}

function resolveRef(
  document: Record<string, unknown>,
  schema: unknown
): Record<string, unknown> | undefined {
  if (!isObject(schema)) return undefined
  const ref = schema.$ref
  if (typeof ref !== 'string') return schema
  if (!ref.startsWith('#/')) return undefined
  let current: unknown = document
  for (const segment of ref.slice(2).split('/')) {
    if (!isObject(current)) return undefined
    current = current[segment.replace(/~1/g, '/').replace(/~0/g, '~')]
  }
  return isObject(current) ? current : undefined
}

function schemaDeclaresProperty(
  document: Record<string, unknown>,
  schema: unknown,
  property: string
): boolean {
  const resolved = resolveRef(document, schema)
  return isObject(resolved?.properties) && property in resolved.properties
}

function mediaSchema(content: unknown, mediaType: string): unknown {
  if (!isObject(content)) return undefined
  const media = content[mediaType]
  return isObject(media) ? media.schema : undefined
}

/**
 * True when the gateway's published OpenAPI document says its submit route
 * honours an idempotency key: the request accepts `idempotency_key` and the
 * response carries the `idempotent_replay` indicator. A server without both
 * ignores the key, so a resend after the request reached it could create a
 * second run.
 */
export function openApiHonoursSubmitIdempotency(
  document: unknown,
  submitPath: string
): boolean {
  if (!isObject(document) || !isObject(document.paths)) return false
  const route = document.paths[submitPath]
  if (!isObject(route) || !isObject(route.post)) return false
  const post = route.post
  const formSchema = isObject(post.requestBody)
    ? mediaSchema(post.requestBody.content, 'multipart/form-data')
    : undefined
  const okResponse = isObject(post.responses)
    ? (post.responses['200'] ?? post.responses['201'])
    : undefined
  const responseSchema = isObject(okResponse)
    ? mediaSchema(okResponse.content, 'application/json')
    : undefined
  return (
    schemaDeclaresProperty(document, formSchema, IDEMPOTENCY_KEY_FORM_FIELD) &&
    schemaDeclaresProperty(
      document,
      responseSchema,
      IDEMPOTENT_REPLAY_RESPONSE_FIELD
    )
  )
}

/** What is known about a submit whose outcome is unknown. */
export interface SubmitOutcomeUnknownInfo {
  /** The idempotency key the submit carried. */
  idempotencyKey: string
  /**
   * True when the server showed it honours the key, so every resend of this
   * submit returned or would return the one run it may have created.
   */
  idempotencyKeyHonoured: boolean
}

const outcomeUnknownErrors = new WeakMap<object, SubmitOutcomeUnknownInfo>()

/** Marks an error thrown for a submit whose outcome is unknown. */
export function markSubmitOutcomeUnknown<E extends object>(
  error: E,
  info: SubmitOutcomeUnknownInfo
): E {
  outcomeUnknownErrors.set(error, info)
  return error
}

/**
 * The details recorded for a submit that may have created a run, or
 * undefined when the submit definitely did not.
 */
export function getSubmitOutcomeUnknownInfo(
  error: unknown
): SubmitOutcomeUnknownInfo | undefined {
  return isObject(error) ? outcomeUnknownErrors.get(error) : undefined
}
