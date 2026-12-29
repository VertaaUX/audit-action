/**
 * SARIF 2.1.0 emitter for VertaaUX GitHub Action (DEVX-04 D-15).
 *
 * Builds a minimum-viable SARIF 2.1.0 document from audit findings and
 * writes it to ${RUNNER_TEMP}/vertaa-findings.sarif.
 *
 * T-140-04 mitigation: output path is runner-controlled (RUNNER_TEMP),
 * not action-input-controlled. Path constructed via path.join.
 */

import path from "node:path";
import { writeFile } from "node:fs/promises";

// Local severity union matching lib/audit/severity.ts (Phase 137 VOICE-02).
// Inlined here because action/tsconfig.json uses rootDir=./src and cannot
// reach outside the action package at compile time.
type Severity = "critical" | "high" | "medium" | "low" | "info";

// RESEARCH Pattern 5 severity -> SARIF level mapping.
const SEVERITY_TO_SARIF_LEVEL: Record<Severity, "error" | "warning" | "note" | "none"> = {
  critical: "error",
  high: "error",
  medium: "warning",
  low: "note",
  info: "none",
};

export interface AuditFinding {
  id?: string;
  severity: string;
  title?: string;
  description?: string;
  url?: string;
  category?: string;
}

interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
}

interface SarifResult {
  ruleId: string;
  level: "error" | "warning" | "note" | "none";
  message: { text: string };
  locations?: Array<{ physicalLocation: { artifactLocation: { uri: string } } }>;
}

export interface SarifLog {
  version: "2.1.0";
  $schema: string;
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: SarifRule[];
      };
    };
    results: SarifResult[];
  }>;
}

function toSarifLevel(severity: string): "error" | "warning" | "note" | "none" {
  const normalized = severity.toLowerCase();
  // Explicit switch avoids generic object injection sink (security/detect-object-injection).
  switch (normalized) {
    case "critical": return "error";
    case "high": return "error";
    case "medium": return "warning";
    case "low": return "note";
    default: return "none";
  }
}

/**
 * Build a SARIF 2.1.0 document from an array of audit findings.
 */
export function buildSarif(
  findings: AuditFinding[],
  opts: { toolVersion?: string } = {},
): SarifLog {
  const toolVersion = opts.toolVersion ?? "1.0.0";

  const rules: SarifRule[] = findings.map((finding, index) => {
    const ruleId = finding.id ?? `vertaaux-finding-${index}`;
    return {
      id: ruleId,
      name: finding.category ?? "ux-finding",
      shortDescription: {
        text: finding.title ?? finding.description ?? ruleId,
      },
    };
  });

  const results: SarifResult[] = findings.map((finding, index) => {
    const ruleId = finding.id ?? `vertaaux-finding-${index}`;
    const level = toSarifLevel(finding.severity);
    const messageText = finding.title ?? finding.description ?? ruleId;

    const result: SarifResult = {
      ruleId,
      level,
      message: { text: messageText },
    };

    if (finding.url) {
      result.locations = [
        { physicalLocation: { artifactLocation: { uri: finding.url } } },
      ];
    }

    return result;
  });

  return {
    version: "2.1.0",
    $schema:
      "https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-2.1.0-errata01.json",
    runs: [
      {
        tool: {
          driver: {
            name: "VertaaUX",
            version: toolVersion,
            informationUri: "https://vertaaux.ai",
            rules,
          },
        },
        results,
      },
    ],
  };
}

/**
 * Serialize a SarifLog to disk.
 *
 * Default path: ${RUNNER_TEMP}/vertaa-findings.sarif
 * T-140-04: path is runner-controlled, not action-input-controlled.
 */
export async function writeSarifFile(
  sarifOrFindings: SarifLog | AuditFinding[],
  customPath?: string,
): Promise<string> {
  const sarif = Array.isArray(sarifOrFindings)
    ? buildSarif(sarifOrFindings)
    : sarifOrFindings;

  const targetPath =
    customPath ??
    path.join(process.env.RUNNER_TEMP ?? "/tmp", "vertaa-findings.sarif");

  await writeFile(targetPath, JSON.stringify(sarif));

  return targetPath;
}
