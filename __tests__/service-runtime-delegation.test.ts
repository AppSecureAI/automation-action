import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'
import github from '../__fixtures__/github.js'
import axios from '../__fixtures__/axios'
import {
  logSteps,
  logProcessTracking,
  logSummary
} from '../__fixtures__/utils.js'

const mockCreateAppSecAIRuntime = jest.fn()
const mockRuntimeSubmitRun =
  jest.fn<
    (files: unknown, payload: unknown, options: unknown) => Promise<unknown>
  >()
const mockRuntimeGetStatus =
  jest.fn<(runId: string, options: unknown) => Promise<unknown>>()
const mockRuntimeFinalizeRun =
  jest.fn<(runId: string, options: unknown) => Promise<unknown>>()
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
const mockGetUpdateContext = jest.fn()
const mockGetPrAudience = jest.fn()
const mockGetAllowMissingRepoAccess = jest.fn()
const mockGetAutoRemediate = jest.fn()

jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('@actions/github', () => github)
jest.unstable_mockModule('axios', () => ({ default: axios }))
jest.unstable_mockModule('../src/store.js', () => ({
  default: { finalLogPrinted: {} }
}))
jest.unstable_mockModule('../src/utils.js', () => ({
  logSteps,
  logProcessTracking,
  logSummary
}))
jest.unstable_mockModule('../src/input.js', () => ({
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
  getUpdateContext: mockGetUpdateContext,
  getPrAudience: mockGetPrAudience,
  getAllowMissingRepoAccess: mockGetAllowMissingRepoAccess
}))
const actualCore = await import('../src/common/core/submit-idempotency.js')
jest.unstable_mockModule('../src/common/core/index.js', () => ({
  createAppSecAIRuntime: mockCreateAppSecAIRuntime,
  createSubmitIdempotencyKey: actualCore.createSubmitIdempotencyKey,
  getSubmitOutcomeUnknownInfo: actualCore.getSubmitOutcomeUnknownInfo,
  fetchWithRetry: jest.fn()
}))

const { getIdToken } = await import('../src/github.js')
const { submitRun, getStatus, finalizeRun } = await import('../src/service.js')

describe('service runtime delegation', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCreateAppSecAIRuntime.mockReturnValue({
      submitRun: mockRuntimeSubmitRun,
      getStatus: mockRuntimeGetStatus,
      finalizeRun: mockRuntimeFinalizeRun
    })
    mockGetApiUrl.mockReturnValue('https://some-url')
    mockGetMode.mockReturnValue('individual_cc')
    mockGetAutoCreatePrs.mockReturnValue(false)
    mockGetAutoRemediate.mockReturnValue(true)
    mockGetCreateIssuesForIncompleteRemediations.mockReturnValue(false)
    mockGetCommentModificationMode.mockReturnValue('basic')
    mockGetMaxVulnerabilitiesPerPr.mockReturnValue(10)
    mockIsMaxVulnerabilitiesPerPrConfigured.mockReturnValue(false)
    mockGetGroupingEnabled.mockReturnValue(false)
    mockGetGroupingStrategy.mockReturnValue(undefined)
    mockGetGroupingStage.mockReturnValue('pre_push')
    mockIsGroupingStageConfigured.mockReturnValue(false)
    mockGetUpdateContext.mockReturnValue(false)
    mockGetPrAudience.mockReturnValue('')
    mockGetAllowMissingRepoAccess.mockReturnValue(false)
  })

  it('passes no processing mode or grouping strategy to the runtime when none is set', async () => {
    mockGetMode.mockReturnValue(undefined)
    mockRuntimeSubmitRun.mockResolvedValue({
      data: { message: 'submitted', run_id: 'run-2', steps: [] }
    })

    await submitRun(Buffer.from('{}'), 'results.sarif')

    const payload = mockRuntimeSubmitRun.mock.calls[0][1] as Record<
      string,
      unknown
    >
    expect(payload.processingMode).toBeUndefined()
    expect(payload.groupingStrategy).toBeUndefined()
    expect(core.info).toHaveBeenCalledWith(
      'Processing mode: server default (grouped, smart)'
    )
  })

  it('delegates submit transport through the common runtime with action-adapted payload', async () => {
    mockRuntimeSubmitRun.mockResolvedValue({
      data: {
        message: 'submitted',
        run_id: 'run-1',
        organization_id: 'org-1',
        steps: []
      }
    })

    const result = await submitRun(Buffer.from('{}'), 'results.sarif')

    expect(mockCreateAppSecAIRuntime).toHaveBeenCalledWith({
      apiUrl: 'https://some-url',
      getAuthToken: getIdToken
    })
    expect(mockRuntimeSubmitRun).toHaveBeenCalledWith(
      [{ path: 'results.sarif', buffer: Buffer.from('{}') }],
      {
        processingMode: 'individual_cc',
        autoCreatePrs: false,
        autoRemediate: true,
        createIssuesForIncompleteRemediations: false,
        commentModificationMode: 'basic',
        maxVulnerabilitiesPerPr: undefined,
        groupingStrategy: undefined,
        groupingStage: undefined,
        prAudience: undefined,
        allowMissingRepoAccess: false
      },
      {
        idempotencyKey: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        )
      }
    )
    expect(result).toEqual({
      message: 'submitted',
      run_id: 'run-1',
      organization_id: 'org-1'
    })
  })

  it('passes a new idempotency key to the runtime for each submit', async () => {
    mockRuntimeSubmitRun.mockResolvedValue({
      data: { message: 'submitted', run_id: 'run-1', steps: [] }
    })

    await submitRun(Buffer.from('{}'), 'a.sarif')
    await submitRun(Buffer.from('{}'), 'b.sarif')

    const keys = mockRuntimeSubmitRun.mock.calls.map(
      ([, , options]) => (options as { idempotencyKey: string }).idempotencyKey
    )
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
  })

  it('delegates status transport through the common runtime', async () => {
    mockRuntimeGetStatus.mockResolvedValue({
      data: {
        message: 'Processing',
        results: null,
        run_status: 'completed',
        process_tracking: null,
        summary: null
      }
    })

    const result = await getStatus('run-1', 'org-1')

    expect(mockRuntimeGetStatus).toHaveBeenCalledWith('run-1', {
      organizationId: 'org-1'
    })
    expect(result).toEqual(
      expect.objectContaining({
        status: 'completed'
      })
    )
  })

  it('delegates finalize transport through the common runtime', async () => {
    mockRuntimeFinalizeRun.mockResolvedValue({
      data: {
        pr_count: 0,
        pr_urls: [],
        issue_urls: []
      }
    })

    const result = await finalizeRun('run-1', {
      organizationId: 'org-1',
      maxRetries: 1
    })

    expect(mockRuntimeFinalizeRun).toHaveBeenCalledWith('run-1', {
      organizationId: 'org-1'
    })
    expect(result).toEqual(
      expect.objectContaining({
        pr_count: 0,
        pr_urls: [],
        issue_urls: []
      })
    )
  })
})
