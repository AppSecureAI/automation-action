// __fixtures__/submit-contract.ts

import { readFileSync } from 'fs'
import { join } from 'path'

/*
 * The API gateway's `GET /version` document from a release that lists the
 * submit idempotency capability, and from the production release before it
 * (captured on 2026-12-06, when the gateway served no capabilities and no
 * OpenAPI document).
 */
const FIXTURE_DIR = join(process.cwd(), '__fixtures__', 'submit-contract')

function readFixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf-8'))
}

/** The version document of a gateway that honours idempotency keys. */
export function idempotentContract(): Record<string, unknown> {
  return readFixture('version-idempotent.json')
}

/** The version document of a gateway released before it listed the capability. */
export function preIdempotencyContract(): Record<string, unknown> {
  return readFixture('version-pre-idempotency.json')
}

/**
 * A submit response body as the gateway serializes its submit response
 * model: every field is present and unset optional fields are null. Failed
 * submits carry the same model as `detail`, with `code` and `error_detail`.
 */
export function gatewaySubmitResponse(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    message: 'Submission successful',
    description: 'The submission was successfully processed',
    steps: [],
    run_id: null,
    organization_id: null,
    run_status: null,
    code_upload_id: null,
    code_upload_status: null,
    status_url: null,
    idempotent_replay: false,
    code: null,
    error_detail: null,
    ...overrides
  }
}

/** An axios error for a submit the gateway refused with an idempotency code. */
export function gatewayIdempotencyRefusal(
  status: number,
  code: string,
  description: string
): Error {
  const error = new Error(`Request failed with status code ${status}`)
  Object.assign(error, {
    isAxiosError: true,
    response: {
      status,
      headers: {},
      data: {
        detail: gatewaySubmitResponse({
          message: 'Submission failed',
          description,
          steps: [
            { name: 'idempotency', status: 'failed', detail: description }
          ],
          code,
          error_detail: { idempotency_key: 'key-from-the-request' }
        })
      }
    }
  })
  return error
}
