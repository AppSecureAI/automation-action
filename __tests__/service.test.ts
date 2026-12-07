/**
 * Unit tests for src/service.ts
 */
import github from '../__fixtures__/github.js'
import store from '../src/store'
import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'
import axios from '../__fixtures__/axios'
import {
  logSteps,
  logProcessTracking,
  logSummary
} from '../__fixtures__/utils.js'

jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('@actions/github', github)

jest.unstable_mockModule('axios', () => ({ default: axios }))

const mockGetApiUrl = jest.fn()
const mockGetMode = jest.fn()
const mockGetAutoCreatePrs = jest.fn()
const mockGetCreateIssuesForIncompleteRemediations = jest.fn()
const mockGetCommentModificationMode = jest.fn()
const mockGetMaxVulnerabilitiesPerPr = jest.fn()
const mockIsMaxVulnerabilitiesPerPrConfigured = jest.fn()
const mockGetGroupingEnabled = jest.fn()
const mockGetGroupingStrategy = jest.fn()
const mockGetGroupingStage = jest.fn()
const mockIsGroupingStageConfigured = jest.fn()
const mockGetPrAudience = jest.fn()
const mockGetUpdateContext = jest.fn()
const mockGetAllowMissingRepoAccess = jest.fn()
const mockGetAutoRemediate = jest.fn()

jest.mock('../src/input', () => ({
  __esModule: true,
  getApiUrl: mockGetApiUrl,
  getMode: mockGetMode,
  getAutoCreatePrs: mockGetAutoCreatePrs,
  getAutoRemediate: mockGetAutoRemediate,
  getCreateIssuesForIncompleteRemediations:
    mockGetCreateIssuesForIncompleteRemediations,
  getCommentModificationMode: mockGetCommentModificationMode,
  getMaxVulnerabilitiesPerPr: mockGetMaxVulnerabilitiesPerPr,
  isMaxVulnerabilitiesPerPrConfigured: mockIsMaxVulnerabilitiesPerPrConfigured,
  getGroupingEnabled: mockGetGroupingEnabled,
  getGroupingStrategy: mockGetGroupingStrategy,
  getGroupingStage: mockGetGroupingStage,
  isGroupingStageConfigured: mockIsGroupingStageConfigured,
  getPrAudience: mockGetPrAudience,
  getUpdateContext: mockGetUpdateContext,
  getAllowMissingRepoAccess: mockGetAllowMissingRepoAccess
}))
jest.mock('../src/store', () => ({
  __esModule: true,
  default: { finalLogPrinted: {} }
}))

const { getIdToken } = await import('../src/github.js')

jest.mock('../src/github', () => ({
  __esModule: true,
  default: { getIdToken }
}))

jest.unstable_mockModule('../src/utils', () => ({
  logSteps,
  logProcessTracking,
  logSummary
}))

const serviceModule = await import('../src/service')
const {
  submitRun,
  getStatus,
  pollStatusUntilComplete,
  finalizeRun,
  delay,
  MAX_CONSECUTIVE_NETWORK_ERRORS,
  fetchWithRetry,
  cancelRun
} = serviceModule

// Note: We keep the serviceModule import to access named exports
// The delay function is used in tests that use fake timers

describe('service.ts', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    // Set the action's inputs as return values from core.getInput().
    core.getInput.mockImplementation((name: string) => {
      if (name === 'api-url') return 'https://some-url'
      if (name === 'comment-modification-mode') return 'basic'
      return ''
    })
    mockGetApiUrl.mockReturnValue('https://some-url')
    mockGetMode.mockReturnValue('individual')
    mockGetAutoCreatePrs.mockReturnValue('true')
    mockGetAutoRemediate.mockReturnValue(true)
    mockGetCreateIssuesForIncompleteRemediations.mockReturnValue('true')
    mockGetCommentModificationMode.mockReturnValue('basic')
    mockGetMaxVulnerabilitiesPerPr.mockReturnValue(10)
    mockIsMaxVulnerabilitiesPerPrConfigured.mockReturnValue(false)
    mockGetGroupingEnabled.mockReturnValue(false)
    mockGetGroupingStrategy.mockReturnValue('cwe_category')
    mockGetGroupingStage.mockReturnValue('pre_push')
    mockIsGroupingStageConfigured.mockReturnValue(false)
    mockGetPrAudience.mockReturnValue('')
    mockGetUpdateContext.mockReturnValue(false)
    mockGetAllowMissingRepoAccess.mockReturnValue(false)
    store.finalLogPrinted = {}
    logSteps.mockClear()
    logProcessTracking.mockClear()
    logSummary.mockClear()
  })

  afterEach(() => {
    store.finalLogPrinted = {}
  })

  describe('submitRun', () => {
    it('returns processed output on success', async () => {
      axios.post.mockResolvedValue({
        data: {
          message: 'File processed successfully',
          run_id: 'run-12345',
          description: 'Processing completed', // Add if required
          steps: [] // Add if required
        }
      })

      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)
      const result = await submitRun(inputBuffer, 'file')

      expect(result).toEqual({
        message: 'File processed successfully',
        run_id: 'run-12345'
      })
    })

    it('handles API response schema validation failure', async () => {
      axios.post.mockResolvedValue({ data: { invalid: 'data' } })
      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)
      await expect(submitRun(inputBuffer, 'file')).rejects.toThrow()
    })

    it('retries transient 503 submit failures with the same key when the server honours it', async () => {
      const { idempotentContract } =
        await import('../__fixtures__/submit-contract.js')
      axios.get.mockResolvedValue({ data: idempotentContract() })
      const transientError = new Error('Service Unavailable')
      Object.assign(transientError, {
        isAxiosError: true,
        response: { status: 503 }
      })

      axios.post.mockRejectedValueOnce(transientError).mockResolvedValueOnce({
        data: {
          message: 'File processed successfully',
          run_id: 'run-12345',
          description: 'Processing completed',
          steps: []
        }
      })

      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)
      const result = await submitRun(inputBuffer, 'file')

      expect(result).toEqual({
        message: 'File processed successfully',
        run_id: 'run-12345'
      })
      expect(axios.post).toHaveBeenCalledTimes(2)
      const keys = axios.post.mock.calls.map(
        ([, , config]) =>
          (config as { headers: Record<string, string> }).headers[
            'Idempotency-Key'
          ]
      )
      expect(keys[1]).toBe(keys[0])
    })

    it('does not resend a 503 to a server without submit idempotency and warns that a run may exist', async () => {
      const { preIdempotencyContract } =
        await import('../__fixtures__/submit-contract.js')
      axios.get.mockResolvedValue({ data: preIdempotencyContract() })
      const transientError = new Error('Service Unavailable')
      Object.assign(transientError, {
        isAxiosError: true,
        response: { status: 503 }
      })
      axios.post.mockRejectedValue(transientError)

      await expect(submitRun(Buffer.from('{}'), 'file')).rejects.toThrow(
        'SERVER ERROR'
      )

      expect(axios.post).toHaveBeenCalledTimes(1)
      const warnings = (core.warning as jest.Mock).mock.calls.map(
        (call) => call[0] as string
      )
      expect(warnings).toEqual([
        expect.stringContaining('so a run may already exist')
      ])
      expect(warnings[0]).toContain('did not resend it')
      expect(warnings[0]).toMatch(/idempotency key: [0-9a-f-]{36}\)/)
    })

    it('warns that at most one run exists after resends to a server that honours the key', async () => {
      const { idempotentContract } =
        await import('../__fixtures__/submit-contract.js')
      axios.get.mockResolvedValue({ data: idempotentContract() })
      const timeoutError = new Error('timeout of 480000ms exceeded')
      Object.assign(timeoutError, { code: 'ECONNABORTED', isAxiosError: true })
      axios.post.mockRejectedValue(timeoutError)

      await expect(submitRun(Buffer.from('{}'), 'file')).rejects.toThrow(
        'Request timed out'
      )

      expect(axios.post).toHaveBeenCalledTimes(5)
      expect(core.warning).toHaveBeenCalledWith(
        expect.stringContaining('at most one run exists for this submit')
      )
    })

    it('reports a replayed run and returns the indicator', async () => {
      axios.post.mockResolvedValue({
        data: {
          message: 'Submission successful',
          run_id: 'run-original',
          organization_id: 'org-1',
          steps: [],
          idempotent_replay: true
        }
      })

      const result = await submitRun(Buffer.from('{}'), 'file')

      expect(result).toEqual({
        message: 'Submission successful',
        run_id: 'run-original',
        organization_id: 'org-1',
        idempotent_replay: true
      })
      expect(core.info).toHaveBeenCalledWith(
        expect.stringContaining(
          'already created run run-original; no new run was created'
        )
      )
    })

    it('returns no run for a gateway response whose organization_id is null', async () => {
      const { gatewaySubmitResponse } =
        await import('../__fixtures__/submit-contract.js')
      axios.post.mockResolvedValue({
        data: gatewaySubmitResponse({ message: 'Submission not needed' })
      })

      const result = await submitRun(Buffer.from('{}'), 'file')

      expect(result).toEqual({
        message: 'Submission not needed',
        run_id: null,
        organization_id: undefined,
        idempotent_replay: false
      })
      expect(core.error).not.toHaveBeenCalled()
    })

    it.each([
      [
        409,
        'IDEMPOTENCY_RUN_UNAVAILABLE',
        'The Run this Idempotency-Key created is no longer available.',
        '[IDEMPOTENCY_RUN_UNAVAILABLE] The Run this Idempotency-Key created is no longer available.'
      ],
      [
        400,
        'IDEMPOTENCY_KEY_INVALID',
        'Idempotency-Key must be 8-200 characters.',
        '[IDEMPOTENCY_KEY_INVALID] Idempotency-Key must be 8-200 characters.'
      ],
      [
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different request.',
        'This Idempotency-Key was already used with a different request.'
      ]
    ])(
      'reports the gateway description for a %i %s refusal without resending',
      async (status, code, description, expected) => {
        const { gatewayIdempotencyRefusal } =
          await import('../__fixtures__/submit-contract.js')
        axios.post.mockRejectedValue(
          gatewayIdempotencyRefusal(status, code, description)
        )

        await expect(submitRun(Buffer.from('{}'), 'file')).rejects.toThrow(
          expected
        )

        expect(axios.post).toHaveBeenCalledTimes(1)
        expect(axios.get).not.toHaveBeenCalled()
        expect(core.warning).not.toHaveBeenCalled()
      }
    )

    it('handles API error with detail description', async () => {
      axios.post.mockRejectedValue({
        response: {
          data: { detail: { description: 'Some error description' } }
        }
      })
      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)
      await expect(submitRun(inputBuffer, 'file')).rejects.toThrow()
    })

    it('handles API error with steps data', async () => {
      axios.post.mockRejectedValue({
        response: { data: { detail: { steps: [] } } }
      })
      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)
      await expect(submitRun(inputBuffer, 'file')).rejects.toThrow()
    })

    it('handles API error without response data', async () => {
      axios.post.mockRejectedValue(new Error('Network error'))
      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)
      await expect(submitRun(inputBuffer, 'file')).rejects.toThrow()
    })

    it('logs steps when API returns steps in success response', async () => {
      axios.post.mockResolvedValue({
        data: {
          message: 'File processed successfully',
          run_id: 'run-12345',
          description: 'Processing completed',
          steps: [
            { name: 'step1', status: 'completed', detail: 'Step 1 done' },
            { name: 'step2', status: 'in_progress', detail: 'Step 2 running' }
          ]
        }
      })

      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)
      const result = await submitRun(inputBuffer, 'file')

      expect(result).toEqual({
        message: 'File processed successfully',
        run_id: 'run-12345'
      })

      expect(logSteps).toHaveBeenCalledWith(
        [
          { name: 'step1', status: 'completed', detail: 'Step 1 done' },
          { name: 'step2', status: 'in_progress', detail: 'Step 2 running' }
        ],
        'Submit Analysis for Processing'
      )
    })

    it('handles API error with invalid steps data', async () => {
      axios.post.mockRejectedValue({
        response: {
          data: {
            detail: {
              description: 'Error with steps',
              steps: 'invalid-steps-data' // Invalid format
            }
          }
        }
      })

      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)
      await expect(submitRun(inputBuffer, 'file')).rejects.toThrow()
    })
    // Test for submitRun timeout handling
    it('handles timeout in submitRun', async () => {
      const timeoutError = new Error('timeout of 480000ms exceeded')
      Object.assign(timeoutError, {
        code: 'ECONNABORTED',
        isAxiosError: true
      })

      axios.post.mockRejectedValue(timeoutError)

      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)

      await expect(submitRun(inputBuffer, 'file')).rejects.toThrow(
        '[Submit Analysis for Processing] Call failed: Request timed out. Please try again later.'
      )
    })

    // Test for API error with response but no data (500 error now shows formatted message)
    it('handles API error with response but no data in submitRun', async () => {
      axios.post.mockRejectedValue({
        response: { status: 500 }, // No data property
        isAxiosError: true,
        message: 'Internal Server Error'
      })

      const jsonData = JSON.stringify({ key: 'value' })
      const inputBuffer = Buffer.from(jsonData)

      await expect(submitRun(inputBuffer, 'file')).rejects.toThrow(
        'SERVER ERROR'
      )
    })

    describe('processing mode contract and payload alignment', () => {
      const savedEnv: Record<string, string | undefined> = {}
      const envKeys = [
        'PROCESSING_MODE',
        'GROUPING_ENABLED',
        'GROUPING_STRATEGY',
        'GROUPING_STAGE',
        'UPDATE_CONTEXT',
        'AUTO_CREATE_PRS',
        'CREATE_ISSUES_FOR_INCOMPLETE_REMEDIATIONS',
        'COMMENT_MODIFICATION_MODE',
        'PR_AUDIENCE',
        'MAX_VULNERABILITIES_PER_PR'
      ]

      beforeEach(() => {
        // Save and clear env vars to prevent cross-test contamination
        for (const k of envKeys) {
          savedEnv[k] = process.env[k]
          delete process.env[k]
        }
        // Use a known-good core.getInput for these tests so real input
        // functions don't emit unexpected warnings
        core.getInput.mockImplementation((name: string) => {
          if (name === 'api-url') return 'https://some-url'
          return ''
        })
        axios.post.mockResolvedValue({
          data: {
            message: 'File processed successfully',
            run_id: 'run-99',
            steps: []
          }
        })
      })

      afterEach(() => {
        for (const k of envKeys) {
          if (savedEnv[k] === undefined) {
            delete process.env[k]
          } else {
            process.env[k] = savedEnv[k]
          }
        }
      })

      it('forwards group_cc as processing_mode in payload', async () => {
        process.env.PROCESSING_MODE = 'group_cc'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('processing_mode')).toBe('group_cc')
      })

      it('omits processing_mode and grouping_strategy when neither is set so the server default applies', async () => {
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.has('processing_mode')).toBe(false)
        expect(formData.has('grouping_strategy')).toBe(false)
        // Other submit controls are still sent.
        expect(formData.get('auto_create_prs')).toBe('false')
        expect(formData.get('comment_modification_mode')).toBe('basic')
        expect(core.warning).not.toHaveBeenCalledWith(
          expect.stringContaining('processing-mode')
        )
      })

      it.each(['individual', 'individual_cc', 'group_cc'])(
        'forwards an explicit processing mode %s unchanged',
        async (mode) => {
          process.env.PROCESSING_MODE = mode
          const buf = Buffer.from('{}')
          await submitRun(buf, 'file.json')
          const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
          expect(formData.get('processing_mode')).toBe(mode)
        }
      )

      it('forwards an explicit grouping strategy unchanged', async () => {
        process.env.GROUPING_STRATEGY = 'cwe_category'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('grouping_strategy')).toBe('cwe_category')
      })

      it('omits processing_mode and warns when the mode is not recognised', async () => {
        process.env.PROCESSING_MODE = 'turbo_mode'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.has('processing_mode')).toBe(false)
        expect(core.warning).toHaveBeenCalledWith(
          expect.stringContaining('"turbo_mode" is not valid')
        )
      })

      it('omits grouping_strategy and warns when the strategy is not recognised', async () => {
        process.env.GROUPING_STRATEGY = 'by_vibes'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.has('grouping_strategy')).toBe(false)
        expect(core.warning).toHaveBeenCalledWith(
          expect.stringContaining('Invalid grouping-strategy "by_vibes"')
        )
      })

      it('does not include grouping_enabled in payload even when grouping-enabled=true', async () => {
        process.env.GROUPING_ENABLED = 'true'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('grouping_enabled')).toBeNull()
        expect(formData.get('grouping_strategy')).toBeNull()
        expect(formData.get('grouping_stage')).toBeNull()
      })

      it('includes grouping_strategy and grouping_stage when explicitly configured', async () => {
        process.env.GROUPING_STRATEGY = 'smart'
        process.env.GROUPING_STAGE = 'pre_remediation'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('grouping_strategy')).toBe('smart')
        expect(formData.get('grouping_stage')).toBe('pre_remediation')
      })

      it('includes max_vulnerabilities_per_pr when configured', async () => {
        process.env.MAX_VULNERABILITIES_PER_PR = '25'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('max_vulnerabilities_per_pr')).toBe('25')
      })

      it('includes pr_audience when configured', async () => {
        process.env.PR_AUDIENCE = 'security,engineering'
        mockGetPrAudience.mockReturnValue('security,engineering')
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('pr_audience')).toBe('security,engineering')
      })

      it('omits pr_audience when unconfigured', async () => {
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('pr_audience')).toBeNull()
      })

      it('uses repeated files fields for multi-SAST submissions', async () => {
        await submitRun([
          { path: 'semgrep.sarif', buffer: Buffer.from('{}') },
          { path: 'codeql.sarif', buffer: Buffer.from('{}') }
        ])
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('file')).toBeNull()
        expect(formData.getAll('files')).toHaveLength(2)
      })

      it('omits deprecated legacy solver fields from submit payload', async () => {
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('use_triage_cc')).toBeNull()
        expect(formData.get('triage_method')).toBeNull()
        expect(formData.get('use_remediate_cc')).toBeNull()
        expect(formData.get('remediate_method')).toBeNull()
        expect(formData.get('use_validate_cc')).toBeNull()
        expect(formData.get('validate_method')).toBeNull()
        expect(formData.get('use_remediate_loop_cc')).toBeNull()
      })

      it('does not include update_context in payload even when update-context=true', async () => {
        process.env.UPDATE_CONTEXT = 'true'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('update_context')).toBeNull()
      })

      it('does not emit unsupported-field warning when grouping-enabled=true', async () => {
        process.env.GROUPING_ENABLED = 'true'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const warningCalls = (core.warning as jest.Mock).mock.calls.map(
          (c) => c[0] as string
        )
        expect(
          warningCalls.some((msg) =>
            msg.includes('grouping fields are not supported')
          )
        ).toBe(false)
      })

      it('emits warning when update-context=true (unsupported field)', async () => {
        process.env.UPDATE_CONTEXT = 'true'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        expect(core.warning).toHaveBeenCalledWith(
          expect.stringContaining('update-context is set but is not supported')
        )
      })

      it('does not emit unsupported-field warnings when grouping and update-context are false', async () => {
        process.env.GROUPING_ENABLED = 'false'
        process.env.UPDATE_CONTEXT = 'false'
        const buf = Buffer.from('{}')
        await submitRun(buf, 'file.json')
        const warningCalls = (core.warning as jest.Mock).mock.calls.map(
          (c) => c[0] as string
        )
        expect(
          warningCalls.some((msg) =>
            msg.includes('grouping fields are not supported')
          )
        ).toBe(false)
        expect(
          warningCalls.some((msg) =>
            msg.includes('update-context is set but is not supported')
          )
        ).toBe(false)
      })
    })

    describe('auto_remediate form field', () => {
      const savedEnv: Record<string, string | undefined> = {}
      const envKeys = ['AUTO_REMEDIATE', 'INPUT_AUTO_REMEDIATE']

      beforeEach(() => {
        for (const k of envKeys) {
          savedEnv[k] = process.env[k]
          delete process.env[k]
        }
        axios.post.mockResolvedValue({
          data: {
            message: 'File processed successfully',
            run_id: 'run-1',
            steps: []
          }
        })
      })

      afterEach(() => {
        for (const k of envKeys) {
          if (savedEnv[k] === undefined) {
            delete process.env[k]
          } else {
            process.env[k] = savedEnv[k]
          }
        }
      })

      it('omits auto_remediate when unset so the organization setting applies', async () => {
        await submitRun(Buffer.from('{}'), 'file.json')
        const [url, formData] = axios.post.mock.calls[0] as [string, FormData]
        expect(url).toBe('https://some-url/api-product/submit')
        expect(formData.has('auto_remediate')).toBe(false)
        expect(formData.has('processing_mode')).toBe(false)
      })

      it('sends auto_remediate=true when the auto-remediate input is true', async () => {
        core.getInput.mockImplementation((name: string) => {
          if (name === 'api-url') return 'https://some-url'
          if (name === 'comment-modification-mode') return 'basic'
          if (name === 'auto-remediate') return 'true'
          return ''
        })
        await submitRun(Buffer.from('{}'), 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [string, FormData]
        expect(formData.get('auto_remediate')).toBe('true')
      })

      it('warns and omits auto_remediate for an invalid input value', async () => {
        core.getInput.mockImplementation((name: string) => {
          if (name === 'api-url') return 'https://some-url'
          if (name === 'comment-modification-mode') return 'basic'
          if (name === 'auto-remediate') return 'maybe'
          return ''
        })
        await submitRun(Buffer.from('{}'), 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [string, FormData]
        expect(formData.has('auto_remediate')).toBe(false)
        expect(core.warning).toHaveBeenCalledWith(
          expect.stringContaining('Invalid auto-remediate value "maybe"')
        )
      })

      it('sends auto_remediate=false when the auto-remediate input is false', async () => {
        core.getInput.mockImplementation((name: string) => {
          if (name === 'api-url') return 'https://some-url'
          if (name === 'comment-modification-mode') return 'basic'
          if (name === 'auto-remediate') return 'false'
          return ''
        })
        await submitRun(Buffer.from('{}'), 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [string, FormData]
        expect(formData.get('auto_remediate')).toBe('false')
      })

      it('sends auto_remediate=false when AUTO_REMEDIATE env var is false', async () => {
        process.env.AUTO_REMEDIATE = 'false'
        await submitRun(Buffer.from('{}'), 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [string, FormData]
        expect(formData.get('auto_remediate')).toBe('false')
      })
    })

    describe('allow_missing_repo_access form field and fail-fast handling', () => {
      const savedAllowEnv: Record<string, string | undefined> = {}
      const allowEnvKeys = [
        'ALLOW_MISSING_REPO_ACCESS',
        'INPUT_ALLOW_MISSING_REPO_ACCESS'
      ]

      beforeEach(() => {
        for (const k of allowEnvKeys) {
          savedAllowEnv[k] = process.env[k]
          delete process.env[k]
        }
        core.getInput.mockImplementation((name: string) => {
          if (name === 'api-url') return 'https://some-url'
          if (name === 'comment-modification-mode') return 'basic'
          return ''
        })
      })

      afterEach(() => {
        for (const k of allowEnvKeys) {
          if (savedAllowEnv[k] === undefined) {
            delete process.env[k]
          } else {
            process.env[k] = savedAllowEnv[k]
          }
        }
      })

      it('forwards allow_missing_repo_access=false by default', async () => {
        axios.post.mockResolvedValue({
          data: {
            message: 'File processed successfully',
            run_id: 'run-1',
            steps: []
          }
        })
        await submitRun(Buffer.from('{}'), 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('allow_missing_repo_access')).toBe('false')
      })

      it('forwards allow_missing_repo_access=true and warns when override is set', async () => {
        process.env.ALLOW_MISSING_REPO_ACCESS = 'true'
        axios.post.mockResolvedValue({
          data: {
            message: 'File processed successfully',
            run_id: 'run-1',
            steps: []
          }
        })
        await submitRun(Buffer.from('{}'), 'file.json')
        const [, formData] = axios.post.mock.calls[0] as [unknown, FormData]
        expect(formData.get('allow_missing_repo_access')).toBe('true')

        const warningCalls = (core.warning as jest.Mock).mock.calls.map(
          (c) => c[0] as string
        )
        expect(
          warningCalls.some(
            (msg) =>
              msg.includes('allow-missing-repo-access is set') &&
              msg.includes('will NOT be delivered')
          )
        ).toBe(true)
      })

      it('fails fast with the verbatim Hydra message on 403 github_app_repo_access_missing', async () => {
        const hydraMessage =
          'The AppSecAI GitHub App is installed on MC-Demo-For-Me but the repository ' +
          'BenchmarkJava25-demo has not been added to the installation. Add the repository ' +
          'to the AppSecAI GitHub App, then re-run the workflow.'
        const error = new Error('Request failed with status code 403')
        Object.assign(error, {
          isAxiosError: true,
          response: {
            status: 403,
            data: {
              detail: {
                code: 'github_app_repo_access_missing',
                message: hydraMessage,
                owner: 'MC-Demo-For-Me',
                repo: 'BenchmarkJava25-demo',
                reason: 'repo not in App installation',
                source: 'preflight'
              }
            }
          }
        })
        axios.post.mockRejectedValue(error)

        await expect(submitRun(Buffer.from('{}'), 'file.json')).rejects.toThrow(
          hydraMessage
        )

        // It must be framed as a repo-access failure, not a generic error.
        const errorCalls = (core.error as jest.Mock).mock.calls.map(
          (c) => c[0] as string
        )
        const surfaced = errorCalls.find((msg) =>
          msg.includes('GITHUB APP CANNOT PUSH')
        )
        expect(surfaced).toBeDefined()
        expect(surfaced).toContain(hydraMessage)
        expect(surfaced).toContain('allow-missing-repo-access')
        // Must not look like a generic network/server error
        expect(surfaced).not.toContain('SERVER ERROR')
        expect(surfaced).not.toContain('An unexpected error occurred')
      })

      it('does not retry the 403 repo-access rejection', async () => {
        const error = new Error('Request failed with status code 403')
        Object.assign(error, {
          isAxiosError: true,
          response: {
            status: 403,
            data: {
              detail: {
                code: 'github_app_repo_access_missing',
                message: 'Repo not accessible.'
              }
            }
          }
        })
        axios.post.mockRejectedValue(error)

        await expect(
          submitRun(Buffer.from('{}'), 'file.json')
        ).rejects.toThrow()
        expect(axios.post).toHaveBeenCalledTimes(1)
      })

      it('falls through to generic handling for a 403 without the repo-access code', async () => {
        const error = new Error('Request failed with status code 403')
        Object.assign(error, {
          isAxiosError: true,
          response: {
            status: 403,
            data: { detail: 'Forbidden for some other reason' }
          }
        })
        axios.post.mockRejectedValue(error)

        await expect(submitRun(Buffer.from('{}'), 'file.json')).rejects.toThrow(
          'Forbidden for some other reason'
        )
        const errorCalls = (core.error as jest.Mock).mock.calls.map(
          (c) => c[0] as string
        )
        expect(
          errorCalls.some((msg) => msg.includes('GITHUB APP CANNOT PUSH'))
        ).toBe(false)
      })
    })

    // Note: 402 Payment Required tests are in error-formatting.test.ts
    // PR #248 introduced new comprehensive error formatting with detailed user guidance
  })

  describe('cancelRun', () => {
    it('calls the organization cancel endpoint with the action identity token', async () => {
      core.getIDToken.mockResolvedValue('oidc-token')
      axios.post.mockResolvedValue({ data: {} })

      await cancelRun('run-123', 'org-456', 'https://api.example.test')

      expect(axios.post).toHaveBeenCalledWith(
        'https://api.example.test/api/organizations/org-456/runs/run-123/cancel?reason=workflow_cancelled',
        undefined,
        {
          headers: { Authorization: 'Bearer oidc-token' },
          timeout: expect.any(Number)
        }
      )
    })

    it('uses an explicit cancellation token without requesting OIDC', async () => {
      axios.post.mockResolvedValue({ data: {} })

      await cancelRun(
        'run-123',
        'org-456',
        'https://api.example.test',
        'saved-token'
      )

      expect(core.getIDToken).not.toHaveBeenCalled()
      expect(axios.post).toHaveBeenCalledWith(
        'https://api.example.test/api/organizations/org-456/runs/run-123/cancel?reason=workflow_cancelled',
        undefined,
        {
          headers: { Authorization: 'Bearer saved-token' },
          timeout: expect.any(Number)
        }
      )
    })

    it('rejects missing cancellation identifiers before calling the API', async () => {
      await expect(
        cancelRun('run-123', '', 'https://api.example.test')
      ).rejects.toThrow('runId and organizationId are required')

      expect(axios.post).not.toHaveBeenCalled()
    })
  })

  describe('getStatus', () => {
    it('returns status data on success with results', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Scan in progress',
          description: 'Processing',
          results: {
            find: { count: 5, extras: { cwe_list: ['CWE-79', 'CWE-89'] } },
            triage: {
              count: 4,
              extras: { true_positives: 3, false_positives: 1 }
            },
            remediate: { count: 0, extras: {} },
            validate: { count: 0, extras: {} },
            push: { count: 0, extras: {} }
          }
        }
      })
      const result = await getStatus('test-id')

      expect(result).toEqual({ status: 'progress' })
      expect(core.debug).toHaveBeenCalledWith(
        'Calling status API: GET /api-product/submit/status/test-id'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[Analysis Processing Status]: CWE found: CWE-79, CWE-89'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[Analysis Processing Status]: True positives found: 3'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[Analysis Processing Status]: False positives found: 1'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[Analysis Processing Status]: find ..... processed 5 vulnerabilities'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[Analysis Processing Status]: triage ..... processed 4 vulnerabilities'
      )
    })

    it('returns status data on success without results', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Scan in progress',
          description: 'Processing',
          results: {
            find: { count: 0, extras: {} },
            triage: { count: 0, extras: {} },
            remediate: { count: 0, extras: {} },
            validate: { count: 0, extras: {} },
            push: { count: 0, extras: {} }
          }
        }
      })
      const result = await getStatus('test-id')

      expect(result).toEqual({ status: 'progress' })
      expect(core.debug).toHaveBeenCalledWith(
        'Calling status API: GET /api-product/submit/status/test-id'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[Analysis Processing Status]: find ..... processed 0 vulnerabilities'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[Analysis Processing Status]: find solver has processed all vulnerabilities!'
      )
    })

    it('handles API response schema validation failure', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Scan in progress',
          description: 'Processing',
          results: {
            // find is missing
            triage: {
              count: 4,
              extras: { true_positives: 3, false_positives: 1 }
            },
            remediate: { count: 0, extras: {} },
            validate: { count: 0, extras: {} },
            push: { count: 0, extras: {} }
          }
        }
      })
      await expect(getStatus('test-id')).rejects.toThrow(
        /unexpected response format/
      )
      expect(core.error).toHaveBeenCalledWith(
        '[Analysis Processing Status] failed: Received an unexpected response format from the server. Please contact support if this issue persists.'
      )
    })

    it('returns network_error status on transient error instead of failed', async () => {
      axios.get.mockRejectedValue(new Error('API error'))
      const result = await getStatus('test-id')

      expect(result).toEqual({
        status: 'network_error',
        error: 'Status check failed',
        processTracking: undefined
      })
      expect(core.warning).toHaveBeenCalledWith(
        '[Analysis Processing Status]: An unexpected error occurred. Please try again later.'
      )
    })

    it('uses org-path status endpoint when organizationId is available', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Scan complete',
          run_status: 'completed',
          results: {
            find: { count: 0, extras: {} },
            triage: { count: 0, extras: {} },
            remediate: { count: 0, extras: {} },
            validate: { count: 0, extras: {} },
            push: { count: 0, extras: {} }
          },
          process_tracking: {
            overall_status: { status: 'completed' }
          },
          summary: null
        }
      })

      const result = await getStatus('test-id', 'org-123')

      expect(result).toEqual(
        expect.objectContaining({
          status: 'completed'
        })
      )
      expect(core.debug).toHaveBeenCalledWith(
        'Calling status API: GET /api-product/organizations/org-123/runs/test-id/status'
      )
    })

    it.each([
      {
        name: 'handled errors and manual review from summary',
        summary: { handled_error_count: 2, needs_manual_review_count: 3 },
        process_tracking: null,
        expectedSummary: expect.objectContaining({
          handled_error_count: 2,
          needs_manual_review_count: 3
        }),
        expectedWarning:
          '[Analysis Processing Status]: Run completed with handled triage errors (2) and manual review required (3).'
      },
      {
        name: 'handled errors from tracking',
        summary: null,
        process_tracking: {
          triage_status: { status: 'completed', handled_error_count: 2 }
        },
        expectedSummary: null,
        expectedWarning:
          '[Analysis Processing Status]: Run completed with handled triage errors (2).'
      },
      {
        name: 'manual review from tracking',
        summary: null,
        process_tracking: {
          triage_status: { status: 'completed', needs_manual_review_count: 4 }
        },
        expectedSummary: null,
        expectedWarning:
          '[Analysis Processing Status]: Run completed with manual review required (4).'
      }
    ])(
      'logs completed canonical status with $name',
      async ({
        summary,
        process_tracking,
        expectedSummary,
        expectedWarning
      }) => {
        axios.get.mockResolvedValue({
          data: {
            message: 'Scan complete',
            run_status: 'completed',
            results: null,
            process_tracking,
            summary
          }
        })

        const result = await getStatus('test-id')

        expect(result).toEqual(
          expect.objectContaining({
            status: 'completed',
            summary: expectedSummary
          })
        )
        expect(core.warning).toHaveBeenCalledWith(expectedWarning)
      }
    )

    it('logs manual review counts from legacy result extras', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Scan in progress',
          results: {
            find: { count: 7, extras: {} },
            triage: {
              count: 7,
              extras: {
                true_positives: 5,
                false_positives: 1,
                needs_manual_review: 1
              }
            },
            remediate: null,
            validate: null,
            push: null
          }
        }
      })

      const result = await getStatus('test-id')

      expect(result).toEqual({ status: 'progress' })
      expect(core.warning).toHaveBeenCalledWith(
        '[Analysis Processing Status]: Manual review required: 1 vulnerabilities'
      )
    })

    it.each([
      {
        process_tracking: { overall_status: { status: 'completed' } },
        expected: { status: 'completed' },
        expectedLog:
          '[Analysis Processing Status]: Processing completed successfully'
      },
      {
        process_tracking: { overall_status: { status: 'failed' } },
        expected: { status: 'failed', error: 'Processing failed' },
        expectedLog:
          '[Analysis Processing Status]: Processing failed - Processing failed'
      }
    ])(
      'uses overall_status fallback %#',
      async ({ process_tracking, expected, expectedLog }) => {
        axios.get.mockResolvedValue({
          data: {
            message: 'Scan fallback',
            results: null,
            process_tracking,
            summary: null
          }
        })

        const result = await getStatus('test-id')

        expect(result).toEqual(expect.objectContaining(expected))
        const logger = expected.status === 'completed' ? core.info : core.error
        expect(logger).toHaveBeenCalledWith(expectedLog)
      }
    )

    it.each([
      {
        process_tracking: { find_status: { status: 'failed' } },
        expectedError: 'Vulnerability import failed'
      },
      {
        process_tracking: { triage_status: { status: 'failed' } },
        expectedError: 'Triage analysis failed'
      },
      {
        process_tracking: {
          remediation_validation_loop_status: { status: 'failed' }
        },
        expectedError: 'Remediation failed'
      },
      {
        process_tracking: { push_status: { status: 'failed' } },
        expectedError: 'Pull request creation failed'
      }
    ])(
      'returns stage failure defaults %#',
      async ({ process_tracking, expectedError }) => {
        axios.get.mockResolvedValue({
          data: {
            message: 'Scan fallback',
            results: null,
            process_tracking,
            summary: null
          }
        })

        const result = await getStatus('test-id')

        expect(result).toEqual(
          expect.objectContaining({
            status: 'failed',
            error: expectedError
          })
        )
      }
    )

    it.each(['completed', 'not_scheduled'])(
      'marks terminal push status %s complete',
      async (pushStatus) => {
        axios.get.mockResolvedValue({
          data: {
            message: 'Scan fallback',
            results: null,
            process_tracking: { push_status: { status: pushStatus } },
            summary: null
          }
        })

        const result = await getStatus('test-id')

        expect(result).toEqual(expect.objectContaining({ status: 'completed' }))
        expect(core.info).toHaveBeenCalledWith(
          `[Analysis Processing Status]: Push stage ${pushStatus} - marking run as complete`
        )
      }
    )

    it('leaves failed terminal push status in progress for retry detection', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Scan fallback',
          results: null,
          process_tracking: { push_status: { status: 'failed' } },
          summary: null
        }
      })

      const result = await getStatus('test-id')

      expect(result).toEqual(expect.objectContaining({ status: 'failed' }))
    })

    it('marks completed remediation without push as complete', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Scan fallback',
          results: null,
          process_tracking: {
            remediation_validation_loop_status: { status: 'completed' }
          },
          summary: null
        }
      })

      const result = await getStatus('test-id')

      expect(result).toEqual(expect.objectContaining({ status: 'completed' }))
      expect(core.info).toHaveBeenCalledWith(
        '[Analysis Processing Status]: Remediation stage completed (no push) - marking run as complete'
      )
    })

    it('does not turn an independent model activity failure into a scan failure', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Scan still running',
          results: null,
          process_tracking: {
            find_status: { status: 'in_progress' },
            activities: {
              find: { activity_id: 'find', status: 'in_progress' },
              code_model: {
                activity_id: 'code_model',
                status: 'failed',
                terminal_reason: 'bounded_timeout'
              }
            }
          },
          summary: null
        }
      })

      const result = await getStatus('test-id')

      expect(result).toEqual(expect.objectContaining({ status: 'progress' }))
      expect(result.error).toBeUndefined()
    })
  })

  it('handles timeout errors as network_error not failed', async () => {
    // 1. Create a mock error with the 'ECONNABORTED' code
    const timeoutError = new Error('timeout of 8000ms exceeded')
    Object.assign(timeoutError, { code: 'ECONNABORTED', isAxiosError: true })

    // 2. Configure the mock to return a rejected promise with the timeout error
    axios.get.mockRejectedValue(timeoutError)

    // 3. Call the function and expect network_error (not failed)
    const result = await getStatus('test-id')

    // 4. Verify the result - network errors should not terminate polling
    expect(result).toEqual({
      status: 'network_error',
      error: 'Status check failed',
      processTracking: undefined
    })
    expect(core.warning).toHaveBeenCalledWith(
      '[Analysis Processing Status] Call failed: Request timed out. Please try again later.'
    )
  })

  it('handles generic API errors as network_error not failed', async () => {
    // 1. Create a mock for a generic Axios error
    const genericError = new Error('API error message')
    Object.assign(genericError, { isAxiosError: true })

    // 2. Configure the mock to return a rejected promise
    axios.get.mockRejectedValue(genericError)

    // 3. Call the function and expect network_error (not failed)
    const result = await getStatus('test-id')

    // 4. Verify the result - transient errors don't terminate polling
    expect(result).toEqual({
      status: 'network_error',
      error: 'Status check failed',
      processTracking: undefined
    })
    expect(core.warning).toHaveBeenCalledWith(
      '[Analysis Processing Status] Call failed: API error message'
    )
  })

  it('handles status response with null results object', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Scan in progress',
        description: 'Processing',
        results: null // Explicitly null, which is allowed by schema
      }
    })

    const result = await getStatus('test-id')

    expect(result).toEqual({ status: 'progress' })
    expect(core.debug).toHaveBeenCalledWith(
      '[Analysis Processing Status]: No results found (.......)'
    )
    expect(core.info).toHaveBeenCalledWith('.......')
  })

  it('handles status response with null solver results', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Scan in progress',
        description: 'Processing',
        results: {
          find: null, // Null solver results are allowed by schema
          triage: { count: 4, extras: { true_positives: 2 } },
          remediate: { count: 0, extras: {} },
          validate: { count: 0, extras: {} },
          push: { count: 0, extras: {} }
        }
      }
    })

    const result = await getStatus('test-id')

    expect(result).toEqual({ status: 'progress' })
    // Should handle gracefully when solver result is null
  })

  // Test schema validation failures instead of trying to pass invalid data
  it('handles API response schema validation failure for invalid find.count', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Scan in progress',
        description: 'Processing',
        results: {
          find: { count: 'invalid', extras: {} }, // This will fail schema validation
          triage: { count: 4, extras: {} },
          remediate: { count: 0, extras: {} },
          validate: { count: 0, extras: {} },
          push: { count: 0, extras: {} }
        }
      }
    })

    await expect(getStatus('test-id')).rejects.toThrow(
      /unexpected response format/
    )
    expect(core.error).toHaveBeenCalledWith(
      '[Analysis Processing Status] failed: Received an unexpected response format from the server. Please contact support if this issue persists.'
    )
  })

  it('handles API error with status code as network_error', async () => {
    const errorWithStatus = new Error('API error')
    Object.assign(errorWithStatus, {
      isAxiosError: true,
      response: { status: 404 }
    })

    axios.get.mockRejectedValue(errorWithStatus)
    const result = await getStatus('test-id')

    expect(result).toEqual({
      status: 'network_error',
      error: 'Status check failed',
      processTracking: undefined
    })
    expect(core.warning).toHaveBeenCalledWith(
      '[Analysis Processing Status] Run status not found (HTTP 404). ' +
        'The run may not exist yet or the status endpoint is unavailable.'
    )
  })

  it('handles non-axios errors as network_error', async () => {
    const nonAxiosError = new Error('Non-axios error')

    axios.get.mockRejectedValue(nonAxiosError)
    const result = await getStatus('test-id')

    expect(result).toEqual({
      status: 'network_error',
      error: 'Status check failed',
      processTracking: undefined
    })
    expect(core.warning).toHaveBeenCalledWith(
      '[Analysis Processing Status]: An unexpected error occurred. Please try again later.'
    )
    expect(core.debug).toHaveBeenCalledWith(
      'Calling status API: GET /api-product/submit/status/test-id'
    )
  })

  // Tests for stage failure detection (Issue #233)
  it('returns failed status when find stage fails', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        results: {
          find: { count: 0, extras: {} },
          triage: { count: 0, extras: {} },
          remediate: { count: 0, extras: {} },
          validate: { count: 0, extras: {} },
          push: { count: 0, extras: {} }
        },
        process_tracking: {
          find_status: {
            status: 'failed',
            error_message: 'Could not parse SARIF file',
            progress_percentage: 0
          },
          triage_status: { status: 'not_started', progress_percentage: 0 }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Could not parse SARIF file'
      })
    )
    expect(core.error).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Find stage failed - Could not parse SARIF file'
    )
  })

  it('returns failed status when find stage fails without error message', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        results: null,
        process_tracking: {
          find_status: {
            status: 'failed',
            progress_percentage: 0
          }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Vulnerability import failed'
      })
    )
    expect(core.error).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Find stage failed - Vulnerability import failed'
    )
  })

  it('returns failed status when triage stage fails', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        results: {
          find: { count: 10, extras: {} },
          triage: { count: 5, extras: {} },
          remediate: { count: 0, extras: {} },
          validate: { count: 0, extras: {} },
          push: { count: 0, extras: {} }
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: {
            status: 'failed',
            error_message: 'Triage analysis encountered an error',
            progress_percentage: 50
          }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Triage analysis encountered an error'
      })
    )
    expect(core.error).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Triage stage failed - Triage analysis encountered an error'
    )
  })

  it('returns failed status when remediation loop fails', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        results: {
          find: { count: 10, extras: {} },
          triage: { count: 10, extras: {} },
          remediate: { count: 5, extras: {} },
          validate: { count: 0, extras: {} },
          push: { count: 0, extras: {} }
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'completed', progress_percentage: 100 },
          remediation_validation_loop_status: {
            status: 'failed',
            error_message: 'Remediation exceeded maximum attempts',
            progress_percentage: 50
          }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Remediation exceeded maximum attempts'
      })
    )
    expect(core.error).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Remediation stage failed - Remediation exceeded maximum attempts'
    )
  })

  it('returns failed status when push stage fails', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        results: {
          find: { count: 10, extras: {} },
          triage: { count: 10, extras: {} },
          remediate: { count: 10, extras: {} },
          validate: { count: 10, extras: {} },
          push: { count: 0, extras: {} }
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'completed', progress_percentage: 100 },
          remediation_validation_loop_status: {
            status: 'completed',
            progress_percentage: 100
          },
          push_status: {
            status: 'failed',
            error_message: 'Failed to create pull requests',
            progress_percentage: 0
          }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Failed to create pull requests'
      })
    )
    expect(core.error).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Push stage failed - Failed to create pull requests'
    )
  })

  // Tests for run_status field (canonical source of truth)
  it('returns failed status when run_status is failed', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        run_status: 'failed',
        results: null,
        process_tracking: {
          find_status: {
            status: 'failed',
            error_message: 'Import failed'
          }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Import failed'
      })
    )
    expect(core.error).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Run failed - Import failed'
    )
  })

  it('returns completed status when run_status is completed', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Done',
        description: 'Completed',
        run_status: 'completed',
        results: {
          description: null,
          find: { count: 5, extras: {} },
          triage: null,
          remediate: null,
          validate: null,
          push: null
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 }
        },
        summary: { total_vulnerabilities: 5, true_positives: 3 }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'completed'
      })
    )
    expect(core.info).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Run completed successfully'
    )
  })

  it('keeps polling when run_status is completed but push reconciliation is active', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Reconciling artifacts',
        description: 'Completed analysis, pending push',
        run_status: 'completed',
        results: {
          description: null,
          find: { count: 5, extras: {} },
          triage: { count: 5, extras: {} },
          remediate: { count: 5, extras: {} },
          validate: { count: 5, extras: {} },
          push: { count: 1, extras: {} }
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'completed', progress_percentage: 100 },
          remediation_validation_loop_status: {
            status: 'completed',
            progress_percentage: 100
          },
          push_status: {
            status: 'in_progress',
            processed_items: 1,
            total_items: 3,
            success_count: 1,
            progress_percentage: 33
          }
        },
        summary: {
          total_vulnerabilities: 5,
          true_positives: 5,
          false_positives: 0,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 5,
          remediation_failed: 0,
          pr_urls: ['https://github.com/org/repo/pull/1'],
          pr_count: 1,
          issue_urls: [],
          issue_count: 0
        }
      }
    })

    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'progress',
        reasonCode: 'RECONCILIATION_ACTIVE_AFTER_RUN_COMPLETED',
        diagnostic: expect.stringContaining('push=in_progress')
      })
    )
    expect(core.warning).toHaveBeenCalledWith(
      expect.stringContaining('RECONCILIATION_ACTIVE_AFTER_RUN_COMPLETED')
    )
  })

  it('does not keep polling for unused not_started artifact stages', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Done',
        description: 'Completed',
        run_status: 'completed',
        results: {
          description: null,
          find: { count: 5, extras: {} },
          triage: { count: 5, extras: {} },
          remediate: null,
          validate: null,
          push: null
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'completed', progress_percentage: 100 },
          group_remediate_status: {
            status: 'not_started',
            processed_items: 0,
            total_items: 0,
            success_count: 0,
            progress_percentage: 0
          },
          group_validate_status: {
            status: 'not_started',
            processed_items: 0,
            total_items: 0,
            success_count: 0,
            progress_percentage: 0
          },
          push_status: {
            status: 'not_started',
            processed_items: 0,
            total_items: 0,
            success_count: 0,
            progress_percentage: 0
          }
        },
        summary: {
          total_vulnerabilities: 5,
          true_positives: 5,
          false_positives: 0,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 0,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 0,
          issue_urls: [],
          issue_count: 0
        }
      }
    })

    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'completed'
      })
    )
    expect(core.warning).not.toHaveBeenCalledWith(
      expect.stringContaining('RECONCILIATION_ACTIVE_AFTER_RUN_COMPLETED')
    )
  })

  it('returns failed status when run_status is cancelled', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Cancelled',
        description: 'Run was cancelled',
        run_status: 'cancelled',
        results: null,
        process_tracking: null
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Run was cancelled'
      })
    )
    expect(core.warning).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Run was cancelled'
    )
  })

  it('returns completed status when run_status is completed_with_warnings', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Completed with warnings',
        description: 'Some findings could not be matched to source files',
        run_status: 'completed_with_warnings',
        status_reason:
          '3 of 3 findings could not be matched to files in the uploaded source code.',
        results: null,
        process_tracking: {
          find_status: { status: 'completed', count: 3 },
          overall_status: { status: 'completed' }
        },
        summary: {
          total_vulnerabilities: 3,
          true_positives: 0,
          false_positives: 0,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 0,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 0,
          issue_urls: [],
          issue_count: 0
        }
      }
    })

    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'completed',
        reasonCode: 'RUN_STATUS_COMPLETED_WITH_WARNINGS',
        diagnostic:
          'run_status=completed_with_warnings: 3 of 3 findings could not be matched to files in the uploaded source code.'
      })
    )
    expect(core.warning).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Run completed with warnings: 3 of 3 findings could not be matched to files in the uploaded source code.'
    )
  })

  describe('terminal run statuses (Product READ_TERMINAL_RUN_STATUSES)', () => {
    const statusResponse = (runStatus: string) => ({
      data: {
        message: 'Run status',
        run_status: runStatus,
        results: null,
        process_tracking: null
      }
    })

    it.each([
      'completed_with_errors',
      'completed_but_db_error',
      'done',
      'succeeded',
      'skipped',
      'no_vulnerabilities',
      'not_scheduled',
      'skipped_duplicate'
    ])('treats %s as completed and keeps the raw value', async (runStatus) => {
      axios.get.mockResolvedValue(statusResponse(runStatus))

      const result = await getStatus('test-id')

      expect(result).toEqual(
        expect.objectContaining({
          status: 'completed',
          runStatus,
          reasonCode: `RUN_STATUS_${runStatus.toUpperCase()}`,
          diagnostic: `run_status=${runStatus}`
        })
      )
    })

    it.each(['error', 'push_failed'])(
      'treats %s as failed and keeps the raw value',
      async (runStatus) => {
        axios.get.mockResolvedValue(statusResponse(runStatus))

        const result = await getStatus('test-id')

        expect(result).toEqual(
          expect.objectContaining({
            status: 'failed',
            runStatus,
            reasonCode: `RUN_STATUS_${runStatus.toUpperCase()}`,
            error: `Run ended with status ${runStatus}`
          })
        )
      }
    )

    it('treats canceled (US spelling) like cancelled', async () => {
      axios.get.mockResolvedValue(statusResponse('canceled'))

      const result = await getStatus('test-id')

      expect(result).toEqual(
        expect.objectContaining({
          status: 'failed',
          runStatus: 'canceled',
          reasonCode: 'RUN_CANCELLED',
          error: 'Run was cancelled'
        })
      )
    })

    it('reports the raw value as sent, while matching case-insensitively', async () => {
      axios.get.mockResolvedValue(statusResponse('Completed_With_Errors'))

      const result = await getStatus('test-id')

      expect(result.status).toBe('completed')
      expect(result.runStatus).toBe('Completed_With_Errors')
      expect(core.warning).toHaveBeenCalledWith(
        '[Analysis Processing Status]: Run finished with status Completed_With_Errors'
      )
    })

    it('uses the overall error message for a failed-like status when present', async () => {
      axios.get.mockResolvedValue({
        data: {
          message: 'Run status',
          run_status: 'push_failed',
          results: null,
          process_tracking: {
            overall_status: {
              status: 'failed',
              error_message: 'GitHub rejected the push'
            }
          }
        }
      })

      const result = await getStatus('test-id')

      expect(result.error).toBe('GitHub rejected the push')
      expect(result.diagnostic).toBe(
        'run_status=push_failed: GitHub rejected the push'
      )
    })

    it('keeps the raw value on the existing completed and failed statuses', async () => {
      axios.get.mockResolvedValue(statusResponse('completed_with_warnings'))
      expect((await getStatus('test-id')).runStatus).toBe(
        'completed_with_warnings'
      )
      axios.get.mockResolvedValue(statusResponse('failed'))
      expect((await getStatus('test-id')).runStatus).toBe('failed')
    })

    it('stops polling at a legacy terminal status instead of running to the limit', async () => {
      axios.get
        .mockResolvedValueOnce(statusResponse('in_progress'))
        .mockResolvedValueOnce(statusResponse('no_vulnerabilities'))
        .mockResolvedValue(statusResponse('in_progress'))

      const result = await pollStatusUntilComplete(
        () => getStatus('test-id'),
        5,
        0
      )

      expect(result).toEqual(
        expect.objectContaining({
          status: 'completed',
          runStatus: 'no_vulnerabilities'
        })
      )
      expect(axios.get).toHaveBeenCalledTimes(2)
    })

    it('still polls on a non-terminal status', async () => {
      axios.get.mockResolvedValue(statusResponse('in_progress'))

      const result = await getStatus('test-id')

      expect(result.status).toBe('progress')
      expect(result.runStatus).toBe('in_progress')
    })
  })

  it('returns paused status (not failed) when run_status is paused', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Paused',
        description: 'Run paused',
        run_status: 'paused',
        status_reason: 'sustained provider throttling',
        results: null,
        process_tracking: null
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'paused',
        reasonCode: 'RUN_PAUSED',
        diagnostic: 'run_status=paused: sustained provider throttling',
        pauseReason: 'sustained provider throttling'
      })
    )
    // Must not be classified as failed.
    expect(result.status).not.toBe('failed')
    expect(result.error).toBeUndefined()
    expect(core.warning).toHaveBeenCalledWith(
      '[Analysis Processing Status]: Run paused: sustained provider throttling'
    )
  })

  it('falls back to pause_reason then description for paused runs', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Paused',
        description: 'fallback description reason',
        run_status: 'paused',
        pause_reason: 'capacity exhausted',
        results: null,
        process_tracking: null
      }
    })
    const result = await getStatus('test-id')

    expect(result.status).toBe('paused')
    expect(result.pauseReason).toBe('capacity exhausted')
  })

  it('uses a default reason when paused run provides none', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Paused',
        run_status: 'paused',
        description: null,
        results: null,
        process_tracking: null
      }
    })
    const result = await getStatus('test-id')

    expect(result.status).toBe('paused')
    expect(result.pauseReason).toContain('provider throttling')
    expect(result.pauseReason).toContain('resume automatically')
  })

  it('run_status takes precedence over stage statuses', async () => {
    // Even if stages show in_progress, run_status failed should return failed
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        run_status: 'failed',
        results: {
          description: null,
          find: { count: 5, extras: {} },
          triage: null,
          remediate: null,
          validate: null,
          push: null
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'in_progress', progress_percentage: 50 }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed'
      })
    )
  })

  it('continues to check stages when run_status is in_progress', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        run_status: 'in_progress',
        results: {
          description: null,
          find: { count: 5, extras: {} },
          triage: null,
          remediate: null,
          validate: null,
          push: null
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'in_progress', progress_percentage: 50 }
        }
      }
    })
    const result = await getStatus('test-id')

    // Should return progress since run_status is in_progress and stages are still running
    expect(result).toEqual(expect.objectContaining({ status: 'progress' }))
  })

  it('keeps polling when canonical run_status is processing even if push is not scheduled', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        run_status: 'processing',
        results: {
          description: null,
          find: { count: 20, extras: {} },
          triage: { count: 8, extras: {} },
          remediate: null,
          validate: null,
          push: null
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'in_progress', progress_percentage: 80 },
          push_status: { status: 'not_scheduled' }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(expect.objectContaining({ status: 'progress' }))
    expect(core.info).not.toHaveBeenCalledWith(
      '[Analysis Processing Status]: Push stage not_scheduled - marking run as complete'
    )
  })

  it('uses fallback error message when run_status failed but no error_message', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Failed',
        run_status: 'failed',
        results: null,
        process_tracking: null
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Run failed'
      })
    )
  })

  it('continues polling when all stages are in progress', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Processing',
        description: 'In progress',
        results: {
          find: { count: 10, extras: {} },
          triage: { count: 5, extras: {} },
          remediate: { count: 0, extras: {} },
          validate: { count: 0, extras: {} },
          push: { count: 0, extras: {} }
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'in_progress', progress_percentage: 50 },
          remediation_validation_loop_status: {
            status: 'not_started',
            progress_percentage: 0
          }
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(expect.objectContaining({ status: 'progress' }))
  })

  it('returns completed status with null dashboard_url', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Scan complete',
        run_status: 'completed',
        dashboard_url: null,
        results: {
          find: { count: 10, extras: {} },
          triage: { count: 10, extras: {} },
          remediate: { count: 5, extras: {} },
          validate: { count: 5, extras: {} },
          push: { count: 5, extras: {} }
        },
        process_tracking: {
          overall_status: { status: 'completed' }
        },
        summary: {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 5,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 0,
          issue_urls: [],
          issue_count: 0
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'completed',
        dashboard_url: null
      })
    )
  })

  it('returns completed status with canonical issue_titles_by_url', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Scan complete',
        run_status: 'completed',
        results: null,
        process_tracking: {
          overall_status: { status: 'completed' }
        },
        summary: {
          total_vulnerabilities: 5,
          true_positives: 4,
          false_positives: 1,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 2,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 0,
          issue_urls: ['https://github.com/org/repo/issues/1'],
          issue_titles_by_url: {
            'https://github.com/org/repo/issues/1': 'Validation warning'
          },
          issue_count: 1
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'completed',
        summary: expect.objectContaining({
          issue_titles_by_url: {
            'https://github.com/org/repo/issues/1': 'Validation warning'
          }
        })
      })
    )
  })

  it('returns completed status with legacy issue_titles fallback', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Scan complete',
        run_status: 'completed',
        results: null,
        process_tracking: {
          overall_status: { status: 'completed' }
        },
        summary: {
          total_vulnerabilities: 5,
          true_positives: 4,
          false_positives: 1,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 2,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 0,
          issue_urls: ['https://github.com/org/repo/issues/1'],
          issue_titles: {
            'https://github.com/org/repo/issues/1': 'Legacy title'
          },
          issue_count: 1
        }
      }
    })
    const result = await getStatus('test-id')

    expect(result).toEqual(
      expect.objectContaining({
        status: 'completed',
        summary: expect.objectContaining({
          issue_titles: {
            'https://github.com/org/repo/issues/1': 'Legacy title'
          }
        })
      })
    )
  })

  it('does not fail when reconcile_status is missing (non-contractual stage)', async () => {
    axios.get.mockResolvedValue({
      data: {
        message: 'Scan in progress',
        description: 'Processing',
        results: {
          find: { count: 5, extras: {} },
          triage: { count: 3, extras: {} },
          remediate: { count: 0, extras: {} },
          validate: { count: 0, extras: {} },
          push: { count: 0, extras: {} }
        },
        process_tracking: {
          find_status: { status: 'completed', progress_percentage: 100 },
          triage_status: { status: 'in_progress', progress_percentage: 60 }
          // reconcile_status intentionally omitted
        }
      }
    })
    const result = await getStatus('test-id')

    // Should continue processing without failure
    expect(result).toEqual(expect.objectContaining({ status: 'progress' }))
  })

  describe('pollStatusUntilComplete', () => {
    it('returns completed status when processing finishes', async () => {
      const mockGetStatus = () => Promise.resolve({ status: 'completed' })
      const result = await pollStatusUntilComplete(mockGetStatus, 2, 100)

      expect(result).toEqual({
        status: 'completed'
      })
    })

    it('returns failed status when processing fails', async () => {
      pollStatusUntilComplete(async () => ({ status: 's' }), 1, 10)
      const mockGetStatus = () =>
        Promise.resolve({ status: 'failed', error: 'Run failed' })
      const result = await pollStatusUntilComplete(mockGetStatus, 2, 100)

      expect(result).toEqual({ status: 'failed', error: 'Run failed' })
    })

    it('stops polling and returns paused result without failing', async () => {
      const pausedStatus = {
        status: 'paused',
        reasonCode: 'RUN_PAUSED',
        diagnostic: 'run_status=paused: sustained provider throttling',
        pauseReason: 'sustained provider throttling'
      }
      const mockGetStatus = jest.fn(() => Promise.resolve(pausedStatus))
      const result = await pollStatusUntilComplete(mockGetStatus, 5, 0)

      // Paused is terminal for this pass: it stops after the first observation
      // (does not poll for all 5 attempts) and is not treated as a failure.
      expect(result).toEqual(pausedStatus)
      expect(mockGetStatus).toHaveBeenCalledTimes(1)
      expect(core.error).not.toHaveBeenCalledWith(
        expect.stringContaining('Processing failed')
      )
      expect(core.info).toHaveBeenCalledWith(
        expect.stringContaining('Run paused: sustained provider throttling')
      )
    })

    it('logs the diagnostic for a paused result lacking a pauseReason', async () => {
      const mockGetStatus = jest.fn(() =>
        Promise.resolve({
          status: 'paused',
          diagnostic: 'run_status=paused: capacity exhausted'
        })
      )
      const result = await pollStatusUntilComplete(mockGetStatus, 5, 0)

      expect(result?.status).toBe('paused')
      expect(mockGetStatus).toHaveBeenCalledTimes(1)
      expect(core.info).toHaveBeenCalledWith(
        expect.stringContaining('run_status=paused: capacity exhausted')
      )
    })

    it('uses a default message for a paused result without reason or diagnostic', async () => {
      const mockGetStatus = jest.fn(() => Promise.resolve({ status: 'paused' }))
      const result = await pollStatusUntilComplete(mockGetStatus, 5, 0)

      expect(result?.status).toBe('paused')
      expect(mockGetStatus).toHaveBeenCalledTimes(1)
      expect(core.info).toHaveBeenCalledWith(
        expect.stringContaining('resume automatically when capacity returns')
      )
    })

    it('extends polling for bounded reconciliation windows', async () => {
      const mockGetStatus = jest
        .fn<
          () => Promise<{
            status: string
            reasonCode?: string
            diagnostic?: string
          }>
        >()
        .mockResolvedValueOnce({
          status: 'progress',
          reasonCode: 'RECONCILIATION_ACTIVE_AFTER_RUN_COMPLETED',
          diagnostic: 'run_status=completed but push=in_progress'
        })
        .mockResolvedValueOnce({
          status: 'progress',
          reasonCode: 'RECONCILIATION_ACTIVE_AFTER_RUN_COMPLETED',
          diagnostic: 'run_status=completed but push=in_progress'
        })
        .mockResolvedValueOnce({ status: 'completed' })

      const result = await pollStatusUntilComplete(mockGetStatus, 1, 0)

      expect(result).toEqual({ status: 'completed' })
      expect(mockGetStatus).toHaveBeenCalledTimes(3)
      expect(core.info).toHaveBeenCalledWith(
        'Extending polling for reconciliation (1/20).'
      )
      expect(core.info).toHaveBeenCalledWith(
        'Extending polling for reconciliation (2/20).'
      )
    })

    it('includes reconciliation reason in timeout diagnostics', async () => {
      const mockGetStatus = jest.fn(() =>
        Promise.resolve({
          status: 'progress',
          reasonCode: 'RECONCILIATION_ACTIVE_AFTER_RUN_COMPLETED',
          diagnostic: 'run_status=completed but push=in_progress'
        })
      )

      const result = await pollStatusUntilComplete(mockGetStatus, 1, 0)

      expect(result).toBeNull()
      expect(mockGetStatus).toHaveBeenCalledTimes(21)
      expect(core.warning).toHaveBeenCalledWith(
        expect.stringContaining(
          'Last reason: RECONCILIATION_ACTIVE_AFTER_RUN_COMPLETED'
        )
      )
    })

    it('logs normal processing reasons only as debug while continuing polling', async () => {
      const mockGetStatus = jest
        .fn<
          () => Promise<{
            status: string
            reasonCode?: string
            diagnostic?: string
          }>
        >()
        .mockResolvedValueOnce({
          status: 'progress',
          reasonCode: 'RUN_STATUS_PROCESSING',
          diagnostic: 'run_status=processing'
        })
        .mockResolvedValueOnce({ status: 'completed' })

      const result = await pollStatusUntilComplete(mockGetStatus, 5, 0)

      expect(result).toEqual({ status: 'completed' })
      expect(mockGetStatus).toHaveBeenCalledTimes(2)
      expect(core.warning).not.toHaveBeenCalledWith(
        'Status check non-terminal reason RUN_STATUS_PROCESSING: run_status=processing'
      )
      expect(core.debug).toHaveBeenCalledWith(
        'Status check non-terminal reason RUN_STATUS_PROCESSING: run_status=processing'
      )
    })

    it('keeps warnings for actionable non-terminal reasons', async () => {
      const mockGetStatus = jest
        .fn<
          () => Promise<{
            status: string
            reasonCode?: string
            diagnostic?: string
          }>
        >()
        .mockResolvedValueOnce({
          status: 'progress',
          reasonCode: 'RUN_STATUS_DEFERRED',
          diagnostic: 'run_status=deferred: waiting for operator action'
        })
        .mockResolvedValueOnce({ status: 'completed' })

      const result = await pollStatusUntilComplete(mockGetStatus, 5, 0)

      expect(result).toEqual({ status: 'completed' })
      expect(core.warning).toHaveBeenCalledWith(
        'Status check non-terminal reason RUN_STATUS_DEFERRED: run_status=deferred: waiting for operator action'
      )
    })

    it('returns failed status when stage fails (Issue #233)', async () => {
      const mockGetStatus = () =>
        Promise.resolve({
          status: 'failed',
          error: 'Find stage failed - Could not parse SARIF file'
        })
      const result = await pollStatusUntilComplete(mockGetStatus, 2, 100)

      expect(result).toEqual({
        status: 'failed',
        error: 'Find stage failed - Could not parse SARIF file'
      })
      expect(core.error).toHaveBeenCalledWith(
        expect.stringContaining(
          'Processing failed: Find stage failed - Could not parse SARIF file'
        )
      )
    })

    it('returns null when processing times out', async () => {
      pollStatusUntilComplete

      const mockGetStatus = () => Promise.resolve({ status: 'progress' })
      const result = await pollStatusUntilComplete(mockGetStatus, 2, 100)

      expect(result).toBeNull()
    })

    it('handles unexpected errors during status checks', async () => {
      pollStatusUntilComplete

      const mockGetStatus = () => Promise.resolve({ status: 'completed' })
      const result = await pollStatusUntilComplete(mockGetStatus, 3, 100)

      expect(result).toEqual({ status: 'completed' })
    })

    it('continues polling on transient network errors (Issue #261)', async () => {
      let callCount = 0
      const mockGetStatus = () => {
        callCount++
        if (callCount <= 2) {
          return Promise.resolve({
            status: 'network_error',
            error: 'Status check failed'
          })
        }
        return Promise.resolve({ status: 'completed' })
      }

      const result = await pollStatusUntilComplete(mockGetStatus, 10, 10)

      expect(result).toEqual({ status: 'completed' })
      expect(callCount).toBe(3)
      expect(core.warning).toHaveBeenCalledWith(
        expect.stringContaining('Status check network error (1/')
      )
      expect(core.warning).toHaveBeenCalledWith(
        expect.stringContaining('Status check network error (2/')
      )
    })

    it('terminates after MAX_CONSECUTIVE_NETWORK_ERRORS consecutive failures (Issue #261)', async () => {
      const mockGetStatus = () =>
        Promise.resolve({
          status: 'network_error',
          error: 'Status check failed'
        })

      const result = await pollStatusUntilComplete(mockGetStatus, 10, 10)

      expect(result).toBeNull()
      expect(core.error).toHaveBeenCalledWith(
        expect.stringContaining(
          `Status check failed after ${MAX_CONSECUTIVE_NETWORK_ERRORS} consecutive network errors`
        )
      )
    })

    it('resets network error counter on successful status response (Issue #261)', async () => {
      let callCount = 0
      const mockGetStatus = () => {
        callCount++
        // First 2 calls: network errors
        if (callCount <= 2) {
          return Promise.resolve({
            status: 'network_error',
            error: 'Status check failed'
          })
        }
        // Third call: success (progress) - resets counter
        if (callCount === 3) {
          return Promise.resolve({ status: 'progress' })
        }
        // Fourth and fifth calls: network errors again
        if (callCount <= 5) {
          return Promise.resolve({
            status: 'network_error',
            error: 'Status check failed'
          })
        }
        // Sixth call: completed
        return Promise.resolve({ status: 'completed' })
      }

      const result = await pollStatusUntilComplete(mockGetStatus, 10, 10)

      expect(result).toEqual({ status: 'completed' })
      expect(callCount).toBe(6)
    })

    it('network errors do not count against maxRetries differently than progress (Issue #261)', async () => {
      let callCount = 0
      const mockGetStatus = () => {
        callCount++
        if (callCount < 5) {
          return Promise.resolve({
            status: 'network_error',
            error: 'Status check failed'
          })
        }
        return Promise.resolve({ status: 'completed' })
      }

      // maxRetries=5 allows 5 attempts, network errors on first 4, success on 5th
      // But consecutive network error limit (3) will trigger first
      const result = await pollStatusUntilComplete(mockGetStatus, 5, 10)

      expect(result).toBeNull()
      // Should have stopped at 3 consecutive network errors
      expect(callCount).toBe(MAX_CONSECUTIVE_NETWORK_ERRORS)
    })
  })
  it('handles errors during status checks and continues polling', async () => {
    let callCount = 0
    const mockGetStatus = () => {
      callCount++
      if (callCount === 1) {
        throw new Error('Temporary error')
      }
      return Promise.resolve({ status: 'completed' })
    }

    const result = await pollStatusUntilComplete(mockGetStatus, 3, 100)

    expect(result).toEqual({ status: 'completed' })
    expect(core.debug).toHaveBeenCalledWith(
      'Status check attempt failed. Retrying...'
    )
    expect(core.debug).toHaveBeenCalledWith(
      'Original status error: Temporary error'
    )
  })

  it('handles errors with no message property', async () => {
    let callCount = 0
    const mockGetStatus = () => {
      callCount++
      if (callCount === 1) {
        throw { someProperty: 'error without message' } // Error object without message
      }
      return Promise.resolve({ status: 'completed' })
    }

    const result = await pollStatusUntilComplete(mockGetStatus, 3, 100)

    expect(result).toEqual({ status: 'completed' })
    expect(core.debug).toHaveBeenCalledWith(
      'Original status error: [object Object]'
    )
  })

  describe('finalizeRun', () => {
    it('returns summary on successful finalize call', async () => {
      const mockSummary = {
        total_vulnerabilities: 10,
        true_positives: 8,
        false_positives: 2,
        needs_manual_review_count: 0,
        handled_error_count: 0,
        has_handled_errors: false,
        cwe_breakdown: { 'CWE-79': 5 },
        severity_breakdown: { high: 3, medium: 7 },
        remediation_success: 5,
        remediation_failed: 3,
        pr_urls: ['https://github.com/org/repo/pull/1'],
        pr_count: 1,
        issue_urls: [],
        issue_count: 0,
        skipped_count: 0,
        dedup_skipped_count: 0,
        validation_failure_count: 0,
        remediation_with_warnings: 0
      }
      axios.post.mockResolvedValue({ data: mockSummary })

      const result = await finalizeRun('test-run-id')

      expect(result).toEqual(mockSummary)
      expect(core.debug).toHaveBeenCalledWith(
        'Calling finalize API: POST /api-product/runs/test-run-id/compute-summary'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[FINALIZE]: Summary computed successfully'
      )
      expect(logSummary).toHaveBeenCalledWith(mockSummary)
    })

    it('uses org-path finalize endpoint when organizationId is available', async () => {
      const mockSummary = {
        total_vulnerabilities: 1,
        true_positives: 1,
        false_positives: 0,
        needs_manual_review_count: 0,
        handled_error_count: 0,
        has_handled_errors: false,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 1,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: [],
        issue_count: 0,
        skipped_count: 0,
        dedup_skipped_count: 0,
        validation_failure_count: 0,
        remediation_with_warnings: 0
      }
      axios.post.mockResolvedValue({ data: mockSummary })

      const result = await finalizeRun('test-run-id', {
        organizationId: 'org-123'
      })

      expect(result).toEqual(mockSummary)
      expect(core.debug).toHaveBeenCalledWith(
        'Calling finalize API: POST /api-product/organizations/org-123/runs/test-run-id/compute-summary'
      )
    })

    it('returns null and logs warning on invalid response format', async () => {
      // Response with wrong types - total_vulnerabilities should be a number, not a string
      axios.post.mockResolvedValue({
        data: { total_vulnerabilities: 'not-a-number' }
      })

      const result = await finalizeRun('test-run-id')

      expect(result).toBeNull()
      expect(core.warning).toHaveBeenCalledWith(
        '[FINALIZE]: Received unexpected response format from finalize API'
      )
    })

    it('returns null and logs warning on timeout', async () => {
      const timeoutError = new Error('timeout of 30000ms exceeded')
      Object.assign(timeoutError, { code: 'ECONNABORTED', isAxiosError: true })
      axios.post.mockRejectedValue(timeoutError)

      const result = await finalizeRun('test-run-id')

      expect(result).toBeNull()
      expect(core.warning).toHaveBeenCalledWith('[FINALIZE]: Request timed out')
    })

    it('returns null and logs warning on 404 error', async () => {
      const notFoundError = new Error('Not Found')
      Object.assign(notFoundError, {
        response: { status: 404 },
        isAxiosError: true
      })
      axios.post.mockRejectedValue(notFoundError)

      const result = await finalizeRun('test-run-id')

      expect(result).toBeNull()
      expect(core.warning).toHaveBeenCalledWith(
        '[FINALIZE]: Run not found or finalize endpoint not available'
      )
    })

    it('returns null and logs warning on other API errors', async () => {
      const apiError = new Error('Internal Server Error')
      Object.assign(apiError, { isAxiosError: true })
      axios.post.mockRejectedValue(apiError)

      const result = await finalizeRun('test-run-id')

      expect(result).toBeNull()
      expect(core.warning).toHaveBeenCalledWith(
        '[FINALIZE]: Could not compute summary: Internal Server Error'
      )
    })

    it('returns null and logs warning on non-axios errors', async () => {
      axios.post.mockRejectedValue(new Error('Network error'))

      const result = await finalizeRun('test-run-id')

      expect(result).toBeNull()
      expect(core.warning).toHaveBeenCalledWith(
        '[FINALIZE]: Could not compute summary'
      )
      expect(core.debug).toHaveBeenCalledWith(
        'Original error: Error: Network error'
      )
    })

    it('applies default values from schema for missing fields', async () => {
      axios.post.mockResolvedValue({
        data: {
          total_vulnerabilities: 5
          // All other fields should use defaults
        }
      })

      const result = await finalizeRun('test-run-id')

      expect(result).toEqual({
        total_vulnerabilities: 5,
        true_positives: 0,
        false_positives: 0,
        needs_manual_review_count: 0,
        handled_error_count: 0,
        has_handled_errors: false,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: [],
        issue_count: 0,
        skipped_count: 0,
        dedup_skipped_count: 0,
        validation_failure_count: 0,
        remediation_with_warnings: 0
      })
    })

    describe('retry logic with expectedPrCount', () => {
      // Use very short retry delays for testing to avoid actual waits
      const testRetryDelay = 10 // 10ms instead of 2000ms

      it('retries when pr_count is less than expectedPrCount', async () => {
        const incompleteSummary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: ['https://github.com/org/repo/pull/1'],
          pr_count: 7,
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }
        const completeSummary = {
          ...incompleteSummary,
          pr_urls: [
            ...incompleteSummary.pr_urls,
            'https://github.com/org/repo/pull/2'
          ],
          pr_count: 8
        }

        axios.post
          .mockResolvedValueOnce({ data: incompleteSummary })
          .mockResolvedValueOnce({ data: completeSummary })

        const result = await finalizeRun('test-run-id', {
          expectedPrCount: 8,
          retryDelay: testRetryDelay
        })

        expect(result).toEqual(completeSummary)
        expect(axios.post).toHaveBeenCalledTimes(2)
        expect(core.info).toHaveBeenCalledWith(
          expect.stringContaining(
            'Summary shows 7 PRs, expected 8. Retrying in'
          )
        )
      })

      it('returns best summary after max retries when count never matches', async () => {
        const incompleteSummary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: ['https://github.com/org/repo/pull/1'],
          pr_count: 7,
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }

        axios.post.mockResolvedValue({ data: incompleteSummary })

        const result = await finalizeRun('test-run-id', {
          expectedPrCount: 8,
          maxRetries: 3,
          retryDelay: testRetryDelay
        })

        expect(result).toEqual(incompleteSummary)
        expect(axios.post).toHaveBeenCalledTimes(3)
        expect(core.warning).toHaveBeenCalledWith(
          expect.stringContaining(
            'Could not get complete summary after 3 attempts'
          )
        )
      })

      it('succeeds immediately when pr_count matches expectedPrCount', async () => {
        const completeSummary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: ['https://github.com/org/repo/pull/1'],
          pr_count: 8,
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }

        axios.post.mockResolvedValue({ data: completeSummary })

        const result = await finalizeRun('test-run-id', {
          expectedPrCount: 8,
          retryDelay: testRetryDelay
        })

        expect(result).toEqual(completeSummary)
        expect(axios.post).toHaveBeenCalledTimes(1)
        expect(core.info).toHaveBeenCalledWith(
          '[FINALIZE]: Summary computed successfully'
        )
      })

      it('succeeds when pr_count exceeds expectedPrCount', async () => {
        const completeSummary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: [
            'https://github.com/org/repo/pull/1',
            'https://github.com/org/repo/pull/2'
          ],
          pr_count: 9, // More PRs than expected
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }

        axios.post.mockResolvedValue({ data: completeSummary })

        const result = await finalizeRun('test-run-id', {
          expectedPrCount: 8,
          retryDelay: testRetryDelay
        })

        expect(result).toEqual(completeSummary)
        expect(axios.post).toHaveBeenCalledTimes(1)
      })

      it('uses custom retry options', async () => {
        const summary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 0,
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }

        axios.post.mockResolvedValue({ data: summary })

        await finalizeRun('test-run-id', {
          expectedPrCount: 5,
          maxRetries: 5,
          retryDelay: testRetryDelay
        })

        expect(axios.post).toHaveBeenCalledTimes(5)
      })

      it('retries on transient API errors', async () => {
        const apiError = new Error('Internal Server Error')
        Object.assign(apiError, { isAxiosError: true })

        const completeSummary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 8,
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }

        axios.post
          .mockRejectedValueOnce(apiError)
          .mockResolvedValueOnce({ data: completeSummary })

        const result = await finalizeRun('test-run-id', {
          expectedPrCount: 8,
          retryDelay: testRetryDelay
        })

        expect(result).toEqual(completeSummary)
        expect(axios.post).toHaveBeenCalledTimes(2)
        expect(core.warning).toHaveBeenCalledWith(
          '[FINALIZE]: Could not compute summary: Internal Server Error'
        )
      })

      it('does not retry on 404 errors', async () => {
        const notFoundError = new Error('Not Found')
        Object.assign(notFoundError, {
          response: { status: 404 },
          isAxiosError: true
        })

        axios.post.mockRejectedValue(notFoundError)

        const result = await finalizeRun('test-run-id', {
          expectedPrCount: 8,
          maxRetries: 3,
          retryDelay: testRetryDelay
        })

        expect(result).toBeNull()
        expect(axios.post).toHaveBeenCalledTimes(1) // No retries
      })

      it('retries on parse errors', async () => {
        const invalidResponse = {
          data: { total_vulnerabilities: 'not-a-number' }
        }
        const validSummary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 8,
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }

        axios.post
          .mockResolvedValueOnce(invalidResponse)
          .mockResolvedValueOnce({ data: validSummary })

        const result = await finalizeRun('test-run-id', {
          maxRetries: 2,
          retryDelay: testRetryDelay
        })

        expect(result).toEqual(validSummary)
        expect(axios.post).toHaveBeenCalledTimes(2)
        expect(core.warning).toHaveBeenCalledWith(
          '[FINALIZE]: Received unexpected response format from finalize API'
        )
      })

      it('returns last valid summary when all retries fail with parse errors', async () => {
        const invalidResponse = {
          data: { total_vulnerabilities: 'not-a-number' }
        }

        axios.post.mockResolvedValue(invalidResponse)

        const result = await finalizeRun('test-run-id', {
          maxRetries: 2,
          retryDelay: testRetryDelay
        })

        expect(result).toBeNull() // No valid summary was ever obtained
        expect(axios.post).toHaveBeenCalledTimes(2)
      })

      it('returns last valid summary after errors exhaust retries', async () => {
        const validSummary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 5,
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }
        const apiError = new Error('Server Error')
        Object.assign(apiError, { isAxiosError: true })

        axios.post
          .mockResolvedValueOnce({ data: validSummary })
          .mockRejectedValueOnce(apiError)
          .mockRejectedValueOnce(apiError)

        const result = await finalizeRun('test-run-id', {
          expectedPrCount: 8,
          maxRetries: 3,
          retryDelay: testRetryDelay
        })

        // Returns the last valid summary even though count doesn't match
        expect(result).toEqual(validSummary)
        expect(axios.post).toHaveBeenCalledTimes(3)
      })

      it('skips validation when expectedPrCount is undefined', async () => {
        const summary = {
          total_vulnerabilities: 10,
          true_positives: 8,
          false_positives: 2,
          needs_manual_review_count: 0,
          handled_error_count: 0,
          has_handled_errors: false,
          cwe_breakdown: {},
          severity_breakdown: {},
          remediation_success: 8,
          remediation_failed: 0,
          pr_urls: [],
          pr_count: 0,
          issue_urls: [],
          issue_count: 0,
          skipped_count: 0,
          dedup_skipped_count: 0,
          validation_failure_count: 0,
          remediation_with_warnings: 0
        }

        axios.post.mockResolvedValue({ data: summary })

        // No expectedPrCount provided - should not retry
        const result = await finalizeRun('test-run-id')

        expect(result).toEqual(summary)
        expect(axios.post).toHaveBeenCalledTimes(1)
      })
    })
  })

  describe('delay function', () => {
    it('resolves after the specified time', async () => {
      jest.useFakeTimers()

      const promise = delay(1000)

      // Fast-forward time
      jest.advanceTimersByTime(1000)

      // Ensure the promise resolves
      await expect(promise).resolves.toBeUndefined()

      jest.useRealTimers()
    })
  })

  describe('fetchWithRetry', () => {
    it('returns result on first successful call', async () => {
      const fn = jest.fn<() => Promise<string>>().mockResolvedValue('success')
      const result = await fetchWithRetry(fn, 2, 10)
      expect(result).toBe('success')
      expect(fn).toHaveBeenCalledTimes(1)
    })

    it('retries on retriable axios errors and succeeds', async () => {
      const networkError = new Error('ECONNRESET')
      Object.assign(networkError, { isAxiosError: true })

      const fn = jest
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(networkError)
        .mockResolvedValue('recovered')

      const result = await fetchWithRetry(fn, 2, 10)
      expect(result).toBe('recovered')
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it('retries on 5xx server errors', async () => {
      const serverError = new Error('Bad Gateway')
      Object.assign(serverError, {
        isAxiosError: true,
        response: { status: 502 }
      })

      const fn = jest
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(serverError)
        .mockResolvedValue('recovered')

      const result = await fetchWithRetry(fn, 2, 10)
      expect(result).toBe('recovered')
      expect(fn).toHaveBeenCalledTimes(2)
    })

    it('does not retry on 4xx client errors', async () => {
      const clientError = new Error('Unauthorized')
      Object.assign(clientError, {
        isAxiosError: true,
        response: { status: 401 }
      })

      const fn = jest.fn<() => Promise<string>>().mockRejectedValue(clientError)

      await expect(fetchWithRetry(fn, 2, 10)).rejects.toThrow('Unauthorized')
      expect(fn).toHaveBeenCalledTimes(1)
    })

    it('does not retry on non-axios errors', async () => {
      const fn = jest
        .fn<() => Promise<string>>()
        .mockRejectedValue(new Error('Parse error'))

      await expect(fetchWithRetry(fn, 2, 10)).rejects.toThrow('Parse error')
      expect(fn).toHaveBeenCalledTimes(1)
    })

    it('throws after exhausting all retries', async () => {
      const networkError = new Error('ETIMEDOUT')
      Object.assign(networkError, { isAxiosError: true })

      const fn = jest
        .fn<() => Promise<string>>()
        .mockRejectedValue(networkError)

      await expect(fetchWithRetry(fn, 2, 10)).rejects.toThrow('ETIMEDOUT')
      // 1 initial attempt + 2 retries = 3 total
      expect(fn).toHaveBeenCalledTimes(3)
    })
  })
})
