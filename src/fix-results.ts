// src/fix-results.ts

import type { RunSummary } from './types.js'

/**
 * Canonical run-level fix counts, shared with the AppSecAI CLI.
 *
 * When the run summary carries the typed `remediation_outcomes` block
 * (`source: "typed"`, contract 1.x), every count comes from it. Otherwise the legacy
 * summary counters are used and the typed-only counts are null.
 */
export interface FixResults {
  source: 'typed' | 'legacy'
  fixed: number
  validation_failed: number
  manual_review: number
  /** Typed only; null on the legacy path. */
  policy_skipped: number | null
  /** Typed only; overlaps the exclusive classes, so never summed with them. */
  not_scheduled: number | null
  /** Non-zero exclusive classes outside the four headline counts. */
  other: Record<string, number>
  prs_opened: number
  true_positives: number
  /** fixed / true_positives as a percentage with one decimal; null when there are no true positives. */
  fix_rate_percent: number | null
}

/** finding_counts classes shown as their own rows. */
const HEADLINE_FINDING_CLASSES = new Set([
  'remediation_succeeded',
  'validation_failed',
  'manual_review_required',
  'policy_skipped'
])

/**
 * Major version of the typed block this action reads, as in the CLI. Minor
 * versions only add fields, so 1.0, 1.1, ... are read as typed; another major
 * version falls back to the legacy counters. An absent version is read as 1.
 */
const TYPED_CONTRACT_MAJOR = '1'

function isSupportedContractVersion(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true
  }
  return (
    typeof value === 'string' &&
    value.trim().split('.')[0] === TYPED_CONTRACT_MAJOR
  )
}

type CountMap = Record<string, unknown> | null | undefined

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** First finite number among `keys`, in order. */
function readCount(source: CountMap, ...keys: string[]): number | undefined {
  if (!source || typeof source !== 'object') {
    return undefined
  }
  for (const key of keys) {
    const value = source[key]
    if (isCount(value)) {
      return value
    }
  }
  return undefined
}

function asCountMap(value: unknown): CountMap {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function computeFixRate(fixed: number, truePositives: number): number | null {
  if (truePositives <= 0) {
    return null
  }
  return Math.round((fixed / truePositives) * 1000) / 10
}

/**
 * Compute the canonical fix counts from a run summary.
 * Counts are only meaningful once the run is terminal.
 */
export function computeFixResults(
  summary: Partial<RunSummary> | null | undefined
): FixResults {
  const flat = (summary ?? {}) as Record<string, unknown>
  const prsOpened =
    readCount(flat, 'customer_visible_pr_count', 'pr_count') ?? 0
  const outcomes = asCountMap(summary?.remediation_outcomes)
  const findingCounts = asCountMap(outcomes?.finding_counts)

  if (
    outcomes &&
    outcomes.source === 'typed' &&
    isSupportedContractVersion(outcomes.contract_version) &&
    findingCounts
  ) {
    const triage = asCountMap(outcomes.triage_results)
    const remediation = asCountMap(outcomes.remediation_results)
    const fixed = readCount(findingCounts, 'remediation_succeeded') ?? 0
    const truePositives =
      readCount(triage, 'truePositive', 'true_positive') ??
      readCount(flat, 'true_positives') ??
      0
    const other: Record<string, number> = {}
    for (const [key, value] of Object.entries(findingCounts)) {
      if (!HEADLINE_FINDING_CLASSES.has(key) && isCount(value) && value !== 0) {
        other[key] = value
      }
    }
    return {
      source: 'typed',
      fixed,
      validation_failed: readCount(findingCounts, 'validation_failed') ?? 0,
      manual_review: readCount(findingCounts, 'manual_review_required') ?? 0,
      policy_skipped: readCount(findingCounts, 'policy_skipped') ?? 0,
      not_scheduled:
        readCount(remediation, 'notScheduled', 'not_scheduled') ?? null,
      other,
      prs_opened: prsOpened,
      true_positives: truePositives,
      fix_rate_percent: computeFixRate(fixed, truePositives)
    }
  }

  const fixed = readCount(flat, 'remediation_success') ?? 0
  const truePositives = readCount(flat, 'true_positives') ?? 0
  return {
    source: 'legacy',
    fixed,
    validation_failed:
      readCount(
        flat,
        'remediation_validation_failed_count',
        'validation_failure_count'
      ) ?? 0,
    manual_review: readCount(flat, 'needs_manual_review_count') ?? 0,
    policy_skipped: null,
    not_scheduled: null,
    other: {},
    prs_opened: prsOpened,
    true_positives: truePositives,
    fix_rate_percent: computeFixRate(fixed, truePositives)
  }
}

/** "73.5%" or "n/a" when there are no true positives. */
export function formatFixRate(results: FixResults): string {
  return results.fix_rate_percent === null
    ? 'n/a'
    : `${results.fix_rate_percent.toFixed(1)}%`
}

function humanizeFindingClass(key: string): string {
  const text = key.replace(/_/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * Readable label/value rows in display order. The four headline classes are
 * always present (policy only on the typed path), other exclusive classes only
 * when non-zero, and "Never attempted" only when the server reports it.
 */
export function formatFixResultRows(
  results: FixResults
): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = [
    { label: 'Fixed', value: String(results.fixed) },
    { label: 'Validation failed', value: String(results.validation_failed) },
    { label: 'Manual review', value: String(results.manual_review) }
  ]
  if (results.policy_skipped !== null) {
    rows.push({
      label: 'Skipped by policy',
      value: String(results.policy_skipped)
    })
  }
  for (const [key, value] of Object.entries(results.other)) {
    rows.push({ label: humanizeFindingClass(key), value: String(value) })
  }
  if (results.not_scheduled !== null) {
    rows.push({
      label: 'Never attempted',
      value: String(results.not_scheduled)
    })
  }
  rows.push({
    label: 'Pull requests opened',
    value: String(results.prs_opened)
  })
  rows.push({
    label: `Fix rate (of ${results.true_positives} true positives)`,
    value: formatFixRate(results)
  })
  return rows
}

/**
 * True when there is remediation activity worth reporting: a typed outcome
 * block, or on the legacy path any fixed, validation-failed or failed
 * remediation, or an opened PR. A legacy run whose findings were never sent to
 * remediation therefore shows no fix block instead of a misleading 0% fix rate.
 */
export function hasFixResults(
  results: FixResults,
  summary?: Partial<RunSummary> | null
): boolean {
  return (
    results.source === 'typed' ||
    results.fixed > 0 ||
    results.validation_failed > 0 ||
    results.prs_opened > 0 ||
    (readCount(summary as CountMap, 'remediation_failed') ?? 0) > 0
  )
}
