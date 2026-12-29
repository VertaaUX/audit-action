/**
 * Config module for VertaaUX GitHub Action
 * Handles .vertaaux.yml configuration file parsing and merging
 */

/* eslint-disable security/detect-non-literal-fs-filename -- config paths are constrained to .vertaaux.yml / .vertaaux.yaml or an explicit user-supplied configFile, and baseline paths are validated by validateBaselineFile() */

import * as fs from "fs";
import * as path from "path";
import * as core from "@actions/core";
import * as yaml from "yaml";

import { readFileNoFollow, resolveInsideCheckout } from "./lib/checkout-path.js";

export interface ThresholdConfig {
  overall?: number;
  usability?: number;
  accessibility?: number;
  clarity?: number;
}

export interface FileConfig {
  version?: number;
  threshold?: number;
  thresholds?: ThresholdConfig;
  fail_on_critical?: boolean;
  fail_on_regression?: boolean;
  regression_threshold?: number;
  comment_on_pr?: boolean;
  update_existing_comment?: boolean;
  baseline_file?: string;
  update_baseline_on_main?: boolean;
  mode?: string;
}

export interface ActionInputs {
  threshold?: string;
  thresholds?: string;
  failOnCritical?: string;
  failOnRegression?: string;
  commentOnPr?: string;
  updateBaseline?: string;
  baselineFile?: string;
  configFile?: string;
  mode?: string;
}

export interface MergedConfig {
  thresholds: ThresholdConfig;
  failOnCritical: boolean;
  failOnRegression: boolean;
  regressionThreshold: number;
  commentOnPr: boolean;
  updateExistingComment: boolean;
  baselineFile: string;
  updateBaselineOnMain: boolean;
  mode: string;
}

const DEFAULT_CONFIG_PATH = ".vertaaux.yml";
const DEFAULT_BASELINE_PATH = ".vertaaux-baseline.json";

export const BASELINE_BASENAME_PATTERN = /^[A-Za-z0-9._-]+\.json$/;
export const CONFIG_BASENAME_PATTERN = /^[A-Za-z0-9._-]+\.(yml|yaml)$/;

/**
 * Reject absolute paths, `..` traversal, and basenames that don't match
 * the supplied pattern. Returns the normalized relative path on success.
 *
 * Shared helper for `validateBaselineFile` (write-side, .json) and
 * `validateConfigFile` (read-side, .yml/.yaml). Both prevent CWE-22 by
 * keeping action-input paths inside the repository checkout.
 */
function validateRelativePath(
  input: string,
  source: string,
  basenamePattern: RegExp,
  basenameHint: string
): string {
  if (path.isAbsolute(input)) {
    throw new Error(
      `${source} must be a relative path within the repository (got absolute path)`
    );
  }

  const normalized = path.normalize(input);

  if (path.isAbsolute(normalized)) {
    throw new Error(
      `${source} must be a relative path within the repository`
    );
  }

  const segments = normalized.split(path.sep);
  if (segments.includes("..")) {
    throw new Error(
      `${source} must not traverse outside the repository (".." segment rejected)`
    );
  }

  if (!basenamePattern.test(path.basename(normalized))) {
    throw new Error(
      `${source} must ${basenameHint} and contain only [A-Za-z0-9._-] characters`
    );
  }

  return normalized;
}

/**
 * Validate a baseline-file path supplied via action input or .vertaaux.yml.
 *
 * Reject absolute paths and `..` traversal so a workflow author cannot
 * direct the action's JSON write outside the repository checkout (CWE-22).
 * Also constrain the basename to a JSON file with safe characters so the
 * value can never be mistaken for, e.g., `.github/workflows/x.yml`.
 */
export function validateBaselineFile(input: string, source: string): string {
  return validateRelativePath(
    input,
    source,
    BASELINE_BASENAME_PATTERN,
    "end in .json"
  );
}

/**
 * Validate a config-file path supplied via the `config-file` action input.
 *
 * Reject absolute paths and `..` traversal so a workflow author cannot
 * direct the action's `fs.readFileSync` at sensitive runner paths like
 * `/proc/self/environ`, `~/.aws/credentials`, or repo-adjacent `.env`
 * files (CWE-22 read primitive). Constrain the basename to YAML files
 * so the input can't redirect to arbitrary file types.
 */
export function validateConfigFile(input: string, source: string): string {
  return validateRelativePath(
    input,
    source,
    CONFIG_BASENAME_PATTERN,
    "end in .yml or .yaml"
  );
}

/**
 * Resolve a config path against `process.cwd()` and assert the result stays
 * inside the repository checkout. Belt-and-braces guard for `loadConfig`,
 * mirroring the `resolveBaselinePath` pattern in `baseline.ts`.
 */
function resolveConfigPath(configPath: string): string {
  return resolveInsideCheckout(configPath, "config path", CONFIG_BASENAME_PATTERN);
}

// Default configuration values
const DEFAULTS: MergedConfig = {
  thresholds: {},
  failOnCritical: true,
  failOnRegression: false,
  regressionThreshold: 5,
  commentOnPr: true,
  updateExistingComment: true,
  baselineFile: DEFAULT_BASELINE_PATH,
  updateBaselineOnMain: true,
  mode: "basic",
};

const SCORE_KEYS = new Set(["overall", "usability", "accessibility", "clarity"]);

// The CLI and Action share .vertaaux.yml. Accept the CLI's VertaauxConfig
// fields as well, so a misspelled gate cannot silently become a no-op.
const FILE_KEYS = new Set([
  "version", "threshold", "thresholds", "fail_on_critical", "fail_on_regression",
  "regression_threshold", "comment_on_pr", "update_existing_comment",
  "baseline_file", "update_baseline_on_main", "mode",
  "$schema", "apiKey", "defaultUrl", "profile", "profiles", "output", "failOn",
  "baseline", "ci", "timeout", "interval",
]);

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseThreshold(value: unknown, source: string): number {
  const numeric = typeof value === "string" && /^(?:\d+|\d*\.\d+)$/.test(value.trim())
    ? Number(value)
    : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric) || numeric < 0 || numeric > 100) {
    throw new Error(`${source} must be a number from 0 to 100`);
  }
  return numeric;
}

function readThresholds(value: unknown): ThresholdConfig {
  if (!isMapping(value) || Object.keys(value).some((key) => !SCORE_KEYS.has(key))) {
    throw new Error("thresholds must map overall, usability, accessibility or clarity to scores");
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, score]) => [key, parseThreshold(score, `${key} threshold`)])
  );
}

// Never include parser diagnostics or user-provided YAML in workflow logs.
function parseDocument(input: string, source: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    const document = yaml.parseDocument(input);
    if (document.errors.length || document.warnings.length) throw new Error();
    parsed = document.toJS();
  } catch {
    throw new Error(`Failed to parse ${source}`);
  }
  if (!isMapping(parsed)) throw new Error(`${source} must be a YAML mapping`);
  return parsed;
}

/** Missing auto-discovered files use defaults. An explicit path is required to exist. */
export function loadConfig(configPath?: string): FileConfig {
  // Layer 1: validate user-supplied path. The default paths are constants
  // and don't need this; only an explicit `config-file` input does.
  const validatedConfigPath = configPath
    ? validateConfigFile(configPath, "config-file input")
    : undefined;

  const paths = validatedConfigPath
    ? [validatedConfigPath]
    : [DEFAULT_CONFIG_PATH, ".vertaaux.yaml"];

  for (const tryPath of paths) {
    // Layer 2: belt-and-braces. Even if Layer 1 is bypassed (or the call
    // site changes in the future), reject anything that resolves outside
    // the repository checkout.
    const resolvedPath = resolveConfigPath(tryPath);

    if (!fs.existsSync(resolvedPath)) continue;
    const parsed = parseDocument(readFileNoFollow(resolvedPath), `config file at ${resolvedPath}`);
    if (Object.keys(parsed).some((key) => !FILE_KEYS.has(key))) {
      throw new Error("Unknown config setting. Check Action and CLI field names.");
    }
    core.debug(`Loaded config from: ${resolvedPath}`);
    return parsed;
  }

  if (validatedConfigPath) throw new Error("Requested config-file was not found");
  core.debug("No config file found, using defaults");
  return {};
}

function booleanSetting(value: unknown, name: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && /^(true|false)$/i.test(value)) {
    return value.toLowerCase() === "true";
  }
  throw new Error(`${name} must be true or false`);
}

/**
 * Merge config file with action inputs
 * Action inputs take precedence over config file
 * Config file takes precedence over defaults
 */
export function mergeConfig(
  fileConfig: FileConfig,
  inputs: ActionInputs
): MergedConfig {
  // .vertaaux.yml may also contain CLI settings. Read only the Action fields.
  const thresholds = fileConfig.thresholds === undefined
    ? {}
    : readThresholds(fileConfig.thresholds);
  if (fileConfig.threshold !== undefined) {
    if (thresholds.overall !== undefined) {
      throw new Error("Use either threshold or thresholds.overall in the config file");
    }
    thresholds.overall = parseThreshold(fileConfig.threshold, "threshold");
  }
  if (inputs.threshold) thresholds.overall = parseThreshold(inputs.threshold, "threshold input");
  if (inputs.thresholds) {
    Object.assign(thresholds, readThresholds(parseDocument(inputs.thresholds, "thresholds input")));
  }

  const config: MergedConfig = {
    ...DEFAULTS,
    thresholds,
    failOnCritical: booleanSetting(
      inputs.failOnCritical || fileConfig.fail_on_critical,
      "fail-on-critical",
      DEFAULTS.failOnCritical
    ),
    failOnRegression: booleanSetting(
      inputs.failOnRegression || fileConfig.fail_on_regression,
      "fail-on-regression",
      DEFAULTS.failOnRegression
    ),
    commentOnPr: booleanSetting(
      inputs.commentOnPr || fileConfig.comment_on_pr,
      "comment-on-pr",
      DEFAULTS.commentOnPr
    ),
    updateExistingComment: booleanSetting(
      fileConfig.update_existing_comment,
      "update_existing_comment",
      DEFAULTS.updateExistingComment
    ),
    updateBaselineOnMain: booleanSetting(
      inputs.updateBaseline || fileConfig.update_baseline_on_main,
      "update-baseline",
      DEFAULTS.updateBaselineOnMain
    ),
    regressionThreshold: fileConfig.regression_threshold === undefined
      ? DEFAULTS.regressionThreshold
      : parseThreshold(fileConfig.regression_threshold, "regression_threshold"),
    mode: inputs.mode || fileConfig.mode || DEFAULTS.mode,
  };
  if (fileConfig.baseline_file !== undefined) {
    if (typeof fileConfig.baseline_file !== "string") throw new Error("baseline_file must be a path");
    config.baselineFile = validateBaselineFile(fileConfig.baseline_file, "baseline_file (config)");
  }
  if (inputs.baselineFile) {
    config.baselineFile = validateBaselineFile(
      inputs.baselineFile,
      "baseline-file input"
    );
  }

  return config;
}

/**
 * Validate thresholds are in valid range
 */
export function validateConfig(config: MergedConfig): string[] {
  const errors: string[] = [];

  const validateThreshold = (name: string, value: number | undefined) => {
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 100)) {
      errors.push(`${name} threshold must be between 0 and 100`);
    }
  };

  for (const [key, score] of Object.entries(config.thresholds)) validateThreshold(key, score);
  validateThreshold("regression", config.regressionThreshold);

  return errors;
}
