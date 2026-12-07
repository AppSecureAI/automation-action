// src/common/core/index.ts

import * as core from '@actions/core'
import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios'
import {
  IDEMPOTENCY_KEY_HEADER,
  createSubmitIdempotencyKey,
  isIdempotencyContractError,
  isPreSendNetworkError,
  isRetryWithSameKeyError,
  markSubmitOutcomeUnknown,
  versionHonoursSubmitIdempotency,
  retryAfterSeconds,
  submitMayHaveCreatedRun
} from './submit-idempotency.js'

export * from './submit-idempotency.js'

const API_TIMEOUT = 8 * 60 * 1000
const STATUS_TIMEOUT = 15 * 1000
const FINALIZE_TIMEOUT = 30 * 1000
export const DEFAULT_SUBMIT_RETRY_MAX_RETRIES = 4
export const DEFAULT_SUBMIT_RETRY_BASE_DELAY_MS =
  process.env.NODE_ENV === 'test' ? 10 : 2000
/**
 * Longest wait honoured from a submit's `Retry-After` before resending with
 * the same idempotency key.
 */
export const DEFAULT_SUBMIT_RETRY_AFTER_MAX_MS = 60 * 1000

const RUN_LIFECYCLE_PATH_PREFIX = '/api-product'
/** Path of the gateway's version document, which lists its capabilities. */
const SERVER_VERSION_PATH = '/version'

export interface RuntimeInputFile {
  path: string
  buffer: Buffer
}

export interface SubmitPayloadOptions {
  /** Omitted from the form when undefined so the server default applies. */
  processingMode?: string
  autoCreatePrs: boolean
  /** Omitted from the form when undefined so the backend resolves it. */
  autoRemediate?: boolean
  createIssuesForIncompleteRemediations: boolean
  commentModificationMode: string
  prAudience?: string
  maxVulnerabilitiesPerPr?: number
  /** Omitted from the form when undefined so the server default applies. */
  groupingStrategy?: string
  groupingStage?: string
  allowMissingRepoAccess?: boolean
}

export interface StatusRequestOptions {
  organizationId?: string
}

export interface FinalizeRequestOptions {
  organizationId?: string
}

export interface RuntimeAuthProvider {
  (apiUrl: string): Promise<string | undefined>
}

export interface RuntimeTransport {
  post<T = unknown>(
    url: string,
    data?: unknown,
    config?: AxiosRequestConfig
  ): Promise<AxiosResponse<T>>
  get<T = unknown>(
    url: string,
    config?: AxiosRequestConfig
  ): Promise<AxiosResponse<T>>
}

export interface SubmitRetryConfig {
  /** Resends after the first attempt. */
  maxRetries?: number
  /** Backoff before the first resend; doubles for each later one. */
  baseDelayMs?: number
  /** Longest `Retry-After` wait honoured before resending. */
  retryAfterMaxMs?: number
}

export interface AppSecAIRuntimeConfig {
  apiUrl: string
  getAuthToken: RuntimeAuthProvider
  transport?: RuntimeTransport
  submitRetry?: SubmitRetryConfig
}

export interface SubmitRunOptions {
  /**
   * Idempotency key for this logical submission, sent on every attempt. A
   * new random key is generated when omitted.
   */
  idempotencyKey?: string
}

/**
 * Retry rule for idempotent reads (status polling). A submit is not
 * retried with this rule: see `AppSecAIRuntime.submitRun`.
 */
function isRetriableError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false
  if (!error.response) return true
  return error.response.status >= 500
}

export async function fetchWithRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 3,
  baseDelayMs = 1000
): Promise<T> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (attempt === maxRetries || !isRetriableError(error)) {
        throw error
      }
      const delayMs = baseDelayMs * Math.pow(2, attempt)
      core.debug(
        `Retriable error on attempt ${attempt + 1}/${maxRetries + 1}, retrying in ${delayMs}ms...`
      )
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }

  throw new Error('fetchWithRetry: unreachable')
}

function describeSubmitFailure(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.response) return `HTTP ${error.response.status}`
    if (error.code) return error.code
  }
  return error instanceof Error ? error.message : 'unknown error'
}

export function buildSubmitFormData(
  inputFiles: RuntimeInputFile[],
  payload: SubmitPayloadOptions
): FormData {
  const formData = new FormData()

  if (inputFiles.length === 1) {
    formData.append(
      'file',
      new Blob([inputFiles[0].buffer]),
      inputFiles[0].path
    )
  } else {
    for (const inputFile of inputFiles) {
      formData.append('files', new Blob([inputFile.buffer]), inputFile.path)
    }
  }

  if (payload.processingMode !== undefined) {
    formData.append('processing_mode', payload.processingMode)
  }
  formData.append('auto_create_prs', String(payload.autoCreatePrs))
  if (payload.autoRemediate !== undefined) {
    formData.append('auto_remediate', String(payload.autoRemediate))
  }
  formData.append(
    'create_issues_for_incomplete_remediations',
    String(payload.createIssuesForIncompleteRemediations)
  )
  formData.append('comment_modification_mode', payload.commentModificationMode)
  if (payload.prAudience !== undefined) {
    formData.append('pr_audience', payload.prAudience)
  }

  if (payload.maxVulnerabilitiesPerPr !== undefined) {
    formData.append(
      'max_vulnerabilities_per_pr',
      String(payload.maxVulnerabilitiesPerPr)
    )
  }

  if (payload.groupingStrategy !== undefined) {
    formData.append('grouping_strategy', payload.groupingStrategy)
  }

  if (payload.groupingStage !== undefined) {
    formData.append('grouping_stage', payload.groupingStage)
  }

  if (payload.allowMissingRepoAccess !== undefined) {
    formData.append(
      'allow_missing_repo_access',
      String(payload.allowMissingRepoAccess)
    )
  }

  return formData
}

export class AppSecAIRuntime {
  private readonly apiUrl: string
  private readonly getAuthToken: RuntimeAuthProvider
  private readonly transport: RuntimeTransport
  private readonly submitMaxRetries: number
  private readonly submitBaseDelayMs: number
  private readonly submitRetryAfterMaxMs: number
  /** Set once the gateway showed it honours submit idempotency keys. */
  private submitIdempotencyConfirmed = false

  constructor(config: AppSecAIRuntimeConfig) {
    this.apiUrl = config.apiUrl
    this.getAuthToken = config.getAuthToken
    this.transport = config.transport ?? axios
    this.submitMaxRetries =
      config.submitRetry?.maxRetries ?? DEFAULT_SUBMIT_RETRY_MAX_RETRIES
    this.submitBaseDelayMs =
      config.submitRetry?.baseDelayMs ?? DEFAULT_SUBMIT_RETRY_BASE_DELAY_MS
    this.submitRetryAfterMaxMs =
      config.submitRetry?.retryAfterMaxMs ?? DEFAULT_SUBMIT_RETRY_AFTER_MAX_MS
  }

  /**
   * Sends one logical submit with one idempotency key, resending it with the
   * same key while that cannot create a second run:
   * - the request never left the runner (connection refused, DNS failure);
   * - the server asked for a resend with the same key (409 while another
   *   request with the key is still running), after its `Retry-After`;
   * - the request may have reached the server (5xx, 408, this client's
   *   timeout, a reset) and the server honours the key, so a resend returns
   *   the run it may already have created. A server that does not honour the
   *   key is never resent such a request.
   *
   * The error thrown for a submit any of whose attempts may have created a
   * run is marked; read it with `getSubmitOutcomeUnknownInfo`.
   */
  async submitRun(
    inputFiles: RuntimeInputFile[],
    payload: SubmitPayloadOptions,
    options: SubmitRunOptions = {}
  ): Promise<AxiosResponse<unknown>> {
    const formData = buildSubmitFormData(inputFiles, payload)
    const url = `${this.apiUrl}${RUN_LIFECYCLE_PATH_PREFIX}/submit`
    const idempotencyKey =
      options.idempotencyKey ?? createSubmitIdempotencyKey()

    // Once any attempt may have reached the server, the submit's outcome
    // stays unknown whatever a later attempt fails with: a resend that never
    // left the runner, or a later rejection, says nothing about the run an
    // earlier attempt may have created.
    let mayHaveCreatedRun = false
    for (let attempt = 0; ; attempt++) {
      try {
        const config = await this.buildRequestConfig(API_TIMEOUT)
        return await this.transport.post(url, formData, {
          ...config,
          headers: {
            ...(config.headers as Record<string, string> | undefined),
            [IDEMPOTENCY_KEY_HEADER]: idempotencyKey
          }
        })
      } catch (error) {
        if (isIdempotencyContractError(error)) {
          this.submitIdempotencyConfirmed = true
        }
        if (submitMayHaveCreatedRun(error)) mayHaveCreatedRun = true
        const delayMs =
          attempt < this.submitMaxRetries
            ? await this.submitResendDelayMs(error, attempt)
            : undefined
        if (delayMs === undefined) {
          if (mayHaveCreatedRun && typeof error === 'object' && error) {
            markSubmitOutcomeUnknown(error as object, {
              idempotencyKey,
              idempotencyKeyHonoured: this.submitIdempotencyConfirmed
            })
          }
          throw error
        }
        core.info(
          `Submit attempt ${attempt + 1}/${this.submitMaxRetries + 1} failed (${describeSubmitFailure(error)}); ` +
            `resending with the same idempotency key in ${delayMs}ms...`
        )
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }
  }

  /** Milliseconds to wait before resending a submit, or undefined to stop. */
  private async submitResendDelayMs(
    error: unknown,
    attempt: number
  ): Promise<number | undefined> {
    const backoffMs = this.submitBaseDelayMs * Math.pow(2, attempt)
    if (isPreSendNetworkError(error)) return backoffMs
    if (isRetryWithSameKeyError(error)) {
      const seconds = retryAfterSeconds(error)
      return seconds === undefined
        ? backoffMs
        : Math.min(seconds * 1000, this.submitRetryAfterMaxMs)
    }
    if (!submitMayHaveCreatedRun(error)) return undefined
    return (await this.serverHonoursSubmitIdempotency()) ? backoffMs : undefined
  }

  /**
   * Whether the gateway honours submit idempotency keys, read from the
   * capabilities its `/version` document lists. Unknown counts as no, so a
   * submit that may have reached an older server is not resent. Only a
   * confirmed answer is kept; a failed read is retried on the next ambiguous
   * failure.
   */
  private async serverHonoursSubmitIdempotency(): Promise<boolean> {
    if (this.submitIdempotencyConfirmed) return true
    try {
      const response = await this.transport.get(
        `${this.apiUrl}${SERVER_VERSION_PATH}`,
        { timeout: STATUS_TIMEOUT }
      )
      this.submitIdempotencyConfirmed = versionHonoursSubmitIdempotency(
        response.data
      )
      if (!this.submitIdempotencyConfirmed) {
        core.debug(
          'The server does not list submit idempotency; a submit that may have reached the server is not resent.'
        )
      }
    } catch (error) {
      core.debug(
        `Could not read the server version (${error instanceof Error ? error.message : String(error)}); ` +
          'a submit that may have reached the server is not resent.'
      )
    }
    return this.submitIdempotencyConfirmed
  }

  async getStatus(
    runId: string,
    options: StatusRequestOptions = {}
  ): Promise<AxiosResponse<unknown>> {
    const url = options.organizationId
      ? new URL(
          `${this.apiUrl}/api-product/organizations/${options.organizationId}/runs/${runId}/status`
        )
      : new URL(`${this.apiUrl}/api-product/submit/status/${runId}`)

    return fetchWithRetry(
      async () =>
        this.transport.get(
          url.toString(),
          await this.buildRequestConfig(STATUS_TIMEOUT)
        ),
      2,
      500
    )
  }

  async finalizeRun(
    runId: string,
    options: FinalizeRequestOptions = {}
  ): Promise<AxiosResponse<unknown>> {
    const url = options.organizationId
      ? new URL(
          `${this.apiUrl}/api-product/organizations/${options.organizationId}/runs/${runId}/compute-summary`
        )
      : new URL(`${this.apiUrl}/api-product/runs/${runId}/compute-summary`)

    return this.transport.post(
      url.toString(),
      {},
      await this.buildRequestConfig(FINALIZE_TIMEOUT)
    )
  }

  private async buildRequestConfig(
    timeout: number
  ): Promise<AxiosRequestConfig> {
    const token = await this.getAuthToken(this.apiUrl)

    return {
      headers: token
        ? {
            Authorization: `Bearer ${token}`
          }
        : undefined,
      timeout
    }
  }
}

export function createAppSecAIRuntime(
  config: AppSecAIRuntimeConfig
): AppSecAIRuntime {
  return new AppSecAIRuntime(config)
}
