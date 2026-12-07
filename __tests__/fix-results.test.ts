// __tests__/fix-results.test.ts

/**
 * Canonical fix counts (contract 1.3-1.5). Summaries go through the real
 * RunSummarySchema first, as they do on the status poll and finalize paths,
 * so these tests also prove the typed block survives zod parsing.
 */

import {
  computeFixResults,
  formatFixRate,
  formatFixResultRows,
  hasFixResults
} from '../src/fix-results'
import { RunSummarySchema, ResponseStatusSchema } from '../src/schemas'
import {
  keycloakTypedSummary,
  springLegacySummary,
  springSummary,
  springTypedRemediationOutcomes
} from '../__fixtures__/fix-results-contract'

function parse(summary: Record<string, unknown>) {
  return RunSummarySchema.parse(summary)
}

describe('computeFixResults (shared conformance fixture)', () => {
  it('Spring typed: 25/6/24/0/21, 23 PRs, 73.5% of 34', () => {
    expect(computeFixResults(parse(springSummary()))).toEqual({
      source: 'typed',
      fixed: 25,
      validation_failed: 6,
      manual_review: 24,
      policy_skipped: 0,
      not_scheduled: 21,
      other: {},
      prs_opened: 23,
      true_positives: 34,
      fix_rate_percent: 73.5
    })
  })

  it('Spring legacy: 23/6/21, typed-only counts null, 67.6%', () => {
    expect(computeFixResults(parse(springLegacySummary()))).toEqual({
      source: 'legacy',
      fixed: 23,
      validation_failed: 6,
      manual_review: 21,
      policy_skipped: null,
      not_scheduled: null,
      other: {},
      prs_opened: 23,
      true_positives: 34,
      fix_rate_percent: 67.6
    })
  })

  it('Keycloak typed: 7/11/43/6, 5 PRs, 22.6% of 31', () => {
    expect(computeFixResults(parse(keycloakTypedSummary()))).toEqual({
      source: 'typed',
      fixed: 7,
      validation_failed: 11,
      manual_review: 43,
      policy_skipped: 6,
      // remediation_results is not part of the Keycloak fixture.
      not_scheduled: null,
      other: {},
      prs_opened: 5,
      true_positives: 31,
      fix_rate_percent: 22.6
    })
  })

  it('reads the snake_case spelling of the nested count keys', () => {
    const summary = springSummary({
      remediation_outcomes: {
        ...springTypedRemediationOutcomes,
        triage_results: {
          true_positive: 34,
          false_positive: 0,
          inconclusive: 21
        },
        remediation_results: { fixed: 25, unable_to_fix: 9, not_scheduled: 21 }
      }
    })
    const results = computeFixResults(parse(summary))
    expect(results.true_positives).toBe(34)
    expect(results.not_scheduled).toBe(21)
    expect(results.fix_rate_percent).toBe(73.5)
  })

  it('uses the legacy counters when the block says source=legacy', () => {
    const summary = springSummary({
      remediation_outcomes: {
        ...springTypedRemediationOutcomes,
        source: 'legacy'
      }
    })
    const results = computeFixResults(parse(summary))
    expect(results.source).toBe('legacy')
    expect(results.fixed).toBe(23)
    expect(results.manual_review).toBe(21)
    expect(results.not_scheduled).toBeNull()
  })

  it('uses the legacy counters for a typed block of another major contract version', () => {
    // Same rule as the CLI: only contract 1.x is read as typed.
    for (const contractVersion of ['2.0', '0.9', 'v1', '']) {
      const summary = springSummary({
        remediation_outcomes: {
          ...springTypedRemediationOutcomes,
          contract_version: contractVersion
        }
      })
      const results = computeFixResults(parse(summary))
      expect(results.source).toBe('legacy')
      expect(results.fixed).toBe(23)
      expect(results.manual_review).toBe(21)
      expect(results.policy_skipped).toBeNull()
    }
  })

  it('reads a later 1.x or an absent contract version as typed', () => {
    for (const contractVersion of ['1.1', '1.10', null, undefined]) {
      const block: Record<string, unknown> = {
        ...springTypedRemediationOutcomes,
        contract_version: contractVersion
      }
      if (contractVersion === undefined) {
        delete block.contract_version
      }
      const results = computeFixResults(
        parse(springSummary({ remediation_outcomes: block }))
      )
      expect(results.source).toBe('typed')
      expect(results.fixed).toBe(25)
      expect(results.manual_review).toBe(24)
    }
  })

  it('accepts null nested blocks (Product optional fields) and uses the flat true_positives', () => {
    const summary = springSummary({
      remediation_outcomes: {
        ...springTypedRemediationOutcomes,
        triage_results: null,
        remediation_results: null
      }
    })
    const results = computeFixResults(parse(summary))
    expect(results.source).toBe('typed')
    expect(results.fixed).toBe(25)
    expect(results.true_positives).toBe(34)
    expect(results.not_scheduled).toBeNull()
  })

  it('reports only non-zero extra classes under other, never adding not_scheduled to them', () => {
    const summary = springSummary({
      remediation_outcomes: {
        ...springTypedRemediationOutcomes,
        finding_counts: {
          ...springTypedRemediationOutcomes.finding_counts,
          remediation_runtime_failed: 2,
          dependency_resolution_blocked: 0,
          pending: 1
        }
      }
    })
    const results = computeFixResults(parse(summary))
    expect(results.other).toEqual({ remediation_runtime_failed: 2, pending: 1 })
    expect(results.not_scheduled).toBe(21)
  })

  it('prefers customer_visible_pr_count over pr_count', () => {
    const results = computeFixResults(
      parse(springSummary({ customer_visible_pr_count: 20 }))
    )
    expect(results.prs_opened).toBe(20)
  })

  it('legacy validation_failed prefers remediation_validation_failed_count', () => {
    const summary = springLegacySummary()
    summary.remediation_validation_failed_count = 4
    expect(computeFixResults(parse(summary)).validation_failed).toBe(4)
  })

  it('reports n/a instead of a rate when there are no true positives', () => {
    const results = computeFixResults(
      parse({
        ...springLegacySummary(),
        true_positives: 0,
        remediation_success: 0
      })
    )
    expect(results.fix_rate_percent).toBeNull()
    expect(formatFixRate(results)).toBe('n/a')
  })

  it('does not clamp a rate above 100%', () => {
    const results = computeFixResults(
      parse({ ...springLegacySummary(), true_positives: 20 })
    )
    expect(results.fix_rate_percent).toBe(115)
  })

  it('handles a missing summary', () => {
    expect(computeFixResults(null)).toEqual({
      source: 'legacy',
      fixed: 0,
      validation_failed: 0,
      manual_review: 0,
      policy_skipped: null,
      not_scheduled: null,
      other: {},
      prs_opened: 0,
      true_positives: 0,
      fix_rate_percent: null
    })
  })
})

describe('typed block survives the status response schema', () => {
  it('keeps summary.remediation_outcomes on the status poll', () => {
    const parsed = ResponseStatusSchema.parse({
      message: 'done',
      run_status: 'completed',
      results: null,
      summary: springSummary()
    })
    expect(parsed.summary?.remediation_outcomes).toEqual(
      springTypedRemediationOutcomes
    )
  })

  it('keeps unknown members of the block (passthrough)', () => {
    const parsed = parse(
      springSummary({
        remediation_outcomes: {
          ...springTypedRemediationOutcomes,
          revision: 3,
          member_outcomes: [{ finding_id: 'f1' }]
        }
      })
    )
    expect(parsed.remediation_outcomes).toMatchObject({
      revision: 3,
      member_outcomes: [{ finding_id: 'f1' }]
    })
  })

  it('parses summaries without the block (older servers)', () => {
    const parsed = parse(springLegacySummary())
    expect(parsed.remediation_outcomes).toBeUndefined()
  })
})

describe('formatFixResultRows', () => {
  it('typed rows include policy, non-zero other classes and never attempted', () => {
    const summary = springSummary({
      remediation_outcomes: {
        ...springTypedRemediationOutcomes,
        finding_counts: {
          ...springTypedRemediationOutcomes.finding_counts,
          remediation_runtime_failed: 2
        }
      }
    })
    expect(formatFixResultRows(computeFixResults(parse(summary)))).toEqual([
      { label: 'Fixed', value: '25' },
      { label: 'Validation failed', value: '6' },
      { label: 'Manual review', value: '24' },
      { label: 'Skipped by policy', value: '0' },
      { label: 'Remediation runtime failed', value: '2' },
      { label: 'Never attempted', value: '21' },
      { label: 'Pull requests opened', value: '23' },
      { label: 'Fix rate (of 34 true positives)', value: '73.5%' }
    ])
  })

  it('legacy rows omit the typed-only rows', () => {
    expect(
      formatFixResultRows(computeFixResults(parse(springLegacySummary())))
    ).toEqual([
      { label: 'Fixed', value: '23' },
      { label: 'Validation failed', value: '6' },
      { label: 'Manual review', value: '21' },
      { label: 'Pull requests opened', value: '23' },
      { label: 'Fix rate (of 34 true positives)', value: '67.6%' }
    ])
  })
})

describe('hasFixResults', () => {
  it('is true for any typed block', () => {
    const summary = parse(springSummary())
    expect(hasFixResults(computeFixResults(summary), summary)).toBe(true)
  })

  it('is false for a legacy run that never reached remediation', () => {
    const summary = parse({
      ...springLegacySummary(),
      remediation_success: 0,
      validation_failure_count: 0,
      pr_count: 0
    })
    expect(hasFixResults(computeFixResults(summary), summary)).toBe(false)
  })

  it('is true for a legacy run whose only signal is remediation_failed', () => {
    const summary = parse({
      ...springLegacySummary(),
      remediation_success: 0,
      validation_failure_count: 0,
      pr_count: 0,
      remediation_failed: 3
    })
    expect(hasFixResults(computeFixResults(summary), summary)).toBe(true)
  })
})
