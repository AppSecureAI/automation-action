// __tests__/utils.test.ts

import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'
import {
  keycloakTypedSummary,
  springLegacySummary,
  springSummary,
  springTypedRemediationOutcomes
} from '../__fixtures__/fix-results-contract.js'
import { RunSummarySchema } from '../src/schemas.js'

jest.unstable_mockModule('@actions/core', () => core)

const {
  logSteps,
  formatVulnerabilitySummary,
  formatCweBreakdown,
  formatSeverityDistribution,
  formatRemediationResults,
  formatPrLinks,
  formatIssueLinks,
  formatFinalResults,
  formatDuration,
  getDashboardUrl,
  logSummary,
  formatStageStatus,
  writeJobSummary
} = await import('../src/utils')

/**
 * Unit tests for src/utils.ts
 */

describe('utils.ts', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    // Set the action's inputs as return values from core.getInput().
    core.getInput.mockImplementation(() => 'https://some-url')
    core.getIDToken.mockImplementation(() => Promise.resolve('sos32af47'))
  })

  afterEach(() => {
    jest.resetAllMocks()
  })

  it('logs completed steps with core.info', () => {
    const steps = [
      { name: 'step1', status: 'completed', detail: 'all good' },
      { name: 'step2', status: 'completed', detail: 'done' }
    ]
    logSteps(steps)
    // Each step logs 4 times
    expect(core.info).toHaveBeenCalledTimes(8)
    expect(core.error).not.toHaveBeenCalled()
    expect(core.info).toHaveBeenCalledWith('------ step1 ------')
    expect(core.info).toHaveBeenCalledWith('status: [completed]')
    expect(core.info).toHaveBeenCalledWith('detail: [all good]')
    expect(core.info).toHaveBeenCalledWith('------ ------')
    expect(core.info).toHaveBeenCalledWith('------ step2 ------')
    expect(core.info).toHaveBeenCalledWith('status: [completed]')
    expect(core.info).toHaveBeenCalledWith('detail: [done]')
    expect(core.info).toHaveBeenCalledWith('------ ------')
  })

  it('logs failed steps with core.error', () => {
    const steps = [
      { name: 'step1', status: 'failed', detail: 'something went wrong' }
    ]
    logSteps(steps)
    expect(core.error).toHaveBeenCalledTimes(4)
    expect(core.info).not.toHaveBeenCalled()
    expect(core.error).toHaveBeenCalledWith('------ step1 ------')
    expect(core.error).toHaveBeenCalledWith('status: [failed]')
    expect(core.error).toHaveBeenCalledWith('detail: [something went wrong]')
    expect(core.error).toHaveBeenCalledWith('------ ------')
  })

  it('logs steps with apiContext prefix', () => {
    const steps = [
      { name: 'step1', status: 'completed', detail: 'ok' },
      { name: 'step2', status: 'failed', detail: 'fail' }
    ]
    logSteps(steps, 'API')
    // step1 uses info, step2 uses error
    expect(core.info).toHaveBeenCalledTimes(4)
    expect(core.error).toHaveBeenCalledTimes(4)
    expect(core.info).toHaveBeenCalledWith('[API] ------ step1 ------')
    expect(core.info).toHaveBeenCalledWith('[API] status: [completed]')
    expect(core.info).toHaveBeenCalledWith('[API] detail: [ok]')
    expect(core.info).toHaveBeenCalledWith('[API] ------ ------')
    expect(core.error).toHaveBeenCalledWith('[API] ------ step2 ------')
    expect(core.error).toHaveBeenCalledWith('[API] status: [failed]')
    expect(core.error).toHaveBeenCalledWith('[API] detail: [fail]')
    expect(core.error).toHaveBeenCalledWith('[API] ------ ------')
  })

  it('does nothing if steps is empty', () => {
    logSteps([])
    expect(core.info).not.toHaveBeenCalled()
    expect(core.error).not.toHaveBeenCalled()
  })

  it.each([
    ['Upload SARIF', 'SARIF'],
    ['Upload source code', 'repository'],
    ['Verify installation token', 'token'],
    ['Unexpected worker failure', 'No details provided by server']
  ])('adds troubleshooting guidance for failed %s steps', (name, marker) => {
    logSteps([{ name, status: 'failed', detail: '   ' }], 'API')

    const output = (core.error as jest.Mock).mock.calls
      .map((call) => String(call[0]))
      .join('\n')
    expect(output).toContain('[API] detail: [No details provided by server]')
    expect(output).toContain('Troubleshooting steps:')
    expect(output).toContain(marker)
  })

  describe('formatDuration', () => {
    it('formats seconds correctly', () => {
      expect(formatDuration(5000)).toBe('5s')
      expect(formatDuration(45000)).toBe('45s')
    })

    it('formats minutes correctly', () => {
      expect(formatDuration(60000)).toBe('1m')
      expect(formatDuration(90000)).toBe('1m 30s')
      expect(formatDuration(120000)).toBe('2m')
    })

    it('formats hours correctly', () => {
      expect(formatDuration(3600000)).toBe('1h')
      expect(formatDuration(3660000)).toBe('1h 1m')
      expect(formatDuration(7200000)).toBe('2h')
    })
  })

  describe('formatVulnerabilitySummary', () => {
    it('handles no vulnerabilities', () => {
      const summary = {
        total_vulnerabilities: 0,
        true_positives: 0,
        false_positives: 0,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }
      const result = formatVulnerabilitySummary(summary)
      expect(result).toBe('No vulnerabilities found')
    })

    it('formats vulnerability counts with percentages', () => {
      const summary = {
        total_vulnerabilities: 100,
        true_positives: 75,
        false_positives: 25,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }
      const result = formatVulnerabilitySummary(summary)
      expect(result).toContain('Total: 100')
      expect(result).toContain('True Positives: 75 (75.0%)')
      expect(result).toContain('False Positives: 25 (25.0%)')
    })

    it('handles all true positives', () => {
      const summary = {
        total_vulnerabilities: 50,
        true_positives: 50,
        false_positives: 0,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }
      const result = formatVulnerabilitySummary(summary)
      expect(result).toContain('True Positives: 50 (100.0%)')
      expect(result).toContain('False Positives: 0 (0.0%)')
    })
  })

  describe('formatCweBreakdown', () => {
    it('handles empty CWE breakdown', () => {
      const result = formatCweBreakdown({})
      expect(result).toBe('No CWE data available')
    })

    it('formats CWE breakdown sorted by count', () => {
      const breakdown = {
        'CWE-79': 10,
        'CWE-89': 25,
        'CWE-78': 5
      }
      const result = formatCweBreakdown(breakdown)
      expect(result).toContain('CWE-89: 25')
      expect(result).toContain('CWE-79: 10')
      expect(result).toContain('CWE-78: 5')
      // Check order - highest count first
      const lines = result.split('\n')
      expect(lines[0]).toContain('CWE-89')
      expect(lines[1]).toContain('CWE-79')
      expect(lines[2]).toContain('CWE-78')
    })

    it('uses correct tree characters', () => {
      const breakdown = {
        'CWE-79': 10,
        'CWE-89': 25
      }
      const result = formatCweBreakdown(breakdown)
      expect(result).toContain('├─ CWE-89')
      expect(result).toContain('└─ CWE-79')
    })
  })

  describe('formatSeverityDistribution', () => {
    it('handles empty severity breakdown', () => {
      const result = formatSeverityDistribution({})
      expect(result).toBe('No severity data available')
    })

    it('formats severity distribution in correct order', () => {
      const breakdown = {
        low: 10,
        critical: 5,
        medium: 15,
        high: 8
      }
      const result = formatSeverityDistribution(breakdown)
      const lines = result.split('\n')
      // Check ordering: critical, high, medium, low
      expect(lines[0]).toContain('Critical: 5')
      expect(lines[1]).toContain('High: 8')
      expect(lines[2]).toContain('Medium: 15')
      expect(lines[3]).toContain('Low: 10')
    })

    it('capitalizes severity names', () => {
      const breakdown = {
        critical: 5,
        high: 10
      }
      const result = formatSeverityDistribution(breakdown)
      expect(result).toContain('Critical: 5')
      expect(result).toContain('High: 10')
    })

    it('uses correct tree characters', () => {
      const breakdown = {
        high: 10,
        low: 5
      }
      const result = formatSeverityDistribution(breakdown)
      expect(result).toContain('├─ High')
      expect(result).toContain('└─ Low')
    })
  })

  describe('formatRemediationResults', () => {
    it('handles no remediation attempts', () => {
      const summary = {
        total_vulnerabilities: 10,
        true_positives: 10,
        false_positives: 0,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }
      const result = formatRemediationResults(summary)
      expect(result).toBe('No remediation attempts')
    })

    it('formats remediation results with the canonical fix rate', () => {
      const summary = {
        total_vulnerabilities: 100,
        true_positives: 100,
        false_positives: 0,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 75,
        remediation_failed: 25,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }
      const result = formatRemediationResults(summary)
      expect(result).toBe(
        [
          '├─ Fixed: 75',
          '├─ Validation failed: 0',
          '├─ Manual review: 0',
          '├─ Pull requests opened: 0',
          '└─ Fix rate (of 100 true positives): 75.0%'
        ].join('\n')
      )
      expect(result).not.toContain('Total Attempts')
      expect(result).not.toContain('Successful:')
    })

    it('handles a 100% fix rate', () => {
      const summary = {
        total_vulnerabilities: 50,
        true_positives: 50,
        false_positives: 0,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 50,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }
      const result = formatRemediationResults(summary)
      expect(result).toContain('Fix rate (of 50 true positives): 100.0%')
    })
  })

  describe('formatPrLinks', () => {
    it('handles no PRs', () => {
      const result = formatPrLinks([])
      expect(result).toBe('No pull requests created')
    })

    it('formats list with few PRs', () => {
      const urls = [
        'https://github.com/org/repo/pull/1',
        'https://github.com/org/repo/pull/2',
        'https://github.com/org/repo/pull/3'
      ]
      const result = formatPrLinks(urls)
      expect(result).toContain('https://github.com/org/repo/pull/1')
      expect(result).toContain('https://github.com/org/repo/pull/2')
      expect(result).toContain('https://github.com/org/repo/pull/3')
      expect(result).not.toContain('...and')
    })

    it('shows all PRs without truncation', () => {
      const urls = [
        'https://github.com/org/repo/pull/1',
        'https://github.com/org/repo/pull/2',
        'https://github.com/org/repo/pull/3',
        'https://github.com/org/repo/pull/4',
        'https://github.com/org/repo/pull/5',
        'https://github.com/org/repo/pull/6',
        'https://github.com/org/repo/pull/7'
      ]
      const result = formatPrLinks(urls)
      // All PRs should be shown
      expect(result).toContain('https://github.com/org/repo/pull/1')
      expect(result).toContain('https://github.com/org/repo/pull/5')
      expect(result).toContain('https://github.com/org/repo/pull/6')
      expect(result).toContain('https://github.com/org/repo/pull/7')
      // No truncation message
      expect(result).not.toContain('...and')
      expect(result).not.toContain('more')
    })

    it('uses correct tree characters for full list', () => {
      const urls = Array.from(
        { length: 7 },
        (_, i) => `https://github.com/org/repo/pull/${i + 1}`
      )
      const result = formatPrLinks(urls)
      const lines = result.split('\n')
      // Last line should use └─ and contain the last PR
      expect(lines[lines.length - 1]).toContain('└─')
      expect(lines[lines.length - 1]).toContain('pull/7')
      // Other lines should use ├─
      expect(lines[0]).toContain('├─')
    })
  })

  describe('formatIssueLinks', () => {
    it('handles no issues', () => {
      const result = formatIssueLinks([])
      expect(result).toBe('No issues created')
    })

    it('formats issue URL and title when title map has an entry', () => {
      const issueUrl = 'https://github.com/org/repo/issues/1'
      const issueTitles = new Map([[issueUrl, 'Validation warning follow-up']])
      const result = formatIssueLinks([issueUrl], issueTitles)
      expect(result).toContain(
        'https://github.com/org/repo/issues/1 (Validation warning follow-up)'
      )
    })

    it('falls back to URL-only output when title entry is missing', () => {
      const result = formatIssueLinks([
        'https://github.com/org/repo/issues/1',
        'https://github.com/org/repo/issues/2'
      ])
      expect(result).toContain('https://github.com/org/repo/issues/1')
      expect(result).toContain('https://github.com/org/repo/issues/2')
      expect(result).not.toContain('Validation warning follow-up')
    })
  })

  describe('getDashboardUrl', () => {
    it('maps production gh gateway hosts to the production dashboard', () => {
      expect(getDashboardUrl('https://gh.cloud.appsecai.io')).toBe(
        'https://portal.cloud.appsecai.io/'
      )
    })

    it('maps production api hosts to the production dashboard', () => {
      expect(getDashboardUrl('https://api.cloud.appsecai.io')).toBe(
        'https://portal.cloud.appsecai.io/'
      )
    })

    it('derives non-production dashboard hosts without embedded environment URLs', () => {
      expect(getDashboardUrl('https://gh.preview.appsecai.net')).toBe(
        'https://app.preview.appsecai.net/'
      )
      expect(getDashboardUrl('https://api.preview.appsecai.net:8443')).toBe(
        'https://app.preview.appsecai.net:8443/'
      )
      expect(getDashboardUrl('https://app.prod.appsecai.net/medusa')).toBe(
        'https://app.prod.appsecai.net/'
      )
    })

    it('defaults customer-facing links to the production dashboard', () => {
      expect(getDashboardUrl('https://localhost:8000')).toBe(
        'https://portal.cloud.appsecai.io/'
      )
      expect(getDashboardUrl('https://unexpected-api.example.com')).toBe(
        'https://portal.cloud.appsecai.io/'
      )
      expect(getDashboardUrl('https://gh.preview.example.test')).toBe(
        'https://portal.cloud.appsecai.io/'
      )
      expect(getDashboardUrl('https://gh.preview.appsecai.net.evil.test')).toBe(
        'https://portal.cloud.appsecai.io/'
      )
      expect(getDashboardUrl('http://gh.preview.appsecai.net')).toBe(
        'https://portal.cloud.appsecai.io/'
      )
    })
  })

  describe('formatFinalResults', () => {
    it('handles null summary gracefully', () => {
      const result = formatFinalResults(null, 'run-123', 60000)
      expect(result).toContain('Final Results')
      expect(result).toContain('Run ID: run-123')
      expect(result).toContain('Duration: 1m')
      expect(result).toContain('Summary data not available')
    })

    it('includes branding at the top', () => {
      const result = formatFinalResults(null, 'run-123', 60000)
      expect(result).toContain('AppSecAI')
      expect(result).toContain('https://www.appsecai.io/')
      expect(result).toContain('/\\')
      expect(result).toContain('(◉)')
    })

    it('formats complete summary with all sections', () => {
      const summary = {
        total_vulnerabilities: 100,
        true_positives: 80,
        false_positives: 20,
        cwe_breakdown: {
          'CWE-79': 30,
          'CWE-89': 50
        },
        severity_breakdown: {
          critical: 10,
          high: 40,
          medium: 30,
          low: 20
        },
        remediation_success: 70,
        remediation_failed: 10,
        pr_urls: [
          'https://github.com/org/repo/pull/1',
          'https://github.com/org/repo/pull/2'
        ],
        pr_count: 2,
        issue_urls: []
      }
      const result = formatFinalResults(summary, 'run-789', 180000)

      // Check all sections are present
      expect(result).toContain('Final Results')
      expect(result).toContain('Run ID: run-789')
      expect(result).toContain('Duration: 3m')
      expect(result).toContain('Vulnerability Summary')
      expect(result).toContain('Total: 100')
      expect(result).toContain('CWE Breakdown')
      expect(result).toContain('CWE-79')
      expect(result).toContain('Severity Distribution')
      expect(result).toContain('Critical')
      expect(result).toContain('Remediation Results')
      expect(result).toContain('Pull Requests (2)')
      expect(result).toContain('https://github.com/org/repo/pull/1')
    })

    it('omits empty sections', () => {
      const summary = {
        total_vulnerabilities: 10,
        true_positives: 10,
        false_positives: 0,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }
      const result = formatFinalResults(summary, 'run-999', 30000)

      expect(result).toContain('Vulnerability Summary')
      expect(result).not.toContain('CWE Breakdown')
      expect(result).not.toContain('Severity Distribution')
      expect(result).not.toContain('Remediation Results')
      expect(result).not.toContain('Pull Requests')
    })

    it('handles null run ID', () => {
      const summary = {
        total_vulnerabilities: 0,
        true_positives: 0,
        false_positives: 0,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }
      const result = formatFinalResults(summary, null, 5000)
      expect(result).toContain('Run ID: N/A')
    })

    it('renders typed taxonomy and no customer-visible PR outcome', () => {
      const summary = {
        total_vulnerabilities: 8,
        true_positives: 4,
        false_positives: 3,
        needs_manual_review_count: 1,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 4,
        pr_urls: [],
        pr_count: 0,
        customer_visible_pr_count: 0,
        issue_urls: [],
        scope_validation_failure_count: 4,
        internal_non_pushed_attempts: 4,
        internal_non_pushed_findings: 4,
        vendor_excluded_count: 2,
        scanner_correlated_duplicate_count: 1
      }
      const result = formatFinalResults(summary, 'run-377-378', 30000)

      expect(result).toContain('Outcome Breakdown')
      expect(result).toContain('2 vendor/excluded')
      expect(result).toContain('3 false positives')
      expect(result).toContain('1 duplicates/correlated')
      expect(result).toContain('1 manual review')
      expect(result).toContain('4 scope validation failures')
      expect(result).toContain('Pull Requests (0)')
      expect(result).toContain('No customer-visible PRs created')
      expect(result).not.toContain('Failed - unknown error')
    })
  })

  describe('logSummary', () => {
    it('logs summary with all fields', () => {
      const summary = {
        total_vulnerabilities: 100,
        true_positives: 80,
        false_positives: 20,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [
          'https://github.com/org/repo/pull/1',
          'https://github.com/org/repo/pull/2'
        ],
        pr_count: 2,
        issue_urls: []
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: === Run Summary ===')
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Total vulnerabilities: 100'
      )
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: True positives: 80')
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: False positives: 20')
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Pull requests opened: 2'
      )
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: PR URLs:')
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]:   - https://github.com/org/repo/pull/1'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]:   - https://github.com/org/repo/pull/2'
      )
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: ===================')
    })

    it('does not log PR URLs section when no PRs exist', () => {
      const summary = {
        total_vulnerabilities: 50,
        true_positives: 40,
        false_positives: 10,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: === Run Summary ===')
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Total vulnerabilities: 50'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Pull requests opened: 0'
      )
      expect(core.info).not.toHaveBeenCalledWith('[SUMMARY]: PR URLs:')
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: ===================')
    })

    it('logs zero values correctly', () => {
      const summary = {
        total_vulnerabilities: 0,
        true_positives: 0,
        false_positives: 0,
        cwe_breakdown: {},
        severity_breakdown: {},
        remediation_success: 0,
        remediation_failed: 0,
        pr_urls: [],
        pr_count: 0,
        issue_urls: []
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Total vulnerabilities: 0'
      )
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: True positives: 0')
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: False positives: 0')
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Pull requests opened: 0'
      )
    })
  })

  describe('logSummary - context-aware issue messaging', () => {
    const createBaseSummary = () => ({
      total_vulnerabilities: 50,
      true_positives: 40,
      false_positives: 10,
      cwe_breakdown: {},
      severity_breakdown: {},
      remediation_success: 30,
      remediation_failed: 10,
      pr_urls: [],
      pr_count: 0,
      issue_urls: ['https://github.com/org/repo/issues/1'],
      issue_count: 1
    })

    it('displays correct message for validation warnings only', () => {
      const summary = {
        ...createBaseSummary(),
        issue_count: 3,
        issues_validation_warning: 3,
        issues_multistep_cwe: 0
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Issues created: 3 (security passed, functional/quality checks failed)'
      )
      expect(core.info).not.toHaveBeenCalledWith(
        expect.stringContaining('additional steps required')
      )
    })

    it('displays correct message for multi-step CWEs only', () => {
      const summary = {
        ...createBaseSummary(),
        issue_count: 5,
        issues_validation_warning: 0,
        issues_multistep_cwe: 5
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Issues created: 5 (validation passed, additional steps required)'
      )
      expect(core.info).not.toHaveBeenCalledWith(
        expect.stringContaining('functional/quality checks failed')
      )
    })

    it('displays both messages when both issue types are present', () => {
      const summary = {
        ...createBaseSummary(),
        issue_count: 8,
        issues_validation_warning: 3,
        issues_multistep_cwe: 5
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Issues created: 3 (security passed, functional/quality checks failed)'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Issues created: 5 (validation passed, additional steps required)'
      )
    })

    it('falls back to old message when new fields are not present (backwards compatibility)', () => {
      const summary = {
        ...createBaseSummary(),
        issue_count: 6
        // issues_validation_warning and issues_multistep_cwe not present
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Issues created: 6 (security passed, functional/quality checks failed)'
      )
    })

    it('falls back to old message when new fields are zero', () => {
      const summary = {
        ...createBaseSummary(),
        issue_count: 4,
        issues_validation_warning: 0,
        issues_multistep_cwe: 0
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Issues created: 4 (security passed, functional/quality checks failed)'
      )
    })

    it('lists issue URLs after displaying messages', () => {
      const summary = {
        ...createBaseSummary(),
        issue_count: 2,
        issue_urls: [
          'https://github.com/org/repo/issues/1',
          'https://github.com/org/repo/issues/2'
        ],
        issues_validation_warning: 1,
        issues_multistep_cwe: 1
      }

      logSummary(summary)

      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]:   - https://github.com/org/repo/issues/1'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]:   - https://github.com/org/repo/issues/2'
      )
    })
  })

  describe('formatStageStatus - additional_context_required_count', () => {
    const createBaseStatus = () => ({
      status: 'completed',
      started_at: '2024-01-01T00:00:00Z',
      completed_at: '2024-01-01T01:00:00Z',
      progress_percentage: 100,
      error_message: null,
      total_items: 10,
      processed_items: 10,
      success_count: 5,
      error_count: 0,
      false_positive_count: 0,
      self_validation_warning_count: 0,
      self_validation_failure_count: 0,
      additional_context_required_count: 0
    })

    it('shows additional context count for completed remediation_loop', () => {
      const status = {
        ...createBaseStatus(),
        additional_context_required_count: 2
      }
      const result = formatStageStatus('remediation_loop', status)
      expect(result).toContain('5 confirmed vulnerabilities processed')
      expect(result).toContain('2 need additional context')
      expect(result).toContain('✅')
    })

    it('shows additional context count for completed remediation_validation_loop', () => {
      const status = {
        ...createBaseStatus(),
        additional_context_required_count: 3
      }
      const result = formatStageStatus('remediation_validation_loop', status)
      expect(result).toContain('5 confirmed vulnerabilities processed')
      expect(result).toContain('3 need additional context')
    })

    it('shows all validation metrics together', () => {
      const status = {
        ...createBaseStatus(),
        additional_context_required_count: 2,
        self_validation_warning_count: 1,
        self_validation_failure_count: 1
      }
      const result = formatStageStatus('remediation_loop', status)
      expect(result).toContain('5 confirmed vulnerabilities processed')
      expect(result).toContain('2 need additional context')
      expect(result).toContain(
        '1 confirmed vulnerability passed security; functional/quality checks failed'
      )
      expect(result).toContain('1 skipped (security not resolved)')
    })

    it('does not show additional context count when zero', () => {
      const status = createBaseStatus()
      const result = formatStageStatus('remediation_loop', status)
      expect(result).toContain('5 confirmed vulnerabilities processed')
      expect(result).not.toContain('need additional context')
    })

    it('does not show additional context for non-remediation stages', () => {
      const status = {
        ...createBaseStatus(),
        additional_context_required_count: 5
      }
      const result = formatStageStatus('triage', status)
      expect(result).not.toContain('need additional context')
    })
  })

  describe('formatRemediationResults - with remediationStatus', () => {
    const baseSummary = {
      total_vulnerabilities: 100,
      true_positives: 100,
      false_positives: 0,
      cwe_breakdown: {},
      severity_breakdown: {},
      remediation_success: 75,
      remediation_failed: 25,
      pr_urls: [],
      pr_count: 0,
      issue_urls: []
    }

    const createRemediationStatus = () => ({
      status: 'completed',
      started_at: '2024-01-01T00:00:00Z',
      completed_at: '2024-01-01T01:00:00Z',
      progress_percentage: 100,
      error_message: null,
      total_items: 100,
      processed_items: 100,
      success_count: 75,
      error_count: 0,
      false_positive_count: 0,
      self_validation_warning_count: 0,
      self_validation_failure_count: 0,
      additional_context_required_count: 0
    })

    it('includes additional context required count', () => {
      const remediationStatus = {
        ...createRemediationStatus(),
        additional_context_required_count: 3
      }
      const result = formatRemediationResults(baseSummary, remediationStatus)
      expect(result).toContain('├─ Fixed: 75')
      expect(result).toContain('├─ Fix rate (of 100 true positives): 75.0%')
      expect(result).toContain('└─ Need Additional Context: 3')
    })

    it('includes all validation metrics', () => {
      const remediationStatus = {
        ...createRemediationStatus(),
        additional_context_required_count: 2,
        self_validation_warning_count: 5,
        self_validation_failure_count: 3
      }
      const result = formatRemediationResults(baseSummary, remediationStatus)
      expect(result).toContain('Need Additional Context: 2')
      expect(result).toContain(
        'Functional/Quality Warnings: 5 confirmed vulnerabilities passed security; functional/quality checks failed'
      )
      expect(result).toContain('Skipped (Security Not Resolved): 3')
    })

    it('works without remediationStatus parameter', () => {
      const result = formatRemediationResults(baseSummary)
      expect(result).toContain('├─ Fixed: 75')
      expect(result).toContain('└─ Fix rate (of 100 true positives): 75.0%')
      expect(result).not.toContain('Need Additional Context')
      expect(result).not.toContain('Issues Created:')
      expect(result).not.toContain('Functional/Quality Warnings:')
      expect(result).not.toContain('Skipped (Security Not Resolved)')
    })

    it('omits validation metrics when all zero', () => {
      const remediationStatus = createRemediationStatus()
      const result = formatRemediationResults(baseSummary, remediationStatus)
      expect(result).toContain('└─ Fix rate (of 100 true positives): 75.0%')
      expect(result).not.toContain('Need Additional Context')
      expect(result).not.toContain('Issues Created:')
      expect(result).not.toContain('Functional/Quality Warnings:')
      expect(result).not.toContain('Skipped (Security Not Resolved)')
    })

    it('only shows non-zero validation metrics', () => {
      const remediationStatus = {
        ...createRemediationStatus(),
        self_validation_warning_count: 2
        // additional_context_required_count and self_validation_failure_count are 0
      }
      const result = formatRemediationResults(baseSummary, remediationStatus)
      expect(result).toContain(
        'Functional/Quality Warnings: 2 confirmed vulnerabilities passed security; functional/quality checks failed'
      )
      expect(result).not.toContain('Need Additional Context')
      expect(result).not.toContain('Skipped (Security Not Resolved)')
    })
  })

  describe('formatFinalResults - with tracking', () => {
    const baseSummary = {
      total_vulnerabilities: 100,
      true_positives: 80,
      false_positives: 20,
      cwe_breakdown: {},
      severity_breakdown: {},
      remediation_success: 70,
      remediation_failed: 10,
      pr_urls: [],
      pr_count: 0,
      issue_urls: []
    }

    const createRemediationStatus = () => ({
      status: 'completed',
      started_at: '2024-01-01T00:00:00Z',
      completed_at: '2024-01-01T01:00:00Z',
      progress_percentage: 100,
      error_message: null,
      total_items: 80,
      processed_items: 80,
      success_count: 70,
      error_count: 0,
      false_positive_count: 0,
      self_validation_warning_count: 0,
      self_validation_failure_count: 0,
      additional_context_required_count: 0
    })

    it('includes validation metrics from tracking', () => {
      const tracking = {
        remediation_validation_loop_status: {
          ...createRemediationStatus(),
          additional_context_required_count: 5,
          self_validation_warning_count: 3,
          self_validation_failure_count: 2
        }
      }
      const result = formatFinalResults(baseSummary, 'run-123', 60000, tracking)
      expect(result).toContain('Remediation Results')
      expect(result).toContain('Need Additional Context: 5')
      expect(result).toContain(
        'Functional/Quality Warnings: 3 confirmed vulnerabilities passed security; functional/quality checks failed'
      )
      expect(result).toContain('Skipped (Security Not Resolved): 2')
    })

    it('works without tracking parameter', () => {
      const result = formatFinalResults(baseSummary, 'run-123', 60000)
      expect(result).toContain('Remediation Results')
      expect(result).toContain('│  ├─ Fixed: 70')
      expect(result).toContain('│  └─ Fix rate (of 80 true positives): 87.5%')
      expect(result).not.toContain('Successful:')
      expect(result).not.toContain('Need Additional Context')
    })

    it('works with null tracking', () => {
      const result = formatFinalResults(baseSummary, 'run-123', 60000, null)
      expect(result).toContain('Remediation Results')
      expect(result).not.toContain('Need Additional Context')
    })

    it('works with tracking missing remediation_validation_loop_status', () => {
      const tracking = {
        find_status: createRemediationStatus()
      }
      const result = formatFinalResults(baseSummary, 'run-123', 60000, tracking)
      expect(result).toContain('Remediation Results')
      expect(result).not.toContain('Need Additional Context')
    })

    it('renders GitHub issue title when issue_titles map is provided', () => {
      const summary = {
        ...baseSummary,
        issue_urls: ['https://github.com/org/repo/issues/11'],
        issue_count: 1
      }
      const issueTitles = new Map([
        [
          'https://github.com/org/repo/issues/11',
          'Validation warning follow-up'
        ]
      ])
      const result = formatFinalResults(
        summary,
        'run-123',
        60000,
        null,
        undefined,
        undefined,
        undefined,
        issueTitles
      )
      expect(result).toContain(
        'https://github.com/org/repo/issues/11 (Validation warning follow-up)'
      )
    })

    it('renders GitHub issue URL-only when issue_titles entry is missing', () => {
      const summary = {
        ...baseSummary,
        issue_urls: ['https://github.com/org/repo/issues/11'],
        issue_count: 1
      }
      const result = formatFinalResults(summary, 'run-123', 60000)
      expect(result).toContain('https://github.com/org/repo/issues/11')
      expect(result).not.toContain('Validation warning follow-up')
    })
  })

  describe('writeJobSummary', () => {
    beforeEach(() => {
      jest.clearAllMocks()
    })

    const createProcessStatus = (overrides = {}) => ({
      status: 'completed',
      started_at: '2024-01-01T00:00:00Z',
      completed_at: '2024-01-01T01:00:00Z',
      progress_percentage: 100,
      error_message: null,
      total_items: 10,
      processed_items: 10,
      success_count: 10,
      error_count: 0,
      false_positive_count: 0,
      self_validation_warning_count: 0,
      self_validation_failure_count: 0,
      additional_context_required_count: 0,
      ...overrides
    })

    const createSummary = (overrides = {}) => ({
      total_vulnerabilities: 100,
      true_positives: 80,
      false_positives: 20,
      cwe_breakdown: { 'CWE-79': 30, 'CWE-89': 50 },
      severity_breakdown: { critical: 10, high: 40, medium: 30, low: 20 },
      remediation_success: 70,
      remediation_failed: 10,
      pr_urls: ['https://github.com/org/repo/pull/1'],
      pr_count: 1,
      issue_urls: [],
      ...overrides
    })

    it('writes job summary with branding', async () => {
      await writeJobSummary(null, null, null, 60000, true)

      expect(core.summary.addRaw).toHaveBeenCalled()
      // Verify branding is added first
      const firstCall = (core.summary.addRaw as jest.Mock).mock.calls[0]
      expect(firstCall[0]).toContain('AppSecAI')
      expect(core.summary.write).toHaveBeenCalled()
    })

    it('writes success status when success is true', async () => {
      await writeJobSummary(null, null, 'run-123', 60000, true)

      const addRawCalls = (core.summary.addRaw as jest.Mock).mock.calls
      const statusCall = addRawCalls.find((call: unknown[]) =>
        String(call[0]).includes('Status')
      )
      expect(statusCall).toBeDefined()
      expect(String(statusCall![0])).toContain('✅ Completed successfully')
    })

    it('writes error status when success is false', async () => {
      await writeJobSummary(null, null, 'run-123', 60000, false)

      const addRawCalls = (core.summary.addRaw as jest.Mock).mock.calls
      const statusCall = addRawCalls.find((call: unknown[]) =>
        String(call[0]).includes('Status')
      )
      expect(statusCall).toBeDefined()
      expect(String(statusCall![0])).toContain('❌ Completed with errors')
    })

    it('writes stage table when tracking is provided', async () => {
      const tracking = {
        find_status: createProcessStatus({ success_count: 50 }),
        triage_status: createProcessStatus({ success_count: 40 }),
        remediation_validation_loop_status: createProcessStatus({
          success_count: 30
        }),
        push_status: createProcessStatus({ success_count: 5 })
      }

      await writeJobSummary(tracking, null, 'run-123', 60000, true)

      expect(core.summary.addTable).toHaveBeenCalled()
      // Check the table has proper headers
      const tableCall = (core.summary.addTable as jest.Mock).mock
        .calls[0][0] as {
        data: string
        header?: boolean
      }[][]
      expect(tableCall[0]).toEqual([
        { data: 'Stage', header: true },
        { data: 'Status', header: true },
        { data: 'Details', header: true }
      ])
    })

    it('writes metrics table when summary is provided', async () => {
      const summary = createSummary()

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      expect(core.summary.addHeading).toHaveBeenCalledWith('Key Metrics', 3)
      expect(core.summary.addTable).toHaveBeenCalled()
    })

    it('writes CWE breakdown when available', async () => {
      const summary = createSummary({
        cwe_breakdown: { 'CWE-79': 30, 'CWE-89': 50 }
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      expect(core.summary.addHeading).toHaveBeenCalledWith(
        'CWE Distribution',
        4
      )
    })

    it('writes severity breakdown when available', async () => {
      const summary = createSummary({
        severity_breakdown: { critical: 5, high: 10 }
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      expect(core.summary.addHeading).toHaveBeenCalledWith(
        'Severity Distribution',
        4
      )
    })

    it('writes PR links when available', async () => {
      const summary = createSummary({
        pr_urls: [
          'https://github.com/org/repo/pull/1',
          'https://github.com/org/repo/pull/2'
        ],
        pr_count: 2
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      expect(core.summary.addHeading).toHaveBeenCalledWith(
        'Pull Requests & Issues',
        4
      )
      expect(core.summary.addTable).toHaveBeenCalled()
      // Check that PR table contains the link
      const tableCalls = (core.summary.addTable as jest.Mock).mock.calls
      // We expect the PR table to be the last one added (or at least present)
      const prTable = tableCalls.find(
        (call: unknown[]) =>
          (call[0] as any)[0][0].data === 'Type' &&
          (call[0] as any)[0][1].data === 'ID'
      )
      expect(prTable).toBeDefined()
      const prRows = prTable![0] as any[]
      // Row 0 is header, Row 1 is the PR
      expect(JSON.stringify(prRows[1])).toContain('github.com/org/repo/pull/1')
    })

    it('writes issue links with title when issue title map is provided', async () => {
      const issueUrl = 'https://github.com/org/repo/issues/42'
      const summary = createSummary({
        pr_urls: [],
        pr_count: 0,
        issue_urls: [issueUrl],
        issue_count: 1
      })
      const issueTitles = new Map([[issueUrl, 'Security passed, QA failed']])

      await writeJobSummary(
        null,
        summary,
        'run-123',
        60000,
        true,
        undefined,
        undefined,
        undefined,
        issueTitles
      )

      expect(core.summary.addRaw).toHaveBeenCalledWith(
        `- ${issueUrl} (Security passed, QA failed)\n`,
        true
      )
    })

    it('writes issue links URL-only when issue title map entry is missing', async () => {
      const issueUrl = 'https://github.com/org/repo/issues/42'
      const summary = createSummary({
        pr_urls: [],
        pr_count: 0,
        issue_urls: [issueUrl],
        issue_count: 1
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      expect(core.summary.addRaw).toHaveBeenCalledWith(`- ${issueUrl}\n`, true)
    })

    it('renders rich no-PR taxonomy, stage details, and grouping fallbacks', async () => {
      const tracking = {
        find_status: createProcessStatus({ success_count: 12 }),
        reconcile_status: createProcessStatus({
          total_items: 8,
          processed_items: 6,
          success_count: 6
        }),
        triage_status: createProcessStatus({
          success_count: 10,
          false_positive_count: 2,
          needs_manual_review_count: 1,
          handled_error_count: 1
        }),
        remediation_validation_loop_status: createProcessStatus({
          success_count: 4,
          additional_context_required_count: 1,
          self_validation_warning_count: 2,
          self_validation_failure_count: 3,
          scope_validation_failure_count: 4
        }),
        push_status: createProcessStatus({
          success_count: 0,
          customer_visible_pr_count: 0,
          total_items: 5,
          processed_items: 5
        })
      }
      const summary = createSummary({
        total_vulnerabilities: 12,
        true_positives: 0,
        false_positives: 2,
        needs_manual_review_count: 1,
        handled_error_count: 1,
        has_handled_errors: true,
        remediation_success: 4,
        remediation_failed: 7,
        pr_urls: [],
        pr_count: 0,
        customer_visible_pr_count: 0,
        issue_urls: [],
        vendor_excluded_count: 2,
        scanner_correlated_duplicate_count: 1,
        scope_validation_failure_count: 4,
        remediation_validation_failed_count: 3,
        remediation_unit_failure_count: 2,
        dropped_from_pr_count: 1,
        push_failed_count: 1,
        not_attempted_count: 1,
        internal_non_pushed_findings: 5
      })

      await writeJobSummary(
        tracking,
        summary,
        'run-123',
        60000,
        true,
        undefined,
        undefined,
        {
          enabled: true,
          strategy: 'custom_strategy',
          maxVulnerabilitiesPerPr: 4,
          stage: 'custom_stage'
        } as any
      )

      const rawOutput = JSON.stringify({
        tables: (core.summary.addTable as jest.Mock).mock.calls,
        raw: (core.summary.addRaw as jest.Mock).mock.calls
      })
      expect(rawOutput).toContain('Completed with handled triage errors (1)')
      expect(rawOutput).toContain('1 manual review')
      expect(rawOutput).toContain('6/8 findings validated')
      expect(rawOutput).toContain('4 scope validation failures')
      expect(rawOutput).toContain('No customer-visible PRs created')
      expect(rawOutput).toContain('2 vendor/excluded')
      expect(rawOutput).toContain('3 remediation validation failures')
      expect(rawOutput).toContain('GitHub Push/API Failures')
      expect(rawOutput).toContain('custom_strategy')
      expect(rawOutput).toContain('custom_stage')
    })

    it('shows the server default when grouping is on but no strategy was chosen', async () => {
      const groupingConfig = {
        enabled: true,
        maxVulnerabilitiesPerPr: 10,
        stage: 'pre_push' as const
      }

      await writeJobSummary(
        null,
        null,
        'run-123',
        60000,
        true,
        undefined,
        undefined,
        groupingConfig
      )

      const tables = JSON.stringify(
        (core.summary.addTable as jest.Mock).mock.calls
      )
      expect(tables).toContain('"Strategy"},{"data":"Server default"}')
      expect(tables).not.toContain('undefined')

      const finalResults = formatFinalResults(
        createSummary() as any,
        'run-123',
        60000,
        null,
        undefined,
        undefined,
        groupingConfig
      )
      expect(finalResults).toContain('Strategy: server default')
    })

    it('renders dashboard link when dashboardUrl is provided', async () => {
      const url = 'https://portal.cloud.appsecai.io/runs/run-123'
      await writeJobSummary(null, null, 'run-123', 60000, true, undefined, url)

      expect(core.summary.addLink).toHaveBeenCalledWith(
        'View detailed results on the dashboard',
        url
      )
    })

    it('does not render dashboard link when dashboardUrl is absent', async () => {
      await writeJobSummary(null, null, 'run-123', 60000, true)

      expect(core.summary.addLink).not.toHaveBeenCalledWith(
        'View detailed results on the dashboard',
        expect.any(String)
      )
    })

    it('writes run metadata at the end', async () => {
      await writeJobSummary(null, null, 'run-456', 120000, true)

      const addRawCalls = (core.summary.addRaw as jest.Mock).mock.calls
      const runIdCall = addRawCalls.find((call: unknown[]) =>
        String(call[0]).includes('run-456')
      )
      expect(runIdCall).toBeDefined()

      const durationCall = addRawCalls.find((call: unknown[]) =>
        String(call[0]).includes('Duration')
      )
      expect(durationCall).toBeDefined()
      expect(String(durationCall![0])).toContain('2m')
    })

    it('handles N/A for null runId', async () => {
      await writeJobSummary(null, null, null, 60000, true)

      const addRawCalls = (core.summary.addRaw as jest.Mock).mock.calls
      const runIdCall = addRawCalls.find((call: unknown[]) =>
        String(call[0]).includes('Run ID')
      )
      expect(runIdCall).toBeDefined()
      expect(String(runIdCall![0])).toContain('N/A')
    })

    it('skips CWE breakdown when empty', async () => {
      const summary = createSummary({ cwe_breakdown: {} })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      expect(core.summary.addHeading).not.toHaveBeenCalledWith(
        'CWE Distribution',
        4
      )
    })

    it('skips severity breakdown when empty', async () => {
      const summary = createSummary({ severity_breakdown: {} })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      expect(core.summary.addHeading).not.toHaveBeenCalledWith(
        'Severity Distribution',
        4
      )
    })

    it('skips PR links when no PRs', async () => {
      const summary = createSummary({ pr_urls: [], pr_count: 0 })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      expect(core.summary.addHeading).not.toHaveBeenCalledWith(
        'Pull Requests & Issues',
        4
      )
    })

    it('skips remediation metrics when no remediation attempts', async () => {
      const summary = createSummary({
        remediation_success: 0,
        remediation_failed: 0
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      // addTable should have been called for metrics table
      expect(core.summary.addTable).toHaveBeenCalled()
      // Verify table was created (metrics table exists)
      const tableCalls = (core.summary.addTable as jest.Mock).mock.calls
      expect(tableCalls.length).toBeGreaterThan(0)
      // The metrics table header should exist
      const firstTable = tableCalls[0][0] as {
        data: string
        header?: boolean
      }[][]
      expect(firstTable[0][0].data).toBe('Metric')
    })

    it('handles null tracking and summary gracefully', async () => {
      await writeJobSummary(null, null, 'run-123', 60000, true)

      expect(core.summary.addHeading).toHaveBeenCalledWith(
        'AppSecAI Results',
        2
      )
      expect(core.summary.write).toHaveBeenCalled()
      // Should not call addTable when no tracking
      expect(core.summary.addTable).not.toHaveBeenCalled()
    })

    it('handles undefined tracking and summary gracefully', async () => {
      await writeJobSummary(undefined, null, 'run-123', 60000, true)

      expect(core.summary.addHeading).toHaveBeenCalledWith(
        'AppSecAI Results',
        2
      )
      expect(core.summary.write).toHaveBeenCalled()
    })

    it('displays validation warning issues in metrics table', async () => {
      const summary = createSummary({
        issue_count: 3,
        issues_validation_warning: 3,
        issues_multistep_cwe: 0
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      const tableCalls = (core.summary.addTable as jest.Mock).mock.calls
      const metricsTable = tableCalls.find(
        (call: unknown[]) => (call[0] as any)[0][0].data === 'Metric'
      )
      expect(metricsTable).toBeDefined()
      const tableRows = metricsTable![0] as any[]
      const validationRow = tableRows.find(
        (row: any) =>
          row[0]?.data?.includes('Functional/Quality Checks Failed') &&
          row[1]?.data === '3'
      )
      expect(validationRow).toBeDefined()
    })

    it('displays multi-step CWE issues in metrics table', async () => {
      const summary = createSummary({
        issue_count: 5,
        issues_validation_warning: 0,
        issues_multistep_cwe: 5
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      const tableCalls = (core.summary.addTable as jest.Mock).mock.calls
      const metricsTable = tableCalls.find(
        (call: unknown[]) => (call[0] as any)[0][0].data === 'Metric'
      )
      expect(metricsTable).toBeDefined()
      const tableRows = metricsTable![0] as any[]
      const multistepRow = tableRows.find(
        (row: any) =>
          row[0]?.data?.includes('Additional Steps Required') &&
          row[1]?.data === '5'
      )
      expect(multistepRow).toBeDefined()
    })

    it('displays both issue types when both are present', async () => {
      const summary = createSummary({
        issue_count: 8,
        issues_validation_warning: 3,
        issues_multistep_cwe: 5
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      const tableCalls = (core.summary.addTable as jest.Mock).mock.calls
      const metricsTable = tableCalls.find(
        (call: unknown[]) => (call[0] as any)[0][0].data === 'Metric'
      )
      expect(metricsTable).toBeDefined()
      const tableRows = metricsTable![0] as any[]

      const validationRow = tableRows.find(
        (row: any) =>
          row[0]?.data?.includes('Functional/Quality Checks Failed') &&
          row[1]?.data === '3'
      )
      expect(validationRow).toBeDefined()

      const multistepRow = tableRows.find(
        (row: any) =>
          row[0]?.data?.includes('Additional Steps Required') &&
          row[1]?.data === '5'
      )
      expect(multistepRow).toBeDefined()
    })

    it('falls back to old issue message when new fields are not present', async () => {
      const summary = createSummary({
        issue_count: 6
        // issues_validation_warning and issues_multistep_cwe not present
      })

      await writeJobSummary(null, summary, 'run-123', 60000, true)

      const tableCalls = (core.summary.addTable as jest.Mock).mock.calls
      const metricsTable = tableCalls.find(
        (call: unknown[]) => (call[0] as any)[0][0].data === 'Metric'
      )
      expect(metricsTable).toBeDefined()
      const tableRows = metricsTable![0] as any[]
      const issueRow = tableRows.find(
        (row: any) =>
          row[0]?.data?.includes('Functional/Quality Checks Failed') &&
          row[1]?.data === '6'
      )
      expect(issueRow).toBeDefined()
    })
  })

  describe('fix results rendering (contract fixture)', () => {
    const metricsRows = async (
      summary: Record<string, unknown>
    ): Promise<string[][]> => {
      await writeJobSummary(
        null,
        RunSummarySchema.parse(summary),
        'run-spring',
        60000,
        true
      )
      const tableCalls = (core.summary.addTable as jest.Mock).mock.calls
      const metricsTable = tableCalls.find(
        (call: unknown[]) => (call[0] as any)[0][0].data === 'Metric'
      )
      expect(metricsTable).toBeDefined()
      return (metricsTable![0] as { data: string }[][]).map((row) =>
        row.map((cell) => cell.data)
      )
    }

    it('Key Metrics shows typed counts and drops the old success/failed rows', async () => {
      expect(await metricsRows(springSummary())).toEqual([
        ['Metric', 'Value'],
        ['Total Vulnerabilities', '55'],
        ['True Positives', '34'],
        ['False Positives', '0'],
        ['Fixed', '25'],
        ['Validation failed', '6'],
        ['Manual review', '24'],
        ['Skipped by policy', '0'],
        ['Never attempted', '21'],
        ['Pull requests opened', '23'],
        ['Fix rate (of 34 true positives)', '73.5%']
      ])
    })

    it('Key Metrics falls back to legacy counters without typed-only rows', async () => {
      expect(await metricsRows(springLegacySummary())).toEqual([
        ['Metric', 'Value'],
        ['Total Vulnerabilities', '55'],
        ['True Positives', '34'],
        ['False Positives', '0'],
        ['Fixed', '23'],
        ['Validation failed', '6'],
        ['Manual review', '21'],
        ['Pull requests opened', '23'],
        ['Fix rate (of 34 true positives)', '67.6%']
      ])
    })

    it('Key Metrics suppresses the taxonomy validation row whenever the typed block is present', async () => {
      // The legacy counter disagrees with the typed count; only the typed
      // count may appear.
      const rows = await metricsRows(
        springSummary({ validation_failure_count: 9 })
      )
      expect(rows).toContainEqual(['Validation failed', '6'])
      expect(
        rows.some((row) => row[0] === 'Remediation Validation Failures')
      ).toBe(false)
    })

    it('Key Metrics shows Keycloak policy skips and its fix rate', async () => {
      const rows = await metricsRows(keycloakTypedSummary())
      expect(rows).toContainEqual(['Skipped by policy', '6'])
      expect(rows).toContainEqual(['Pull requests opened', '5'])
      expect(rows).toContainEqual(['Fix rate (of 31 true positives)', '22.6%'])
      expect(rows.some((row) => row[0] === 'Never attempted')).toBe(false)
    })

    it('Key Metrics prints n/a when there are no true positives', async () => {
      const rows = await metricsRows(
        springSummary({
          true_positives: 0,
          remediation_outcomes: {
            ...springTypedRemediationOutcomes,
            triage_results: { truePositive: 0, falsePositive: 55 }
          }
        })
      )
      expect(rows).toContainEqual(['Fix rate (of 0 true positives)', 'n/a'])
    })

    it('Final Results console output, typed shape', () => {
      const output = formatFinalResults(
        RunSummarySchema.parse(springSummary()),
        'run-spring',
        60000
      )
      expect(output).toMatchSnapshot()
      expect(output).not.toContain('Successful:')
    })

    it('Final Results console output, legacy shape', () => {
      const output = formatFinalResults(
        RunSummarySchema.parse(springLegacySummary()),
        'run-spring',
        60000
      )
      expect(output).toMatchSnapshot()
      expect(output).not.toContain('Never attempted')
    })

    it('logSummary logs the rows and the fix_results JSON', () => {
      logSummary(RunSummarySchema.parse(springSummary()))
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Fix results (typed outcome counts):'
      )
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: Fixed: 25')
      expect(core.info).toHaveBeenCalledWith('[SUMMARY]: Never attempted: 21')
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: Fix rate (of 34 true positives): 73.5%'
      )
      expect(core.info).toHaveBeenCalledWith(
        '[SUMMARY]: fix_results={"fix_results":{"source":"typed","fixed":25,"validation_failed":6,"manual_review":24,"policy_skipped":0,"not_scheduled":21,"other":{},"prs_opened":23,"true_positives":34,"fix_rate_percent":73.5}}'
      )
      expect(core.info).not.toHaveBeenCalledWith(
        expect.stringContaining('successful,')
      )
    })
  })
})
