import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'
import axios from '../__fixtures__/axios'

jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('axios', () => ({ default: axios }))

const { AppSecAIRuntime, buildSubmitFormData, getSubmitOutcomeUnknownInfo } =
  await import('../src/common/core/index.js')
const { idempotentContract, preIdempotencyContract } =
  await import('../__fixtures__/submit-contract.js')

const API_URL = 'https://api.appsecai.example'
const SUBMIT_URL = `${API_URL}/api-product/submit`
const CONTRACT_URL = `${API_URL}/version`
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const submitPayload = {
  processingMode: 'individual_cc',
  autoCreatePrs: false,
  createIssuesForIncompleteRemediations: false,
  commentModificationMode: 'basic'
}
const inputFiles = [{ path: 'results.sarif', buffer: Buffer.from('{}') }]

/** An axios-shaped error: an HTTP response when `status` is set, otherwise a transport failure with `code`. */
function axiosError(fields: {
  status?: number
  data?: unknown
  headers?: Record<string, string>
  code?: string
}): Error {
  return Object.assign(new Error(fields.code ?? `HTTP ${fields.status}`), {
    isAxiosError: true,
    code: fields.code,
    response:
      fields.status === undefined
        ? undefined
        : {
            status: fields.status,
            data: fields.data ?? {},
            headers: fields.headers ?? {}
          }
  })
}

function idempotencyError(status: number, code: string, retryAfter?: string) {
  return axiosError({
    status,
    data: {
      detail: {
        message: 'Submission failed',
        description: `${code} description`,
        steps: [],
        code,
        error_detail: { idempotency_key: 'k', retry_after_seconds: 5 }
      }
    },
    headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter }
  })
}

const replayed = {
  data: {
    message: 'Submission successful',
    steps: [],
    run_id: 'run-original',
    idempotent_replay: true
  }
}

/** Serves `contract` (or fails with it when it is an Error) at /version. */
function serveContract(contract: unknown): void {
  axios.get.mockImplementation((async (url: string) => {
    if (url !== CONTRACT_URL) throw new Error(`unexpected GET ${url}`)
    if (contract instanceof Error) throw contract
    return { data: contract }
  }) as never)
}

/** Answers each submit with the next entry, repeating the last one. */
function answerSubmits(answers: Array<Error | { data: unknown }>): void {
  let index = 0
  axios.post.mockImplementation((async () => {
    const answer = answers[Math.min(index, answers.length - 1)]
    index += 1
    if (answer instanceof Error) throw answer
    return answer
  }) as never)
}

function sentKeys(): string[] {
  return axios.post.mock.calls.map(
    ([, , config]) =>
      (config as { headers: Record<string, string> }).headers['Idempotency-Key']
  )
}

function newRuntime(submitRetry = {}) {
  return new AppSecAIRuntime({
    apiUrl: API_URL,
    getAuthToken: async () => 'token-123',
    submitRetry: { baseDelayMs: 1, ...submitRetry }
  })
}

describe('common core runtime', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    axios.isAxiosError.mockImplementation(
      (payload): payload is never =>
        !!payload && typeof payload === 'object' && 'isAxiosError' in payload
    )
  })

  it('builds canonical submit payload defaults', () => {
    const formData = buildSubmitFormData(
      [{ path: 'results.sarif', buffer: Buffer.from('{}') }],
      {
        processingMode: 'individual_cc',
        autoCreatePrs: false,
        autoRemediate: true,
        createIssuesForIncompleteRemediations: false,
        commentModificationMode: 'basic'
      }
    )

    expect(formData.get('processing_mode')).toBe('individual_cc')
    expect(formData.get('auto_create_prs')).toBe('false')
    expect(formData.get('auto_remediate')).toBe('true')
    expect(formData.get('create_issues_for_incomplete_remediations')).toBe(
      'false'
    )
    expect(formData.get('comment_modification_mode')).toBe('basic')
    expect(formData.get('experiment')).toBeNull()
    expect(formData.get('update_context')).toBeNull()
    expect(formData.get('grouping_enabled')).toBeNull()
  })

  it('omits auto_remediate when it is not set', () => {
    const formData = buildSubmitFormData(
      [{ path: 'results.sarif', buffer: Buffer.from('{}') }],
      {
        processingMode: 'individual_cc',
        autoCreatePrs: false,
        createIssuesForIncompleteRemediations: false,
        commentModificationMode: 'basic'
      }
    )

    expect(formData.has('auto_remediate')).toBe(false)
    expect(formData.get('auto_create_prs')).toBe('false')
  })

  it('omits processing_mode and grouping_strategy when they are not set', () => {
    const formData = buildSubmitFormData(
      [{ path: 'results.sarif', buffer: Buffer.from('{}') }],
      {
        autoCreatePrs: false,
        createIssuesForIncompleteRemediations: false,
        commentModificationMode: 'basic'
      }
    )

    expect(formData.has('processing_mode')).toBe(false)
    expect(formData.has('grouping_strategy')).toBe(false)
    expect(formData.get('auto_create_prs')).toBe('false')
    expect(formData.get('comment_modification_mode')).toBe('basic')
  })

  it('uses repeated files fields for multi-file submissions', () => {
    const formData = buildSubmitFormData(
      [
        { path: 'semgrep.sarif', buffer: Buffer.from('{}') },
        { path: 'codeql.sarif', buffer: Buffer.from('{}') }
      ],
      {
        processingMode: 'group_cc',
        autoCreatePrs: true,
        autoRemediate: false,
        createIssuesForIncompleteRemediations: true,
        commentModificationMode: 'verbose',
        groupingStrategy: 'smart',
        groupingStage: 'pre_remediation',
        maxVulnerabilitiesPerPr: 25
      }
    )

    expect(formData.get('file')).toBeNull()
    expect(formData.getAll('files')).toHaveLength(2)
    expect(formData.get('processing_mode')).toBe('group_cc')
    expect(formData.get('auto_create_prs')).toBe('true')
    expect(formData.get('auto_remediate')).toBe('false')
    expect(formData.get('grouping_strategy')).toBe('smart')
    expect(formData.get('grouping_stage')).toBe('pre_remediation')
    expect(formData.get('experiment')).toBeNull()
    expect(formData.get('max_vulnerabilities_per_pr')).toBe('25')
  })

  it('submits through the configured transport with auth and timeout', async () => {
    axios.post.mockResolvedValue({ data: { ok: true } })
    const runtime = new AppSecAIRuntime({
      apiUrl: 'https://api.appsecai.example',
      getAuthToken: async () => 'token-123'
    })

    await runtime.submitRun(
      [{ path: 'results.sarif', buffer: Buffer.from('{}') }],
      {
        processingMode: 'individual_cc',
        autoCreatePrs: false,
        autoRemediate: true,
        createIssuesForIncompleteRemediations: false,
        commentModificationMode: 'basic'
      }
    )

    expect(axios.post).toHaveBeenCalledWith(
      'https://api.appsecai.example/api-product/submit',
      expect.any(FormData),
      {
        headers: {
          Authorization: 'Bearer token-123',
          'Idempotency-Key': expect.stringMatching(UUID_PATTERN)
        },
        timeout: 480000
      }
    )
  })

  it('sends the caller-supplied idempotency key without auth when there is no token', async () => {
    axios.post.mockResolvedValue({ data: { ok: true } })
    const runtime = new AppSecAIRuntime({
      apiUrl: API_URL,
      getAuthToken: async () => undefined
    })

    await runtime.submitRun(inputFiles, submitPayload, {
      idempotencyKey: 'gha-key-0001'
    })

    expect(axios.post).toHaveBeenCalledWith(SUBMIT_URL, expect.any(FormData), {
      headers: { 'Idempotency-Key': 'gha-key-0001' },
      timeout: 480000
    })
  })

  describe('submit resend policy', () => {
    it.each([
      ['HTTP 503', () => axiosError({ status: 503 })],
      ['HTTP 504', () => axiosError({ status: 504 })],
      ['HTTP 408', () => axiosError({ status: 408 })],
      ['its own timeout', () => axiosError({ code: 'ECONNABORTED' })],
      ['a connection reset', () => axiosError({ code: 'ECONNRESET' })],
      ['a transport failure without a code', () => axiosError({})]
    ])(
      'does not resend after %s when the server contract has no submit idempotency',
      async (_label, failure) => {
        serveContract(preIdempotencyContract())
        answerSubmits([failure()])

        const error = await newRuntime()
          .submitRun(inputFiles, submitPayload)
          .catch((err: unknown) => err)

        expect(axios.post).toHaveBeenCalledTimes(1)
        expect(axios.get).toHaveBeenCalledTimes(1)
        expect(getSubmitOutcomeUnknownInfo(error)).toEqual({
          idempotencyKey: sentKeys()[0],
          idempotencyKeyHonoured: false
        })
      }
    )

    it.each([
      ['HTTP 502', () => axiosError({ status: 502 })],
      ['its own timeout', () => axiosError({ code: 'ECONNABORTED' })],
      [
        'a timeout reported as ETIMEDOUT',
        () => axiosError({ code: 'ETIMEDOUT' })
      ],
      ['a connection reset', () => axiosError({ code: 'ECONNRESET' })]
    ])(
      'resends with the same key after %s when the server honours idempotency keys',
      async (_label, failure) => {
        serveContract(idempotentContract())
        answerSubmits([failure(), replayed])

        const response = await newRuntime().submitRun(inputFiles, submitPayload)

        expect(response).toEqual(replayed)
        const keys = sentKeys()
        expect(keys).toHaveLength(2)
        expect(keys[0]).toMatch(UUID_PATTERN)
        expect(keys[1]).toBe(keys[0])
        // The same multipart body is resent.
        expect(axios.post.mock.calls[1][1]).toBe(axios.post.mock.calls[0][1])
      }
    )

    it('learns submit idempotency from /version, never from the OpenAPI document', async () => {
      serveContract(idempotentContract())
      answerSubmits([axiosError({ status: 502 }), replayed])

      await expect(
        newRuntime().submitRun(inputFiles, submitPayload)
      ).resolves.toEqual(replayed)
      expect(axios.get).toHaveBeenCalledTimes(1)
      expect(axios.get.mock.calls[0][0]).toBe(`${API_URL}/version`)
      expect(axios.post).toHaveBeenCalledTimes(2)
    })

    it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH'])(
      'resends after %s without reading the contract, since nothing was sent',
      async (code) => {
        serveContract(new Error('contract must not be read'))
        answerSubmits([axiosError({ code }), replayed])

        await expect(
          newRuntime().submitRun(inputFiles, submitPayload)
        ).resolves.toEqual(replayed)
        expect(axios.post).toHaveBeenCalledTimes(2)
        expect(axios.get).not.toHaveBeenCalled()
      }
    )

    it('reads the error code from the cause when axios leaves it unset', async () => {
      serveContract(new Error('contract must not be read'))
      const failure = Object.assign(axiosError({}), {
        cause: { code: 'ECONNREFUSED' }
      })
      answerSubmits([failure, replayed])

      await expect(
        newRuntime().submitRun(inputFiles, submitPayload)
      ).resolves.toEqual(replayed)
      expect(axios.post).toHaveBeenCalledTimes(2)
    })

    it('does not resend when the contract cannot be read', async () => {
      serveContract(new Error('blocked'))
      answerSubmits([axiosError({ status: 504 })])

      const error = await newRuntime()
        .submitRun(inputFiles, submitPayload)
        .catch((err: unknown) => err)

      expect(axios.post).toHaveBeenCalledTimes(1)
      expect(getSubmitOutcomeUnknownInfo(error)?.idempotencyKeyHonoured).toBe(
        false
      )
    })

    it('stops after the configured resends and reports the outcome as unknown', async () => {
      serveContract(idempotentContract())
      answerSubmits([axiosError({ status: 503 })])

      const error = await newRuntime({ maxRetries: 2 })
        .submitRun(inputFiles, submitPayload)
        .catch((err: unknown) => err)

      expect(axios.post).toHaveBeenCalledTimes(3)
      // The contract is read once and the answer kept.
      expect(axios.get).toHaveBeenCalledTimes(1)
      expect(new Set(sentKeys()).size).toBe(1)
      expect(getSubmitOutcomeUnknownInfo(error)).toEqual({
        idempotencyKey: sentKeys()[0],
        idempotencyKeyHonoured: true
      })
    })

    it('uses the default of four resends', async () => {
      serveContract(idempotentContract())
      answerSubmits([axiosError({ status: 503 })])

      await newRuntime()
        .submitRun(inputFiles, submitPayload)
        .catch(() => undefined)

      expect(axios.post).toHaveBeenCalledTimes(5)
    })

    it('resends after a 409 in progress without reading the contract', async () => {
      serveContract(new Error('contract must not be read'))
      answerSubmits([
        idempotencyError(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', '0'),
        idempotencyError(409, 'IDEMPOTENCY_ATTEMPT_SUPERSEDED', '0'),
        replayed
      ])

      await expect(
        newRuntime().submitRun(inputFiles, submitPayload)
      ).resolves.toEqual(replayed)
      expect(axios.post).toHaveBeenCalledTimes(3)
      expect(axios.get).not.toHaveBeenCalled()
    })

    it('waits for Retry-After, capped at the configured maximum', async () => {
      jest.useFakeTimers()
      try {
        serveContract(idempotentContract())
        answerSubmits([
          idempotencyError(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', '3600'),
          replayed
        ])

        const pending = newRuntime({ retryAfterMaxMs: 250 }).submitRun(
          inputFiles,
          submitPayload
        )
        await jest.advanceTimersByTimeAsync(249)
        expect(axios.post).toHaveBeenCalledTimes(1)
        await jest.advanceTimersByTimeAsync(1)
        await expect(pending).resolves.toEqual(replayed)
      } finally {
        jest.useRealTimers()
      }
    })

    it('uses retry_after_seconds from the body when the 409 has no Retry-After header', async () => {
      jest.useFakeTimers()
      try {
        serveContract(idempotentContract())
        answerSubmits([
          idempotencyError(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'),
          replayed
        ])

        const pending = newRuntime().submitRun(inputFiles, submitPayload)
        await jest.advanceTimersByTimeAsync(4_999)
        expect(axios.post).toHaveBeenCalledTimes(1)
        await jest.advanceTimersByTimeAsync(1)
        await expect(pending).resolves.toEqual(replayed)
      } finally {
        jest.useRealTimers()
      }
    })

    it('falls back to backoff when a 409 in progress gives no wait at all', async () => {
      serveContract(idempotentContract())
      const noWait = axiosError({
        status: 409,
        data: { detail: { code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS' } }
      })
      answerSubmits([noWait, replayed])

      await expect(
        newRuntime().submitRun(inputFiles, submitPayload)
      ).resolves.toEqual(replayed)
      expect(axios.post).toHaveBeenCalledTimes(2)
    })

    it('reports a key still in progress after every resend as an unknown outcome', async () => {
      serveContract(idempotentContract())
      answerSubmits([
        idempotencyError(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', '0')
      ])

      const error = await newRuntime({ maxRetries: 1 })
        .submitRun(inputFiles, submitPayload)
        .catch((err: unknown) => err)

      expect(axios.post).toHaveBeenCalledTimes(2)
      expect(getSubmitOutcomeUnknownInfo(error)?.idempotencyKeyHonoured).toBe(
        true
      )
    })

    it('resends HTTP 502 IDEMPOTENCY_UNAVAILABLE, answered before anything is uploaded', async () => {
      serveContract(preIdempotencyContract())
      answerSubmits([
        idempotencyError(502, 'IDEMPOTENCY_UNAVAILABLE'),
        replayed
      ])

      await expect(
        newRuntime().submitRun(inputFiles, submitPayload)
      ).resolves.toEqual(replayed)
      expect(axios.get).not.toHaveBeenCalled()
    })

    it.each([
      [422, 'IDEMPOTENCY_KEY_REUSED'],
      [400, 'IDEMPOTENCY_KEY_INVALID'],
      [409, 'IDEMPOTENCY_RUN_UNAVAILABLE'],
      [403, 'github_app_repo_access_missing']
    ])(
      'does not resend HTTP %i %s and reports a definite rejection',
      async (status, code) => {
        serveContract(idempotentContract())
        answerSubmits([idempotencyError(status, code)])

        const error = await newRuntime()
          .submitRun(inputFiles, submitPayload)
          .catch((err: unknown) => err)

        expect(axios.post).toHaveBeenCalledTimes(1)
        expect(getSubmitOutcomeUnknownInfo(error)).toBeUndefined()
      }
    )

    it.each([
      ['never leaves the runner', () => axiosError({ code: 'ECONNREFUSED' })],
      [
        'is rejected outright',
        () => idempotencyError(403, 'github_app_repo_access_missing')
      ]
    ])(
      'keeps the outcome unknown when the last resend %s after an earlier attempt may have created a run',
      async (_label, lastFailure) => {
        serveContract(idempotentContract())
        answerSubmits([axiosError({ status: 502 }), lastFailure()])

        const error = await newRuntime({ maxRetries: 1 })
          .submitRun(inputFiles, submitPayload)
          .catch((err: unknown) => err)

        expect(axios.post).toHaveBeenCalledTimes(2)
        expect(getSubmitOutcomeUnknownInfo(error)).toEqual({
          idempotencyKey: sentKeys()[0],
          idempotencyKeyHonoured: true
        })
      }
    )

    it('does not mark a submit whose every attempt failed before sending', async () => {
      serveContract(new Error('contract must not be read'))
      answerSubmits([axiosError({ code: 'ECONNREFUSED' })])

      const error = await newRuntime({ maxRetries: 2 })
        .submitRun(inputFiles, submitPayload)
        .catch((err: unknown) => err)

      expect(axios.post).toHaveBeenCalledTimes(3)
      expect(getSubmitOutcomeUnknownInfo(error)).toBeUndefined()
    })

    it('does not resend or mark a non-axios failure', async () => {
      serveContract(idempotentContract())
      answerSubmits([new Error('form serialization failed')])

      const error = await newRuntime()
        .submitRun(inputFiles, submitPayload)
        .catch((err: unknown) => err)

      expect(axios.post).toHaveBeenCalledTimes(1)
      expect(getSubmitOutcomeUnknownInfo(error)).toBeUndefined()
    })

    it('uses a new key for each submit', async () => {
      answerSubmits([replayed])
      const runtime = newRuntime()

      await runtime.submitRun(inputFiles, submitPayload)
      await runtime.submitRun(inputFiles, submitPayload)

      const keys = sentKeys()
      expect(keys).toHaveLength(2)
      expect(keys[0]).not.toBe(keys[1])
    })
  })

  it('routes status and finalize requests through runtime endpoints', async () => {
    axios.get.mockResolvedValue({ data: { ok: true } })
    axios.post.mockResolvedValue({ data: { ok: true } })
    const runtime = new AppSecAIRuntime({
      apiUrl: 'https://api.appsecai.example',
      getAuthToken: async () => undefined
    })

    await runtime.getStatus('run-1', { organizationId: 'org-1' })
    await runtime.finalizeRun('run-1', { organizationId: 'org-1' })

    expect(axios.get).toHaveBeenCalledWith(
      'https://api.appsecai.example/api-product/organizations/org-1/runs/run-1/status',
      { headers: undefined, timeout: 15000 }
    )
    expect(axios.post).toHaveBeenCalledWith(
      'https://api.appsecai.example/api-product/organizations/org-1/runs/run-1/compute-summary',
      {},
      { headers: undefined, timeout: 30000 }
    )
  })
})
