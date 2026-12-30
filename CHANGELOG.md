# Changelog

## 1.3.0

The Action now runs VertaaUX CLI 0.9.0. It can refuse an existing baseline
if the URL or scan mode is ambiguous. A check that used to pass may now
stop before it submits an audit. Your saved file stays intact.

### If the Action refuses your baseline

1. Check the final URL and scan mode on the trusted default branch. Keep
   the path case, trailing slash, query and fragment exactly as intended.
   For example, `/Checkout` and `/checkout` can have different scores.
2. If the workflow targets the wrong page or mode, correct the inputs.
   Use a separate `baseline-file` for each mode on the same URL. Keep all
   workflows that write a shared file on the same Action version.
3. If you cannot confirm an old key or the stored profiles disagree, keep
   the original file and choose a new `baseline-file`. On the trusted
   default branch, run once with `update-baseline: true` and
   `fail-on-regression: false`. For finding comparisons, also set
   `finding-comparison: report`. Leave your other quality checks in place.
4. Review the new file and commit it after the checks pass. Point the
   matching PR workflow at that file, restore your usual gates and remove
   the one-time update. Keep baseline writes off on pull requests. A
   refresh cannot recover an overwritten score.

Older score-only rows without mode information still work when the URL
matches exactly. Verify the mode before refreshing them. Current results
must identify the right page and mode whenever that evidence is present.
A contradictory or incomplete findings list cannot establish a fix. If
the audit response itself is inconsistent, check the target and the
returned report before retrying. Replacing the baseline cannot fix a
bad response.

### Other corrections

The Action preserves characters split across output chunks and handles
trailing whitespace consistently. A slow page getting slower now counts
as a change in severity. The Action also retains the original page address
when only pending keyboard evidence still records it.

## 1.2.0

### Read this before you upgrade

**Refresh your score baseline once.** On 29 December 2026 our scan engine moved to
major version 5. It finds more accessibility problems, so many accessibility scores
are lower than before. Scores from different engine majors cannot be compared:

- The Action now skips that comparison and says so, instead of reporting a
  regression that did not happen.
- With `fail-on-regression: true` the check fails until you refresh the baseline.

To refresh it, run the Action once on your default branch, with a push or a manual
run and `update-baseline: true`. Review the file, commit it and remove the input.

**If your baseline holds keyboard traps that you cannot find on the page, make a new
file.** Until 30 December our scans could report a keyboard trap where there was none.
A refresh does not always remove it: when the keyboard check stops early, the Action
keeps older keyboard findings that it did not reach. This applies to baselines with
saved findings (`finding-comparison`).

1. Keep the old file. Run the Action with a different `baseline-file` and
   `update-baseline: true`.
2. Compare the two files. For each keyboard finding that is missing in the new one,
   go to that control on the page with Tab and check that you can leave it. Add a
   real problem back.
3. The new file holds only the pages that you audited. Copy the other pages over from
   the old file, then switch to the new one.

**Minimum scores still apply.** If `threshold` or `thresholds` fails after the
engine change, look at the new findings before you lower the limit.

**Audit the final address.** If the page redirects to another path, such as `/` to
`/en`, the Action stops before it checks or compares anything. Before, a redirect
to a login page could look like a fix. A run with all checks, comparisons and updates
off keeps the raw result and shows a warning. Redirects to HTTPS, to or from `www`, and to
a trailing slash are fine.

### Added

- `finding-counts` can have `notChecked`. On long or slow pages the keyboard check can
  stop early. Keyboard traps and focus order problems that it may have missed are now
  listed as not checked, not as resolved. The field is there only when at least one
  finding is affected.
- `baseline-comparison` has `skippedReason` when the scores cannot be compared.

### Changed

- `comment_on_pr: false` in `.vertaaux.yml` now works when the workflow does not set
  `comment-on-pr`.
- A baseline stores the engine version of each page. An automatic update on the main
  branch cannot replace scores from a different engine major.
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
