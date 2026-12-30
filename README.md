# VertaaUX Audit Action

Run UX audits in your CI/CD pipeline with configurable score thresholds, PR comments, and regression detection.

## Overview

This GitHub Action runs VertaaUX audits on your deployed URLs and provides:

- Usability, clarity, and accessibility scores
- Issue detection with severity levels
- Configurable pass/fail thresholds
- **PR comments with score trends and issues**
- **Regression detection against baseline**
- Full audit report links

See the [VertaaUX Documentation](https://vertaaux.ai/docs) for more details.

## Quick Start

```yaml
- uses: vertaaux/audit-action@v1
  with:
    url: https://example.com
    api-key: ${{ secrets.VERTAAUX_API_KEY }}
```

## Full Example with PR Comments

```yaml
name: UX Audit

on:
  pull_request:
  push:
    branches: [main]

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Deploy preview
        id: deploy
        # ... your deployment step

      - name: Run UX Audit
        uses: vertaaux/audit-action@v1
        id: audit
        with:
          url: ${{ steps.deploy.outputs.url }}
          api-key: ${{ secrets.VERTAAUX_API_KEY }}
          github-token: ${{ secrets.GITHUB_TOKEN }}
          mode: standard
          threshold: 70
          thresholds: |
            usability: 75
            accessibility: 80
            clarity: 65
          fail-on-critical: true
          comment-on-pr: true

      - name: Display Results
        env:
          OVERALL_SCORE: ${{ steps.audit.outputs.overall-score }}
          USABILITY_SCORE: ${{ steps.audit.outputs.usability-score }}
          ACCESSIBILITY_SCORE: ${{ steps.audit.outputs.accessibility-score }}
          ISSUES_COUNT: ${{ steps.audit.outputs.issues-count }}
          REPORT_URL: ${{ steps.audit.outputs.report-url }}
          REGRESSION_DETECTED: ${{ steps.audit.outputs.regression-detected }}
        run: |
          echo "Overall: $OVERALL_SCORE"
          echo "Usability: $USABILITY_SCORE"
          echo "Accessibility: $ACCESSIBILITY_SCORE"
          echo "Issues: $ISSUES_COUNT"
          echo "Report: $REPORT_URL"
          echo "Regression: $REGRESSION_DETECTED"
```

## Upgrading to 1.3.0

The Action now runs CLI 0.9.0 and verifies the page and scan mode before
using a baseline. If an older file is refused, follow the
[baseline recovery steps](CHANGELOG.md#if-the-action-refuses-your-baseline).
Keep the existing file until you have checked the replacement.

## Updating a score baseline after an engine change

Each page saves the engine version from its scan manifest. Scores from different
engine majors can measure different things. If the versions differ by major or
either is unknown, the Action skips the score comparison and shows a warning.
A strict regression check fails until you refresh the baseline. Minimum scores,
critical findings and the separate finding comparison still apply.

1. Review the new audit and confirm that the page, mode and findings are expected.
2. On the repository's default branch, run a push or manual workflow with
   `update-baseline: true` explicitly set. Keep your minimum scores enabled.
   Without default branch metadata, the Action recognizes `main` and `master`.
3. Review the changed pages, commit the baseline and remove the one-time input.
   The next audit compares scores within the same engine major as usual.

An automatic update cannot migrate an incompatible entry. A scan without a
measured engine version cannot write scores. Run a fresh audit in that case.

## Upgrading from v1.0.4 or earlier

**Checks that were always green can now fail.** Up to v1.0.4 the Action never
read the CLI's results. It logged `Overall Score: N/A` and `Issues: 0`, and it
passed every completed audit, whatever `threshold`, `thresholds`,
`fail-on-critical` or `fail-on-regression` said. The gates now use the real
scores and findings. With no settings at all, a page with a critical finding
fails. Read the error to see why a check turned red:

- It names a score below a threshold or a number of critical issues: the page has
  that problem, and most likely had it before the upgrade.
- It starts with "Cannot evaluate": the Action could not judge the page, for
  example because the audit was partial. This says nothing about the page's
  quality. See "Other changes to check" below.

**To see results without failing on them**, use report-only mode: set
`fail-on-critical: false`, leave out `threshold` and `thresholds`, and keep
`fail-on-regression`, `finding-comparison` and `update-baseline` off. Check that
`.vertaaux.yml` does not set thresholds or `fail_on_regression` either. The
scores, job summary and PR comment still appear, also for a partial audit. The
step still fails if a setting is invalid or the audit returns no usable result.

```yaml
- uses: vertaaux/audit-action@v1
  with:
    url: https://example.com
    api-key: ${{ secrets.VERTAAUX_API_KEY }}
    fail-on-critical: false
```

**Baselines written by v1.0.4 or earlier hold no scores.** The Action treats
such a page as having no baseline and logs a warning. To recreate it, run the
Action once with `update-baseline: true` on a trusted branch and commit the
file. The new entry is written only if the check passes. With
`fail-on-regression: true` and no update, the run fails until you do this. An
entry with an invalid score still stops the run.

**Other changes to check:**

- A partial audit now fails the critical check and any score threshold. An audit
  is partial when some checks timed out or failed. The failure does not mean that
  the page has a critical finding, only that the Action cannot rule one out. Run
  the workflow again. If it keeps happening, use report-only mode.
- If the page blocks the scan, the audit itself fails. The step then stops with
  "CLI execution failed" and the reason, also in report-only mode.
- A finding with a severity label that the Action does not know also fails the
  critical check. Some plans hide such findings, see
  [Accounts that see some of the findings](#accounts-that-see-some-of-the-findings).
- Invalid settings stop the run before the audit. Earlier versions ignored
  unknown score categories, unknown or malformed `.vertaaux.yml` settings and a
  missing `config-file`. They read `threshold: 70%` as 70, and ignored a value
  such as `70%` under `thresholds`. Write plain numbers.
- A top-level `threshold` in `.vertaaux.yml` is now enforced as the overall
  minimum. Earlier versions ignored it.
- The Action writes a job summary with the score and the number of findings per
  severity.
- `fail_on_critical` and `fail_on_regression` in `.vertaaux.yml` now apply when
  the workflow leaves out the matching input. Before, the input defaults
  always won.
- A failed check no longer updates the baseline.
- The Action runs CLI 0.9.0, a fixed version, from an empty temporary directory.
  Earlier versions ran whichever CLI npm selected, from your checkout. The CLI
  no longer sees files in the checkout, such as a project `.npmrc` or its own
  settings in `.vertaaux.yml`. Put npm registry settings in the user-level
  npm configuration.
- The Action uses the GitHub Actions Node.js 24 runtime. Self-hosted runners need
  runner version
  [2.327.1](https://github.com/actions/runner/releases/tag/v2.327.1) or newer.
  Node.js 24 does not run on macOS 13.4 or older, and 32-bit ARM is not
  supported. See
  [GitHub's notice](https://github.blog/changelog/2025-09-19-deprecation-of-node-20-on-github-actions-runners/).
- The CLI runs with the Node.js on the workflow's `PATH`, which must be version
  20 or newer.

## Inputs

| Input | Description | Required | Default |
|-------|-------------|----------|---------|
| `url` | URL to audit | Yes | - |
| `api-key` | VertaaUX API key | Yes | - |
| `github-token` | GitHub token for PR comments | No | `${{ github.token }}` |
| `mode` | Audit mode (`basic`, `standard`, `deep`) | No | `basic` |
| `wait` | Kept for compatibility. The Action always waits, and `false` only logs a warning | No | `true` |
| `timeout` | Wait timeout in milliseconds | No | `120000` |
| `threshold` | Overall score threshold (fail if below) | No | - |
| `thresholds` | Per-category thresholds in YAML format | No | - |
| `fail-on-critical` | Fail if critical issues found | No | `true` |
| `finding-comparison` | Compare PR findings with the base commit. Choose `off`, `report` or `fail-on-new-critical` | No | `off` |
| `comparison-link` | Link the full comparison report. The page returns 404 until the website enables it | No | `false` |
| `fail-on-regression` | Fail if scores regress from baseline | No | `false` |
| `comment-on-pr` | Post comment on pull request | No | `true` |
| `update-baseline` | Update baseline file | No | `false` |
| `baseline-file` | Path to baseline file | No | `.vertaaux-baseline.json` |
| `config-file` | Path to `.vertaaux.yml` config file | No | - |
| `upload-sarif` | Write a SARIF 2.1.0 file for your own tools. See [SARIF](#sarif) | No | `false` |

### Threshold Format

A requested score threshold requires a measured score from a complete audit.
The check fails if that score is missing, invalid, or outside 0–100, or if the
audit is partial or blocked. A measured zero is valid. Without score thresholds,
the other checks still run as configured.

The default `fail-on-critical: true` check requires a complete audit and a known
severity on every finding: `critical`, `high`, `medium`, `low` or `info`, or the
older `error` and `warning`. Any other label fails the check. If a polled job
returns just the first page of a longer list, or the audit reports partial or
skipped checks, the Action fails before reporting a critical count. A reported
total that matches the full list is accepted even when a client combined several
pages. The Action never starts another scan to fill a missing page.

Finding comparisons and baseline updates also require consistent pagination.
If the CLI returns a flat list of exactly 100 or 1,000 findings without a
total, the Action cannot tell whether another page exists. It stops those
operations and the critical check, even if the original result happened to be
complete. A declared page size also requires a total when that page is full.
A report-only run with the critical check disabled can show the returned
findings with a warning. A confirmed total must match both the list and any
reported page count.

If the CLI names another page, or the scan reports a different destination,
the Action stops before checking thresholds, comparing results or updating
a baseline. Use the final page URL directly and regenerate any baseline
known to have come from a redirect. An invalid address marker also stops
these operations. Without a check, comparison or update, a mismatch leaves
the raw result and report link available with a warning. The Action skips
score outputs, PR comments and SARIF for that response. Older responses
without an address marker still work.

If the audit or its scan manifest names a different mode from the one
sent to the CLI, the Action stops before checking scores or findings,
comparing results or writing a baseline. A report-only run with no checks,
comparison or update keeps the raw result and report link with a warning.
Older responses can omit mode fields for score and critical checks.
Finding snapshots still require a matching audit mode.

Older snapshots do not record whether findings were hidden. If an earlier
baseline came from a restricted view, regenerate it from the same trusted
base with full visibility before relying on comparison counts.

Use scores from 0 to 100 for `overall`, `usability`, `accessibility` and
`clarity`. Decimal minimums and quoted decimal numbers are supported. A score of
80 fails a minimum of 80.5. The Action rejects unknown score categories,
invalid values, malformed YAML and missing explicit config files before starting
the audit. If neither default file exists, the workflow can still run.

Per-category thresholds use YAML format:

```yaml
thresholds: |
  usability: 75
  accessibility: 80
  clarity: 65
```

### Accounts that see some of the findings

An account that uses prepaid credits without a paid plan gets up to three
findings per category, and no low or info findings. A category that has critical
findings always shows at least one, so `fail-on-critical` still fails when it
should. The counts can be lower than the real number. When findings are hidden,
the log, job summary and PR comment say that the counts cover visible findings
only.

- `finding-comparison` on pull requests fails when findings are hidden, because
  a hidden finding would look resolved. Set it to `off`, or use a plan that shows
  all findings.
- `update-baseline: true` saves the scores but no findings. Score regression
  checks work. A pull request comparison against that baseline fails.
- If the API returns invalid data about hidden findings, `fail-on-critical` fails.
- A finding with an unknown severity label is hidden, so the Action cannot check
  it.
- The overall score covers the categories your plan shows, so it can change when
  the plan changes. Update the baseline after a plan change.

If a scan stops tabbing early, the comparison still reports changes to controls
that both scans reached. A keyboard trap or focus order issue that the shorter
walk may have missed appears under **Not checked**. The Action still evaluates
scores and other findings. A limited walk can save a baseline. It keeps older
traps and focus-order issues that the scan did not reach for the same page
and scan profile. A complete walk replaces the list. A score-only update
does not make the saved issues eligible for comparison.

## Outputs

| Output | Description |
|--------|-------------|
| `overall-score` | Overall score (0-100) |
| `usability-score` | Usability score (0-100) |
| `clarity-score` | Clarity score (0-100) |
| `accessibility-score` | Accessibility score (0-100) |
| `issues-count` | Total issues found |
| `critical-count` | Critical issues count |
| `report-url` | URL to full report on vertaaux.ai |
| `job-id` | Audit job ID |
| `result-json` | Full JSON result |
| `regression-detected` | Whether a score regression was detected. Empty when engine versions prevent comparison |
| `baseline-comparison` | JSON comparison to baseline. Check `skippedReason` for `engine-mismatch` or `engine-unknown` |
| `comparison-url` | Owner-only link for a comparison with two distinct stored job IDs. Set only when `comparison-link` is `true` |
| `finding-counts` | JSON counts for comparable PR scans, including `added`, `resolved`, `unchanged`, `regressed`, `improved` and `newCritical`. Includes `notChecked` only when a limited Tab walk leaves findings unconfirmed |

## PR Comments

Set `comment-on-pr: false` in the workflow to prevent the Action from
creating or updating a PR comment.

If you leave the input out, the Action uses `comment_on_pr` from
`.vertaaux.yml`. Versions before 1.2.0 ignored that setting. If both are omitted, comments are enabled. An explicit
workflow value wins in either direction. Set it in the trusted workflow
when a pull request can change the configuration file.

When running on pull requests with `comment-on-pr: true`, the action posts a rich comment with:

- Score breakdown with thresholds
- Delta comparisons to baseline (arrows showing improvement/regression)
- Issues organized by severity in expandable sections
- Link to full report

The comment is automatically updated on re-runs.

## SARIF

With `upload-sarif: true` the Action writes the findings to
`vertaa-findings.sarif`, a SARIF 2.1.0 file, in the runner's temporary directory
(`${{ runner.temp }}`). Use it with your own tools. Despite the name of the
input, the Action does not upload the file. GitHub code scanning cannot show
these findings yet, because they have no file location.

## Regression Detection

The action supports regression detection by comparing current scores to a baseline file.

### Comparing findings on pull requests

This feature is opt-in. Use a version of the Action that includes the `finding-comparison` input. The workflow must serve the pull request at the same target URL and use the same audit mode as the baseline. A preview with a different hostname or path needs its own baseline.

1. On the trusted base branch, set `finding-comparison: report` and `update-baseline: true`. Review the generated baseline before committing it. It contains the URL, finding titles, rule identifiers, severity and hashed selectors. Keep private page content out of public repositories. Continue using the same comparison setting when refreshing that baseline.
2. Fetch the base commit in the PR checkout. For example, set `fetch-depth: 0` on your checkout step. The Action reads the committed baseline at the pull request's base SHA. It ignores edits to that file in the PR. If using a custom path, set `baseline-file` in the workflow.

   The base SHA must be present in the local clone. `actions/checkout` fetches a single commit by default (`fetch-depth: 1`), which leaves the base SHA out, so the comparison fails with "Cannot read the baseline at the PR base commit". Use `fetch-depth: 0`, or a depth that reaches the base commit for your longest-lived pull requests. The Action never fetches it for you.

   ```yaml
   - uses: actions/checkout@v4
     with:
       fetch-depth: 0
   ```
3. Set the following inputs on the PR audit step to fail on newly critical findings while allowing existing critical findings.

```yaml
finding-comparison: fail-on-new-critical
fail-on-critical: false
```

The existing `fail-on-critical: true` default still fails on any critical finding. The `report` option adds the comparison without introducing a severity gate. Both comparison options require a usable base snapshot and complete results. A missing baseline, truncated page of findings or incompatible scan fails the comparison. The Action does not run a second audit of the base branch.

The job summary and PR comment show counts and up to 20 changes. An eight-character selector digest distinguishes repeated controls. A finding that becomes critical counts toward the new-critical gate. Resolved means the finding disappeared from this scan. Only a separate verification scan can confirm the fix.

### Opening the full comparison

The comparison link is off by default. The report page it points to is not
available yet, so the link returns 404. Leave `comparison-link` off until the
page is announced in the changelog.

```yaml
finding-comparison: report
comparison-link: true
```

New finding baselines record the job ID alongside the snapshot. With
`comparison-link: true` and two distinct valid job IDs, the PR comment,
job summary and `comparison-url` output link to the full comparison.
Without it, the Action never emits `comparison-url` or the link. The
existing `report-url` output continues to point to the current job.
Refresh an older baseline on the base branch to add the missing job
reference.

Sign in to VertaaUX as the API job owner before opening either link.
The website reads the stored observations and never starts another audit.
The page includes changes beyond the first 20 and the unchanged findings.
It requires current API access and two complete, compatible observations
for a comparison. It does not expose a public share. Missing, older
unsupported or deleted jobs can leave the link unavailable even though
the Action still has the committed snapshot.

### Baseline File

Use a separate `baseline-file` for each scan mode when auditing the same URL.
New rows record the requested mode. When a saved mode or finding profile
disagrees with the workflow, regression gates, finding comparisons and
updates stop before the CLI runs. Without one of those operations, the
Action warns and omits the `baseline-comparison` and `regression-detected`
outputs. Current scores and independent checks still run.

Older score-only rows are still compared because they have no mode evidence.
Confirm the original mode before refreshing them on the trusted branch.
If the old mode is unknown, start a separate baseline file. Older finding
snapshots already contain the mode in their profile.

The baseline file (`.vertaaux-baseline.json`) tracks scores for each audited URL:

```json
{
  "version": 1,
  "updated": "2026-01-24T10:30:00Z",
  "pages": {
    "https://example.com/": {
      "mode": "standard",
      "overall": 82,
      "usability": 85,
      "accessibility": 78,
      "clarity": 80,
      "issues_count": 12
    }
  }
}
```

### Updating Baseline

The Action updates the baseline when the `update-baseline` input is `true` and the
check passes. To update it only on the main branch, set the input from the branch
name:

```yaml
update-baseline: ${{ github.ref == 'refs/heads/main' }}
```

`update_baseline_on_main: true` in `.vertaaux.yml` has no effect, see
[Config File](#config-file).

**Important:** The action updates the file but doesn't commit it. Add a commit step:

```yaml
- name: Run UX Audit
  uses: vertaaux/audit-action@v1
  with:
    url: https://example.com
    api-key: ${{ secrets.VERTAAUX_API_KEY }}
    update-baseline: true

- name: Commit baseline update
  if: github.ref == 'refs/heads/main'
  run: |
    git config user.name "github-actions[bot]"
    git config user.email "github-actions[bot]@users.noreply.github.com"
    git add .vertaaux-baseline.json
    git diff --staged --quiet || git commit -m "chore: update UX baseline"
    git push
```

### Baseline URL identity

The Action uses the full URL as the page key. Hostname case, a default
port and an omitted root slash identify the same page. Path case, a
non-root trailing slash, query values and fragments can identify different
pages. For example, `/Checkout` and `/checkout` keep separate scores.

Earlier v1 files lowercased the entire key and removed a trailing slash.
New rows carry `exact_url: true`. A legacy findings snapshot or pending
keyboard check can supply the original address through its profile. If both
name different pages, the Action stops. It restores an unambiguous key in
memory and saves it only on a successful requested update.

An old score-only row has no record of the original spelling. An exact
key still works. If only a folded key exists for a differently spelled
URL, a strict regression check stops before requesting an audit. Review
the URL on the trusted branch. Rename the key to the original address
if known, or seed a fresh baseline under the exact URL and review the
diff before committing it. A baseline already overwritten by an older
version cannot recover its previous score automatically. Use the same
Action version for all writers to a shared file.

### Regression Behavior

- **Default:** Regression shows as warning but doesn't fail the check
- **Strict:** Set `fail-on-regression: true` to fail when a drop exceeds the tolerance
- **Threshold:** The default tolerance is 5 points. Set `regression_threshold: 0` to detect any drop.

On a first run or a new URL, the Action reports that the regression check was
skipped (`isNewPage: true`). The other gates still run. To establish a baseline,
set `update-baseline: true` on a trusted branch and commit the resulting file.

For a strict check or an update, an unreadable baseline or invalid stored scores
stop the run before the audit. Every recorded category needs a complete current
measurement. A failed gate leaves the old baseline intact. A requested update
also fails if the new results cannot be saved.

## Config File

You can define defaults in a `.vertaaux.yml` file in your repository:

```yaml
# .vertaaux.yml
version: 1

# Default thresholds (can be overridden in workflow)
thresholds:
  overall: 70
  usability: 75
  accessibility: 80
  clarity: 65

# Behavior options
fail_on_critical: true
fail_on_regression: false
regression_threshold: 5     # Allow a drop of up to 5 points

# Comment options
update_existing_comment: true

# Baseline options
baseline_file: .vertaaux-baseline.json
```

Then reference it (or just place it at `.vertaaux.yml` for auto-detection):

```yaml
- uses: vertaaux/audit-action@v1
  with:
    url: https://example.com
    api-key: ${{ secrets.VERTAAUX_API_KEY }}
    config-file: .vertaaux.yml
```

Explicit workflow inputs override the corresponding thresholds and failure
switches in the file. The CLI's `threshold` is also accepted as an alternative
to `thresholds.overall` in the same file. Use only one of those two keys there.
Keep CLI settings in the shared file, and use the Action keys above for its
gates. Unknown top-level settings cause a configuration error.

Two settings are accepted in the file but have no effect, because the matching
workflow input has a default that always wins. Set the input in the workflow
instead:

| In `.vertaaux.yml` (no effect) | Workflow input | Default |
|---|---|---|
| `mode` | `mode` | `basic` |
| `update_baseline_on_main` | `update-baseline` | `false` |

When a workflow omits the failure switches, the Action now respects
`fail_on_critical` and `fail_on_regression` in the checked-out file. Without
those settings the defaults remain true and false respectively. If contributors
can edit that file, set mandatory gates explicitly in the trusted workflow,
including `fail-on-critical: true` and any required score minimums.

## Obtaining an API Key

1. Sign up at [vertaaux.ai](https://vertaaux.ai)
2. Go to Settings > API Keys
3. Create a new API key
4. Add it to your repository secrets as `VERTAAUX_API_KEY`

## Audit Modes

Every mode audits only the URL that you give, with the same checks and the same
time for the page. `basic` is enough. The mode only changes the overall limit: 60
seconds for `basic`, 90 for `standard` and 120 for `deep`. A longer limit does not
add checks, and it does not prevent a partial audit.

To audit more pages, add a step for each URL. A pull request comparison with
`finding-comparison` needs the same mode as the baseline.

## Threshold Behavior

The action fails (sets check to failed) when ANY of these conditions are met:

- Overall score below `threshold`
- Any category score below its threshold in `thresholds`
- Critical issues found (if `fail-on-critical: true`)
- Score regression detected (if `fail-on-regression: true`)
- The audit is partial, and the critical check or a score threshold is on

## Troubleshooting

### Authentication Errors

```
Error: Input required and not supplied: api-key
```

Ensure your API key is set in repository secrets and passed to the action.

### Timeout Errors

```
Error: Timed out waiting for audit
```

The Action stopped waiting. Increase the `timeout` value. If the audit itself ran
out of time, use `mode: standard` or `mode: deep`, which allow more time.

### PR Comment Not Appearing

Ensure you have:
- `github-token` input set (uses `${{ secrets.GITHUB_TOKEN }}` by default)
- `comment-on-pr: true` (default)
- Running on a pull_request event

### Debugging

Enable step debugging to see detailed logs:

```yaml
env:
  ACTIONS_STEP_DEBUG: true
```

### Common Issues

| Issue | Solution |
|-------|----------|
| 401 Unauthorized | Check API key is valid and not expired |
| Timeout | See [Timeout Errors](#timeout-errors) |
| URL not accessible | Ensure URL is publicly accessible |
| Score below threshold | Review report and fix issues |
| No PR comment | Check github-token is provided |
| Baseline not updating | Add commit step after action |

## Examples

### Basic PR Check

```yaml
- uses: vertaaux/audit-action@v1
  with:
    url: ${{ env.PREVIEW_URL }}
    api-key: ${{ secrets.VERTAAUX_API_KEY }}
```

### Strict Accessibility Gate

```yaml
- uses: vertaaux/audit-action@v1
  with:
    url: https://example.com
    api-key: ${{ secrets.VERTAAUX_API_KEY }}
    thresholds: |
      accessibility: 90
    fail-on-critical: true
```

### Production Deployment Gate with Regression Check

```yaml
- uses: vertaaux/audit-action@v1
  with:
    url: https://example.com
    api-key: ${{ secrets.VERTAAUX_API_KEY }}
    mode: deep
    threshold: 80
    thresholds: |
      usability: 85
      accessibility: 90
      clarity: 75
    fail-on-regression: true
    update-baseline: ${{ github.ref == 'refs/heads/main' }}
```

### PR with Comment and Baseline Comparison

```yaml
name: UX Audit

on:
  pull_request:
  push:
    branches: [main]

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      # The baseline is stored per URL, so audit the same URL on main and in
      # pull requests.
      - name: Run UX Audit
        uses: vertaaux/audit-action@v1
        with:
          url: https://staging.example.com
          api-key: ${{ secrets.VERTAAUX_API_KEY }}
          github-token: ${{ secrets.GITHUB_TOKEN }}
          comment-on-pr: true
          threshold: 75
          update-baseline: ${{ github.ref == 'refs/heads/main' }}

      - name: Commit baseline
        if: github.ref == 'refs/heads/main'
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"
          git add .vertaaux-baseline.json
          git diff --staged --quiet || git commit -m "chore: update UX baseline"
          git push
```

## License

MIT

## Development

Use Node.js 24.24.0 or a newer 24.x.

```bash
npm ci
npm run lint
npm test
```

`npm test` runs the `*.test.ts` files with the Node.js test runner and the
`*.vitest.ts` files with Vitest. Several of them run the bundle in `dist/`
against local fixtures, without network access. [RELEASING.md](RELEASING.md)
explains how `dist/` is built, and [CHANGELOG.md](CHANGELOG.md) lists the changes.
