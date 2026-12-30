import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as github from "@actions/github";

import { loadConfig, mergeConfig, validateConfig, MergedConfig } from "./config.js";
import {
  alignBaselinePage,
  matchesBaselineMode,
  loadBaseline,
  loadBaseCommit,
  normalizeUrl,
  saveBaseline,
  compareToBaseline,
  measuredVersion,
  recordedScores,
  setAsideLegacyEntry,
  isScore,
  type ScoreComparison,
  type BaselineScores,
} from "./baseline.js";
import { snapshot, compareFindings, updatedFindings } from "./findings.js";
import {
  calculateOverallScore,
  hasCompleteIssueCount,
  hasIncompleteScan,
} from "../lib/audit/ci-findings.js";
import { registerInputSecrets } from "./secrets.js";
import {
  executeCli,
  readAudit,
  readFindingVisibility,
  type CliResult,
  type FindingVisibility,
} from "./cli.js";
import {
  formatComment,
  postComment,
  updateComment,
  findExistingComment,
  AuditResult,
  AuditIssue,
} from "./comment.js";
import {
  buildSummary,
  SEVERITY_EMOJI,
  getOverallEmoji,
  type SummaryShape,
} from "./lib/summary-builder.js";
import {
  buildSarif,
  writeSarifFile,
  type AuditFinding,
} from "./lib/sarif-emitter.js";

/**
 * Normalize issues from various formats to array
 */
function normalizeIssues(issues: CliResult["issues"]): AuditIssue[] {
  const findings = Array.isArray(issues)
    ? issues
    : Object.values(issues ?? {}).flat();
  // Keep result-json intact while the summary, PR comment and SARIF use the
  // same severity as the critical count and comparison.
  return findings.map((issue) => ({
    ...issue,
    severity: issue?.severity?.trim().toLowerCase(),
  }));
}

/**
 * Count issues by severity
 */
function countIssuesBySeverity(issues: AuditIssue[]): {
  total: number;
  critical: number;
} {
  const critical = issues.filter((issue) => issue.severity === "critical").length;
  return {
    total: issues.length,
    critical,
  };
}

// "error" and "warning" are the labels of older API responses for high and medium.
const KNOWN_SEVERITIES = new Set(["critical", "high", "medium", "low", "info", "error", "warning"]);
const MAX_LABEL_LENGTH = 40;

/** A label the gate does not know could mean critical, so it must not pass. */
function requireKnownSeverities(issues: AuditIssue[]): void {
  const unknown = issues.find((issue) => !KNOWN_SEVERITIES.has(issue.severity ?? ""));
  if (!unknown) return;
  const label = JSON.stringify(String(unknown.severity).slice(0, MAX_LABEL_LENGTH));
  throw new Error(
    `Cannot evaluate critical findings: unknown severity ${label}. ` +
    "Update the Action, or set fail-on-critical: false to report without this check.",
  );
}

/** Stop a check that hidden findings would make wrong. Returns the note for a report that can go on. */
function checkFindingVisibility(
  visibility: FindingVisibility,
  { failOnCritical, isComparing }: { failOnCritical: boolean; isComparing: boolean },
): string | undefined {
  if (visibility.kind === "full") return undefined;
  if (isComparing) {
    throw new Error(
      "Cannot compare findings: the API did not return every finding for this account's plan. " +
      "Set finding-comparison: off, or use a plan that shows all findings.",
    );
  }
  if (visibility.kind === "malformed") {
    if (failOnCritical) {
      throw new Error("Cannot evaluate critical findings: the API returned invalid finding visibility data.");
    }
    return "The API returned invalid finding visibility data. The counts may not include every finding.";
  }
  // The API shows a critical finding first in each category (#2096), so the
  // critical check stays right when only other findings are hidden.
  return `The counts cover visible findings only. This account's plan hides ${visibility.hidden} more.`;
}

/** A snapshot of a restricted view would later report hidden findings as new or resolved. */
function canSaveFindings(visibility: FindingVisibility): boolean {
  if (visibility.kind === "full") return true;
  core.warning(
    "The baseline keeps scores only, because the API did not return every finding for this account's plan. " +
    "Finding comparison on pull requests needs a baseline with all findings.",
  );
  return false;
}

/**
 * A partial response must never produce a passing critical check, also with
 * score gates and finding comparison off.
 */
function requireCompleteFindings(audit: CliResult, issues: AuditIssue[]): void {
  if (
    hasIncompleteScan(audit) ||
    issues.some((issue) => !issue.severity)
  ) {
    throw new Error("Cannot evaluate critical findings without a complete audit and all issue severities.");
  }
}

/** Reject missing evidence before writing a baseline or announcing a pass. */
function requireScoreEvidence(
  audit: CliResult,
  thresholds: MergedConfig["thresholds"],
  overall: number | null,
  recorded: BaselineScores | undefined,
  update: boolean,
) {
  const { scores } = audit;
  const incomplete = hasIncompleteScan(audit);
  const measured = {
    overall: overall ?? undefined,
    usability: scores?.usability ?? scores?.ux,
    accessibility: scores?.accessibility,
    clarity: scores?.clarity,
  };

  for (const [name, score] of Object.entries(measured)) {
    const threshold = Reflect.get(thresholds, name) !== undefined;
    const tracked = recorded && Reflect.get(recorded, name) !== undefined;
    const saving = update && (name === "overall" || score !== undefined);
    if (!threshold && !tracked && !saving) continue;
    // A computed average must not conceal a malformed explicit overall score.
    const malformedOverall = name === "overall" && scores?.overall !== undefined && !isScore(scores.overall);
    if (incomplete || Array.isArray(scores) || malformedOverall || !isScore(score)) {
      const check = threshold ? "threshold" : "baseline";
      throw new Error(`Cannot evaluate ${name} ${check} without a complete, measured score`);
    }
  }
  return measured;
}

/**
 * Check thresholds and determine if check should fail
 */
function checkThresholds(
  scores: Record<string, number>,
  config: MergedConfig,
  criticalCount: number,
  comparison: ScoreComparison | null,
  newCritical = 0,
): { pass: boolean; failures: string[]; warnings: string[] } {
  const failures: string[] = [];
  const warnings: string[] = [];

  // Check overall threshold
  if (config.thresholds.overall !== undefined) {
    const overall = calculateOverallScore(scores);
    if (overall !== null && overall < config.thresholds.overall) {
      failures.push(
        `Overall score ${overall} is below threshold ${config.thresholds.overall}`
      );
    }
  }

  // Check category thresholds
  if (config.thresholds.usability !== undefined) {
    const score = scores.usability ?? scores.ux;
    if (typeof score === "number" && score < config.thresholds.usability) {
      failures.push(
        `Usability score ${score} is below threshold ${config.thresholds.usability}`
      );
    }
  }

  if (config.thresholds.clarity !== undefined) {
    const score = scores.clarity;
    if (typeof score === "number" && score < config.thresholds.clarity) {
      failures.push(
        `Clarity score ${score} is below threshold ${config.thresholds.clarity}`
      );
    }
  }

  if (config.thresholds.accessibility !== undefined) {
    const score = scores.accessibility;
    if (typeof score === "number" && score < config.thresholds.accessibility) {
      failures.push(
        `Accessibility score ${score} is below threshold ${config.thresholds.accessibility}`
      );
    }
  }

  // Check critical issues
  if (config.failOnCritical && criticalCount > 0) {
    failures.push(`Found ${criticalCount} critical issue(s)`);
  }

  if (newCritical) failures.push(`${newCritical} new critical finding(s)`);

  // Check regression
  if (comparison?.hasRegression) {
    const message = "Score regression detected compared to baseline";
    if (config.failOnRegression) {
      failures.push(message);
    } else {
      warnings.push(message);
    }
  }

  return {
    pass: failures.length === 0,
    failures,
    warnings,
  };
}

export interface RunSummaryOptions {
  findings: AuditFinding[];
  score: number;
  auditId: string;
  url: string;
  uploadSarif?: boolean;
  toolVersion?: string;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Write the GitHub Actions Job Summary (core.summary) and optionally upload
 * SARIF results to GHAS via github/codeql-action/upload-sarif@v3 (DEVX-04 D-15).
 *
 * Exported for testing so the core.summary + SARIF path can be exercised
 * independently from the full audit entrypoint.
 */
export async function runSummary(opts: RunSummaryOptions): Promise<void> {
  const { findings, score, auditId, url, uploadSarif = false, toolVersion = "1.0.0" } = opts;

  const counts = {
    critical: findings.filter((f) => f.severity?.toLowerCase() === "critical").length,
    high: findings.filter((f) => f.severity?.toLowerCase() === "high").length,
    medium: findings.filter((f) => f.severity?.toLowerCase() === "medium").length,
    low: findings.filter((f) => f.severity?.toLowerCase() === "low").length,
    info: findings.filter((f) => f.severity?.toLowerCase() === "info").length,
  };

  const summary: SummaryShape = buildSummary({
    url,
    score,
    jobId: auditId,
    counts,
    reportUrl: `https://vertaaux.ai/reports/${auditId}`,
    timestamp: new Date().toISOString(),
  });

  // Write core.summary Job Summary (RESEARCH Pattern 6).
  await core.summary
    .addHeading(summary.heading)
    .addRaw(summary.runDetails)
    .addBreak()
    .addTable([
      [
        { data: "Severity", header: true },
        { data: "Count", header: true },
        { data: "Detail", header: true },
      ],
      ...summary.rows.map((r) => [
        `${SEVERITY_EMOJI[r.severity]} ${capitalize(r.severity)}`,
        String(r.count),
        r.detail,
      ]),
    ])
    .addLink("Full report", summary.reportUrl)
    .write();

  if (uploadSarif) {
    // Build SARIF document + write to RUNNER_TEMP (T-140-04 mitigation: runner-controlled path).
    const sarif = buildSarif(findings, { toolVersion });
    const sarifPath = await writeSarifFile(sarif);

    // Invoke github/codeql-action/upload-sarif@v3 as a sub-step via exec.
    // The gh CLI runner resolves the action and invokes it inline.
    await exec.exec("gh", [
      "actions",
      "run",
      "--field",
      `sarif_file=${sarifPath}`,
      "github/codeql-action/upload-sarif@v3",
    ]).catch(() => {
      // Fallback: emit a core.notice guiding the caller to add the upload step
      // themselves if direct invocation is not available (composite-action constraint).
      core.notice(
        `SARIF written to ${sarifPath}. ` +
          "Add 'uses: github/codeql-action/upload-sarif@v3' with " +
          `'sarif_file: ${sarifPath}' to upload results to the Security tab.`,
      );
    });
  }
}

/**
 * Check if running in a pull request context
 */
function isPullRequest(): boolean {
  return (
    github.context.eventName === "pull_request" ||
    github.context.eventName === "pull_request_target"
  );
}

/**
 * Check if running on main/master branch
 */
function isMainBranch(): boolean {
  const ref = github.context.ref;
  return ref === "refs/heads/main" || ref === "refs/heads/master";
}

/** Fail on a typo before the scan instead of silently dropping the link. */
function readComparisonLink(): boolean {
  const value = core.getInput("comparison-link") || "false";
  if (value !== "true" && value !== "false") {
    throw new Error("Invalid comparison-link value. Use true or false.");
  }
  return value === "true";
}

/** Resolve PR policy and baseline evidence before starting a potentially paid scan. */
function prepareBaseline(
  url: string,
  config: MergedConfig,
  updateInput: string,
  pathFromConfig: boolean,
) {
  const policy = core.getInput("finding-comparison") || "off";
  if (!["off", "report", "fail-on-new-critical"].includes(policy)) {
    throw new Error("Invalid finding-comparison policy");
  }
  if (policy === "off" || !isPullRequest()) {
    const update = updateInput === "true" || (config.updateBaselineOnMain && isMainBranch());
    const stored = loadBaseline(config.baselineFile, config.failOnRegression || update);
    alignBaselinePage(stored, url, config.failOnRegression);
    const baseline = setAsideLegacyEntry(stored, url, { failOnRegression: config.failOnRegression, update });
    return { policy, baseline, update };
  }

  if (pathFromConfig) {
    throw new Error("Set baseline-file in the workflow to pin the PR comparison path.");
  }
  const sha = github.context.payload.pull_request?.base?.sha ?? "";
  const baseline = loadBaseCommit(config.baselineFile, sha);
  alignBaselinePage(baseline, url);
  const basePage = baseline.pages[normalizeUrl(url)];
  if (!basePage?.findings || !Array.isArray(basePage.findings.issues) ||
      basePage.issues_count !== basePage.findings.issues.length) {
    throw new Error("Missing or incomplete findings. Update the baseline on the base branch.");
  }
  return { policy, baseline, basePage, update: false };
}

function prepareScores(url: string, config: MergedConfig, prepared: ReturnType<typeof prepareBaseline>) {
  const { baseline, basePage, update } = prepared;
  const compatible = matchesBaselineMode(baseline?.pages[normalizeUrl(url)], config.mode);
  if (!compatible) {
    const message = "Baseline mode is invalid or differs from the requested mode. Use a separate baseline-file for each mode.";
    if (basePage || config.failOnRegression || update) throw new Error(message);
    core.warning(message + " Skipping the score comparison.");
  }

  const recorded = config.failOnRegression || update ? recordedScores(baseline, url) : undefined;
  return { compatible, recorded };
}

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 1000;

// The CLI can join multiple pages but retain the first page's metadata.
// Stored web reports are not paged, so enforce the wire format only here.
function hasCompleteCliFindings(audit: CliResult, count: number): boolean {
  if (!hasCompleteIssueCount(audit, count)) return false;
  const { page, per_page: size, total_pages: pages } = audit;
  if (page !== undefined && page !== 1) return false;
  if (size !== undefined && (!Number.isSafeInteger(size) || size <= 0)) return false;

  if (audit.total_issues !== undefined) {
    return pages === undefined || pages === Math.ceil(count / (size ?? DEFAULT_PAGE_SIZE)) ||
      (count === 0 && pages === 1);
  }

  // Older inline responses lack totals. A flat list exactly filling a v1
  // page cannot be distinguished from the front of a larger result.
  if (!Array.isArray(audit.issues)) return true;
  if (size !== undefined) return count < size;
  return count !== DEFAULT_PAGE_SIZE && count !== MAX_PAGE_SIZE;
}

// The scan marker describes navigation within its own job. Also check
// that the returned job belongs to the URL the workflow requested.
function matchesAuditTarget(audit: CliResult, url: string): boolean {
  const marker = audit.metadata?.scanManifest?.targetMatched;
  if (marker !== undefined && marker !== true) return false;
  if (audit.url === undefined) return true;
  try {
    return typeof audit.url === "string" && new URL(audit.url).href === normalizeUrl(url);
  } catch {
    return false;
  }
}

function auditMismatch(audit: CliResult, url: string, mode: string): string | undefined {
  if (!matchesAuditTarget(audit, url)) {
    return "The scan did not confirm the requested page. Audit the final address directly.";
  }
  // Older responses omit these fields. Every mode that is present must agree.
  const reported = [audit.mode, audit.metadata?.scanManifest?.mode];
  if (reported.some((value) => value !== undefined && value !== mode)) {
    return "The scan did not confirm the requested mode. Check the audit and scan manifest.";
  }
}

function checkAuditEvidence(
  audit: CliResult,
  url: string,
  config: MergedConfig,
  prepared: ReturnType<typeof prepareBaseline>,
  findingCount: number,
): string | undefined {
  const { baseline, basePage, update } = prepared;
  const needsFindings = config.failOnCritical || Boolean(basePage) || update;
  const mismatch = auditMismatch(audit, url, config.mode);
  if (mismatch) {
    // Existing scores are compared even when regression gating is off.
    const comparesScores = Boolean(baseline?.pages[normalizeUrl(url)]);
    if (needsFindings || comparesScores || config.failOnRegression || Object.keys(config.thresholds).length > 0) {
      throw new Error(mismatch);
    }
    return mismatch;
  }
  if (!hasCompleteCliFindings(audit, findingCount)) {
    if (config.failOnCritical) {
      throw new Error("Cannot evaluate critical findings with incomplete audit pagination.");
    }
    if (needsFindings) {
      throw new Error("Incomplete audit pagination. Cannot compare findings or update the baseline.");
    }
    core.warning("Incomplete audit pagination. Only the returned findings are shown.");
  }
  return mismatch;
}

async function reportPageMismatch(mismatch: string, rawResult: unknown, jobId?: string): Promise<void> {
  // Preserve the raw report without publishing a passing score or PR verdict.
  core.warning(mismatch);
  core.setOutput("result-json", JSON.stringify(rawResult));
  core.setOutput("job-id", jobId || "");
  if (jobId) core.setOutput("report-url", `https://vertaaux.ai/reports/${jobId}`);
  await core.summary.addRaw(`${mismatch} No checks were evaluated.`).write();
}

// The top-level engine_version can be the requested alias "latest".
function auditEngineVersion(audit: CliResult): string | undefined {
  return measuredVersion(audit.metadata?.scanManifest?.engineVersion);
}

function isExplicitRefresh(updateBaselineInput: string): boolean {
  // The automatic main-branch update must not replace a non-comparable baseline.
  const { eventName, ref, payload } = github.context;
  const branch = payload.repository?.default_branch;
  return updateBaselineInput === "true" &&
    (eventName === "push" || eventName === "workflow_dispatch") &&
    (branch ? ref === `refs/heads/${branch}` : isMainBranch());
}

async function reportScoreComparison(comparison: ScoreComparison | null, strict: boolean): Promise<void> {
  if (!comparison) return;
  core.setOutput("regression-detected", comparison.skippedReason ? "" : comparison.hasRegression.toString());
  core.setOutput("baseline-comparison", JSON.stringify(comparison));

  if (comparison.skippedReason) {
    const skipNotice = comparison.skippedReason === "engine-mismatch"
      ? "Regression check skipped. The baseline uses a different engine major."
      : "Regression check skipped. The engine version is unknown.";
    core.warning(skipNotice);
    await core.summary.addRaw("\n" + skipNotice + "\n").write();
  } else if (comparison.isNewPage) {
    const notice = "Regression check skipped. No baseline is available for this page.";
    if (strict) {
      core.warning(notice);
      await core.summary.addRaw("\n" + notice + "\n").write();
    } else {
      core.info(notice);
    }
  } else if (comparison.hasRegression) {
    core.warning("Regression detected compared to baseline");
  }
}

/** Only an explicit refresh may replace scores from an unknown or incompatible engine. */
function canUseScores(
  comparison: ScoreComparison,
  engineVersion: string | undefined,
  strict: boolean,
  update: boolean,
  input: string,
): boolean {
  if (update && !engineVersion) {
    core.setFailed("Cannot save scores without a measured engine version. Run a fresh audit.");
    return false;
  }
  if (comparison.skippedReason && !isExplicitRefresh(input)) {
    const guidance = engineVersion
      ? "Review the new scores, then run with update-baseline: true on the default branch and commit the file."
      : "Run a fresh audit with a measured engine version.";
    if (strict) core.setFailed(guidance);
    else core.warning(guidance);
    return false;
  }
  return true;
}

/**
 * Main action entrypoint
 */
async function run(): Promise<void> {
  try {
    // Read inputs
    const url = core.getInput("url", { required: true });
    const apiKey = core.getInput("api-key", { required: true });
    const githubToken = core.getInput("github-token");

    // Register sensitive inputs with the runner so they are masked in
    // workflow logs (CWE-532). GitHub auto-masks values passed via
    // ${{ secrets.X }}, but registering here is defense in depth: it
    // covers the case where a workflow author passes a literal token
    // or pulls one from a non-secret source, and the github-token
    // default `${{ github.token }}` which the runner already protects
    // but re-registering is harmless.
    registerInputSecrets(apiKey, githubToken);

    const modeInput = core.getInput("mode") || "";
    const waitInput = core.getInput("wait") || "true";
    const timeoutInput = core.getInput("timeout") || "120000";
    const thresholdInput = core.getInput("threshold") || "";
    const thresholdsInput = core.getInput("thresholds") || "";
    const failOnCriticalInput = core.getInput("fail-on-critical") || "";
    const failOnRegressionInput = core.getInput("fail-on-regression") || "";
    const commentOnPrInput = core.getInput("comment-on-pr") || "";
    const updateBaselineInput = core.getInput("update-baseline") || "";
    const baselineFileInput = core.getInput("baseline-file") || "";
    const configFileInput = core.getInput("config-file") || "";
    const uploadSarifInput = core.getBooleanInput("upload-sarif", { required: false });

    // Load config file and merge with inputs
    const fileConfig = loadConfig(configFileInput);
    const config = mergeConfig(fileConfig, {
      threshold: thresholdInput,
      thresholds: thresholdsInput,
      failOnCritical: failOnCriticalInput,
      failOnRegression: failOnRegressionInput,
      commentOnPr: commentOnPrInput,
      updateBaseline: updateBaselineInput,
      baselineFile: baselineFileInput,
      configFile: configFileInput,
      mode: modeInput,
    });

    // Validate config
    const configErrors = validateConfig(config);
    if (configErrors.length > 0) {
      throw new Error(`Invalid configuration: ${configErrors.join("; ")}`);
    }

    const timeout = parseInt(timeoutInput, 10) || 120000;
    const wait = waitInput !== "false";

    core.info(`Auditing URL: ${url}`);
    core.info(`Mode: ${config.mode}`);
    core.info(`Wait: ${wait}`);
    core.info(`Timeout: ${timeout}ms`);

    if (!wait) {
      core.warning(
        "wait=false is not recommended for CI - results may not be available"
      );
    }

    const prepared = prepareBaseline(
      url, config, updateBaselineInput, Boolean(fileConfig.baseline_file && !baselineFileInput),
    );
    const { policy, baseline, basePage, update } = prepared;
    const shouldLinkReport = readComparisonLink();

    const { compatible, recorded } = prepareScores(url, config, prepared);

    // Execute CLI
    const rawResult = await executeCli(url, config.mode, timeout, apiKey);
    const cliResult = readAudit(rawResult);
    const issues = normalizeIssues(cliResult.issues);
    const mismatch = checkAuditEvidence(cliResult, url, config, prepared, issues.length);
    if (mismatch) {
      await reportPageMismatch(mismatch, rawResult, cliResult.job_id);
      return;
    }
    const visibility = readFindingVisibility(cliResult);
    const visibilityNote = checkFindingVisibility(visibility, {
      failOnCritical: config.failOnCritical,
      isComparing: Boolean(basePage),
    });

    // Extract data from result
    const scores = cliResult.scores || {};
    const overallScore = calculateOverallScore(scores);
    const measured = requireScoreEvidence(cliResult, config.thresholds, overallScore, recorded, update);
    if (config.failOnCritical) requireCompleteFindings(cliResult, issues);
    if (config.failOnCritical || (basePage && policy === "fail-on-new-critical")) {
      requireKnownSeverities(issues);
    }
    const { total: issuesCount, critical: criticalCount } =
      countIssuesBySeverity(issues);
    const jobId = cliResult.job_id || "";
    const reportUrl = `https://vertaaux.ai/reports/${jobId}`;

    const current = basePage || (policy !== "off" && update && canSaveFindings(visibility))
      ? snapshot(cliResult, normalizeUrl(url), config.mode)
      : undefined;
    const changes = basePage && current
      ? compareFindings(basePage.findings, current, { shouldLinkReport })
      : undefined;
    const criticalFailure = policy === "fail-on-new-critical" ? changes?.counts.newCritical ?? 0 : 0;
    if (changes) core.setOutput("finding-counts", JSON.stringify(changes.counts));
    if (changes?.comparisonUrl) core.setOutput("comparison-url", changes.comparisonUrl);

    const engineVersion = auditEngineVersion(cliResult);
    const comparison = compatible
      ? compareToBaseline(baseline, url, measured, config.regressionThreshold, engineVersion)
      : null;

    // Set outputs
    core.setOutput("job-id", jobId);
    core.setOutput("overall-score", overallScore?.toString() || "");
    core.setOutput("usability-score", (scores.usability ?? scores.ux ?? "").toString());
    core.setOutput("clarity-score", (scores.clarity ?? "").toString());
    core.setOutput("accessibility-score", (scores.accessibility ?? "").toString());
    core.setOutput("issues-count", issuesCount.toString());
    core.setOutput("critical-count", criticalCount.toString());
    core.setOutput("report-url", reportUrl);
    core.setOutput("result-json", JSON.stringify(rawResult));

    // Log summary
    core.info("--- Audit Results ---");
    core.info(`Job ID: ${jobId}`);
    core.info(`Overall Score: ${overallScore ?? "N/A"}`);
    core.info(`Issues: ${issuesCount} (${criticalCount} critical)`);
    if (visibilityNote) core.info(visibilityNote);
    core.info(`Report: ${reportUrl}`);

    // Write Job Summary (core.summary) + optional SARIF upload (DEVX-04 D-15/D-16).
    await runSummary({
      findings: issues as AuditFinding[],
      score: overallScore ?? 0,
      auditId: jobId,
      url,
      uploadSarif: uploadSarifInput,
    });

    if (visibilityNote) await core.summary.addRaw("\n" + visibilityNote + "\n").write();
    if (changes) await core.summary.addRaw("\n" + changes.markdown + "\n").write();

    await reportScoreComparison(comparison, config.failOnRegression);

    // Post PR comment (if in PR context and enabled)
    if (isPullRequest() && config.commentOnPr && githubToken) {
      core.info("Posting PR comment...");

      const auditResult: AuditResult = {
        url,
        mode: config.mode,
        jobId,
        scores: measured,
        issues,
        reportUrl,
      };

      const commentBody = formatComment(
        auditResult,
        comparison,
        {
          thresholds: config.thresholds,
          failOnCritical: config.failOnCritical || Boolean(criticalFailure),
          failOnRegression: config.failOnRegression,
          regressionThreshold: config.regressionThreshold,
        },
        // A comparison never runs on a restricted view, so only one of these is set.
        changes?.markdown ?? (visibilityNote && `> **Note:** ${visibilityNote}`),
      );

      try {
        const octokit = github.getOctokit(githubToken);
        const existingId = await findExistingComment(octokit, github.context);

        if (existingId && config.updateExistingComment) {
          await updateComment(octokit, github.context, existingId, commentBody);
          core.info(`Updated existing PR comment (id: ${existingId})`);
        } else {
          const commentId = await postComment(octokit, github.context, commentBody);
          core.info(`Posted new PR comment (id: ${commentId})`);
        }
      } catch (commentError) {
        // Don't fail the action if comment fails
        core.warning(`Failed to post PR comment: ${commentError}`);
      }
    } else if (isPullRequest() && config.commentOnPr && !githubToken) {
      core.warning(
        "PR comment enabled but no github-token provided. Skipping comment."
      );
    }

    // Check thresholds
    const thresholdCheck = checkThresholds(
      scores,
      config,
      criticalCount,
      comparison,
      criticalFailure,
    );

    // Log warnings
    for (const warning of thresholdCheck.warnings) {
      core.warning(warning);
    }

    if (!thresholdCheck.pass) {
      const message = thresholdCheck.failures.join("; ");
      core.setFailed(`Audit failed threshold checks: ${message}`);
      return;
    }

    if (!comparison || !canUseScores(comparison, engineVersion, config.failOnRegression, update, updateBaselineInput)) return;

    // Never replace a known baseline with evidence from a failed gate.
    if (update) {
      const evidence = updatedFindings(recorded, current, cliResult.metadata);
      saveBaseline(config.baselineFile, url, measured, issuesCount, { ...evidence, mode: config.mode }, engineVersion);
      core.info("Commit the updated baseline to persist it.");
    }

    if (!comparison.skippedReason && (!config.failOnRegression || !comparison.isNewPage)) {
      core.info("All threshold checks passed");
    }
  } catch (error) {
    if (error instanceof Error) {
      core.setFailed(error.message);
    } else {
      core.setFailed(`An unexpected error occurred: ${error}`);
    }
  }
}

run();
