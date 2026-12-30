// The job-level alias is not a measurement. Only the manifest identifies the engine.
export const measuredEngine = {
  engine_version: "latest",
  metadata: {
    scanManifest: {
      version: 1, engineVersion: "5.1.0", rulesetVersion: "1.0.0",
      mode: "standard", partial: false, cache: "fresh",
      requested: ["accessibility"], completed: ["accessibility"], skipped: [],
      advanced: [], advancedCompleted: [], advancedSkipped: [],
    },
  },
};
