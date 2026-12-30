# Changelog

## 1.2.0

### Read this before you upgrade

**Refresh your baseline once.** On 29 December 2026 our scan engine moved to
version 5. It finds more accessibility problems, so many accessibility scores are
lower than before. Scores from version 4 and 5 cannot be compared:

- The Action now skips that comparison and says so, instead of reporting a
  regression that did not happen.
- With `fail-on-regression: true` the check fails until you refresh the baseline.
- Older baselines can also hold keyboard traps that were never there. We fixed
  that error on 30 December.

To refresh it, run the Action once on your default branch, with a push or a manual
run and `update-baseline: true`. Review the file, commit it and remove the input.

**Minimum scores still apply.** If `threshold` or `thresholds` fails after the
engine change, look at the new findings before you lower the limit.

**Audit the final address.** If the page redirects to another path, such as `/` to
`/en`, the Action stops before it checks or compares anything. Before, a redirect
to a login page could look like a fix. Redirects to HTTPS, to or from `www`, and to
a trailing slash are fine.

### Added

- `finding-counts` has `notChecked`. On long or slow pages the keyboard check can
  stop early. Keyboard traps and focus order problems that it did not reach are now
  listed as not checked, not as resolved.
- `baseline-comparison` has `skippedReason` when the scores cannot be compared.

### Changed

- `comment_on_pr: false` in `.vertaaux.yml` now works when the workflow does not set
  `comment-on-pr`.
- A baseline stores the engine version of each page. An automatic update on the main
  branch cannot replace scores from another engine version.
- A baseline update after a keyboard check that stopped early keeps the older
  keyboard findings that it did not reach.

The Action still runs CLI 0.8.3. No input or output was removed.

## 1.1.0

### Read this before you upgrade

**The checks work now, so a workflow that was always green can fail.** Versions
1.0.0 to 1.0.4 never read the results of the audit. They reported no score and no
issues, and they passed every completed audit, whatever you had set for
`threshold`, `thresholds`, `fail-on-critical` or `fail-on-regression`.

If a check turns red after the upgrade:

- The error names a score or a number of critical issues: fix the page or change
  your limits. The problem was most likely there before.
- The error starts with "Cannot evaluate": the audit was incomplete. Run the
  workflow again.
- You want the results without a failing check: use report-only mode. Set
  `fail-on-critical: false`, leave out `threshold` and `thresholds`, and keep
  `fail-on-regression`, `finding-comparison` and `update-baseline` off.

**Baseline files from 1.0.x hold no scores.** Run the Action once with
`update-baseline: true` on a trusted branch and commit the file. Until then
`fail-on-regression: true` fails.

**Self-hosted runners need runner version
[2.327.1](https://github.com/actions/runner/releases/tag/v2.327.1) or newer.** The
Action now uses the Node.js 24 runtime. GitHub-hosted runners need no change.

### Added

- `finding-comparison` compares the findings of a pull request with its base
  branch, and can fail only on new critical findings.
- `upload-sarif` writes a SARIF 2.1.0 file for your own tools. The Action does not
  upload it, and GitHub code scanning cannot show these findings yet.
- `comparison-link`, off by default. The page it links to is not available yet.
- Outputs `finding-counts` and `comparison-url`.
- A job summary with the score and the number of findings per severity.
- A note in the log, job summary and pull request comment when your plan hides
  some findings.

### Changed

- The Action runs CLI 0.8.3, a fixed version, in an empty temporary directory. It
  used to run whichever version npm selected, in your checkout. The CLI no longer
  sees a project `.npmrc` or its own settings in `.vertaaux.yml`.
- The workflow's Node.js must be version 20 or newer.
- A partial audit fails the critical check and any score threshold.
- A severity label that the Action does not know fails the critical check.
- A threshold must be a plain number from 0 to 100. Version 1.0.4 read
  `threshold: 70%` as 70 and ignored such a value under `thresholds`.
- Unknown score categories, unknown or malformed settings in `.vertaaux.yml`, a
  missing `config-file` and switches that are not `true` or `false` stop the run.
- `fail_on_critical`, `fail_on_regression` and a top-level `threshold` in
  `.vertaaux.yml` now work when the workflow does not set the same input.
- A failed check no longer updates the baseline, and a baseline that cannot be
  saved fails the run.
- The pull request comment lists each severity in its own section.

### Security

- Stricter handling of files and text that come from a pull request or from the
  audited page. We recommend that everyone on 1.0.x upgrades.
- Updated dependencies.

The inputs and outputs of 1.0.4 keep their names, and the default mode is still
`basic`.

## 1.0.0 to 1.0.4

See the [release notes on GitHub](https://github.com/vertaaux/audit-action/releases).
