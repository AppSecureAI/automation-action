// __tests__/submit-idempotency.test.ts

import { jest } from '@jest/globals'
import axios from '../__fixtures__/axios'

jest.unstable_mockModule('axios', () => ({ default: axios }))

const {
  createSubmitIdempotencyKey,
  versionHonoursSubmitIdempotency,
  parseRetryAfterHeader,
  retryAfterSeconds,
  submitMayHaveCreatedRun,
  isPreSendNetworkError
} = await import('../src/common/core/submit-idempotency.js')
const { idempotentContract, preIdempotencyContract } =
  await import('../__fixtures__/submit-contract.js')

/** The key format the server accepts. */
const SERVER_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/

function httpError(
  status: number,
  data: unknown = {},
  headers: Record<string, string> = {}
) {
  return { isAxiosError: true, response: { status, data, headers } }
}

describe('submit idempotency helpers', () => {
  beforeEach(() => {
    axios.isAxiosError.mockImplementation(
      (payload): payload is never =>
        !!payload && typeof payload === 'object' && 'isAxiosError' in payload
    )
  })

  it('generates unique keys in the format the server accepts', () => {
    const keys = new Set(
      Array.from({ length: 50 }, () => createSubmitIdempotencyKey())
    )
    expect(keys.size).toBe(50)
    for (const key of keys) expect(key).toMatch(SERVER_KEY_PATTERN)
  })

  it.each([
    ['5', 5],
    [' 0 ', 0],
    ['soon', undefined],
    ['-1', undefined],
    ['1.5', undefined],
    [undefined, undefined],
    [42, undefined]
  ])('parses Retry-After %j as %s seconds', (value, expected) => {
    expect(parseRetryAfterHeader(value)).toBe(expected)
  })

  it('parses an HTTP-date Retry-After relative to now, never negative', () => {
    const now = Date.parse('Thu, 03 Dec 2026 20:00:00 GMT')
    expect(parseRetryAfterHeader('Thu, 03 Dec 2026 20:00:30 GMT', now)).toBe(30)
    expect(parseRetryAfterHeader('Thu, 03 Dec 2026 19:59:00 GMT', now)).toBe(0)
  })

  it('prefers the Retry-After header over the body and rejects negative body values', () => {
    const body = { detail: { error_detail: { retry_after_seconds: 7 } } }
    expect(
      retryAfterSeconds(httpError(409, body, { 'retry-after': '3' }))
    ).toBe(3)
    expect(retryAfterSeconds(httpError(409, body))).toBe(7)
    expect(
      retryAfterSeconds(
        httpError(409, {
          detail: { error_detail: { retry_after_seconds: -1 } }
        })
      )
    ).toBeUndefined()
    expect(retryAfterSeconds(httpError(409, 'plain text'))).toBeUndefined()
    expect(retryAfterSeconds(new Error('not axios'))).toBeUndefined()
  })

  it('classifies which failures may have created a run', () => {
    expect(submitMayHaveCreatedRun(httpError(500))).toBe(true)
    expect(submitMayHaveCreatedRun(httpError(408))).toBe(true)
    expect(submitMayHaveCreatedRun(httpError(409))).toBe(false)
    expect(submitMayHaveCreatedRun(httpError(422))).toBe(false)
    expect(
      submitMayHaveCreatedRun({ isAxiosError: true, code: 'ECONNABORTED' })
    ).toBe(true)
    expect(
      submitMayHaveCreatedRun({ isAxiosError: true, code: 'ECONNREFUSED' })
    ).toBe(false)
    expect(submitMayHaveCreatedRun(new Error('not axios'))).toBe(false)
    expect(
      isPreSendNetworkError({
        isAxiosError: true,
        code: 'ECONNREFUSED',
        response: { status: 502 }
      })
    ).toBe(false)
  })

  describe('reading submit idempotency support from /version', () => {
    it('a gateway that lists the capability honours the key', () => {
      expect(versionHonoursSubmitIdempotency(idempotentContract())).toBe(true)
    })

    it('the production /version before the capability does not', () => {
      expect(versionHonoursSubmitIdempotency(preIdempotencyContract())).toBe(
        false
      )
    })

    it.each([
      ['null', null],
      ['an array', []],
      ['a document without api', { version: '1.0.14' }],
      ['api without capabilities', { api: { version: 'v1' } }],
      [
        'capabilities that are not a list',
        { api: { capabilities: 'submit_idempotency' } }
      ],
      [
        'other capabilities only',
        { api: { capabilities: ['something_else'] } }
      ],
      [
        'a capability that only contains the name',
        { api: { capabilities: ['submit_idempotency_v0'] } }
      ]
    ])('%s does not list submit idempotency', (_label, document) => {
      expect(versionHonoursSubmitIdempotency(document)).toBe(false)
    })
  })
})
