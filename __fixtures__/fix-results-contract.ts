// __fixtures__/fix-results-contract.ts

/**
 * Shared fix-results conformance fixture (contract section 1.5). The CLI tests
 * use the same numbers, so the CLI and the action report identical counts.
 * The nested triage/remediation keys use the camelCase aliases that Product
 * serializes on the snake_case status surface.
 */

export const springTypedRemediationOutcomes = {
  contract_version: '1.0',
  source: 'typed',
  unique_finding_count: 55,
  triage_results: { truePositive: 34, falsePositive: 0, inconclusive: 21 },
  remediation_results: { fixed: 25, unableToFix: 9, notScheduled: 21 },
  finding_counts: {
    remediation_succeeded: 25,
    validation_failed: 6,
    manual_review_required: 24,
    dependency_resolution_blocked: 0,
    remediation_runtime_failed: 0,
    policy_skipped: 0,
    not_applicable: 0,
    pending: 0,
    legacy_unknown: 0
  }
}

/** Spring status `summary` excerpt, padded with the fields the schema defaults. */
export function springSummary(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    total_vulnerabilities: 55,
    true_positives: 34,
    false_positives: 0,
    needs_manual_review_count: 21,
    cwe_breakdown: {},
    severity_breakdown: {},
    remediation_success: 23,
    remediation_failed: 0,
    validation_failure_count: 6,
    pr_count: 23,
    pr_urls: [],
    issue_urls: [],
    remediation_outcomes: springTypedRemediationOutcomes,
    ...overrides
  }
}

/** Spring with the typed block removed (older server / Hydra stripping it). */
export function springLegacySummary(): Record<string, unknown> {
  const summary = springSummary()
  delete summary.remediation_outcomes
  return summary
}

/** Keycloak typed: finding_counts 7/11/43/6, TP 31, pr_count 5. */
export function keycloakTypedSummary(): Record<string, unknown> {
  return {
    total_vulnerabilities: 67,
    true_positives: 31,
    false_positives: 0,
    cwe_breakdown: {},
    severity_breakdown: {},
    remediation_success: 5,
    remediation_failed: 0,
    pr_count: 5,
    pr_urls: [],
    issue_urls: [],
    remediation_outcomes: {
      contract_version: '1.0',
      source: 'typed',
      unique_finding_count: 67,
      triage_results: { truePositive: 31, falsePositive: 0, inconclusive: 36 },
      finding_counts: {
        remediation_succeeded: 7,
        validation_failed: 11,
        manual_review_required: 43,
        dependency_resolution_blocked: 0,
        remediation_runtime_failed: 0,
        policy_skipped: 6,
        not_applicable: 0,
        pending: 0,
        legacy_unknown: 0
      }
    }
  }
}
