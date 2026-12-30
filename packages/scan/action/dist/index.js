// src/action-entry.ts
import { appendFileSync as appendFileSync3 } from "node:fs";

// src/action-io.ts
import { isAbsolute, join } from "node:path";
function readActionInput(env, name) {
  const raw = env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`];
  const trimmed = raw?.trim();
  return trimmed ? trimmed : void 0;
}
function actionFlagIsTrue(value) {
  return value !== void 0 && /^(true|1|yes)$/i.test(value);
}
function isShadowMode(mode) {
  return mode === "shadow-score" || mode === "shadow-backfill" || mode === "shadow-report";
}
function buildShadowActionArgv(env) {
  const mode = env.input("mode") ?? "";
  const argv = [mode];
  argv.push("--repo", env.input("repo-path") ?? env.workspace ?? ".");
  const dataDir = env.input("data-dir");
  if (dataDir !== void 0) argv.push("--data-dir", dataDir);
  const githubRepo = env.input("github-repo");
  if (githubRepo !== void 0) argv.push("--github-repo", githubRepo);
  const integrationBranch = env.input("integration-branch");
  if (integrationBranch !== void 0) argv.push("--integration-branch", integrationBranch);
  for (const flag of ["threshold", "bootstrap-days", "max-prs", "horizon-days", "window-days"]) {
    const value = env.input(flag);
    if (value !== void 0) argv.push(`--${flag}`, value);
  }
  return { argv };
}
function buildActionArgv(env) {
  const mode = env.input("mode") ?? "";
  const argv = [mode];
  const repo = env.input("repo-path") ?? env.workspace ?? ".";
  argv.push("--repo", repo);
  const integrationBranch = env.input("integration-branch");
  if (integrationBranch !== void 0) argv.push("--integration-branch", integrationBranch);
  const prNumber = env.input("pr-number");
  if (prNumber !== void 0) argv.push("--pr", prNumber);
  const prUrl = env.input("pr-url");
  if (prUrl !== void 0) argv.push("--pr-url", prUrl);
  const githubRepo = env.input("github-repo");
  if (githubRepo !== void 0) argv.push("--github-repo", githubRepo);
  const asOf = env.input("as-of");
  if (asOf !== void 0) argv.push("--as-of", asOf);
  const horizons = env.input("horizons");
  if (horizons !== void 0) argv.push("--horizons", horizons);
  const baseRef = env.input("base-ref");
  if (baseRef !== void 0) argv.push("--base-ref", baseRef);
  if (mode === "report") {
    for (const [input, flag] of [["lookback-days", "--lookback-days"], ["report-max-prs", "--max-prs"], ["state-dir", "--state-dir"], ["attribution-config", "--attribution-config"]]) {
      const value = env.input(input);
      if (value !== void 0) argv.push(flag, value);
    }
    if (env.input("state-dir") === void 0) argv.push("--no-state");
  }
  if (actionFlagIsTrue(env.input("no-links"))) argv.push("--no-links");
  if (actionFlagIsTrue(env.input("offline"))) argv.push("--offline");
  if (actionFlagIsTrue(env.input("debug"))) argv.push("--debug");
  const requestedOut = env.input("output-path") ?? (mode === "report" ? "arbiter-report.json" : "hokusai-scan-output.jsonl");
  const outputPath = isAbsolute(requestedOut) ? requestedOut : join(env.runnerTemp ?? ".", requestedOut);
  argv.push("--out", outputPath);
  return { argv, outputPath };
}

// src/cli-core.ts
import { existsSync as existsSync16, mkdirSync as mkdirSync11, mkdtempSync as mkdtempSync4, readFileSync as readFileSync18, rmSync as rmSync7, statSync as statSync4, writeFileSync as writeFileSync13 } from "node:fs";
import { dirname as dirname6, join as join23, resolve as resolve10 } from "node:path";
import { tmpdir as tmpdir4 } from "node:os";
import { parseArgs as parseArgs8 } from "node:util";

// ../core/src/outcome.ts
var OUTCOME_REPORT_KEYS = [
  "schemaVersion",
  "correlationId",
  "recommendedModel",
  "actualModel",
  "recommendationAccepted",
  "completionStatus",
  "userRating",
  "latencyBucket",
  "costBucket",
  "tokenBucket",
  "build",
  "test",
  "notes",
  "extensions"
];
var BUILD_SUMMARY_KEYS = [
  "status",
  "failures"
];
var TEST_SUMMARY_KEYS = [
  "status",
  "failures"
];
var OUTCOME_EXTENSION_KEYS = [
  "version",
  "data"
];
var OUTCOME_REPORT_KEY_SET = new Set(OUTCOME_REPORT_KEYS);
var BUILD_SUMMARY_KEY_SET = new Set(BUILD_SUMMARY_KEYS);
var TEST_SUMMARY_KEY_SET = new Set(TEST_SUMMARY_KEYS);
var OUTCOME_EXTENSION_KEY_SET = new Set(OUTCOME_EXTENSION_KEYS);

// ../core/src/model-registry.ts
var ANTHROPIC_MODELS = [
  {
    provider: "anthropic",
    id: "claude-opus-4-8",
    family: "claude",
    aliases: ["opus", "claude-opus", "anthropic/claude-opus-4.8"],
    capabilities: ["reasoning", "streaming", "tool-use"],
    available: true
  },
  {
    provider: "anthropic",
    id: "claude-sonnet-4-6",
    family: "claude",
    aliases: ["sonnet", "claude-sonnet", "anthropic/claude-sonnet-4.6"],
    capabilities: ["reasoning", "streaming", "tool-use"],
    available: true,
    default: true
  },
  {
    provider: "anthropic",
    id: "claude-haiku-4-5-20251001",
    family: "claude",
    aliases: ["haiku", "claude-haiku"],
    capabilities: ["streaming", "tool-use"],
    available: true
  }
];
var OPENROUTER_PRIORITY_MODELS = [
  {
    provider: "deepseek",
    id: "deepseek-r1",
    family: "deepseek",
    aliases: ["deepseek/deepseek-r1"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "deepseek",
    id: "deepseek-v3",
    family: "deepseek",
    aliases: ["deepseek/deepseek-chat-v3"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "deepseek",
    id: "deepseek-coder-v2",
    family: "deepseek",
    aliases: ["deepseek/deepseek-coder-v2-instruct"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "qwen",
    id: "qwen-2.5-coder-32b",
    family: "qwen",
    aliases: ["qwen/qwen-2.5-coder-32b-instruct", "qwen2.5-coder-32b"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "qwen",
    id: "qwen-3-coder",
    family: "qwen",
    aliases: ["qwen/qwen3-coder"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "qwen",
    id: "qwen-3-235b",
    family: "qwen",
    aliases: ["qwen/qwen3-235b-a22b-instruct"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "qwen",
    id: "qwen-2.5-72b",
    family: "qwen",
    aliases: ["qwen/qwen-2.5-72b-instruct"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "moonshotai",
    id: "kimi-k2",
    family: "kimi",
    aliases: ["moonshotai/kimi-k2"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "moonshotai",
    id: "kimi-k2.7-code",
    family: "kimi",
    aliases: ["moonshotai/kimi-k2.7-code"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "moonshotai",
    id: "kimi-k2-thinking",
    family: "kimi",
    aliases: ["moonshotai/kimi-k2-thinking"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "z-ai",
    id: "glm-5.2",
    family: "glm",
    aliases: ["z-ai/glm-5.2"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "google",
    id: "gemini-2.5-pro",
    family: "gemini",
    aliases: ["google/gemini-2.5-pro"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "google",
    id: "gemini-2.5-flash",
    family: "gemini",
    aliases: ["google/gemini-2.5-flash"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "google",
    id: "gemini-2.0-flash",
    family: "gemini",
    aliases: ["google/gemini-2.0-flash-001"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "meta",
    id: "llama-3.3-70b",
    family: "llama",
    aliases: ["meta-llama/llama-3.3-70b-instruct"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "meta",
    id: "llama-4-maverick",
    family: "llama",
    aliases: ["meta-llama/llama-4-maverick"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "meta",
    id: "llama-4-scout",
    family: "llama",
    aliases: ["meta-llama/llama-4-scout"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "mistralai",
    id: "mistral-large-2",
    family: "mistral",
    aliases: ["mistralai/mistral-large-2411"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "mistralai",
    id: "mistral-medium-3",
    family: "mistral",
    aliases: ["mistralai/mistral-medium-3"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "mistralai",
    id: "devstral-small",
    family: "mistral",
    aliases: ["mistralai/devstral-small"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "mistralai",
    id: "devstral-medium",
    family: "mistral",
    aliases: ["mistralai/devstral-medium"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "x-ai",
    id: "grok-code-fast",
    family: "grok",
    aliases: ["x-ai/grok-code-fast-1"],
    capabilities: ["tool-use"],
    available: true
  }
];
var PRIORITY_MODELS = [
  {
    provider: "anthropic",
    id: "claude-opus-4-8",
    family: "claude",
    aliases: ["anthropic/claude-opus-4.8"],
    capabilities: ["reasoning", "streaming", "tool-use"],
    available: true
  },
  {
    provider: "anthropic",
    id: "claude-opus-4-7",
    family: "claude",
    aliases: ["anthropic/claude-opus-4.7"],
    capabilities: ["reasoning", "streaming", "tool-use"],
    available: true
  },
  {
    provider: "anthropic",
    id: "claude-sonnet-5",
    family: "claude",
    aliases: ["anthropic/claude-sonnet-5"],
    capabilities: ["reasoning", "streaming", "tool-use"],
    available: true
  },
  {
    provider: "anthropic",
    id: "claude-sonnet-4-6",
    family: "claude",
    aliases: ["anthropic/claude-sonnet-4.6"],
    capabilities: ["reasoning", "streaming", "tool-use"],
    available: true
  },
  {
    provider: "anthropic",
    id: "claude-haiku-4-5",
    family: "claude",
    aliases: ["anthropic/claude-haiku-4.5"],
    capabilities: ["streaming", "tool-use"],
    available: true
  },
  {
    provider: "anthropic",
    id: "claude-fable-5",
    family: "claude",
    aliases: ["anthropic/claude-fable-5"],
    capabilities: ["reasoning", "streaming", "tool-use"],
    available: true
  },
  {
    provider: "openai",
    id: "gpt-5.5",
    family: "gpt",
    aliases: ["openai/gpt-5.5"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "openai",
    id: "gpt-5",
    family: "gpt",
    aliases: ["openai/gpt-5"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "openai",
    id: "gpt-5-mini",
    family: "gpt",
    aliases: ["openai/gpt-5-mini"],
    capabilities: ["reasoning", "tool-use"],
    available: true
  },
  {
    provider: "openai",
    id: "gpt-4.1",
    family: "gpt",
    aliases: ["openai/gpt-4.1"],
    capabilities: ["tool-use"],
    available: true
  },
  {
    provider: "openai",
    id: "o3-mini",
    family: "gpt",
    aliases: ["openai/o3-mini"],
    capabilities: ["reasoning", "tool-use"],
    available: false
  },
  ...OPENROUTER_PRIORITY_MODELS
];

// ../core/src/config.ts
var DEFAULT_ALLOWLIST = ANTHROPIC_MODELS.map((model) => model.id);

// ../core/src/task-packet.ts
var TASK_PACKET_KEYS = [
  "schemaVersion",
  "userIntent",
  "taskFamily",
  "reasoningDepth",
  "repositoryScale",
  "languageSignals",
  "frameworkSignals",
  "availableTools",
  "constraints",
  "modelConstraints",
  "providerConstraints"
];
var TASK_PACKET_KEY_SET = new Set(TASK_PACKET_KEYS);

// ../core/src/task-signals.ts
var LANGUAGE_BY_EXTENSION = {
  c: "C",
  cc: "C++",
  cpp: "C++",
  cs: "C#",
  css: "CSS",
  go: "Go",
  h: "C/C++ Headers",
  hpp: "C/C++ Headers",
  html: "HTML",
  java: "Java",
  js: "JavaScript",
  jsx: "JavaScript",
  kt: "Kotlin",
  kts: "Kotlin",
  md: "Markdown",
  mjs: "JavaScript",
  php: "PHP",
  py: "Python",
  rb: "Ruby",
  rs: "Rust",
  sh: "Shell",
  sql: "SQL",
  swift: "Swift",
  ts: "TypeScript",
  tsx: "TypeScript",
  yaml: "YAML",
  yml: "YAML"
};
var FAMILY_KEYWORDS = [
  {
    family: "migration",
    patterns: [/\bmigrat(?:e|ion|ing)\b/i, /\balembic\b/i, /\bbackfill\b/i]
  },
  {
    family: "infra",
    patterns: [/\binfra(?:structure)?\b/i, /\bci\b/i, /\bdeploy(?:ment)?\b/i, /\bterraform\b/i]
  },
  {
    family: "docs",
    patterns: [/\bdocs?\b/i, /\breadme\b/i, /\bdocumentation\b/i]
  },
  {
    family: "test",
    patterns: [/\btests?\b/i, /\bvitest\b/i, /\bjest\b/i, /\bcypress\b/i]
  },
  {
    family: "refactor",
    patterns: [/\brefactor\b/i, /\brename\b/i, /\brestructure\b/i, /\bcleanup\b/i]
  },
  {
    family: "feature",
    patterns: [/\bfeature\b/i, /\bimplement\b/i, /\badd support\b/i, /\bsupport\b/i, /\benable\b/i]
  },
  {
    family: "bug",
    patterns: [
      /\bbug\b/i,
      /\bregression\b/i,
      /\bbroken\b/i,
      /\bfailing\b/i,
      /\bfix(?:e[sd])?\b.{0,24}\b(?:bug|regression|failure|crash|timeout)\b/i
    ]
  }
];
var INVESTIGATION_PATTERNS = [/\binvestigat(?:e|ion)\b/i, /\banaly[sz]e\b/i, /\bdebug\b/i];
var DEEP_REASONING_PATTERNS = [
  /\binvestigat(?:e|ion)\b/i,
  /\banaly[sz]e\b/i,
  /\bdeep(?:ly)?\b/i,
  /\broot cause\b/i,
  /\bcompare\b/i
];
function normalizeText(text) {
  return text.trim().toLowerCase();
}
function classifyTaskFamily(input) {
  const haystack = [input.text, ...input.hints ?? []].join("\n");
  const matches2 = /* @__PURE__ */ new Set();
  for (const entry2 of FAMILY_KEYWORDS) {
    if (entry2.patterns.some((pattern) => pattern.test(haystack))) {
      matches2.add(entry2.family === "bug" ? "bugfix" : entry2.family);
    }
  }
  if (matches2.size > 1) {
    return "mixed";
  }
  if (matches2.size === 1) {
    return [...matches2][0];
  }
  if (INVESTIGATION_PATTERNS.some((pattern) => pattern.test(haystack))) {
    return "investigation";
  }
  return "chore";
}
function inferReasoningDepth(input) {
  if (input.reasoningDepth) {
    return input.reasoningDepth;
  }
  const normalized = normalizeText(input.text);
  if (normalized.length > 0 && normalized.length < 40) {
    return "shallow";
  }
  if (DEEP_REASONING_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return "deep";
  }
  return "standard";
}
function bucketRepositoryScale(fileCount) {
  if (typeof fileCount !== "number" || !Number.isFinite(fileCount) || fileCount < 0) {
    return void 0;
  }
  if (fileCount < 100) {
    return "small";
  }
  if (fileCount < 1e3) {
    return "medium";
  }
  if (fileCount < 1e4) {
    return "large";
  }
  return "xlarge";
}
function summarizeLanguageSignals(extensionCounts) {
  const languages = /* @__PURE__ */ new Set();
  for (const [extension, count] of Object.entries(extensionCounts)) {
    if (typeof count !== "number" || count <= 0) {
      continue;
    }
    const normalized = extension.replace(/^\./, "").toLowerCase();
    const language = LANGUAGE_BY_EXTENSION[normalized];
    if (language) {
      languages.add(language);
    }
  }
  return [...languages].sort((left, right) => left.localeCompare(right));
}

// ../core/src/contribution/descriptor-types.ts
var HOKUSAI_TASK_TYPES = [
  "bugfix",
  "feature",
  "refactor",
  "infra",
  "tests",
  "migration",
  "docs",
  "unknown"
];
var HOKUSAI_LANGUAGES = [
  "python",
  "typescript",
  "javascript",
  "go",
  "rust",
  "java",
  "bash",
  "multi",
  "unknown"
];
var HOKUSAI_DOMAINS = [
  "backend",
  "frontend",
  "fullstack",
  "devops",
  "data",
  "ml",
  "mobile",
  "unknown"
];
var HOKUSAI_REPO_SIZE_BUCKETS = [
  "small",
  "medium",
  "large",
  "xlarge"
];
var HOKUSAI_FILES_TOUCHED_BUCKETS = [
  "1",
  "2_5",
  "6_15",
  "16_plus"
];
var HOKUSAI_DESCRIPTION_LENGTH_BUCKETS = [
  "short",
  "medium",
  "long"
];
var HOKUSAI_RISK_LEVELS = ["low", "medium", "high"];

// ../core/src/candidate-features.ts
var CANDIDATE_FEATURES_SCHEMA_VERSION = "candidate_features/v1";
var CANDIDATE_FEATURE_DEFINITIONS = Object.freeze({
  // Shape — checkout/PR diff measurements.
  files_touched: {
    group: "shape",
    kind: "integer",
    minimum: 0,
    description: "Number of files changed by the candidate.",
    nullMeaning: "The candidate diff could not be enumerated.",
    source: "Wavemill DifficultySignals.filesTouched."
  },
  lines_added: {
    group: "shape",
    kind: "integer",
    minimum: 0,
    description: "Number of added lines in the candidate diff.",
    nullMeaning: "Directional diff statistics were unavailable.",
    source: "PR additions or git numstat additions."
  },
  lines_deleted: {
    group: "shape",
    kind: "integer",
    minimum: 0,
    description: "Number of deleted lines in the candidate diff.",
    nullMeaning: "Directional diff statistics were unavailable.",
    source: "PR deletions or git numstat deletions."
  },
  loc_touched: {
    group: "shape",
    kind: "integer",
    minimum: 0,
    description: "Total added plus deleted lines in the candidate diff.",
    nullMeaning: "The candidate diff could not be measured.",
    source: "Wavemill DifficultySignals.locTouched."
  },
  dependency_depth: {
    group: "shape",
    kind: "integer",
    minimum: 0,
    description: "Maximum dependency-graph depth reached by changed modules.",
    nullMeaning: "No supported dependency graph could be derived.",
    source: "Wavemill DifficultySignals.dependencyDepth."
  },
  module_hotspot_score: {
    group: "shape",
    kind: "number",
    minimum: 0,
    maximum: 100,
    description: "Repository-history hotspot score for changed modules.",
    nullMeaning: "Sufficient repository history was unavailable.",
    source: "Wavemill DifficultySignals.moduleHotspotScore."
  },
  diff_uncertain: {
    group: "shape",
    kind: "boolean",
    description: "Whether diff parsing produced internally suspicious measurements.",
    nullMeaning: "No diff analysis was attempted.",
    source: "Wavemill DifficultySignals.diffUncertain."
  },
  // Static — tool results, never inferred from tool absence.
  type_errors: {
    group: "static",
    kind: "integer",
    minimum: 0,
    description: "Type-check errors reported for the candidate.",
    nullMeaning: "No supported type checker completed successfully.",
    source: "HOK-2806 static collector; legacy typecheckPassed is not an error count."
  },
  lint_errors: {
    group: "static",
    kind: "integer",
    minimum: 0,
    description: "Lint errors reported for the candidate.",
    nullMeaning: "No supported linter completed successfully.",
    source: "HOK-2806 static collector; legacy lintDelta is not an error count."
  },
  build_ok: {
    group: "static",
    kind: "boolean",
    description: "Whether the configured build completed successfully.",
    nullMeaning: "No build ran to a terminal result or collection failed.",
    source: "Wavemill CI/build checks; CiOutcome.ran must be true."
  },
  complexity_delta: {
    group: "static",
    kind: "number",
    description: "Candidate-minus-base change in the configured code-complexity metric.",
    nullMeaning: "No supported complexity analyzer completed on both revisions.",
    source: "HOK-2806 static collector."
  },
  // Test — test-diff and execution facts.
  tests_changed: {
    group: "test",
    kind: "boolean",
    description: "Whether the candidate adds or modifies test files.",
    nullMeaning: "Test files could not be classified from the diff.",
    source: "Wavemill TestsOutcome.added (which detects additions or modifications)."
  },
  test_pass_rate: {
    group: "test",
    kind: "number",
    minimum: 0,
    maximum: 1,
    description: "Fraction of executed tests that passed.",
    nullMeaning: "No supported test result completed with a measurable rate.",
    source: "Wavemill TestsOutcome.passRate."
  },
  test_runtime_seconds: {
    group: "test",
    kind: "number",
    minimum: 0,
    description: "Elapsed seconds for the candidate test execution.",
    nullMeaning: "Test runtime was not reported.",
    source: "Wavemill TestsOutcome.durationSeconds."
  },
  // Intent — exactly the established HokusaiTaskDescriptor vocabulary.
  task_type: {
    group: "intent",
    kind: "enum",
    values: HOKUSAI_TASK_TYPES,
    description: "Coarse category of the requested change.",
    nullMeaning: "No task category could be derived without guessing.",
    source: "SDK deriveTaskDescriptor and Wavemill TaskDescriptor.signals."
  },
  language: {
    group: "intent",
    kind: "enum",
    values: HOKUSAI_LANGUAGES,
    description: "Dominant implementation language category.",
    nullMeaning: "No supported dominant language could be derived.",
    source: "SDK deriveTaskDescriptor and repository language signals."
  },
  domain: {
    group: "intent",
    kind: "enum",
    values: HOKUSAI_DOMAINS,
    description: "Coarse product or engineering domain category.",
    nullMeaning: "No domain evidence was available; do not default to backend.",
    source: "Wavemill TaskDescriptor.signals.learned.domain."
  },
  complexity: {
    group: "intent",
    kind: "number",
    minimum: 0,
    maximum: 10,
    description: "Normalized estimated task complexity on the Hokusai 0\u201310 scale.",
    nullMeaning: "Complexity could not be derived without a fallback.",
    source: "SDK deriveTaskDescriptor and normalized Wavemill complexity."
  },
  repo_size_bucket: {
    group: "intent",
    kind: "enum",
    values: HOKUSAI_REPO_SIZE_BUCKETS,
    description: "Bucketed repository size.",
    nullMeaning: "Repository size could not be measured.",
    source: "SDK bucketRepositoryScale from repository file count."
  },
  files_touched_bucket: {
    group: "intent",
    kind: "enum",
    values: HOKUSAI_FILES_TOUCHED_BUCKETS,
    description: "Bucketed number of files changed by the candidate.",
    nullMeaning: "The candidate diff could not be enumerated.",
    source: "Existing HokusaiTaskDescriptor projection."
  },
  description_length_bucket: {
    group: "intent",
    kind: "enum",
    values: HOKUSAI_DESCRIPTION_LENGTH_BUCKETS,
    description: "Bucketed length of the locally inspected task description.",
    nullMeaning: "No task description was available to classify locally.",
    source: "Existing HokusaiTaskDescriptor projection."
  },
  is_greenfield: {
    group: "intent",
    kind: "boolean",
    description: "Whether the task creates a new subsystem rather than changing one.",
    nullMeaning: "The change kind could not be classified.",
    source: "Wavemill HeuristicSignals.is_greenfield."
  },
  is_migration: {
    group: "intent",
    kind: "boolean",
    description: "Whether the task includes a schema or data migration.",
    nullMeaning: "Migration intent could not be classified.",
    source: "Wavemill HeuristicSignals.has_migration."
  },
  requires_tests: {
    group: "intent",
    kind: "boolean",
    description: "Whether the task intent requires test work.",
    nullMeaning: "Test intent could not be classified.",
    source: "Wavemill HeuristicSignals.has_tests and task contract."
  },
  cross_service: {
    group: "intent",
    kind: "boolean",
    description: "Whether the task spans multiple services or repositories.",
    nullMeaning: "Service scope could not be classified.",
    source: "Wavemill HeuristicSignals.cross_service."
  },
  ui_heavy: {
    group: "intent",
    kind: "boolean",
    description: "Whether UI work is a substantial part of the task.",
    nullMeaning: "UI intent could not be classified.",
    source: "Wavemill HeuristicSignals.has_ui."
  },
  risk_level: {
    group: "intent",
    kind: "enum",
    values: HOKUSAI_RISK_LEVELS,
    description: "Coarse locally derived implementation-risk category.",
    nullMeaning: "Risk could not be classified from bounded derived signals.",
    source: "Existing HokusaiTaskDescriptor risk projection."
  },
  // Provenance — bounded pre-arbitration process facts, never identity.
  touched_out_of_scope_files: {
    group: "provenance",
    kind: "integer",
    minimum: 0,
    description: "Number of changed files outside the authoritative task scope.",
    nullMeaning: "No task scope authority existed or the scope guard errored.",
    source: "Wavemill ReviewScopeGuardResult.outOfScopePaths length."
  },
  human_intervention_count: {
    group: "provenance",
    kind: "integer",
    minimum: 0,
    description: "Number of recorded human interventions before arbitration.",
    nullMeaning: "Intervention collection was unavailable.",
    source: "Wavemill interventionCount/interventions."
  },
  review_rounds: {
    group: "provenance",
    kind: "integer",
    minimum: 0,
    description: "Number of distinct pre-arbitration human review rounds.",
    nullMeaning: "Review history was unavailable.",
    source: "Wavemill ReviewOutcome.rounds."
  },
  change_requests: {
    group: "provenance",
    kind: "integer",
    minimum: 0,
    description: "Number of pre-arbitration change-request reviews.",
    nullMeaning: "Review history was unavailable.",
    source: "Wavemill ReviewOutcome.changeRequests."
  },
  self_review_iterations: {
    group: "provenance",
    kind: "integer",
    minimum: 0,
    description: "Number of recorded automated self-review repair iterations.",
    nullMeaning: "Self-review iteration telemetry was unavailable.",
    source: "Wavemill ReviewOutcome.selfReviewIterations."
  },
  agent_iterations: {
    group: "provenance",
    kind: "integer",
    minimum: 0,
    description: "Number of recorded implementation iterations before arbitration.",
    nullMeaning: "Implementation iteration telemetry was unavailable.",
    source: "Wavemill ReworkOutcome.agentIterations."
  }
});
function fieldsForGroup(group) {
  return Object.freeze(
    Object.entries(CANDIDATE_FEATURE_DEFINITIONS).filter(([, definition]) => definition.group === group).map(([name]) => name)
  );
}
var CANDIDATE_FEATURE_SHAPE_FIELDS = fieldsForGroup("shape");
var CANDIDATE_FEATURE_STATIC_FIELDS = fieldsForGroup("static");
var CANDIDATE_FEATURE_TEST_FIELDS = fieldsForGroup("test");
var CANDIDATE_FEATURE_INTENT_FIELDS = fieldsForGroup("intent");
var CANDIDATE_FEATURE_PROVENANCE_FIELDS = fieldsForGroup("provenance");
var CANDIDATE_FEATURE_FIELDS = Object.freeze(
  Object.keys(CANDIDATE_FEATURE_DEFINITIONS)
);
function definitionJsonSchema(definition, nullable2) {
  let valueSchema;
  if (definition.kind === "enum") {
    valueSchema = { type: "string", enum: [...definition.values] };
  } else if (definition.kind === "boolean") {
    valueSchema = { type: "boolean" };
  } else {
    valueSchema = { type: definition.kind };
    if (definition.minimum !== void 0) {
      valueSchema.minimum = definition.minimum;
    }
    if (definition.maximum !== void 0) {
      valueSchema.maximum = definition.maximum;
    }
  }
  valueSchema.description = `${definition.description} Null means: ${definition.nullMeaning}`;
  return nullable2 ? { anyOf: [valueSchema, { type: "null" }] } : valueSchema;
}
var CANDIDATE_FEATURES_V1_JSON_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.hokus.ai/candidate_features/v1.json",
  title: "Hokusai candidate_features/v1",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", ...CANDIDATE_FEATURE_FIELDS],
  properties: {
    schema_version: {
      type: "string",
      const: CANDIDATE_FEATURES_SCHEMA_VERSION
    },
    ...Object.fromEntries(
      CANDIDATE_FEATURE_FIELDS.map((name) => [
        name,
        definitionJsonSchema(CANDIDATE_FEATURE_DEFINITIONS[name], true)
      ])
    )
  }
});
var CANDIDATE_FEATURE_FIELD_SET = new Set(CANDIDATE_FEATURE_FIELDS);
var CANDIDATE_FEATURE_WIRE_FIELD_SET = /* @__PURE__ */ new Set([
  "schema_version",
  ...CANDIDATE_FEATURE_FIELDS
]);
function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function fieldError(path4, message, code) {
  return { path: path4, message, code };
}
function validateFeatureValue(name, value) {
  if (value === null) {
    return void 0;
  }
  const definition = CANDIDATE_FEATURE_DEFINITIONS[name];
  if (definition.kind === "boolean") {
    return typeof value === "boolean" ? void 0 : fieldError(name, "Expected a boolean or null.", "invalid_type");
  }
  if (definition.kind === "enum") {
    if (typeof value !== "string") {
      return fieldError(
        name,
        "Expected a string enum value or null.",
        "invalid_type"
      );
    }
    return definition.values.includes(value) ? void 0 : fieldError(
      name,
      `Expected one of: ${definition.values.join(", ")}.`,
      "invalid_value"
    );
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fieldError(
      name,
      "Expected a finite number or null.",
      "invalid_type"
    );
  }
  if (definition.kind === "integer" && !Number.isInteger(value)) {
    return fieldError(name, "Expected an integer or null.", "invalid_type");
  }
  if (definition.minimum !== void 0 && value < definition.minimum) {
    return fieldError(
      name,
      `Expected a value greater than or equal to ${definition.minimum}.`,
      "invalid_value"
    );
  }
  if (definition.maximum !== void 0 && value > definition.maximum) {
    return fieldError(
      name,
      `Expected a value less than or equal to ${definition.maximum}.`,
      "invalid_value"
    );
  }
  return void 0;
}
function validateCandidateFeaturesV1(input) {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [
        fieldError(
          "$",
          "Candidate features must be a plain object.",
          "invalid_type"
        )
      ]
    };
  }
  const errors = [];
  for (const key of Object.keys(input)) {
    if (!CANDIDATE_FEATURE_WIRE_FIELD_SET.has(key)) {
      errors.push(
        fieldError(key, `Unknown candidate feature "${key}".`, "invalid_value")
      );
    }
  }
  if (!("schema_version" in input)) {
    errors.push(fieldError("schema_version", "Field is required.", "required"));
  } else if (input.schema_version !== CANDIDATE_FEATURES_SCHEMA_VERSION) {
    errors.push(
      fieldError(
        "schema_version",
        `Expected "${CANDIDATE_FEATURES_SCHEMA_VERSION}".`,
        typeof input.schema_version === "string" ? "invalid_value" : "invalid_type"
      )
    );
  }
  for (const name of CANDIDATE_FEATURE_FIELDS) {
    if (!(name in input)) {
      errors.push(fieldError(name, "Field is required.", "required"));
      continue;
    }
    const error = validateFeatureValue(name, input[name]);
    if (error) {
      errors.push(error);
    }
  }
  return errors.length === 0 ? { ok: true, value: input } : { ok: false, errors };
}
var CandidateFeaturesBuildError = class extends Error {
  errors;
  constructor(errors) {
    super(
      `Cannot build ${CANDIDATE_FEATURES_SCHEMA_VERSION}: ${errors.map((error) => `${error.path}: ${error.message}`).join("; ")}`
    );
    this.name = "CandidateFeaturesBuildError";
    this.errors = errors;
  }
};
function finalizeCandidateFeaturesV1(...projections) {
  const candidate = {
    schema_version: CANDIDATE_FEATURES_SCHEMA_VERSION
  };
  for (const name of CANDIDATE_FEATURE_FIELDS) {
    candidate[name] = null;
  }
  for (const projection of projections) {
    if (projection === void 0) {
      continue;
    }
    if (!isPlainObject(projection)) {
      throw new CandidateFeaturesBuildError([
        fieldError("$", "Projection must be a plain object.", "invalid_type")
      ]);
    }
    for (const [name, value] of Object.entries(projection)) {
      if (!CANDIDATE_FEATURE_FIELD_SET.has(name)) {
        throw new CandidateFeaturesBuildError([
          fieldError(
            name,
            `Unknown candidate feature "${name}".`,
            "invalid_value"
          )
        ]);
      }
      candidate[name] = value;
    }
  }
  const result2 = validateCandidateFeaturesV1(candidate);
  if (!result2.ok) {
    throw new CandidateFeaturesBuildError(result2.errors);
  }
  return result2.value;
}
function candidateFeatureValueJsonSchema(name, nullable2 = true) {
  return definitionJsonSchema(CANDIDATE_FEATURE_DEFINITIONS[name], nullable2);
}

// ../core/src/arbiter-survival-label.ts
import { createHash } from "node:crypto";
var ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION = "1.1.0";
var ARBITER_SURVIVAL_LABEL_SCHEMA_VERSIONS = ["1.0.0", "1.1.0"];
var SUBSTANTIAL_REWRITE_THRESHOLD = 0.5;
var HORIZONS = [14, 30, 60];
var REASON_CODES = [
  // positive-signal codes
  "exact_revert",
  "line_range_followup",
  "linked_issue_or_pr",
  "pre_merge_human_edit",
  "task_redispatch",
  "substantial_rewrite",
  // negative-signal / non-event
  "no_evidence",
  // missing / ineligible causes
  "unmerged_pr",
  "missing_horizon",
  "insufficient_history",
  "insufficient_line_range_substrate",
  "inaccessible_history",
  "ambiguous_change"
];
var MISSING_REASON_CODES = [
  "unmerged_pr",
  "missing_horizon",
  "insufficient_history",
  "insufficient_line_range_substrate",
  "inaccessible_history",
  "ambiguous_change"
];
function deriveReportOutcome(inputs, threshold = SUBSTANTIAL_REWRITE_THRESHOLD) {
  const { survived, survival_ratio, reverted, followup } = inputs;
  if (survived === null || survival_ratio === null || reverted === null || followup === null) {
    return null;
  }
  if (reverted) return "reverted";
  if (survival_ratio < threshold) return "substantially_rewritten";
  if (followup) return "followup";
  return "survived";
}
function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalize(value[key]);
    }
    return sorted;
  }
  return value;
}
function canonicalSerialize(label2) {
  return JSON.stringify(canonicalize(label2));
}
function canonicalHash(label2) {
  return createHash("sha256").update(canonicalSerialize(label2), "utf-8").digest("hex");
}
function buildArbiterSurvivalLabel(input) {
  const report_outcome = deriveReportOutcome(
    {
      survived: input.outcome.survived,
      survival_ratio: input.outcome.survival_ratio,
      reverted: input.outcome.reverted,
      followup: input.outcome.followup
    },
    input.substantialRewriteThreshold
  );
  const label2 = {
    schema_version: ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION,
    prUrl: input.prUrl,
    horizon_days: input.horizon_days,
    label_provenance: input.label_provenance,
    line_ranges: input.line_ranges,
    outcome: { ...input.outcome, report_outcome },
    envelope: {
      ...input.envelope,
      schema_version: ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION
    }
  };
  if (input.owner_correction !== void 0) {
    label2.owner_correction = input.owner_correction;
  }
  return label2;
}

// ../core/src/arbiter-survival-label-schema.ts
var ARBITER_SURVIVAL_LABEL_V1_JSON_SCHEMA = Object.freeze(
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "arbiter-survival-label.schema.json",
    "title": "ArbiterSurvivalLabelV1",
    "description": "Arbiter S2 survival label: one label per merged PR per elapsed horizon (14/30/60 days), aggregated over normalized PR line ranges walked on the integration branch (never main blame in squash-promotion repos; v1.1.0 admits main for direct-merge repos). Producer: the wavemill survival labeller. Consumer: Hokusai/hokusai-data-pipeline training ingest. Contract doc: docs/arbiter/survival-label-contract.md. Any change requires a schema_version bump coordinated with the pipeline.",
    "type": "object",
    "required": [
      "schema_version",
      "prUrl",
      "horizon_days",
      "label_provenance",
      "line_ranges",
      "outcome",
      "envelope"
    ],
    "additionalProperties": false,
    "properties": {
      "schema_version": {
        "enum": [
          "1.0.0",
          "1.1.0"
        ],
        "description": "Contract version of this label object. Must equal envelope.schema_version (asserted by the contract test). 1.0.0 rows stay valid; 1.1.0 adds envelope.integration_mode."
      },
      "prUrl": {
        "type": "string",
        "pattern": "^https?://\\S+$",
        "description": "Stable PR URL; the join key with eval and training corpora. Repo-agnostic: any host that assigns URLs to PRs (GitHub/GitLab/Gitea/Bitbucket)."
      },
      "horizon_days": {
        "enum": [
          14,
          30,
          60
        ],
        "description": "Elapsed forward window after merge_sha. One label object per (prUrl, horizon_days)."
      },
      "label_provenance": {
        "enum": [
          "harvested",
          "owner_corrected"
        ],
        "description": "harvested = automatic label; owner_corrected = Tier-2b correction (weighted heavier downstream; weight ratio pinned in the pipeline, not here)."
      },
      "line_ranges": {
        "type": "array",
        "description": "Normalized-then-anchored PR-changed line ranges: the denominator and matching substrate. Whitespace-only hunks stripped, formatter/linter-only lines stripped, rename tracking applied. May be empty only for missing/ineligible labels (e.g. insufficient_line_range_substrate).",
        "items": {
          "$ref": "#/$defs/lineRange"
        }
      },
      "outcome": {
        "$ref": "#/$defs/survivalOutcome"
      },
      "envelope": {
        "$ref": "#/$defs/reproducibilityEnvelope"
      },
      "owner_correction": {
        "$ref": "#/$defs/ownerCorrection"
      }
    },
    "allOf": [
      {
        "if": {
          "properties": {
            "label_provenance": {
              "const": "owner_corrected"
            }
          },
          "required": [
            "label_provenance"
          ]
        },
        "then": {
          "required": [
            "owner_correction"
          ]
        },
        "else": {
          "not": {
            "required": [
              "owner_correction"
            ]
          }
        }
      },
      {
        "if": {
          "properties": {
            "schema_version": {
              "const": "1.0.0"
            }
          },
          "required": [
            "schema_version"
          ]
        },
        "then": {
          "properties": {
            "envelope": {
              "properties": {
                "integration_mode": false,
                "integration_branch": {
                  "not": {
                    "const": "main"
                  }
                }
              }
            }
          }
        }
      },
      {
        "if": {
          "properties": {
            "schema_version": {
              "const": "1.1.0"
            }
          },
          "required": [
            "schema_version"
          ]
        },
        "then": {
          "properties": {
            "envelope": {
              "required": [
                "integration_mode"
              ],
              "if": {
                "properties": {
                  "integration_branch": {
                    "const": "main"
                  }
                },
                "required": [
                  "integration_branch"
                ]
              },
              "then": {
                "properties": {
                  "integration_mode": {
                    "const": "direct"
                  }
                }
              }
            }
          }
        }
      }
    ],
    "$defs": {
      "gitSha": {
        "type": "string",
        "pattern": "^([0-9a-f]{40}|[0-9a-f]{64})$",
        "description": "Full git object id, lowercase hex (40 chars for SHA-1 repos, 64 for SHA-256 repos)."
      },
      "sha256Hex": {
        "type": "string",
        "pattern": "^[0-9a-f]{64}$",
        "description": "Lowercase hex SHA-256 digest."
      },
      "isoUtcTimestamp": {
        "type": "string",
        "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$",
        "description": "ISO-8601 UTC timestamp with trailing Z."
      },
      "semver": {
        "type": "string",
        "pattern": "^\\d+\\.\\d+\\.\\d+$",
        "description": "Semantic version string, e.g. 1.0.0."
      },
      "reasonCode": {
        "enum": [
          "exact_revert",
          "line_range_followup",
          "linked_issue_or_pr",
          "pre_merge_human_edit",
          "task_redispatch",
          "substantial_rewrite",
          "no_evidence",
          "unmerged_pr",
          "missing_horizon",
          "insufficient_history",
          "insufficient_line_range_substrate",
          "inaccessible_history",
          "ambiguous_change"
        ],
        "description": "Typed reason code explaining the outcome. No free-form reason strings."
      },
      "missingReasonCode": {
        "enum": [
          "unmerged_pr",
          "missing_horizon",
          "insufficient_history",
          "insufficient_line_range_substrate",
          "inaccessible_history",
          "ambiguous_change"
        ],
        "description": "Reason codes valid for a missing/ineligible label (report_outcome=null)."
      },
      "lineRangeAnchor": {
        "type": "object",
        "required": [
          "start",
          "end",
          "sha"
        ],
        "additionalProperties": false,
        "properties": {
          "start": {
            "type": "integer",
            "minimum": 1,
            "description": "1-based inclusive start line."
          },
          "end": {
            "type": "integer",
            "minimum": 1,
            "description": "1-based inclusive end line; end >= start."
          },
          "sha": {
            "$ref": "#/$defs/gitSha",
            "description": "Commit the coordinates are anchored to, so a consumer can re-check the substrate byte-exactly."
          }
        }
      },
      "lineRange": {
        "type": "object",
        "required": [
          "path",
          "old",
          "new"
        ],
        "additionalProperties": false,
        "properties": {
          "path": {
            "type": "string",
            "minLength": 1,
            "description": "Repo-relative path using / separators. For renames, the post-change path; rename tracking is applied at normalization time."
          },
          "old": {
            "oneOf": [
              {
                "$ref": "#/$defs/lineRangeAnchor"
              },
              {
                "type": "null"
              }
            ],
            "description": "Pre-change coordinates anchored at the labelled PR's base for this file (pr_head_sha's parent lineage). Null for pure additions."
          },
          "new": {
            "oneOf": [
              {
                "$ref": "#/$defs/lineRangeAnchor"
              },
              {
                "type": "null"
              }
            ],
            "description": "Post-change coordinates anchored at pr_head_sha. Null for pure deletions."
          }
        },
        "not": {
          "type": "object",
          "properties": {
            "old": {
              "type": "null"
            },
            "new": {
              "type": "null"
            }
          },
          "required": [
            "old",
            "new"
          ],
          "description": "old and new must not both be null: an empty range carries no substrate."
        }
      },
      "survivalOutcome": {
        "type": "object",
        "required": [
          "survived",
          "survival_ratio",
          "reverted",
          "undone_by",
          "followup",
          "report_outcome",
          "reason_codes"
        ],
        "additionalProperties": false,
        "properties": {
          "survived": {
            "type": [
              "boolean",
              "null"
            ],
            "description": "true = no exact revert and no qualifying follow-up affected the normalized PR line ranges inside the horizon; false = ranges were exactly reverted or required qualifying follow-up; null = missing/ineligible."
          },
          "survival_ratio": {
            "type": [
              "number",
              "null"
            ],
            "minimum": 0,
            "maximum": 1,
            "description": "Line-weighted fraction of normalized PR-changed lines still present in the horizon terminal tree. Null for missing/ineligible."
          },
          "reverted": {
            "type": [
              "boolean",
              "null"
            ],
            "description": "true only for exact/high-precision restoration of pre-change lines over the PR ranges. Null for missing/ineligible."
          },
          "undone_by": {
            "enum": [
              "human",
              "agent",
              null
            ],
            "description": "Attributable dominant undoer for the undo event affecting the labelled ranges. Null for no undo, formatter-only churn, ambiguous/mixed attribution, or missing labels. Human undo is weighted heavily downstream; agent self-undo lightly."
          },
          "followup": {
            "type": [
              "boolean",
              "null"
            ],
            "description": "true for qualifying line-range amendment, later PR/issue reference, same-task redispatch, or pre-merge human edit that materially undoes/replaces the candidate ranges before merge. Null for missing/ineligible."
          },
          "report_outcome": {
            "enum": [
              "survived",
              "followup",
              "substantially_rewritten",
              "reverted",
              null
            ],
            "description": "Deterministic mutually exclusive derived field. Precedence: null (any component null) > reverted > substantially_rewritten (survival_ratio < versioned threshold) > followup > survived."
          },
          "reason_codes": {
            "type": "array",
            "minItems": 1,
            "uniqueItems": true,
            "items": {
              "$ref": "#/$defs/reasonCode"
            },
            "description": "Non-empty typed explanation of the outcome. Missing labels carry exactly one missing-reason code."
          }
        },
        "allOf": [
          {
            "if": {
              "properties": {
                "report_outcome": {
                  "const": null
                }
              },
              "required": [
                "report_outcome"
              ]
            },
            "then": {
              "properties": {
                "survived": {
                  "type": "null"
                },
                "survival_ratio": {
                  "type": "null"
                },
                "reverted": {
                  "type": "null"
                },
                "undone_by": {
                  "type": "null"
                },
                "followup": {
                  "type": "null"
                },
                "reason_codes": {
                  "type": "array",
                  "minItems": 1,
                  "maxItems": 1,
                  "items": {
                    "$ref": "#/$defs/missingReasonCode"
                  }
                }
              }
            },
            "else": {
              "properties": {
                "survived": {
                  "type": "boolean"
                },
                "survival_ratio": {
                  "type": "number"
                },
                "reverted": {
                  "type": "boolean"
                },
                "followup": {
                  "type": "boolean"
                }
              }
            }
          },
          {
            "if": {
              "properties": {
                "report_outcome": {
                  "const": "reverted"
                }
              },
              "required": [
                "report_outcome"
              ]
            },
            "then": {
              "properties": {
                "reverted": {
                  "const": true
                },
                "reason_codes": {
                  "contains": {
                    "const": "exact_revert"
                  }
                }
              }
            }
          },
          {
            "if": {
              "properties": {
                "report_outcome": {
                  "const": "substantially_rewritten"
                }
              },
              "required": [
                "report_outcome"
              ]
            },
            "then": {
              "properties": {
                "reverted": {
                  "const": false
                },
                "reason_codes": {
                  "contains": {
                    "const": "substantial_rewrite"
                  }
                }
              }
            }
          },
          {
            "if": {
              "properties": {
                "report_outcome": {
                  "const": "followup"
                }
              },
              "required": [
                "report_outcome"
              ]
            },
            "then": {
              "properties": {
                "reverted": {
                  "const": false
                },
                "followup": {
                  "const": true
                }
              }
            }
          },
          {
            "if": {
              "properties": {
                "report_outcome": {
                  "const": "survived"
                }
              },
              "required": [
                "report_outcome"
              ]
            },
            "then": {
              "properties": {
                "survived": {
                  "const": true
                },
                "reverted": {
                  "const": false
                },
                "followup": {
                  "const": false
                }
              }
            }
          }
        ]
      },
      "reproducibilityEnvelope": {
        "type": "object",
        "required": [
          "schema_version",
          "labeller_version",
          "normalization_version",
          "pr_head_sha",
          "merge_sha",
          "horizon_terminal_sha",
          "integration_branch",
          "computed_at"
        ],
        "additionalProperties": false,
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/semver",
            "description": "Contract version at emit time. Must equal the top-level schema_version."
          },
          "labeller_version": {
            "$ref": "#/$defs/semver",
            "description": "Semver of the labeller code that produced this label."
          },
          "normalization_version": {
            "$ref": "#/$defs/semver",
            "description": "Semver of the whitespace/rename/formatter normalizer and its threshold table (including the substantial-rewrite threshold)."
          },
          "pr_head_sha": {
            "$ref": "#/$defs/gitSha",
            "description": "Head commit of the labelled PR branch."
          },
          "merge_sha": {
            "$ref": "#/$defs/gitSha",
            "description": "Integration-branch merge commit for this PR. Never a main-branch squash commit."
          },
          "horizon_terminal_sha": {
            "$ref": "#/$defs/gitSha",
            "description": "Tip of integration_branch at (merge_sha committer time + horizon_days), resolved deterministically from the git graph."
          },
          "integration_branch": {
            "type": "string",
            "minLength": 1,
            "description": "Branch the labeller walked, e.g. auto/integration or an OSS default branch. 'main' is rejected in v1.0.0 and admitted in v1.1.0 only with integration_mode 'direct': squash promotion rewrites the SHA lineage the labeller needs, direct merge does not."
          },
          "integration_mode": {
            "enum": [
              "promotion",
              "direct"
            ],
            "description": "v1.1.0+. 'promotion': integration_branch is later squash-promoted to another branch (wavemill auto/integration -> main). 'direct': PRs merge straight into integration_branch, so its lineage is the final history (most OSS repos)."
          },
          "computed_at": {
            "$ref": "#/$defs/isoUtcTimestamp",
            "description": "When the labeller computed this label. Latest computed_at per (prUrl, horizon_days) wins in queries."
          }
        }
      },
      "ownerCorrection": {
        "type": "object",
        "required": [
          "supersedes",
          "correction"
        ],
        "additionalProperties": false,
        "description": "Tier-2b owner correction. The harvested record is never mutated in place; a correction is an additional row that supersedes it by hash.",
        "properties": {
          "supersedes": {
            "type": "object",
            "required": [
              "schema_version",
              "computed_at",
              "label_hash"
            ],
            "additionalProperties": false,
            "properties": {
              "schema_version": {
                "$ref": "#/$defs/semver",
                "description": "schema_version of the superseded label."
              },
              "computed_at": {
                "$ref": "#/$defs/isoUtcTimestamp",
                "description": "envelope.computed_at of the superseded label."
              },
              "label_hash": {
                "$ref": "#/$defs/sha256Hex",
                "description": "SHA-256 of the canonical-JSON serialization of the superseded label (see canonicalHash in shared/lib/arbiter-survival-label.ts). Lets the pipeline find and invalidate/downweight a previously-trained-on row."
              }
            }
          },
          "correction": {
            "type": "object",
            "required": [
              "reason_code",
              "corrected_by",
              "corrected_at",
              "previous_report_outcome"
            ],
            "additionalProperties": false,
            "properties": {
              "reason_code": {
                "oneOf": [
                  {
                    "$ref": "#/$defs/reasonCode"
                  },
                  {
                    "const": "owner_dispute"
                  }
                ],
                "description": "Why the owner corrected the label. owner_dispute covers disputes not expressible as a labeller reason code."
              },
              "corrected_by": {
                "type": "string",
                "minLength": 1,
                "description": "Identity of the human owner; opaque to this schema."
              },
              "corrected_at": {
                "$ref": "#/$defs/isoUtcTimestamp",
                "description": "When the correction was made."
              },
              "previous_report_outcome": {
                "enum": [
                  "survived",
                  "followup",
                  "substantially_rewritten",
                  "reverted",
                  null
                ],
                "description": "report_outcome of the superseded label, so the pipeline can compute the delta for an already-trained-on row."
              },
              "note": {
                "type": "string",
                "description": "Optional free-form owner note. Advisory only; never parsed by training."
              }
            }
          }
        }
      }
    }
  }
);

// ../core/src/arbiter-corrective-rework.ts
import { createHash as createHash2 } from "node:crypto";
var ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION = "1.1.0";
var CORRECTIVE_REWORK_DEFINITION_VERSION = "cr-0.1.0";
var PROXY_CONFIDENCE = Object.freeze({
  revert: "high",
  repair_reference: "high",
  szz: "medium",
  regression_issue: "medium",
  abnormal_churn: "low"
});
var ADMITTED_PROXIES = ["revert", "repair_reference", "szz", "regression_issue"];
var CORRECTIVE_REWORK_DEFINITIONS = Object.freeze({
  "cr-0.1.0": { admitted: ADMITTED_PROXIES, description: "all admitted proxies (P1\u2013P4)" },
  "cr-0.2.0": { admitted: ["revert", "repair_reference"], description: "P1 revert and P2 repair_reference only (high_precision)" },
  "cr-0.3.0": { admitted: ["repair_reference", "regression_issue"], description: "P2 repair_reference and P4 regression_issue only (defect repair; reported, not gated)" }
});
function admittedProxiesFor(definitionVersion) {
  const definition = CORRECTIVE_REWORK_DEFINITIONS[definitionVersion];
  if (!definition) throw new Error(`unknown corrective-rework definition ${definitionVersion}`);
  return definition.admitted;
}
var CORRECTIVE_REASON_CODES = [...ADMITTED_PROXIES, "no_accepted_fix", "base_label_missing"];
function correctiveCandidateId(original, fix, proxy) {
  return createHash2("sha256").update([original.pr_url, fix.pr_url ?? fix.sha, proxy].join("\0"), "utf-8").digest("hex");
}
var CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 };
function deriveCorrectiveLabel(input) {
  const envelope = { ...input.envelope, schema_version: ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION };
  const base = {
    schema_version: ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION,
    record_type: "corrective",
    prUrl: input.prUrl,
    horizon_days: input.horizon_days,
    label_provenance: "harvested",
    base_label_hash: input.base_label_hash
  };
  const admittedList = admittedProxiesFor(input.envelope.definition_version);
  if (!input.base_label_present) {
    return { ...base, corrective: null, confidence: null, reason_codes: ["base_label_missing"], repair_pair_ids: [], envelope };
  }
  const horizonSeconds = input.horizon_days * 86400;
  const admitted = new Set(admittedList);
  const within = input.repair_pairs.filter(
    (p) => p.original.pr_url === input.prUrl && admitted.has(p.proxy) && p.lag_seconds > 0 && p.lag_seconds <= horizonSeconds
  );
  if (within.length === 0) {
    return { ...base, corrective: false, confidence: null, reason_codes: ["no_accepted_fix"], repair_pair_ids: [], envelope };
  }
  const confidence = within.reduce(
    (best, p) => CONFIDENCE_RANK[p.confidence] > CONFIDENCE_RANK[best] ? p.confidence : best,
    "low"
  );
  const proxies = new Set(within.map((p) => p.proxy));
  return {
    ...base,
    corrective: true,
    confidence,
    reason_codes: admittedList.filter((p) => proxies.has(p)),
    repair_pair_ids: [...new Set(within.map((p) => p.candidate_id))].sort(),
    envelope
  };
}

// ../core/src/arbiter-corrective-rework-schema.ts
var ARBITER_CORRECTIVE_REWORK_V1_JSON_SCHEMA = Object.freeze(
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "arbiter-corrective-rework.schema.json",
    "title": "ArbiterCorrectiveReworkRecordV1",
    "description": "Arbiter corrective-rework records (HOK-3267). One schema, three record types discriminated by record_type: candidate (every proposed fix->original link, accepted or rejected with an exclusion code), repair_pair (one per accepted candidate: the pair and its delta), corrective (one per prUrl x horizon_days, derived from accepted repair pairs and linked to its S2 survival label by base_label_hash). Carries no raw content: typed codes, URLs, SHAs, repo paths and counts only. Producer: the @hokusai/scan corrective labeller. Contract doc: docs/arbiter/corrective-rework-contract.md. Any change requires a schema_version bump.",
    "oneOf": [
      {
        "$ref": "#/$defs/candidate"
      },
      {
        "$ref": "#/$defs/repairPair"
      },
      {
        "$ref": "#/$defs/corrective"
      }
    ],
    "$defs": {
      "gitSha": {
        "type": "string",
        "pattern": "^([0-9a-f]{40}|[0-9a-f]{64})$",
        "description": "Full git object id (40 hex for SHA-1 repos, 64 for SHA-256 repos)."
      },
      "sha256Hex": {
        "type": "string",
        "pattern": "^[0-9a-f]{64}$"
      },
      "utcTimestamp": {
        "type": "string",
        "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$"
      },
      "url": {
        "type": "string",
        "pattern": "^https?://\\S+$"
      },
      "schemaVersion": {
        "enum": [
          "1.1.0"
        ],
        "description": "Contract version. Must equal envelope.schema_version."
      },
      "proxy": {
        "enum": [
          "revert",
          "repair_reference",
          "szz",
          "regression_issue",
          "abnormal_churn"
        ],
        "description": "Fix-event proxy, in precision order (P1-P5)."
      },
      "confidence": {
        "enum": [
          "high",
          "medium",
          "low"
        ]
      },
      "exclusionCode": {
        "enum": [
          "planned_iteration",
          "requirement_change",
          "unrelated_edit",
          "refactor",
          "revert_non_defect",
          "linkage_error",
          "backport",
          "revert_of_revert",
          "dependency_bot",
          "fix_too_large",
          "proxy_disabled"
        ],
        "description": "Why a candidate was rejected. The first six are the shared human taxonomy (HOK-3048); the rest are applied automatically."
      },
      "evidence": {
        "type": "object",
        "required": [
          "kind",
          "ref",
          "count"
        ],
        "additionalProperties": false,
        "properties": {
          "kind": {
            "enum": [
              "revert_message",
              "reverts_pr_reference",
              "cites_original_pr",
              "cites_original_sha",
              "fix_label",
              "fix_title_prefix",
              "regression_in_marker",
              "closes_issue_citing_original",
              "closes_bug_issue",
              "blamed_lines",
              "regression_issue_label",
              "revert_reason"
            ]
          },
          "ref": {
            "type": [
              "string",
              "null"
            ],
            "maxLength": 512,
            "description": "URL, SHA, label name or revert-reason class. Never free text."
          },
          "count": {
            "type": [
              "integer",
              "null"
            ],
            "minimum": 0
          }
        }
      },
      "original": {
        "type": "object",
        "required": [
          "pr_url",
          "merge_sha",
          "merged_at"
        ],
        "additionalProperties": false,
        "properties": {
          "pr_url": {
            "$ref": "#/$defs/url"
          },
          "merge_sha": {
            "$ref": "#/$defs/gitSha"
          },
          "merged_at": {
            "$ref": "#/$defs/utcTimestamp"
          }
        }
      },
      "fix": {
        "type": "object",
        "required": [
          "pr_url",
          "sha",
          "merged_at"
        ],
        "additionalProperties": false,
        "properties": {
          "pr_url": {
            "oneOf": [
              {
                "$ref": "#/$defs/url"
              },
              {
                "type": "null"
              }
            ]
          },
          "sha": {
            "$ref": "#/$defs/gitSha"
          },
          "merged_at": {
            "$ref": "#/$defs/utcTimestamp"
          }
        }
      },
      "envelope": {
        "type": "object",
        "required": [
          "schema_version",
          "definition_version",
          "labeller_version",
          "integration_branch",
          "as_of",
          "computed_at"
        ],
        "additionalProperties": false,
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "definition_version": {
            "type": "string",
            "pattern": "^cr-\\d+\\.\\d+\\.\\d+$"
          },
          "labeller_version": {
            "type": "string",
            "pattern": "^\\d+\\.\\d+\\.\\d+$"
          },
          "integration_branch": {
            "type": "string",
            "minLength": 1
          },
          "as_of": {
            "$ref": "#/$defs/utcTimestamp"
          },
          "computed_at": {
            "$ref": "#/$defs/utcTimestamp"
          }
        }
      },
      "pathList": {
        "type": "array",
        "items": {
          "type": "string",
          "minLength": 1
        },
        "uniqueItems": true
      },
      "candidate": {
        "type": "object",
        "required": [
          "schema_version",
          "record_type",
          "candidate_id",
          "original",
          "fix",
          "lag_seconds",
          "proxy",
          "confidence",
          "evidence",
          "status",
          "exclusion_code",
          "envelope"
        ],
        "additionalProperties": false,
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "record_type": {
            "const": "candidate"
          },
          "candidate_id": {
            "$ref": "#/$defs/sha256Hex"
          },
          "original": {
            "$ref": "#/$defs/original"
          },
          "fix": {
            "$ref": "#/$defs/fix"
          },
          "lag_seconds": {
            "type": "integer",
            "minimum": 1
          },
          "proxy": {
            "$ref": "#/$defs/proxy"
          },
          "confidence": {
            "$ref": "#/$defs/confidence"
          },
          "evidence": {
            "type": "array",
            "minItems": 1,
            "items": {
              "$ref": "#/$defs/evidence"
            }
          },
          "status": {
            "enum": [
              "accepted",
              "rejected"
            ]
          },
          "exclusion_code": {
            "oneOf": [
              {
                "$ref": "#/$defs/exclusionCode"
              },
              {
                "type": "null"
              }
            ]
          },
          "envelope": {
            "$ref": "#/$defs/envelope"
          }
        },
        "allOf": [
          {
            "if": {
              "properties": {
                "status": {
                  "const": "accepted"
                }
              }
            },
            "then": {
              "properties": {
                "exclusion_code": {
                  "type": "null"
                }
              }
            },
            "else": {
              "properties": {
                "exclusion_code": {
                  "$ref": "#/$defs/exclusionCode"
                }
              }
            }
          }
        ]
      },
      "repairPair": {
        "type": "object",
        "required": [
          "schema_version",
          "record_type",
          "candidate_id",
          "original",
          "fix",
          "lag_seconds",
          "proxy",
          "confidence",
          "files",
          "line_survival",
          "fix_tests",
          "original_review",
          "graph_distance",
          "envelope"
        ],
        "additionalProperties": false,
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "record_type": {
            "const": "repair_pair"
          },
          "candidate_id": {
            "$ref": "#/$defs/sha256Hex"
          },
          "original": {
            "$ref": "#/$defs/original"
          },
          "fix": {
            "$ref": "#/$defs/fix"
          },
          "lag_seconds": {
            "type": "integer",
            "minimum": 1
          },
          "proxy": {
            "$ref": "#/$defs/proxy"
          },
          "confidence": {
            "$ref": "#/$defs/confidence"
          },
          "files": {
            "type": "object",
            "required": [
              "original",
              "fix",
              "fix_only",
              "original_only",
              "fix_preexisting"
            ],
            "additionalProperties": false,
            "properties": {
              "original": {
                "$ref": "#/$defs/pathList"
              },
              "fix": {
                "$ref": "#/$defs/pathList"
              },
              "fix_only": {
                "$ref": "#/$defs/pathList"
              },
              "original_only": {
                "$ref": "#/$defs/pathList"
              },
              "fix_preexisting": {
                "$ref": "#/$defs/pathList"
              }
            }
          },
          "line_survival": {
            "type": [
              "number",
              "null"
            ],
            "minimum": 0,
            "maximum": 1,
            "description": "Fraction of the original's added lines still present in the fix's parent tree; null when unmeasurable."
          },
          "fix_tests": {
            "type": "object",
            "required": [
              "added",
              "modified",
              "deleted"
            ],
            "additionalProperties": false,
            "properties": {
              "added": {
                "type": "integer",
                "minimum": 0
              },
              "modified": {
                "type": "integer",
                "minimum": 0
              },
              "deleted": {
                "type": "integer",
                "minimum": 0
              }
            }
          },
          "original_review": {
            "type": "object",
            "required": [
              "reviewed",
              "review_count",
              "reviewer_count",
              "first_review_latency_seconds"
            ],
            "additionalProperties": false,
            "description": "Review metadata on the original. Null fields mean not collected, never none.",
            "properties": {
              "reviewed": {
                "type": [
                  "boolean",
                  "null"
                ]
              },
              "review_count": {
                "type": [
                  "integer",
                  "null"
                ],
                "minimum": 0
              },
              "reviewer_count": {
                "type": [
                  "integer",
                  "null"
                ],
                "minimum": 0
              },
              "first_review_latency_seconds": {
                "type": [
                  "integer",
                  "null"
                ],
                "minimum": 0
              }
            }
          },
          "graph_distance": {
            "type": [
              "number",
              "null"
            ],
            "minimum": 0,
            "description": "Null until backfilled from a structural index."
          },
          "envelope": {
            "$ref": "#/$defs/envelope"
          }
        }
      },
      "corrective": {
        "type": "object",
        "required": [
          "schema_version",
          "record_type",
          "prUrl",
          "horizon_days",
          "label_provenance",
          "base_label_hash",
          "corrective",
          "confidence",
          "reason_codes",
          "repair_pair_ids",
          "envelope"
        ],
        "additionalProperties": false,
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "record_type": {
            "const": "corrective"
          },
          "prUrl": {
            "$ref": "#/$defs/url"
          },
          "horizon_days": {
            "enum": [
              14,
              30,
              60
            ]
          },
          "label_provenance": {
            "enum": [
              "harvested",
              "owner_corrected"
            ]
          },
          "base_label_hash": {
            "$ref": "#/$defs/sha256Hex",
            "description": "S2 canonicalHash of the survival label this row derives from."
          },
          "corrective": {
            "type": [
              "boolean",
              "null"
            ]
          },
          "confidence": {
            "oneOf": [
              {
                "$ref": "#/$defs/confidence"
              },
              {
                "type": "null"
              }
            ]
          },
          "reason_codes": {
            "type": "array",
            "minItems": 1,
            "uniqueItems": true,
            "items": {
              "enum": [
                "revert",
                "repair_reference",
                "szz",
                "regression_issue",
                "no_accepted_fix",
                "base_label_missing"
              ]
            }
          },
          "repair_pair_ids": {
            "type": "array",
            "uniqueItems": true,
            "items": {
              "$ref": "#/$defs/sha256Hex"
            }
          },
          "envelope": {
            "$ref": "#/$defs/envelope"
          }
        },
        "allOf": [
          {
            "if": {
              "properties": {
                "corrective": {
                  "const": true
                }
              }
            },
            "then": {
              "properties": {
                "confidence": {
                  "$ref": "#/$defs/confidence"
                },
                "repair_pair_ids": {
                  "minItems": 1
                },
                "reason_codes": {
                  "items": {
                    "enum": [
                      "revert",
                      "repair_reference",
                      "szz",
                      "regression_issue"
                    ]
                  }
                }
              }
            }
          },
          {
            "if": {
              "properties": {
                "corrective": {
                  "const": false
                }
              }
            },
            "then": {
              "properties": {
                "confidence": {
                  "type": "null"
                },
                "repair_pair_ids": {
                  "maxItems": 0
                },
                "reason_codes": {
                  "const": [
                    "no_accepted_fix"
                  ]
                }
              }
            }
          },
          {
            "if": {
              "properties": {
                "corrective": {
                  "type": "null"
                }
              }
            },
            "then": {
              "properties": {
                "confidence": {
                  "type": "null"
                },
                "repair_pair_ids": {
                  "maxItems": 0
                },
                "reason_codes": {
                  "const": [
                    "base_label_missing"
                  ]
                }
              }
            }
          }
        ]
      }
    }
  }
);

// ../core/src/rework-risk-features.ts
var REWORK_RISK_FEATURE_MANIFEST_VERSION = "rr-merge-features/1.0.0";
var FEATURE_AS_OF_SOURCES = [
  /** The diff between `base_sha` and `merge_sha`. */
  "git_diff_base_to_merge",
  /** Commits reachable from `base_sha`; windows are measured back from `as_of`. */
  "git_ancestors_of_base",
  /** Timestamped GitHub events, each at or before `as_of`. */
  "github_events_until_as_of",
  /** The PR's commits up to its head at merge, plus the landing commit; fixed by SHA. */
  "pr_commits_at_merge",
  /** A PR fact that cannot change after creation. */
  "immutable_pr_fact",
  /** Task-contract data written by an instrumented harness before merge. */
  "harness_contract"
];
var POST_MERGE_SOURCES = [
  "github_current_state",
  "git_history_after_merge",
  "label_store",
  "wall_clock"
];
var AGENT_TOOL_FAMILIES = [
  "none",
  "claude",
  "copilot",
  "cursor",
  "codex",
  "devin",
  "gemini",
  "aider",
  "openhands",
  "other",
  "multiple"
];
var NO_DIFF = "The diff between base_sha and merge_sha could not be read.";
var NO_HISTORY = "Ancestor history of base_sha could not be read.";
var NO_EVENTS = "GitHub returned no timeline for this PR.";
var NOT_INSTRUMENTED = "The PR did not come from an instrumented agent harness.";
var NO_COMMITS = "The PR's commits could not be read.";
var NO_MARKER_EVIDENCE = "No marker was found, and the commits or the body at as_of could not be read.";
var NO_AUTHOR = "The author account no longer exists, or the PR was found from a `(#N)` reference in its landing commit and its author type was not recorded.";
var entry = (name, as_of_source, kind, description, null_meaning) => ({ name, as_of_source, kind, description, null_meaning, segment: name.startsWith("segment.") });
var REWORK_RISK_FEATURE_MANIFEST = Object.freeze({
  manifest_version: REWORK_RISK_FEATURE_MANIFEST_VERSION,
  as_of: "merged_at, or the landing commit time when GitHub reports none; see AS_OF_BASES.",
  entries: Object.freeze([
    entry("feature.shape.files_touched", "git_diff_base_to_merge", "integer", "Files changed.", NO_DIFF),
    entry("feature.shape.lines_added", "git_diff_base_to_merge", "integer", "Lines added.", NO_DIFF),
    entry("feature.shape.lines_deleted", "git_diff_base_to_merge", "integer", "Lines deleted.", NO_DIFF),
    entry("feature.shape.loc_touched", "git_diff_base_to_merge", "integer", "Lines added plus deleted.", NO_DIFF),
    entry("feature.shape.tests_changed", "git_diff_base_to_merge", "boolean", "A test file changed.", NO_DIFF),
    entry("feature.shape.diff_uncertain", "git_diff_base_to_merge", "boolean", "The diff may include other PRs, as in a batched merge.", NO_DIFF),
    entry("feature.shape.member_commits", "git_diff_base_to_merge", "integer", "First-parent commits the PR contributed.", NO_DIFF),
    entry("feature.shape.complexity_delta", "git_diff_base_to_merge", "number", "wavemill-cyclomatic/v1 at merge_sha minus base_sha, over changed files of 2 MiB or less.", "No changed file has a supported language, or a file could not be read."),
    entry("feature.history.file_commits_90d", "git_ancestors_of_base", "integer", "Commits touching the changed files that landed at or before base_sha, within the 90 days before as_of. Paths match exactly, without rename following.", NO_HISTORY),
    entry("feature.history.file_authors_90d", "git_ancestors_of_base", "integer", "Distinct author emails on those commits.", NO_HISTORY),
    entry("feature.history.file_fix_commits_90d", "git_ancestors_of_base", "integer", "Those commits with a fix-shaped subject. Never read from label tables.", NO_HISTORY),
    entry("feature.history.newest_file_age_days", "git_ancestors_of_base", "number", "Days since the newest changed file that already existed first landed.", "Every changed file is new, or history could not be read."),
    entry("feature.history.new_files", "git_ancestors_of_base", "integer", "Changed files absent at base_sha.", NO_HISTORY),
    entry("feature.author.repo_commits_prior", "git_ancestors_of_base", "integer", "Commits among ancestors of base_sha from the email addresses on the author's commits in this PR.", NO_HISTORY),
    entry("feature.author.touched_file_commits_prior", "git_ancestors_of_base", "integer", "Those commits that touch the changed files.", NO_HISTORY),
    entry("feature.author.is_bot", "immutable_pr_fact", "boolean", "GitHub reports the PR author as a bot.", NO_AUTHOR),
    entry("feature.agent.marker_present", "github_events_until_as_of", "boolean", "The PR carries evidence of an agent tool. False means no marker was seen, not that a person wrote it unaided.", NO_MARKER_EVIDENCE),
    { ...entry("feature.agent.tool_family", "github_events_until_as_of", "category", "The agent tool the markers name.", NO_MARKER_EVIDENCE), categories: AGENT_TOOL_FAMILIES },
    entry("feature.agent.marked_commit_share", "pr_commits_at_merge", "number", "Share of the PR's commits that carry a marker.", NO_COMMITS),
    entry("feature.process.review_count", "github_events_until_as_of", "integer", "Reviews submitted by as_of.", NO_EVENTS),
    entry("feature.process.approvals", "github_events_until_as_of", "integer", "Approvals submitted by as_of.", NO_EVENTS),
    entry("feature.process.changes_requested", "github_events_until_as_of", "integer", "Change requests submitted by as_of, for any PR. Distinct from segment.provenance.change_requests.", NO_EVENTS),
    entry("feature.process.distinct_reviewers", "github_events_until_as_of", "integer", "Distinct reviewers by as_of.", NO_EVENTS),
    entry("feature.process.hours_open", "github_events_until_as_of", "number", "Hours from PR creation to as_of.", NO_EVENTS),
    entry("feature.process.hours_to_first_review", "github_events_until_as_of", "number", "Hours from PR creation to the first review by as_of.", "No review was submitted by as_of."),
    entry("feature.process.github_label_count", "github_events_until_as_of", "integer", "Labels on the PR at as_of, replayed from label events.", NO_EVENTS),
    entry("feature.process.title_chars", "github_events_until_as_of", "integer", "Title length at as_of, replayed from rename events.", NO_EVENTS),
    entry("feature.process.body_chars", "github_events_until_as_of", "integer", "Body length at as_of, replayed from edit history.", "The body at as_of cannot be rebuilt from edit history."),
    entry("feature.content.diff_sha256", "git_diff_base_to_merge", "content_sha256", "Hash of the private diff that content arms read.", NO_DIFF),
    entry("feature.content.title_sha256", "github_events_until_as_of", "content_sha256", "Hash of the private title at as_of.", NO_EVENTS),
    entry("feature.content.body_sha256", "github_events_until_as_of", "content_sha256", "Hash of the private body at as_of.", "The body at as_of cannot be rebuilt from edit history."),
    entry("segment.provenance.agent_iterations", "harness_contract", "integer", "Agent rework iterations.", NOT_INSTRUMENTED),
    entry("segment.provenance.self_review_iterations", "harness_contract", "integer", "Agent self-review iterations.", NOT_INSTRUMENTED),
    entry("segment.provenance.human_intervention_count", "harness_contract", "integer", "Human interventions during the run.", NOT_INSTRUMENTED),
    entry("segment.provenance.review_rounds", "harness_contract", "integer", "Review rounds the harness recorded.", NOT_INSTRUMENTED),
    entry("segment.provenance.change_requests", "harness_contract", "integer", "Change requests the harness recorded.", NOT_INSTRUMENTED),
    entry("segment.agent.exact_model", "pr_commits_at_merge", "category", "The model a commit names, when exactly one is named. Most markers name only a tool.", "No commit names exactly one model, or the commits could not be read."),
    entry("segment.agent.marked_by_account", "immutable_pr_fact", "boolean", "The PR author is a known agent bot account.", NO_AUTHOR),
    entry("segment.agent.marked_by_branch", "immutable_pr_fact", "boolean", "The PR's head branch has an agent tool's prefix.", "GitHub reports no head branch for this PR."),
    entry("segment.agent.marked_by_commit", "pr_commits_at_merge", "boolean", "A commit has an agent author, co-author trailer, footer or model tag.", NO_COMMITS),
    entry("segment.agent.marked_by_body", "github_events_until_as_of", "boolean", "The body at as_of has an agent footer or session link.", "The body at as_of cannot be rebuilt from edit history."),
    entry("segment.author.dependency_bot", "immutable_pr_fact", "boolean", "The PR author is a dependency bot. Pre-registration section 2 reports these PRs separately.", NO_AUTHOR),
    {
      ...entry("segment.ci.checks_completed_by_merge", "github_events_until_as_of", "integer", "CI results completed by as_of.", "GitHub no longer retains CI results for this commit."),
      availability: "From 2025Q4 only; see docs/arbiter/merge-time-feature-manifest.md."
    },
    {
      ...entry("segment.ci.checks_failed_by_merge", "github_events_until_as_of", "integer", "CI failures completed by as_of.", "GitHub no longer retains CI results for this commit."),
      availability: "From 2025Q4 only; see docs/arbiter/merge-time-feature-manifest.md."
    }
  ])
});
var LEAKAGE_DENYLIST = Object.freeze([
  // Corrective-rework and S2 outcome fields.
  "corrective",
  "horizon_days",
  "report_outcome",
  "reason_codes",
  "label_provenance",
  "labeller_version",
  "normalization_version",
  "definition_version",
  "base_label_hash",
  // Repair pairs and candidates.
  "record_type",
  "candidate_id",
  "repair_pair_ids",
  "proxy",
  "confidence",
  "lag_seconds",
  "fix",
  "fix_only",
  "original_only",
  "fix_preexisting",
  "fix_tests",
  "line_survival",
  "graph_distance",
  "original_review",
  "evidence",
  "status",
  // Exclusion and cause codes.
  "exclusion_code",
  "exclusion_codes",
  "cause_code",
  "cause_codes",
  "verdict",
  // Corpus record fields that hold post-merge or enumeration-time state.
  "relanded_merge_shas",
  "closing_issues",
  "labels",
  "title",
  "body"
]);
var FIELD_NAME = /^(feature|segment)\.[a-z_]+\.[a-z0-9_]+$/;
var isLabelField = (name) => name === "label" || name.startsWith("label.");
var isDenied = (name) => LEAKAGE_DENYLIST.includes(name.split(".").at(-1) ?? name);
function nameError(path4, name) {
  if (isLabelField(name)) return { path: path4, code: "label_field", message: `${name} is label-side and can never be a feature.` };
  if (isDenied(name)) return { path: path4, code: "denied_field", message: `${name} is label-side or captured after merge.` };
  return null;
}
function validateFeatureManifest(manifest) {
  const errors = [];
  if (typeof manifest.manifest_version !== "string" || !/^rr-merge-features\/\d+\.\d+\.\d+$/.test(manifest.manifest_version)) {
    errors.push({ path: "manifest_version", code: "invalid_manifest_version", message: "manifest_version must be rr-merge-features/<semver>." });
  }
  const seen = /* @__PURE__ */ new Set();
  (manifest.entries ?? []).forEach((raw, index) => {
    const item = raw;
    const path4 = `entries[${index}]`;
    const name = typeof item.name === "string" ? item.name : "";
    if (seen.has(name)) errors.push({ path: path4, code: "duplicate_entry", message: `${name} is declared twice.` });
    seen.add(name);
    const denied = nameError(path4, name);
    if (denied) errors.push(denied);
    else if (!FIELD_NAME.test(name)) errors.push({ path: path4, code: "invalid_namespace", message: `${name} must be feature.<group>.<field> or segment.<group>.<field>.` });
    if (item.segment !== name.startsWith("segment.")) {
      errors.push({ path: path4, code: "segment_flag_mismatch", message: `${name}: the segment flag must match the namespace.` });
    }
    if (item.kind === "category" && !item.segment && !(Array.isArray(item.categories) && item.categories.length > 0)) {
      errors.push({ path: path4, code: "open_category_in_arm_input", message: `${name}: an arm input needs a closed list of categories.` });
    }
    const source = item.as_of_source;
    if (source === void 0 || source === null || source === "") {
      errors.push({ path: path4, code: "missing_as_of_source", message: `${name} declares no as_of source.` });
    } else if (POST_MERGE_SOURCES.includes(source)) {
      errors.push({ path: path4, code: "post_merge_as_of_source", message: `${name}: ${JSON.stringify(source)} can see past as_of.` });
    } else if (!FEATURE_AS_OF_SOURCES.includes(source)) {
      errors.push({ path: path4, code: "unknown_as_of_source", message: `${name}: ${JSON.stringify(source)} is not a declared as_of source.` });
    }
  });
  return errors;
}
function validateFeatureColumns(columns, options = {}) {
  const manifest = options.manifest ?? REWORK_RISK_FEATURE_MANIFEST;
  const declared = new Map(manifest.entries.map((item) => [item.name, item]));
  const errors = validateFeatureManifest(manifest);
  columns.forEach((column, index) => {
    const path4 = `columns[${index}]`;
    const denied = nameError(path4, column);
    if (denied) {
      errors.push(denied);
      return;
    }
    const item = declared.get(column);
    if (!item) errors.push({ path: path4, code: "undeclared_column", message: `${column} is not in ${manifest.manifest_version}.` });
    else if (item.segment && !options.allowSegments) errors.push({ path: path4, code: "segment_in_arm_input", message: `${column} is a segment feature and cannot be an arm input.` });
  });
  return errors;
}
function validateEvidenceAsOf(events17, asOf) {
  const cutoff = Date.parse(asOf);
  if (!Number.isFinite(cutoff)) return [{ path: "as_of", code: "invalid_as_of", message: `${asOf} is not a timestamp.` }];
  const errors = [];
  events17.forEach((event17, index) => {
    const path4 = `events[${index}]`;
    const at3 = Date.parse(event17.at);
    if (!Number.isFinite(at3)) errors.push({ path: path4, code: "invalid_event_timestamp", message: `${event17.source} has no readable timestamp.` });
    else if (at3 > cutoff) errors.push({ path: path4, code: "event_after_as_of", message: `${event17.source} at ${event17.at} is after as_of ${asOf}.` });
  });
  return errors;
}

// ../core/src/arbiter-calibration-label.ts
var CALIBRATION_VERDICTS = ["yes", "no", "unclear"];
var CAUSE_CODES = [
  "missing_context",
  "blast_radius",
  "test_gap",
  "plan_error",
  "local_generation_error",
  "dependency_drift",
  "review_gap",
  "not_rework",
  "unclear"
];
var HUMAN_EXCLUSION_CODES = [
  "planned_iteration",
  "requirement_change",
  "unrelated_edit",
  "refactor",
  "revert_non_defect",
  "linkage_error"
];

// ../core/src/task-cost/enums.ts
var TASK_COST_FIELD_AVAILABILITIES = [
  "available",
  "partial",
  "unavailable",
  "known_zero"
];
var TASK_COST_COVERAGES = [
  "complete",
  "partial",
  "unavailable",
  "known_zero"
];
var TASK_COST_SOURCES = [
  "provider_reported",
  "local_estimate",
  "mixed",
  "none"
];
var TASK_COST_EVENT_SOURCES = ["provider_reported", "local_estimate", "none"];
var TASK_COST_BASES = ["per_token_api", "subscription", "unknown"];
var TASK_COST_JOIN_CONFIDENCES = [
  "branch_worktree",
  "timestamp_window",
  "unattributed"
];
var TASK_COST_HARNESSES = [
  "claude-code",
  "codex",
  "native",
  "pi",
  "wavemill",
  "unknown"
];
var TASK_COST_USAGE_KINDS = ["delta", "cumulative"];
var TASK_COST_PRICING_SOURCES = [
  "local_estimate",
  "openrouter_api",
  "mixed",
  "none"
];
var TASK_COST_PRICE_TABLES = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "override",
  "external"
];
var TASK_COST_DIAGNOSTIC_CODES = [
  /** reducer: an event lacks input/output token counts. */
  "missing_token_usage",
  /** adapter: source usage was unparseable, negative, or non-finite. */
  "invalid_token_usage",
  /** reducer: usage was complete enough to price but no price was applied. */
  "unpriced_model",
  /** reducer: summary coverage is `partial`. */
  "mixed_coverage",
  /** reducer: at least one event was resolved from a provider-reported charge. */
  "provider_reported_cost",
  /** adapter: no price table was available at all. */
  "no_pricing_data",
  /** reducer: events exist but none produced a cost. */
  "no_priced_sessions",
  /** reducer: events were priced against more than one pricing revision. */
  "stale_pricing_revision",
  /** reducer: an event repeating a prior `event_id` was ignored. */
  "replay_dropped",
  /** reducer: a cumulative snapshot regressed and its delta was clamped. */
  "cumulative_backward_jump",
  /** reducer: subscription-basis events carry no actual charge. */
  "subscription_basis_no_charge"
];

// ../core/src/arbiter-report.ts
var ARBITER_REPORT_SCHEMA_VERSION = "arbiter_report/v1";
var REPORT_SUPPRESSION_REASONS = [
  "n_below_floor",
  "agent_coverage_below_floor",
  "harness_coverage_below_floor",
  "exact_model_coverage_below_floor",
  "harness_only_evidence",
  "cost_coverage_below_floor",
  "reworked_below_floor",
  "no_model_provenance",
  "horizon_not_mature"
];
var REPORT_ATTRIBUTION_METHODS = [
  "first_party_route_metadata",
  "bot_author",
  "branch_prefix",
  "co_authored_by_trailer",
  "pr_label",
  "commit_signature",
  "owner_config"
];
var REPORT_FEATURE_BUCKETS = Object.freeze({
  tests_changed: ["true", "false"],
  files_touched_bucket: ["1", "2_5", "6_15", "16_plus"],
  loc_touched: ["q1", "q2", "q3", "q4"]
});
var REPORT_FORBIDDEN_KEYS = [
  "title",
  "body",
  "diff",
  "patch",
  "source_code",
  "file_contents",
  "path",
  "paths",
  "files",
  "commit_message",
  "author",
  "author_email",
  "author_name",
  "prompt",
  "raw*",
  "line_ranges",
  "prUrl",
  "sha",
  "merge_sha",
  "pr_head_sha"
];
function projectSurvivalLabel(label2) {
  return {
    horizon_days: label2.horizon_days,
    label_provenance: label2.label_provenance,
    outcome: { ...label2.outcome },
    label_hash: canonicalHash(label2)
  };
}
var str = (pattern) => ({ type: "string", pattern });
var en = (values) => ({ enum: [...values] });
var num = (minimum = 0, maximum) => ({
  type: "number",
  minimum,
  ...maximum === void 0 ? {} : { maximum }
});
var int = (minimum = 0, maximum) => ({
  type: "integer",
  minimum,
  ...maximum === void 0 ? {} : { maximum }
});
var nullable = (schema) => ({
  anyOf: [schema, { type: "null" }]
});
var arr = (items, maxItems) => ({
  type: "array",
  items,
  ...maxItems === void 0 ? {} : { maxItems }
});
var obj = (properties) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties
});
var ref = (name) => ({ $ref: `#/$defs/${name}` });
var id = str("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$");
var modelId = str("^[a-z0-9][a-z0-9._:/@-]{0,119}$");
var timestamp = str(
  "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z$"
);
var date = str("^\\d{4}-\\d{2}-\\d{2}$");
var semver = str("^\\d+\\.\\d+\\.\\d+(?:-[A-Za-z0-9.-]+)?$");
var reasons = arr(en(REPORT_SUPPRESSION_REASONS));
var basis = en(["descriptive", "out_of_sample_prediction"]);
var cell = obj({
  basis,
  n: int(),
  value: nullable(num(-1e15, 1e15)),
  ci: nullable(
    obj({
      low: num(-1e15, 1e15),
      high: num(-1e15, 1e15),
      level: { const: 0.95 }
    })
  ),
  suppressed: { type: "boolean" },
  suppression_reasons: reasons
});
var section = (row) => obj({
  basis,
  status: en(["shown", "suppressed"]),
  suppression_reasons: reasons,
  rows: arr(row)
});
var horizon = en(HORIZONS);
var label = obj({
  horizon_days: horizon,
  label_provenance: en(["harvested", "owner_corrected"]),
  outcome: obj({
    survived: nullable({ type: "boolean" }),
    survival_ratio: nullable(num(0, 1)),
    reverted: nullable({ type: "boolean" }),
    undone_by: nullable(en(["human", "agent"])),
    followup: nullable({ type: "boolean" }),
    report_outcome: nullable(
      en(["survived", "followup", "substantially_rewritten", "reverted"])
    ),
    reason_codes: arr(en(REASON_CODES))
  }),
  label_hash: str("^[0-9a-f]{64}$")
});
var methods = arr(en(REPORT_ATTRIBUTION_METHODS));
var dimension = en(["agent", "harness", "exact_model"]);
var costCoverage = en(TASK_COST_COVERAGES);
var costSource = en(TASK_COST_SOURCES);
var featureSchema = { ...CANDIDATE_FEATURES_V1_JSON_SCHEMA };
delete featureSchema.$schema;
delete featureSchema.$id;
var ARBITER_REPORT_V1_JSON_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.hokus.ai/arbiter_report/v1.json",
  title: "Hokusai arbiter_report/v1",
  ...obj({
    schema_version: { const: ARBITER_REPORT_SCHEMA_VERSION },
    data_origin: en(["scan", "fixture"]),
    repo: obj({
      host: { const: "github" },
      owner: str("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$"),
      name: { ...str("^[A-Za-z0-9._-]{1,100}$"), not: { enum: [".", ".."] } }
    }),
    scan: obj({
      scanned_at: timestamp,
      as_of: timestamp,
      scanner: obj({ package: { const: "@hokusai/scan" }, version: semver }),
      integration_branch: str("^[A-Za-z0-9._/-]{1,200}$"),
      lookback_days: int(1, 3650),
      window: obj({ merged_from: timestamp, merged_to: timestamp }),
      horizons_days: { ...arr(horizon, 3), minItems: 1, uniqueItems: true },
      contracts: obj({
        candidate_features: { const: "candidate_features/v1" },
        survival_label: { const: "1.0.0" },
        labeller_version: semver,
        normalization_version: semver
      })
    }),
    policy: obj({
      policy_version: semver,
      min_cell_n: int(1),
      min_agent_coverage: num(0, 1),
      min_harness_coverage: num(0, 1),
      min_exact_model_coverage: num(0, 1),
      min_cost_coverage: num(0, 1),
      min_reworked_for_retrospective: int(),
      ci_method: en(["wilson", "katz_log"]),
      ci_level: { const: 0.95 }
    }),
    coverage: obj({
      basis: { const: "descriptive" },
      prs_enumerated: int(),
      prs_eligible: int(),
      labels_by_horizon: arr(
        obj({
          horizon_days: horizon,
          labelled: int(),
          missing: arr(obj({ reason: en(MISSING_REASON_CODES), count: int() }))
        })
      ),
      attribution: obj({
        agent: obj({
          identified_agent: int(),
          identified_human_signal: int(),
          unknown: int(),
          rate: num(0, 1)
        }),
        harness: obj({ identified: int(), unknown: int(), rate: num(0, 1) }),
        exact_model: obj({
          identified: int(),
          unknown: int(),
          rate: num(0, 1)
        }),
        methods: arr(
          obj({
            dimension,
            method: en(REPORT_ATTRIBUTION_METHODS),
            count: int()
          })
        )
      })
    }),
    prs: arr(
      obj({
        pr_number: int(1),
        merged_at: timestamp,
        attribution: obj({
          agent: obj({
            status: en(["agent", "not_agent_signal", "unknown"]),
            confidence: nullable(num(0, 1)),
            methods
          }),
          harness: obj({
            id: nullable(id),
            confidence: nullable(num(0, 1)),
            methods
          }),
          exact_model: obj({
            id: nullable(modelId),
            confidence: nullable(num(0, 1)),
            methods,
            evidence: nullable(en(["first_party_executed", "heuristic"]))
          })
        }),
        features: ref("candidateFeatures"),
        labels: arr(label, 3),
        cost: nullable(
          obj({
            actual_usd: nullable(num()),
            estimated_usd: nullable(num()),
            cost_source: costSource,
            coverage: costCoverage,
            pricing_revision: nullable(id)
          })
        ),
        prediction: nullable(
          obj({
            basis: { const: "out_of_sample_prediction" },
            score: num(0, 1),
            flagged: { type: "boolean" }
          })
        )
      }),
      2e4
    ),
    aggregates: obj({
      survival_by_horizon: section(
        obj({
          horizon_days: horizon,
          outcome: en([
            "survived",
            "followup",
            "substantially_rewritten",
            "reverted"
          ]),
          cell
        })
      ),
      risk_ratios: section(
        obj({
          horizon_days: horizon,
          feature: en(Object.keys(REPORT_FEATURE_BUCKETS)),
          bucket: en([
            ...REPORT_FEATURE_BUCKETS.tests_changed,
            ...REPORT_FEATURE_BUCKETS.files_touched_bucket,
            ...REPORT_FEATURE_BUCKETS.loc_touched
          ]),
          rework_rate: cell,
          baseline_rate: cell,
          ratio: cell
        })
      ),
      survival_by_model: section(
        obj({ horizon_days: horizon, model_id: modelId, cell })
      ),
      survival_by_harness: section(
        obj({ horizon_days: horizon, harness_id: id, cell })
      ),
      cost_adjusted_survival_by_model: section(
        obj({
          horizon_days: horizon,
          model_id: modelId,
          cost_basis: { const: "actual" },
          cell
        })
      )
    }),
    retrospective: nullable(
      obj({
        basis: { const: "out_of_sample_prediction" },
        horizon_days: horizon,
        threshold: num(0, 1),
        calibration: en(["portable", "repo_calibrated"]),
        n_reworked: int(),
        precision: cell,
        recall: cell,
        flagged_share: cell,
        suppressed: { type: "boolean" },
        suppression_reasons: reasons
      })
    ),
    cost: nullable(
      obj({
        actual: obj({
          basis: { const: "descriptive" },
          total_usd: nullable(num()),
          cost_source: { const: "provider_reported" },
          coverage: costCoverage,
          prs_priced: int(),
          prs_unknown: int(),
          suppressed: { type: "boolean" },
          suppression_reasons: reasons
        }),
        estimated: obj({
          basis: { const: "descriptive" },
          kind: { const: "estimate" },
          total_usd: nullable(num()),
          cost_source: { const: "local_estimate" },
          pricing_revision: nullable(id),
          pricing_timestamp: nullable(timestamp),
          coverage: costCoverage,
          prs_priced: int(),
          prs_unknown: int(),
          unpriced_models: int(),
          suppressed: { type: "boolean" },
          suppression_reasons: reasons
        })
      })
    ),
    model_provenance: nullable(
      obj({
        head_id: id,
        head_version: semver,
        trained_on: id,
        training_repo_count: int(),
        split: en(["time_split", "leave_repo_out"]),
        split_date: date,
        repo_in_training_set: { type: "boolean" },
        trained_at: timestamp
      })
    ),
    eligibility: obj({
      exact_model_table: { type: "boolean" },
      harness_table: { type: "boolean" },
      cost_adjusted_by_model: { type: "boolean" },
      retrospective: { type: "boolean" },
      model_routing_cta: { type: "boolean" },
      reasons
    })
  }),
  $defs: { candidateFeatures: featureSchema }
});
var reportSchemaKit = Object.freeze({
  str,
  en,
  num,
  int,
  nullable,
  arr,
  obj,
  ref,
  id,
  modelId,
  timestamp,
  date,
  semver,
  reasons,
  basis,
  cell,
  horizon
});
function structural(schema, value, path4, errors, root) {
  const fail2 = (code, message) => errors.push({ path: path4 || "$", code, message });
  if ("$ref" in schema) {
    const name = String(schema.$ref).split("/").at(-1);
    structural(
      root.$defs[name],
      value,
      path4,
      errors,
      root
    );
    return;
  }
  if ("anyOf" in schema) {
    if (!schema.anyOf.some((s) => {
      const e = [];
      structural(s, value, path4, e, root);
      return e.length === 0;
    }))
      fail2("invalid_type", "No allowed shape matched.");
    return;
  }
  if ("const" in schema && value !== schema.const)
    fail2("invalid_value", "Unexpected constant.");
  if ("enum" in schema && !schema.enum.includes(value))
    fail2("invalid_value", "Unexpected enum value.");
  if (schema.type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      fail2("invalid_type", "Expected object.");
      return;
    }
    const object2 = value, props = schema.properties;
    for (const key of Object.keys(object2))
      if (!(key in props))
        errors.push({
          path: path4 ? `${path4}.${key}` : key,
          code: "invalid_value",
          message: "Unknown key."
        });
    for (const key of schema.required)
      if (!(key in object2))
        errors.push({
          path: path4 ? `${path4}.${key}` : key,
          code: "required",
          message: "Field is required."
        });
    for (const [key, s] of Object.entries(props))
      if (key in object2)
        structural(s, object2[key], path4 ? `${path4}.${key}` : key, errors, root);
  } else if (schema.type === "array") {
    if (!Array.isArray(value)) {
      fail2("invalid_type", "Expected array.");
      return;
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      fail2("invalid_value", "Too many items.");
    if (typeof schema.minItems === "number" && value.length < schema.minItems)
      fail2("invalid_value", "Too few items.");
    if (schema.uniqueItems === true && new Set(value).size !== value.length)
      fail2("invalid_value", "Duplicate items.");
    value.forEach(
      (v, i) => structural(schema.items, v, `${path4}[${i}]`, errors, root)
    );
  } else if (schema.type === "string") {
    if (typeof value !== "string") {
      fail2("invalid_type", "Expected string.");
      return;
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value))
      fail2("invalid_value", "String does not match pattern.");
    if (schema.not && schema.not.enum.includes(value))
      fail2("invalid_value", "Reserved value.");
  } else if (schema.type === "number" || schema.type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value) || schema.type === "integer" && !Number.isInteger(value)) {
      fail2("invalid_type", "Expected finite number.");
      return;
    }
    if (typeof schema.minimum === "number" && value < schema.minimum || typeof schema.maximum === "number" && value > schema.maximum)
      fail2("invalid_value", "Number out of bounds.");
  } else if (schema.type === "boolean" && typeof value !== "boolean")
    fail2("invalid_type", "Expected boolean.");
  else if (schema.type === "null" && value !== null)
    fail2("invalid_type", "Expected null.");
}
function descriptiveInvariants(report, hasProvenance, add2) {
  if (report.scan.horizons_days.some(
    (horizon3, index) => index > 0 && horizon3 <= report.scan.horizons_days[index - 1]
  ))
    add2("horizons_not_ascending", "scan.horizons_days");
  const checkCell = (c, path4, basis2) => {
    if (c.suppressed && (c.value !== null || c.ci !== null || !c.suppression_reasons.length))
      add2("suppressed_cell_has_value", path4);
    if (!c.suppressed && (c.value === null || c.suppression_reasons.length))
      add2("shown_cell_missing_value", path4);
    if (c.ci && c.value !== null && !(c.ci.low <= c.value && c.value <= c.ci.high))
      add2("ci_out_of_order", path4);
    if (basis2 && c.basis !== basis2)
      add2("descriptive_section_with_prediction_cell", path4);
    if (c.basis === "out_of_sample_prediction" && !hasProvenance)
      add2("prediction_without_provenance", path4);
  };
  const sections = report.aggregates;
  for (const [name, s] of Object.entries(sections)) {
    if (s.basis === "out_of_sample_prediction" && !hasProvenance)
      add2("prediction_without_provenance", `aggregates.${name}`);
    if (s.status === "suppressed" && !s.suppression_reasons.length)
      add2("section_status_mismatch", `aggregates.${name}`);
    s.rows.forEach((row, i) => {
      for (const [k, v] of Object.entries(row))
        if (k === "cell" || k.endsWith("_rate") || k === "ratio") {
          const c = v;
          checkCell(c, `aggregates.${name}.rows[${i}].${k}`, s.basis);
          if (s.status === "suppressed" && !c.suppressed)
            add2(
              "section_status_mismatch",
              `aggregates.${name}.rows[${i}].${k}`
            );
        }
      if (typeof row.horizon_days === "number" && !report.scan.horizons_days.includes(row.horizon_days))
        add2(
          "horizon_not_declared",
          `aggregates.${name}.rows[${i}].horizon_days`
        );
    });
  }
  report.aggregates.risk_ratios.rows.forEach((row, index) => {
    const allowed = REPORT_FEATURE_BUCKETS[row.feature];
    if (!allowed || !allowed.includes(row.bucket))
      add2(
        "feature_bucket_mismatch",
        `aggregates.risk_ratios.rows[${index}].bucket`
      );
  });
  if (report.eligibility.model_routing_cta && !report.eligibility.exact_model_table)
    add2("cta_without_exact_model", "eligibility.model_routing_cta");
  for (const [flag, name] of [
    ["exact_model_table", "survival_by_model"],
    ["harness_table", "survival_by_harness"],
    ["cost_adjusted_by_model", "cost_adjusted_survival_by_model"]
  ])
    if (!report.eligibility[flag] && report.aggregates[name].status === "shown")
      add2("model_table_ineligible_but_shown", `aggregates.${name}`);
  if (report.eligibility.cost_adjusted_by_model && (!report.cost || report.cost.actual.suppressed))
    add2(
      "cost_adjusted_needs_actual_cost",
      "eligibility.cost_adjusted_by_model"
    );
  if (report.prs.length !== report.coverage.prs_enumerated || report.coverage.attribution.agent.identified_agent + report.coverage.attribution.agent.identified_human_signal + report.coverage.attribution.agent.unknown !== report.coverage.prs_enumerated || report.coverage.attribution.harness.identified + report.coverage.attribution.harness.unknown !== report.coverage.prs_enumerated || report.coverage.attribution.exact_model.identified + report.coverage.attribution.exact_model.unknown !== report.coverage.prs_enumerated)
    add2("coverage_sum_mismatch", "coverage");
  report.prs.forEach((pr2, i) => {
    if (pr2.labels.length !== report.scan.horizons_days.length || new Set(pr2.labels.map((l) => l.horizon_days)).size !== report.scan.horizons_days.length || pr2.labels.some((l) => !report.scan.horizons_days.includes(l.horizon_days)))
      add2("labels_horizon_mismatch", `prs[${i}].labels`);
    pr2.labels.forEach((l, j) => {
      if (!report.scan.horizons_days.includes(l.horizon_days))
        add2("horizon_not_declared", `prs[${i}].labels[${j}].horizon_days`);
      if (l.outcome.report_outcome !== deriveReportOutcome(l.outcome))
        add2(
          "label_outcome_inconsistent",
          `prs[${i}].labels[${j}].outcome.report_outcome`
        );
    });
  });
  return { checkCell };
}
function invariant(report) {
  const errors = [];
  const add2 = (code, path4) => errors.push({ code: "invalid_value", path: path4, message: code });
  const { checkCell } = descriptiveInvariants(
    report,
    report.model_provenance !== null,
    add2
  );
  report.prs.forEach((pr2, i) => {
    if (pr2.prediction && !report.model_provenance)
      add2("prediction_without_provenance", `prs[${i}].prediction`);
  });
  if (report.retrospective) {
    if (!report.model_provenance)
      add2("prediction_without_provenance", "retrospective");
    for (const k of ["precision", "recall", "flagged_share"])
      checkCell(
        report.retrospective[k],
        `retrospective.${k}`,
        report.retrospective.basis
      );
    if (!report.eligibility.retrospective && !report.retrospective.suppressed)
      add2("model_table_ineligible_but_shown", "retrospective");
  }
  return errors;
}
function validateArbiterReportV1(input) {
  try {
    const errors = [];
    structural(
      ARBITER_REPORT_V1_JSON_SCHEMA,
      input,
      "",
      errors,
      ARBITER_REPORT_V1_JSON_SCHEMA
    );
    if (errors.length) return { ok: false, errors };
    const report = input;
    return errors.push(...invariant(report)), errors.length ? { ok: false, errors } : { ok: true, value: report };
  } catch {
    return {
      ok: false,
      errors: [
        { path: "$", code: "invalid_value", message: "Malformed report." }
      ]
    };
  }
}

// ../core/src/arbiter-report-v2.ts
var ARBITER_REPORT_V2_SCHEMA_VERSION = "arbiter_report/v2";
var RETROSPECTIVE_TARGETS = Object.freeze(
  Object.keys(CORRECTIVE_REWORK_DEFINITIONS)
);
var RETROSPECTIVE_SEGMENTS = ["all", "agent_attributed"];
var RETROSPECTIVE_PERIODS = ["all", "after_reader_cutoff"];
var RETROSPECTIVE_CALIBRATION_KINDS = [
  "portable",
  "repo_calibrated"
];
var PREDICTION_EXCLUSION_REASONS = [
  "merged_before_split",
  "in_calibration_rows",
  "dependency_bot"
];
var PREDICTION_NOT_SCORED_REASONS = [
  "missing_merge_time_inputs",
  "unsupported_input"
];
var TARGET_NOT_EVALUABLE_REASONS = [
  "horizon_not_mature",
  "label_missing"
];
var RETROSPECTIVE_UNAVAILABLE_REASONS = [
  "no_artifact",
  "artifact_unverified",
  "provenance_invalid",
  "target_not_supported",
  "local_calibration_undefined",
  "below_min_local_labels",
  "class_requirements_unmet"
];
var SCORED_NOT_REPORTED_REASONS = [
  "shared_landing_commit",
  "outside_report_window",
  "not_in_report"
];
var sha256 = reportSchemaKit.str("^[0-9a-f]{64}$");
var counted = (values) => reportSchemaKit.arr(reportSchemaKit.obj({ reason: reportSchemaKit.en(values), count: reportSchemaKit.int(1) }));
var horizon2 = reportSchemaKit.horizon;
var target = reportSchemaKit.en(RETROSPECTIVE_TARGETS);
var v1 = structuredClone(
  ARBITER_REPORT_V1_JSON_SCHEMA
);
var v1Pr = v1.properties.prs.items;
var v1Policy = v1.properties.policy;
var without = (props, drop) => Object.fromEntries(
  Object.entries(props).filter(([key]) => !drop.includes(key))
);
var prProps = without(v1Pr.properties, ["prediction"]);
var OPTIONAL_PR_FIELDS = ["author_is_bot", "dependency_bot"];
var prRowClosed = reportSchemaKit.obj({
  ...prProps,
  agent_at_merge: {
    ...reportSchemaKit.en(["agent", "not_agent_signal", "unknown"]),
    description: "agent: the PR names a coding agent under the public agent attribution protocol, from evidence that existed at merge time; a dependency bot is never an agent. not_agent_signal: no agent signal and the author is known. unknown: anything else; never read as human."
  },
  author_is_bot: {
    type: "boolean",
    description: "The PR author is a bot account. Optional: absent from reports built before HOK-3681."
  },
  dependency_bot: {
    type: "boolean",
    description: "The PR author is a dependency-update bot. Optional: absent from reports built before HOK-3681."
  },
  targets: reportSchemaKit.arr(
    reportSchemaKit.obj({
      target,
      horizon_days: horizon2,
      status: reportSchemaKit.en(["mature", "immature", "missing"]),
      positive: reportSchemaKit.nullable({ type: "boolean" })
    }),
    RETROSPECTIVE_TARGETS.length * 3
  ),
  predictions: reportSchemaKit.arr(
    reportSchemaKit.obj({
      calibration_ref: reportSchemaKit.id,
      status: reportSchemaKit.en(["scored", "not_scored", "excluded"]),
      reason: reportSchemaKit.nullable(
        reportSchemaKit.en([
          ...PREDICTION_EXCLUSION_REASONS,
          ...PREDICTION_NOT_SCORED_REASONS
        ])
      ),
      score: reportSchemaKit.nullable(reportSchemaKit.num(0, 1)),
      flagged: reportSchemaKit.nullable({ type: "boolean" })
    }),
    16
  )
});
var prRow = {
  ...prRowClosed,
  required: prRowClosed.required.filter(
    (key) => !OPTIONAL_PR_FIELDS.includes(key)
  )
};
var policy = reportSchemaKit.obj({
  ...v1Policy.properties,
  min_local_calibration_labels: reportSchemaKit.nullable(reportSchemaKit.int(1))
});
var unavailable = reportSchemaKit.arr(reportSchemaKit.en(RETROSPECTIVE_UNAVAILABLE_REASONS));
var head = reportSchemaKit.obj({
  head_ref: reportSchemaKit.id,
  head_id: reportSchemaKit.id,
  head_version: reportSchemaKit.semver,
  artifact_sha256: sha256,
  artifact_format: reportSchemaKit.id,
  feature_contract: reportSchemaKit.obj({ id: reportSchemaKit.id, version: reportSchemaKit.semver }),
  target,
  horizon_days: horizon2,
  score_direction: { const: "higher_is_riskier" },
  reader: reportSchemaKit.nullable(reportSchemaKit.obj({ model: reportSchemaKit.modelId, knowledge_cutoff: reportSchemaKit.date })),
  training: reportSchemaKit.obj({
    corpus_id: reportSchemaKit.id,
    dataset_version: reportSchemaKit.nullable(reportSchemaKit.semver),
    dataset_sha256: reportSchemaKit.nullable(sha256),
    repo_count: reportSchemaKit.int(1),
    repo_membership: reportSchemaKit.en(["excluded", "included"]),
    split: reportSchemaKit.en(["leave_repo_out", "time_split"]),
    split_manifest_sha256: reportSchemaKit.nullable(sha256),
    rows_merged_before: reportSchemaKit.timestamp,
    labels_observed_by: reportSchemaKit.timestamp
  }),
  trained_at: reportSchemaKit.timestamp
});
var calibration = reportSchemaKit.obj({
  calibration_ref: reportSchemaKit.id,
  head_ref: reportSchemaKit.id,
  kind: reportSchemaKit.en(RETROSPECTIVE_CALIBRATION_KINDS),
  version: reportSchemaKit.nullable(reportSchemaKit.semver),
  status: reportSchemaKit.en(["available", "unavailable"]),
  unavailable_reasons: unavailable,
  threshold: reportSchemaKit.nullable(
    reportSchemaKit.obj({ value: reportSchemaKit.num(0, 1), comparison: { const: "gte" } })
  ),
  fit: reportSchemaKit.nullable(
    reportSchemaKit.obj({
      method: reportSchemaKit.id,
      rows_merged_before: reportSchemaKit.timestamp,
      labels_observed_by: reportSchemaKit.timestamp,
      n_rows: reportSchemaKit.int(),
      n_positive: reportSchemaKit.int()
    })
  )
});
var result = reportSchemaKit.obj({
  target,
  horizon_days: horizon2,
  calibration_ref: reportSchemaKit.id,
  segment: reportSchemaKit.en(RETROSPECTIVE_SEGMENTS),
  period: reportSchemaKit.en(RETROSPECTIVE_PERIODS),
  basis: { const: "out_of_sample_prediction" },
  status: reportSchemaKit.en(["shown", "suppressed"]),
  suppression_reasons: reportSchemaKit.reasons,
  counts: reportSchemaKit.obj({
    eligible: reportSchemaKit.int(),
    scored: reportSchemaKit.int(),
    evaluable: reportSchemaKit.int(),
    flagged: reportSchemaKit.int(),
    positive: reportSchemaKit.int(),
    tp: reportSchemaKit.int(),
    fp: reportSchemaKit.int(),
    fn: reportSchemaKit.int(),
    tn: reportSchemaKit.int()
  }),
  excluded: counted(PREDICTION_EXCLUSION_REASONS),
  not_scored: counted(PREDICTION_NOT_SCORED_REASONS),
  not_evaluable: counted(TARGET_NOT_EVALUABLE_REASONS),
  precision: reportSchemaKit.cell,
  recall: reportSchemaKit.cell,
  flag_rate: reportSchemaKit.cell,
  base_rate: reportSchemaKit.cell
});
var keptProps = without(v1.properties, ["retrospective", "model_provenance"]);
var ARBITER_REPORT_V2_JSON_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.hokus.ai/arbiter_report/v2.json",
  title: "Hokusai arbiter_report/v2 (proposed)",
  ...reportSchemaKit.obj({
    ...keptProps,
    schema_version: { const: ARBITER_REPORT_V2_SCHEMA_VERSION },
    policy,
    prs: reportSchemaKit.arr(prRow, 2e4),
    retrospective: reportSchemaKit.obj({
      status: reportSchemaKit.en(["available", "unavailable"]),
      unavailable_reasons: unavailable,
      heads: reportSchemaKit.arr(head, 4),
      calibrations: reportSchemaKit.arr(calibration, 8),
      results: reportSchemaKit.arr(result, 64),
      scored_not_reported: reportSchemaKit.nullable(
        reportSchemaKit.obj({
          head_ref: reportSchemaKit.id,
          calibration_ref: reportSchemaKit.id,
          periods: reportSchemaKit.arr(
            reportSchemaKit.obj({
              period: reportSchemaKit.en(RETROSPECTIVE_PERIODS),
              scored: reportSchemaKit.int(),
              reported: reportSchemaKit.int(),
              not_reported: counted(SCORED_NOT_REPORTED_REASONS),
              not_reported_flagged: counted(SCORED_NOT_REPORTED_REASONS)
            }),
            RETROSPECTIVE_PERIODS.length
          )
        })
      )
    })
  }),
  $defs: v1.$defs
});
var mergedAfterReaderCutoff = (mergedAt, knowledgeCutoff) => {
  const time = Date.parse(mergedAt);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) > knowledgeCutoff;
};
var tally = (order, seen) => order.flatMap((reason) => {
  const count = seen.filter((s) => s === reason).length;
  return count ? [{ reason, count }] : [];
});
function deriveRetrospectiveCounts(prs, key, readerCutoff = null) {
  const rows = prs.filter(
    (pr2) => (key.segment === "all" || pr2.agent_at_merge === "agent") && (key.period === "all" || readerCutoff !== null && mergedAfterReaderCutoff(pr2.merged_at, readerCutoff))
  );
  const c = {
    eligible: 0,
    scored: 0,
    evaluable: 0,
    flagged: 0,
    positive: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    tn: 0
  };
  const excluded = [];
  const notScored = [];
  const notEvaluable = [];
  for (const pr2 of rows) {
    const p = pr2.predictions.find(
      (x) => x.calibration_ref === key.calibration_ref
    );
    if (!p) continue;
    if (p.status === "excluded") {
      excluded.push(p.reason);
      continue;
    }
    c.eligible++;
    if (p.status === "not_scored") {
      notScored.push(
        p.reason
      );
      continue;
    }
    c.scored++;
    if (p.flagged) c.flagged++;
    const t = pr2.targets.find(
      (x) => x.target === key.target && x.horizon_days === key.horizon_days
    );
    if (!t || t.status !== "mature" || t.positive === null) {
      notEvaluable.push(
        t?.status === "immature" ? "horizon_not_mature" : "label_missing"
      );
      continue;
    }
    c.evaluable++;
    if (t.positive) c.positive++;
    if (p.flagged && t.positive) c.tp++;
    else if (p.flagged) c.fp++;
    else if (t.positive) c.fn++;
    else c.tn++;
  }
  const ratio3 = (num2, den) => ({
    n: den,
    value: den ? num2 / den : null
  });
  return {
    counts: c,
    excluded: tally(PREDICTION_EXCLUSION_REASONS, excluded),
    not_scored: tally(PREDICTION_NOT_SCORED_REASONS, notScored),
    not_evaluable: tally(TARGET_NOT_EVALUABLE_REASONS, notEvaluable),
    precision: ratio3(c.tp, c.tp + c.fp),
    recall: ratio3(c.tp, c.tp + c.fn),
    flag_rate: ratio3(c.flagged, c.scored),
    base_rate: ratio3(c.positive, c.evaluable)
  };
}
function sortedJson(value) {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object2 = value;
    return `{${Object.keys(object2).sort().map((key) => `${JSON.stringify(key)}:${sortedJson(object2[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
var VALUE_TOLERANCE = 1e-9;
var at = (iso) => Date.parse(iso);
var isFlaggedAtThreshold = (score, threshold) => score >= threshold.value;
var mergedAtOrBeforeCutoff = (mergedAt, labelsObservedBy) => at(mergedAt) <= at(labelsObservedBy);
function invariantV2(report) {
  const errors = [];
  const add2 = (code, path4) => errors.push({ code: "invalid_value", path: path4, message: code });
  const retro = report.retrospective;
  const hasProvenance = retro.status === "available" && retro.heads.length > 0;
  const { checkCell } = descriptiveInvariants(report, hasProvenance, add2);
  if (retro.status === "available" ? retro.unavailable_reasons.length > 0 || !retro.heads.length || !retro.calibrations.length || !retro.results.length : !retro.unavailable_reasons.length || retro.results.length > 0)
    add2("retrospective_status_mismatch", "retrospective");
  const unreported = retro.scored_not_reported;
  if (unreported) {
    const path4 = "retrospective.scored_not_reported";
    const head2 = retro.heads.find((h) => h.head_ref === unreported.head_ref);
    const calibration2 = retro.calibrations.find(
      (c) => c.calibration_ref === unreported.calibration_ref
    );
    if (!head2) add2("reference_unknown", `${path4}.head_ref`);
    if (!calibration2 || calibration2.head_ref !== unreported.head_ref || calibration2.status !== "available")
      add2("reference_unknown", `${path4}.calibration_ref`);
    const cutoff = head2?.reader?.knowledge_cutoff ?? null;
    const wanted = RETROSPECTIVE_PERIODS.filter(
      (period) => period === "all" || cutoff !== null
    );
    const total = (counts) => counts.reduce((sum, item) => sum + item.count, 0);
    const of = (counts, reason) => counts.find((item) => item.reason === reason)?.count ?? 0;
    const ordered3 = (counts) => counts.map((item) => SCORED_NOT_REPORTED_REASONS.indexOf(item.reason)).every((index, i, all2) => i === 0 || index > all2[i - 1]);
    if (unreported.periods.length !== wanted.length || unreported.periods.some((p, i) => p.period !== wanted[i]))
      add2("scored_not_reported_inconsistent", `${path4}.periods`);
    const all = unreported.periods.find((p) => p.period === "all");
    unreported.periods.forEach((p, i) => {
      const inPeriod = report.prs.filter(
        (pr2) => p.period === "all" || cutoff !== null && mergedAfterReaderCutoff(pr2.merged_at, cutoff)
      ).length;
      if (p.scored !== p.reported + total(p.not_reported) || p.reported > inPeriod || !ordered3(p.not_reported) || !ordered3(p.not_reported_flagged) || SCORED_NOT_REPORTED_REASONS.some(
        (reason) => of(p.not_reported_flagged, reason) > of(p.not_reported, reason) || all !== void 0 && (of(p.not_reported, reason) > of(all.not_reported, reason) || of(p.not_reported_flagged, reason) > of(all.not_reported_flagged, reason))
      ) || all !== void 0 && (p.scored > all.scored || p.reported > all.reported))
        add2("scored_not_reported_inconsistent", `${path4}.periods[${i}]`);
    });
  }
  const heads = /* @__PURE__ */ new Map();
  retro.heads.forEach((h, i) => {
    if (heads.has(h.head_ref))
      add2("reference_duplicate", `retrospective.heads[${i}].head_ref`);
    heads.set(h.head_ref, h);
    const t = h.training;
    if (t.split === "leave_repo_out" && t.repo_membership === "included")
      add2("split_membership_conflict", `retrospective.heads[${i}].training`);
    if (at(t.rows_merged_before) > at(t.labels_observed_by) || at(t.labels_observed_by) > at(h.trained_at))
      add2(
        "training_cutoffs_out_of_order",
        `retrospective.heads[${i}].training`
      );
    if (!report.scan.horizons_days.includes(h.horizon_days))
      add2("horizon_not_declared", `retrospective.heads[${i}].horizon_days`);
  });
  const calibrations = /* @__PURE__ */ new Map();
  retro.calibrations.forEach((c, i) => {
    const path4 = `retrospective.calibrations[${i}]`;
    if (calibrations.has(c.calibration_ref))
      add2("reference_duplicate", `${path4}.calibration_ref`);
    calibrations.set(c.calibration_ref, c);
    if (!heads.has(c.head_ref)) add2("reference_unknown", `${path4}.head_ref`);
    const available = c.status === "available";
    const stateOk = available ? !c.unavailable_reasons.length && c.threshold !== null && c.version !== null && (c.kind === "portable" || c.fit !== null) : c.unavailable_reasons.length > 0 && c.threshold === null;
    if (!stateOk) add2("calibration_state_inconsistent", path4);
    if (c.kind === "repo_calibrated" && available && c.fit) {
      const min = report.policy.min_local_calibration_labels;
      if (min === null || c.fit.n_rows < min)
        add2("local_calibration_below_minimum", `${path4}.fit`);
      if (at(c.fit.rows_merged_before) > at(c.fit.labels_observed_by))
        add2("training_cutoffs_out_of_order", `${path4}.fit`);
    }
  });
  const usedTargets = new Set(
    retro.results.map((r) => `${r.target}@${r.horizon_days}`)
  );
  report.prs.forEach((pr2, i) => {
    const path4 = `prs[${i}]`;
    if (!hasProvenance && pr2.predictions.length)
      add2("prediction_without_provenance", `${path4}.predictions`);
    const targetKeys = pr2.targets.map((t) => `${t.target}@${t.horizon_days}`);
    if (new Set(targetKeys).size !== targetKeys.length || [...usedTargets].some((key) => !targetKeys.includes(key)))
      add2("target_label_inconsistent", `${path4}.targets`);
    pr2.targets.forEach((t, j) => {
      if (t.status === "mature" !== (t.positive !== null))
        add2("target_label_inconsistent", `${path4}.targets[${j}]`);
      if (!report.scan.horizons_days.includes(t.horizon_days))
        add2("horizon_not_declared", `${path4}.targets[${j}].horizon_days`);
    });
    const refs = pr2.predictions.map((p) => p.calibration_ref);
    const expectedRefs = retro.calibrations.filter((c) => c.status === "available").map((c) => c.calibration_ref);
    if (new Set(refs).size !== refs.length || refs.length !== expectedRefs.length || expectedRefs.some((ref3) => !refs.includes(ref3)))
      add2("prediction_coverage_mismatch", `${path4}.predictions`);
    pr2.predictions.forEach((p, j) => {
      const pp = `${path4}.predictions[${j}]`;
      const cal = calibrations.get(p.calibration_ref);
      if (!cal) {
        add2("reference_unknown", `${pp}.calibration_ref`);
        return;
      }
      const reasonOk = p.status === "scored" ? p.reason === null : p.status === "excluded" ? PREDICTION_EXCLUSION_REASONS.includes(
        p.reason ?? ""
      ) : PREDICTION_NOT_SCORED_REASONS.includes(
        p.reason ?? ""
      );
      const valuesOk = p.status === "scored" ? p.score !== null && p.flagged !== null : p.score === null && p.flagged === null;
      if (!reasonOk || !valuesOk || cal.status !== "available")
        add2("prediction_state_inconsistent", pp);
      if (p.status === "scored" && p.score !== null && cal.threshold && p.flagged !== isFlaggedAtThreshold(p.score, cal.threshold))
        add2("flag_threshold_mismatch", pp);
      if (p.status !== "excluded") {
        const h = heads.get(cal.head_ref);
        if (h && h.training.split === "time_split" && mergedAtOrBeforeCutoff(pr2.merged_at, h.training.labels_observed_by))
          add2("prediction_before_split", pp);
        if (cal.kind === "repo_calibrated" && cal.fit && mergedAtOrBeforeCutoff(pr2.merged_at, cal.fit.labels_observed_by))
          add2("calibration_rows_overlap", pp);
      }
    });
  });
  const keys = /* @__PURE__ */ new Set();
  retro.results.forEach((r, i) => {
    const path4 = `retrospective.results[${i}]`;
    const key = `${r.target}@${r.horizon_days}/${r.calibration_ref}/${r.segment}/${r.period}`;
    if (keys.has(key)) add2("result_key_duplicate", path4);
    keys.add(key);
    if (!report.scan.horizons_days.includes(r.horizon_days))
      add2("horizon_not_declared", `${path4}.horizon_days`);
    const cal = calibrations.get(r.calibration_ref);
    if (!cal) {
      add2("reference_unknown", `${path4}.calibration_ref`);
      return;
    }
    const h = heads.get(cal.head_ref);
    if (h && (h.target !== r.target || h.horizon_days !== r.horizon_days))
      add2("target_mismatch", path4);
    if (cal.status !== "available") add2("calibration_state_inconsistent", path4);
    if (r.status === "suppressed" && !r.suppression_reasons.length)
      add2("section_status_mismatch", path4);
    if (r.status === "shown" && r.suppression_reasons.length)
      add2("section_status_mismatch", path4);
    if (r.status === "shown" && !report.eligibility.retrospective)
      add2("model_table_ineligible_but_shown", path4);
    const cutoff = h?.reader?.knowledge_cutoff ?? null;
    if (r.period === "after_reader_cutoff" && cutoff === null)
      add2("reader_cutoff_missing", `${path4}.period`);
    const d = deriveRetrospectiveCounts(report.prs, r, cutoff);
    const same = (a, b) => sortedJson(a) === sortedJson(b);
    if (!same(d.counts, r.counts) || !same(d.excluded, r.excluded) || !same(d.not_scored, r.not_scored) || !same(d.not_evaluable, r.not_evaluable))
      add2("result_counts_not_reproducible", `${path4}.counts`);
    for (const m of [
      "precision",
      "recall",
      "flag_rate",
      "base_rate"
    ]) {
      const cell3 = r[m];
      checkCell(cell3, `${path4}.${m}`, "out_of_sample_prediction");
      if (r.status === "suppressed" && !cell3.suppressed)
        add2("section_status_mismatch", `${path4}.${m}`);
      if (cell3.n !== d[m].n) add2("result_metric_mismatch", `${path4}.${m}`);
      if (!cell3.suppressed) {
        if (d[m].value === null) add2("zero_denominator_shown", `${path4}.${m}`);
        else if (cell3.value === null || Math.abs(cell3.value - d[m].value) > VALUE_TOLERANCE)
          add2("result_metric_mismatch", `${path4}.${m}`);
      }
    }
  });
  retro.results.forEach((r, i) => {
    const reader = heads.get(
      calibrations.get(r.calibration_ref)?.head_ref ?? ""
    )?.reader;
    if (reader && r.period === "all" && !keys.has(
      `${r.target}@${r.horizon_days}/${r.calibration_ref}/${r.segment}/after_reader_cutoff`
    ))
      add2("reader_period_missing", `retrospective.results[${i}]`);
  });
  return errors;
}
function validateArbiterReportV2(input) {
  try {
    const errors = [];
    structural(
      ARBITER_REPORT_V2_JSON_SCHEMA,
      input,
      "",
      errors,
      ARBITER_REPORT_V2_JSON_SCHEMA
    );
    if (errors.length) return { ok: false, errors };
    const report = input;
    errors.push(...invariantV2(report));
    return errors.length ? { ok: false, errors } : { ok: true, value: report };
  } catch {
    return {
      ok: false,
      errors: [
        { path: "$", code: "invalid_value", message: "Malformed report." }
      ]
    };
  }
}

// ../core/src/arbiter-shadow-record.ts
var ARBITER_SHADOW_SCORE_SCHEMA_VERSION = "arbiter_shadow_score/v1";
var ARBITER_SHADOW_OUTCOME_SCHEMA_VERSION = "arbiter_shadow_outcome/v1";
var ARBITER_SHADOW_STATE_SCHEMA_VERSION = "arbiter_shadow_state/v1";
var ARBITER_SHADOW_RUN_STATUSES = ["ok", "partial", "error"];
var ARBITER_SHADOW_ERROR_CODES = [
  "INVALID_ARG",
  "NOT_A_GIT_REPO",
  "SHALLOW_CLONE",
  "DATA_DIR_UNWRITABLE",
  "STATE_CORRUPT",
  "CURSOR_RESET",
  "EXTRACT_FAILED",
  "LABEL_FAILED",
  "INVALID_ROW",
  "INTERNAL"
];
var ARBITER_SHADOW_FORBIDDEN_KEYS = /* @__PURE__ */ new Set([
  // Core raw-content names
  "rawTaskText",
  "rawCode",
  "rawLog",
  "prompt",
  "rawPrompt",
  "rawContent",
  // Additional forbidden keys for shadow mode
  "diff",
  "patch",
  "body",
  "title",
  "commit_message",
  "author_email",
  "author_name",
  "line_ranges",
  "path"
]);
function fieldError2(path4, message, code) {
  return { path: path4, message, code };
}
function isPlainObject2(value) {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function findForbiddenKeys(obj2, path4 = "$") {
  const errors = [];
  if (!isPlainObject2(obj2)) {
    return errors;
  }
  for (const [key, value] of Object.entries(obj2)) {
    if (ARBITER_SHADOW_FORBIDDEN_KEYS.has(key)) {
      errors.push(fieldError2(path4 === "$" ? key : `${path4}.${key}`, `Forbidden key.`, "invalid_value"));
    }
    if (isPlainObject2(value)) {
      errors.push(...findForbiddenKeys(value, path4 === "$" ? key : `${path4}.${key}`));
    } else if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (isPlainObject2(item)) {
          errors.push(...findForbiddenKeys(item, `${path4 === "$" ? key : `${path4}.${key}`}[${i}]`));
        }
      }
    }
  }
  return errors;
}
function validateShadowScoreRow(input) {
  const errors = [];
  if (!isPlainObject2(input)) {
    return {
      ok: false,
      errors: [fieldError2("$", "Score row must be a plain object.", "invalid_type")]
    };
  }
  const allowedKeys = /* @__PURE__ */ new Set([
    "schema_version",
    "repo",
    "pr_number",
    "merge_sha",
    "merged_at",
    "scored_at",
    "scorer_id",
    "scorer_version",
    "score",
    "threshold",
    "would_flag",
    "features"
  ]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      errors.push(fieldError2(key, `Unknown field.`, "invalid_value"));
    }
  }
  if (!("schema_version" in input)) {
    errors.push(fieldError2("schema_version", "Field is required.", "required"));
  } else if (input.schema_version !== ARBITER_SHADOW_SCORE_SCHEMA_VERSION) {
    errors.push(
      fieldError2(
        "schema_version",
        `Expected "${ARBITER_SHADOW_SCORE_SCHEMA_VERSION}".`,
        typeof input.schema_version === "string" ? "invalid_value" : "invalid_type"
      )
    );
  }
  if (!("repo" in input)) {
    errors.push(fieldError2("repo", "Field is required.", "required"));
  } else if (typeof input.repo !== "string" || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(input.repo)) {
    errors.push(fieldError2("repo", 'Must be "owner/name".', "invalid_value"));
  }
  if (!("pr_number" in input)) {
    errors.push(fieldError2("pr_number", "Field is required.", "required"));
  } else if (input.pr_number !== null && typeof input.pr_number === "number") {
    if (!Number.isInteger(input.pr_number) || input.pr_number <= 0) {
      errors.push(fieldError2("pr_number", "Must be an integer > 0 or null.", "invalid_value"));
    }
  } else if (input.pr_number !== null) {
    errors.push(fieldError2("pr_number", "Must be an integer > 0 or null.", "invalid_value"));
  }
  if (!("merge_sha" in input)) {
    errors.push(fieldError2("merge_sha", "Field is required.", "required"));
  } else if (typeof input.merge_sha !== "string" || !/^[0-9a-f]{40}$/.test(input.merge_sha)) {
    errors.push(fieldError2("merge_sha", "Must be 40 lowercase hex characters.", "invalid_value"));
  }
  if (!("merged_at" in input)) {
    errors.push(fieldError2("merged_at", "Field is required.", "required"));
  } else if (typeof input.merged_at === "string" && Number.isNaN(Date.parse(input.merged_at))) {
    errors.push(fieldError2("merged_at", "Must be valid ISO 8601 date.", "invalid_value"));
  } else if (typeof input.merged_at !== "string") {
    errors.push(fieldError2("merged_at", "Must be valid ISO 8601 date.", "invalid_value"));
  }
  if (!("scored_at" in input)) {
    errors.push(fieldError2("scored_at", "Field is required.", "required"));
  } else if (typeof input.scored_at === "string" && Number.isNaN(Date.parse(input.scored_at))) {
    errors.push(fieldError2("scored_at", "Must be valid ISO 8601 date.", "invalid_value"));
  } else if (typeof input.scored_at !== "string") {
    errors.push(fieldError2("scored_at", "Must be valid ISO 8601 date.", "invalid_value"));
  }
  if (!("scorer_id" in input)) {
    errors.push(fieldError2("scorer_id", "Field is required.", "required"));
  } else if (typeof input.scorer_id !== "string" || input.scorer_id === "") {
    errors.push(fieldError2("scorer_id", "Must be a non-empty string.", "invalid_value"));
  }
  if (!("scorer_version" in input)) {
    errors.push(fieldError2("scorer_version", "Field is required.", "required"));
  } else if (typeof input.scorer_version !== "string" || input.scorer_version === "") {
    errors.push(fieldError2("scorer_version", "Must be a non-empty string.", "invalid_value"));
  }
  if (!("score" in input)) {
    errors.push(fieldError2("score", "Field is required.", "required"));
  } else if (typeof input.score !== "number" || !Number.isFinite(input.score) || input.score < 0 || input.score > 1) {
    errors.push(fieldError2("score", "Must be a finite number in [0, 1].", "invalid_value"));
  }
  if (!("threshold" in input)) {
    errors.push(fieldError2("threshold", "Field is required.", "required"));
  } else if (typeof input.threshold !== "number" || !Number.isFinite(input.threshold) || input.threshold < 0 || input.threshold > 1) {
    errors.push(fieldError2("threshold", "Must be a finite number in [0, 1].", "invalid_value"));
  }
  if (!("would_flag" in input)) {
    errors.push(fieldError2("would_flag", "Field is required.", "required"));
  } else if (typeof input.would_flag !== "boolean") {
    errors.push(fieldError2("would_flag", "Must be a boolean.", "invalid_value"));
  } else if ("score" in input && "threshold" in input && typeof input.score === "number" && typeof input.threshold === "number" && Number.isFinite(input.score) && Number.isFinite(input.threshold)) {
    const expectedFlag = input.score < input.threshold;
    if (input.would_flag !== expectedFlag) {
      errors.push(
        fieldError2(
          "would_flag",
          `Must be ${expectedFlag} (score ${input.score.toFixed(3)} < threshold ${input.threshold.toFixed(3)}).`,
          "invalid_value"
        )
      );
    }
  }
  if (!("features" in input)) {
    errors.push(fieldError2("features", "Field is required.", "required"));
  } else {
    const featResult = validateCandidateFeaturesV1(input.features);
    if (!featResult.ok) {
      errors.push(...featResult.errors.map((e) => ({ ...e, path: `features.${e.path}` })));
    }
  }
  errors.push(...findForbiddenKeys(input));
  return errors.length === 0 ? { ok: true, value: input } : { ok: false, errors };
}
function validateShadowOutcomeRow(input) {
  const errors = [];
  if (!isPlainObject2(input)) {
    return {
      ok: false,
      errors: [fieldError2("$", "Outcome row must be a plain object.", "invalid_type")]
    };
  }
  const allowedKeys = /* @__PURE__ */ new Set([
    "schema_version",
    "repo",
    "pr_number",
    "merge_sha",
    "horizon_days",
    "labelled_at",
    "survived",
    "label"
  ]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      errors.push(fieldError2(key, `Unknown field.`, "invalid_value"));
    }
  }
  if (!("schema_version" in input)) {
    errors.push(fieldError2("schema_version", "Field is required.", "required"));
  } else if (input.schema_version !== ARBITER_SHADOW_OUTCOME_SCHEMA_VERSION) {
    errors.push(
      fieldError2(
        "schema_version",
        `Expected "${ARBITER_SHADOW_OUTCOME_SCHEMA_VERSION}".`,
        typeof input.schema_version === "string" ? "invalid_value" : "invalid_type"
      )
    );
  }
  if (!("repo" in input)) {
    errors.push(fieldError2("repo", "Field is required.", "required"));
  } else if (typeof input.repo !== "string" || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(input.repo)) {
    errors.push(fieldError2("repo", 'Must be "owner/name".', "invalid_value"));
  }
  if (!("pr_number" in input)) {
    errors.push(fieldError2("pr_number", "Field is required.", "required"));
  } else if (input.pr_number !== null && typeof input.pr_number === "number") {
    if (!Number.isInteger(input.pr_number) || input.pr_number <= 0) {
      errors.push(fieldError2("pr_number", "Must be an integer > 0 or null.", "invalid_value"));
    }
  } else if (input.pr_number !== null) {
    errors.push(fieldError2("pr_number", "Must be an integer > 0 or null.", "invalid_value"));
  }
  if (!("merge_sha" in input)) {
    errors.push(fieldError2("merge_sha", "Field is required.", "required"));
  } else if (typeof input.merge_sha !== "string" || !/^[0-9a-f]{40}$/.test(input.merge_sha)) {
    errors.push(fieldError2("merge_sha", "Must be 40 lowercase hex characters.", "invalid_value"));
  }
  if (!("horizon_days" in input)) {
    errors.push(fieldError2("horizon_days", "Field is required.", "required"));
  } else if (!HORIZONS.includes(input.horizon_days)) {
    errors.push(fieldError2("horizon_days", `Must be one of ${HORIZONS.join(", ")}.`, "invalid_value"));
  }
  if (!("labelled_at" in input)) {
    errors.push(fieldError2("labelled_at", "Field is required.", "required"));
  } else if (typeof input.labelled_at === "string" && Number.isNaN(Date.parse(input.labelled_at))) {
    errors.push(fieldError2("labelled_at", "Must be valid ISO 8601 date.", "invalid_value"));
  } else if (typeof input.labelled_at !== "string") {
    errors.push(fieldError2("labelled_at", "Must be valid ISO 8601 date.", "invalid_value"));
  }
  if (!("survived" in input)) {
    errors.push(fieldError2("survived", "Field is required.", "required"));
  } else if (typeof input.survived !== "boolean" && input.survived !== null) {
    errors.push(fieldError2("survived", "Must be a boolean or null.", "invalid_value"));
  }
  if (!("label" in input)) {
    errors.push(fieldError2("label", "Field is required.", "required"));
  } else if (isPlainObject2(input.label)) {
    if (!ARBITER_SURVIVAL_LABEL_SCHEMA_VERSIONS.includes(input.label.schema_version)) {
      errors.push(
        fieldError2(
          "label.schema_version",
          `Expected one of ${ARBITER_SURVIVAL_LABEL_SCHEMA_VERSIONS.map((v) => `"${v}"`).join(", ")}.`,
          "invalid_value"
        )
      );
    }
    if (input.label.horizon_days !== input.horizon_days) {
      errors.push(fieldError2("label.horizon_days", "Must match row horizon_days.", "invalid_value"));
    }
    if (isPlainObject2(input.label.envelope)) {
      if (input.label.envelope.merge_sha !== input.merge_sha) {
        errors.push(fieldError2("label.envelope.merge_sha", "Must match row merge_sha.", "invalid_value"));
      }
    }
    if (isPlainObject2(input.label.outcome)) {
      if (input.label.outcome.survived !== input.survived) {
        errors.push(fieldError2("label.outcome.survived", "Must match row survived.", "invalid_value"));
      }
      if (!Array.isArray(input.label.outcome.reason_codes) || input.label.outcome.reason_codes.length === 0) {
        errors.push(fieldError2("label.outcome.reason_codes", "Must be a non-empty array.", "invalid_value"));
      }
    }
  } else {
    errors.push(fieldError2("label", "Must be an object.", "invalid_type"));
  }
  errors.push(...findForbiddenKeys(input));
  return errors.length === 0 ? { ok: true, value: input } : { ok: false, errors };
}
function validateShadowState(input) {
  const errors = [];
  if (!isPlainObject2(input)) {
    return {
      ok: false,
      errors: [fieldError2("$", "State must be a plain object.", "invalid_type")]
    };
  }
  const allowedKeys = /* @__PURE__ */ new Set([
    "schema_version",
    "repo",
    "last_seen_merge_sha",
    "last_run_at",
    "last_run_status",
    "last_error_code",
    "scorer_id",
    "scorer_version"
  ]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      errors.push(fieldError2(key, `Unknown field.`, "invalid_value"));
    }
  }
  if (!("schema_version" in input)) {
    errors.push(fieldError2("schema_version", "Field is required.", "required"));
  } else if (input.schema_version !== ARBITER_SHADOW_STATE_SCHEMA_VERSION) {
    errors.push(
      fieldError2(
        "schema_version",
        `Expected "${ARBITER_SHADOW_STATE_SCHEMA_VERSION}".`,
        typeof input.schema_version === "string" ? "invalid_value" : "invalid_type"
      )
    );
  }
  if (!("repo" in input)) {
    errors.push(fieldError2("repo", "Field is required.", "required"));
  } else if (typeof input.repo !== "string" || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(input.repo)) {
    errors.push(fieldError2("repo", 'Must be "owner/name".', "invalid_value"));
  }
  if (!("last_seen_merge_sha" in input)) {
    errors.push(fieldError2("last_seen_merge_sha", "Field is required.", "required"));
  } else if (input.last_seen_merge_sha !== null) {
    if (typeof input.last_seen_merge_sha !== "string" || !/^[0-9a-f]{40}$/.test(input.last_seen_merge_sha)) {
      errors.push(fieldError2("last_seen_merge_sha", "Must be 40 lowercase hex or null.", "invalid_value"));
    }
  }
  if (!("last_run_at" in input)) {
    errors.push(fieldError2("last_run_at", "Field is required.", "required"));
  } else if (input.last_run_at !== null) {
    if (typeof input.last_run_at !== "string" || Number.isNaN(Date.parse(input.last_run_at))) {
      errors.push(fieldError2("last_run_at", "Must be valid ISO 8601 date or null.", "invalid_value"));
    }
  }
  if (!("last_run_status" in input)) {
    errors.push(fieldError2("last_run_status", "Field is required.", "required"));
  } else if (typeof input.last_run_status === "string" && !ARBITER_SHADOW_RUN_STATUSES.includes(input.last_run_status)) {
    errors.push(fieldError2("last_run_status", `Must be one of ${ARBITER_SHADOW_RUN_STATUSES.join(", ")}.`, "invalid_value"));
  } else if (typeof input.last_run_status !== "string") {
    errors.push(fieldError2("last_run_status", `Must be one of ${ARBITER_SHADOW_RUN_STATUSES.join(", ")}.`, "invalid_value"));
  }
  if (!("last_error_code" in input)) {
    errors.push(fieldError2("last_error_code", "Field is required.", "required"));
  } else if (input.last_error_code !== null && typeof input.last_error_code === "string") {
    if (!ARBITER_SHADOW_ERROR_CODES.includes(input.last_error_code)) {
      errors.push(
        fieldError2(
          "last_error_code",
          `Must be one of ${ARBITER_SHADOW_ERROR_CODES.join(", ")} or null.`,
          "invalid_value"
        )
      );
    }
  } else if (input.last_error_code !== null) {
    errors.push(
      fieldError2(
        "last_error_code",
        `Must be one of ${ARBITER_SHADOW_ERROR_CODES.join(", ")} or null.`,
        "invalid_value"
      )
    );
  }
  if (!("scorer_id" in input)) {
    errors.push(fieldError2("scorer_id", "Field is required.", "required"));
  } else if (typeof input.scorer_id !== "string" || input.scorer_id === "") {
    errors.push(fieldError2("scorer_id", "Must be a non-empty string.", "invalid_value"));
  }
  if (!("scorer_version" in input)) {
    errors.push(fieldError2("scorer_version", "Field is required.", "required"));
  } else if (typeof input.scorer_version !== "string" || input.scorer_version === "") {
    errors.push(fieldError2("scorer_version", "Must be a non-empty string.", "invalid_value"));
  }
  return errors.length === 0 ? { ok: true, value: input } : { ok: false, errors };
}
function initialShadowState(repo, scorerId, scorerVersion) {
  return {
    schema_version: ARBITER_SHADOW_STATE_SCHEMA_VERSION,
    repo,
    last_seen_merge_sha: null,
    last_run_at: null,
    last_run_status: "ok",
    last_error_code: null,
    scorer_id: scorerId,
    scorer_version: scorerVersion
  };
}

// ../core/src/task-descriptor-schema.ts
var HOKUSAI_TASK_DESCRIPTOR_V1_JSON_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.hokus.ai/hokusai_task_descriptor.v1.json",
  title: "Hokusai task descriptor v1",
  type: "object",
  additionalProperties: false,
  properties: Object.fromEntries(
    CANDIDATE_FEATURE_INTENT_FIELDS.map((name) => [
      name,
      candidateFeatureValueJsonSchema(name, false)
    ])
  )
});

// ../core/src/task-descriptor.ts
var REASONING_DEPTH_COMPLEXITY = {
  shallow: 3,
  standard: 5,
  deep: 8
};
var COMPLEXITY_ALIASES = {
  low: 3,
  small: 3,
  medium: 5,
  moderate: 5,
  high: 8,
  large: 8,
  very_high: 10,
  ...REASONING_DEPTH_COMPLEXITY
};
function normalizeComplexity(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : void 0;
  }
  if (typeof value !== "string") {
    return void 0;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) {
    return void 0;
  }
  const alias = COMPLEXITY_ALIASES[normalized];
  if (alias !== void 0) {
    return alias;
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : void 0;
}
var HOKUSAI_LANGUAGE_BY_LABEL = {
  python: "python",
  typescript: "typescript",
  javascript: "javascript",
  go: "go",
  rust: "rust",
  java: "java",
  shell: "bash",
  bash: "bash"
};
function normalizeHokusaiLanguage(label2) {
  if (typeof label2 !== "string") {
    return "unknown";
  }
  return HOKUSAI_LANGUAGE_BY_LABEL[label2.trim().toLowerCase()] ?? "unknown";
}
var TASK_FAMILY_TO_HOKUSAI_TYPE = {
  bugfix: "bugfix",
  feature: "feature",
  migration: "migration",
  refactor: "refactor",
  test: "tests",
  docs: "docs",
  infra: "infra",
  chore: "infra",
  mixed: "unknown",
  investigation: "unknown"
};
function dominantLanguage(extensionCounts) {
  let bestExtension;
  let bestCount = 0;
  for (const [extension, count] of Object.entries(extensionCounts)) {
    if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) {
      continue;
    }
    if (count > bestCount || count === bestCount && (bestExtension === void 0 || extension < bestExtension)) {
      bestExtension = extension;
      bestCount = count;
    }
  }
  if (bestExtension === void 0) {
    return void 0;
  }
  return summarizeLanguageSignals({ [bestExtension]: bestCount })[0];
}
function deriveTaskDescriptor(input) {
  const derived = {};
  const taskText = input.taskText?.trim();
  if (taskText && taskText.length > 0) {
    derived.task_type = TASK_FAMILY_TO_HOKUSAI_TYPE[classifyTaskFamily({ text: taskText })];
    derived.complexity = REASONING_DEPTH_COMPLEXITY[inferReasoningDepth({ text: taskText })];
  }
  const repoSizeBucket = bucketRepositoryScale(
    input.repositorySignals?.fileCount
  );
  if (repoSizeBucket) {
    derived.repo_size_bucket = repoSizeBucket;
  }
  const extensionCounts = input.repositorySignals?.extensionCounts;
  if (extensionCounts) {
    const dominant = dominantLanguage(extensionCounts);
    if (dominant) {
      derived.language = normalizeHokusaiLanguage(dominant);
    }
  }
  return derived;
}

// ../core/src/pricing.ts
var ANTHROPIC_MODEL_PRICING = {
  "claude-fable-5-2": {
    inputPerMTokUsd: 8,
    outputPerMTokUsd: 40,
    cachedInputPerMTokUsd: 0.2
  },
  "claude-fable-5": { inputPerMTokUsd: 10, outputPerMTokUsd: 50 },
  "claude-opus-5-6": {
    inputPerMTokUsd: 4,
    outputPerMTokUsd: 20,
    cachedInputPerMTokUsd: 0.2
  },
  "claude-opus-5-5": {
    inputPerMTokUsd: 4,
    outputPerMTokUsd: 20,
    cachedInputPerMTokUsd: 0.2
  },
  "claude-opus-5": { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
  "claude-sonnet-4-5": { inputPerMTokUsd: 3, outputPerMTokUsd: 15 },
  "claude-opus-4-8": { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
  "claude-opus-4-7": { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
  "claude-opus-4-6": { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
  "claude-sonnet-5-6": {
    inputPerMTokUsd: 2,
    outputPerMTokUsd: 10,
    cachedInputPerMTokUsd: 0.1
  },
  "claude-sonnet-5-5": {
    inputPerMTokUsd: 2,
    outputPerMTokUsd: 10,
    cachedInputPerMTokUsd: 0.1
  },
  "claude-sonnet-5": { inputPerMTokUsd: 2, outputPerMTokUsd: 10 },
  "claude-sonnet-4-6": { inputPerMTokUsd: 3, outputPerMTokUsd: 15 },
  // Prompts over 100K tokens (cache reads and writes included) cost 5x.
  "claude-haiku-5-5": {
    inputPerMTokUsd: 0.1,
    outputPerMTokUsd: 0.5,
    cachedInputPerMTokUsd: 0.01,
    longContext: {
      thresholdInputTokens: 1e5,
      inputPerMTokUsd: 0.5,
      outputPerMTokUsd: 2.5,
      cachedInputPerMTokUsd: 0.05,
      cacheWritePerMTokUsd: 0.625
    }
  },
  "claude-haiku-4-5": { inputPerMTokUsd: 1, outputPerMTokUsd: 5 }
};
var OPENAI_LONG_CONTEXT_THRESHOLD_TOKENS = 272e3;
function openAiLong(inputPerMTokUsd, cachedInputPerMTokUsd, outputPerMTokUsd) {
  return {
    thresholdInputTokens: OPENAI_LONG_CONTEXT_THRESHOLD_TOKENS,
    inputPerMTokUsd,
    cachedInputPerMTokUsd,
    outputPerMTokUsd
  };
}
var OPENAI_MODEL_PRICING = {
  "gpt-6.3-astra": {
    inputPerMTokUsd: 8,
    cachedInputPerMTokUsd: 0.4,
    outputPerMTokUsd: 40,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(16, 0.8, 60)
  },
  "gpt-6.2-astra": {
    inputPerMTokUsd: 8,
    cachedInputPerMTokUsd: 0.4,
    outputPerMTokUsd: 40,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(16, 0.8, 60)
  },
  "gpt-6.2-sol": {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.1,
    outputPerMTokUsd: 10,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(4, 0.2, 15)
  },
  "gpt-6-astra": {
    inputPerMTokUsd: 10,
    cachedInputPerMTokUsd: 1,
    outputPerMTokUsd: 50,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(20, 2, 75)
  },
  "gpt-6.1-sol": {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.1,
    outputPerMTokUsd: 10,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(4, 0.2, 15)
  },
  "gpt-6.1-terra": {
    inputPerMTokUsd: 1,
    cachedInputPerMTokUsd: 0.05,
    outputPerMTokUsd: 5,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(2, 0.1, 7.5)
  },
  "gpt-6-sol": {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.2,
    outputPerMTokUsd: 10,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(4, 0.4, 15)
  },
  "gpt-6-luna": {
    inputPerMTokUsd: 0.1,
    cachedInputPerMTokUsd: 0.01,
    outputPerMTokUsd: 0.5,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(0.2, 0.02, 0.75)
  },
  "gpt-5.6-sol": {
    inputPerMTokUsd: 5,
    cachedInputPerMTokUsd: 0.5,
    outputPerMTokUsd: 30,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(10, 1, 45)
  },
  "gpt-5.6-terra": {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.2,
    outputPerMTokUsd: 12,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(4, 0.4, 18)
  },
  "gpt-5.6-luna": {
    inputPerMTokUsd: 0.2,
    cachedInputPerMTokUsd: 0.02,
    outputPerMTokUsd: 1.2,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(0.4, 0.04, 1.8)
  },
  "gpt-5.5": {
    inputPerMTokUsd: 5,
    cachedInputPerMTokUsd: 0.5,
    outputPerMTokUsd: 30,
    longContext: openAiLong(10, 1, 45)
  },
  "gpt-5.5-pro": {
    inputPerMTokUsd: 30,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 180,
    longContext: openAiLong(60, null, 270)
  },
  "gpt-5.4": {
    inputPerMTokUsd: 2.5,
    cachedInputPerMTokUsd: 0.25,
    outputPerMTokUsd: 15,
    longContext: openAiLong(5, 0.5, 22.5)
  },
  "gpt-5.4-pro": {
    inputPerMTokUsd: 30,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 180,
    longContext: openAiLong(60, null, 270)
  },
  "gpt-5.4-mini": {
    inputPerMTokUsd: 0.75,
    cachedInputPerMTokUsd: 0.075,
    outputPerMTokUsd: 4.5
  },
  "gpt-5.4-nano": {
    inputPerMTokUsd: 0.2,
    cachedInputPerMTokUsd: 0.02,
    outputPerMTokUsd: 1.25
  },
  "gpt-5.3-codex": {
    inputPerMTokUsd: 1.75,
    cachedInputPerMTokUsd: 0.175,
    outputPerMTokUsd: 14
  },
  "gpt-5.2": {
    inputPerMTokUsd: 1.75,
    cachedInputPerMTokUsd: 0.175,
    outputPerMTokUsd: 14
  },
  "gpt-5.2-pro": {
    inputPerMTokUsd: 21,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 168
  },
  "gpt-5.1": {
    inputPerMTokUsd: 1.25,
    cachedInputPerMTokUsd: 0.125,
    outputPerMTokUsd: 10
  },
  "gpt-5": {
    inputPerMTokUsd: 1.25,
    cachedInputPerMTokUsd: 0.125,
    outputPerMTokUsd: 10
  },
  "gpt-5-mini": {
    inputPerMTokUsd: 0.25,
    cachedInputPerMTokUsd: 0.025,
    outputPerMTokUsd: 2
  },
  "gpt-5-nano": {
    inputPerMTokUsd: 0.05,
    cachedInputPerMTokUsd: 5e-3,
    outputPerMTokUsd: 0.4
  },
  "gpt-5-pro": {
    inputPerMTokUsd: 15,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 120
  },
  "gpt-4.1": {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.5,
    outputPerMTokUsd: 8
  },
  "gpt-4.1-mini": {
    inputPerMTokUsd: 0.4,
    cachedInputPerMTokUsd: 0.1,
    outputPerMTokUsd: 1.6
  },
  "gpt-4o": {
    inputPerMTokUsd: 2.5,
    cachedInputPerMTokUsd: 1.25,
    outputPerMTokUsd: 10
  },
  "gpt-4o-mini": {
    inputPerMTokUsd: 0.15,
    cachedInputPerMTokUsd: 0.075,
    outputPerMTokUsd: 0.6
  },
  o3: { inputPerMTokUsd: 2, cachedInputPerMTokUsd: 0.5, outputPerMTokUsd: 8 },
  "o3-pro": {
    inputPerMTokUsd: 20,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 80
  },
  // Not on the current page: earlier per-model pages, legacy cache multipliers.
  "gpt-5-codex": { inputPerMTokUsd: 1.25, outputPerMTokUsd: 10 },
  "codex-mini-latest": { inputPerMTokUsd: 1.5, outputPerMTokUsd: 6 },
  "gpt-4-turbo": { inputPerMTokUsd: 10, outputPerMTokUsd: 30 },
  o1: { inputPerMTokUsd: 15, outputPerMTokUsd: 60 },
  "o1-mini": { inputPerMTokUsd: 1.1, outputPerMTokUsd: 4.4 },
  "o3-mini": { inputPerMTokUsd: 1.1, outputPerMTokUsd: 4.4 },
  "o4-mini": { inputPerMTokUsd: 1.1, outputPerMTokUsd: 4.4 }
};
var GOOGLE_MODEL_PRICING = {
  "gemini-2.5-pro": { inputPerMTokUsd: 1.25, outputPerMTokUsd: 10 },
  "gemini-2.5-flash": { inputPerMTokUsd: 0.3, outputPerMTokUsd: 2.5 },
  "gemini-2.0-flash": { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.4 },
  "gemini-2.0-flash-001": { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.4 }
};
var OPENROUTER_MODEL_PRICING = {
  // Moonshot AI provider list rate, verified 2026-11-16; not a routing-floor quote.
  "kimi-k3.1-pro": {
    inputPerMTokUsd: 2,
    outputPerMTokUsd: 10,
    cachedInputPerMTokUsd: 0.2,
    cacheWritePerMTokUsd: null
  },
  "deepseek-chat": {
    inputPerMTokUsd: 0.2574,
    outputPerMTokUsd: 1.0287,
    cachedInputPerMTokUsd: null,
    cacheWritePerMTokUsd: null
  },
  "deepseek-v3.2": {
    inputPerMTokUsd: 0.26,
    outputPerMTokUsd: 0.38,
    cachedInputPerMTokUsd: 0.13,
    cacheWritePerMTokUsd: null
  },
  "deepseek-v4-flash": {
    inputPerMTokUsd: 0.091,
    outputPerMTokUsd: 0.182,
    cachedInputPerMTokUsd: 0.0182,
    cacheWritePerMTokUsd: null
  },
  "deepseek-v4-pro": {
    inputPerMTokUsd: 1.6,
    outputPerMTokUsd: 3.2,
    cachedInputPerMTokUsd: 0.135,
    cacheWritePerMTokUsd: null
  },
  "gemini-3.1-pro-preview": {
    inputPerMTokUsd: 2,
    outputPerMTokUsd: 12,
    cachedInputPerMTokUsd: 0.2,
    cacheWritePerMTokUsd: 0.375
  },
  "llama-3.3-70b-instruct": {
    inputPerMTokUsd: 0.2,
    outputPerMTokUsd: 0.52,
    cachedInputPerMTokUsd: 0.1,
    cacheWritePerMTokUsd: null
  },
  "minimax-m3": {
    inputPerMTokUsd: 0.3,
    outputPerMTokUsd: 1.2,
    cachedInputPerMTokUsd: 0.06,
    cacheWritePerMTokUsd: null
  },
  "mistral-large-2407": {
    inputPerMTokUsd: 2,
    outputPerMTokUsd: 6,
    cachedInputPerMTokUsd: 0.2,
    cacheWritePerMTokUsd: null
  },
  "mistral-small-2603": {
    inputPerMTokUsd: 0.15,
    outputPerMTokUsd: 0.6,
    cachedInputPerMTokUsd: 0.015,
    cacheWritePerMTokUsd: null
  },
  "kimi-k2": {
    inputPerMTokUsd: 0.57,
    outputPerMTokUsd: 2.3,
    cachedInputPerMTokUsd: null,
    cacheWritePerMTokUsd: null
  },
  "kimi-k2-thinking": {
    inputPerMTokUsd: 0.6,
    outputPerMTokUsd: 2.5,
    cachedInputPerMTokUsd: 0.15,
    cacheWritePerMTokUsd: null
  },
  "kimi-k2.6": {
    inputPerMTokUsd: 0.65,
    outputPerMTokUsd: 3.41,
    cachedInputPerMTokUsd: 0.15,
    cacheWritePerMTokUsd: null
  },
  "kimi-k2.7-code": {
    inputPerMTokUsd: 0.6,
    outputPerMTokUsd: 3.5,
    cachedInputPerMTokUsd: 0.15,
    cacheWritePerMTokUsd: null
  },
  "kimi-k3": {
    inputPerMTokUsd: 0.192,
    outputPerMTokUsd: 15,
    cachedInputPerMTokUsd: 0.182,
    cacheWritePerMTokUsd: null
  },
  "qwen-2.5-coder-32b-instruct": {
    inputPerMTokUsd: 0.66,
    outputPerMTokUsd: 1,
    cachedInputPerMTokUsd: null,
    cacheWritePerMTokUsd: null
  },
  "qwen3-235b-a22b-2507": {
    inputPerMTokUsd: 0.09,
    outputPerMTokUsd: 0.55,
    cachedInputPerMTokUsd: null,
    cacheWritePerMTokUsd: null
  },
  "qwen3-coder": {
    inputPerMTokUsd: 0.3,
    outputPerMTokUsd: 1,
    cachedInputPerMTokUsd: 0.1,
    cacheWritePerMTokUsd: null
  },
  "qwen3.7-max": {
    inputPerMTokUsd: 1.475,
    outputPerMTokUsd: 4.425,
    cachedInputPerMTokUsd: 0.295,
    cacheWritePerMTokUsd: 1.84375
  },
  "qwen3.7-plus": {
    inputPerMTokUsd: 0.32,
    outputPerMTokUsd: 1.28,
    cachedInputPerMTokUsd: 0.064,
    cacheWritePerMTokUsd: 0.4
  },
  "glm-5.2": {
    inputPerMTokUsd: 6e-3,
    outputPerMTokUsd: 6.8,
    cachedInputPerMTokUsd: 5e-3,
    cacheWritePerMTokUsd: null
  },
  "glm-5.3": {
    inputPerMTokUsd: 0.08,
    outputPerMTokUsd: 3.6,
    cachedInputPerMTokUsd: 0.076,
    cacheWritePerMTokUsd: null
  },
  "glm-5.3-flash": {
    inputPerMTokUsd: 0.0285,
    outputPerMTokUsd: 0.0923,
    cachedInputPerMTokUsd: 0.0285,
    cacheWritePerMTokUsd: null
  }
};
var MODEL_PRICING = {
  ...OPENROUTER_MODEL_PRICING,
  ...ANTHROPIC_MODEL_PRICING,
  ...OPENAI_MODEL_PRICING,
  ...GOOGLE_MODEL_PRICING
};

// ../core/src/session-usage.ts
var DEFAULT_SIDECAR_FRESHNESS_MS = 24 * 60 * 60 * 1e3;

// ../core/src/fixtures/arbiter-survival-label.ts
var SHA_PR_HEAD = "a".repeat(40);
var SHA_BASE = "b".repeat(40);
var SHA_MERGE = "c".repeat(40);
var SHA_TERMINAL = "d".repeat(40);
function survivalLabelFixtureLineRanges() {
  return [
    {
      path: "src/module.ts",
      old: { start: 10, end: 24, sha: SHA_BASE },
      new: { start: 10, end: 30, sha: SHA_PR_HEAD }
    },
    {
      path: "src/new-file.ts",
      old: null,
      new: { start: 1, end: 42, sha: SHA_PR_HEAD }
    }
  ];
}
var harvestedSurvivalLabelFixture = buildArbiterSurvivalLabel({
  prUrl: "https://github.com/example-org/example-repo/pull/123",
  horizon_days: 30,
  label_provenance: "harvested",
  line_ranges: survivalLabelFixtureLineRanges(),
  outcome: {
    survived: true,
    survival_ratio: 1,
    reverted: false,
    undone_by: null,
    followup: false,
    reason_codes: ["no_evidence"]
  },
  envelope: {
    labeller_version: "0.1.0",
    normalization_version: "1.0.0",
    pr_head_sha: SHA_PR_HEAD,
    merge_sha: SHA_MERGE,
    horizon_terminal_sha: SHA_TERMINAL,
    integration_branch: "auto/integration",
    integration_mode: "promotion",
    computed_at: "2026-09-08T00:00:00Z"
  }
});
var ownerCorrectedSurvivalLabelFixture = buildArbiterSurvivalLabel({
  prUrl: "https://github.com/example-org/example-repo/pull/123",
  horizon_days: 30,
  label_provenance: "owner_corrected",
  line_ranges: survivalLabelFixtureLineRanges(),
  outcome: {
    survived: false,
    survival_ratio: 0.6,
    reverted: false,
    undone_by: "human",
    followup: true,
    reason_codes: ["line_range_followup"]
  },
  envelope: {
    labeller_version: "0.1.0",
    normalization_version: "1.0.0",
    pr_head_sha: SHA_PR_HEAD,
    merge_sha: SHA_MERGE,
    horizon_terminal_sha: SHA_TERMINAL,
    integration_branch: "auto/integration",
    integration_mode: "promotion",
    computed_at: "2026-09-09T12:00:00Z"
  },
  owner_correction: {
    supersedes: {
      schema_version: ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION,
      computed_at: "2026-09-08T00:00:00Z",
      label_hash: canonicalHash(harvestedSurvivalLabelFixture)
    },
    correction: {
      reason_code: "owner_dispute",
      corrected_by: "owner:example",
      corrected_at: "2026-09-09T12:00:00Z",
      previous_report_outcome: "survived",
      note: "Follow-up PR #130 rewrote the labelled ranges; the harvested label missed it."
    }
  }
});

// ../core/src/fixtures/arbiter-corrective-rework.ts
var ENVELOPE = {
  schema_version: ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION,
  definition_version: CORRECTIVE_REWORK_DEFINITION_VERSION,
  labeller_version: "1.0.0",
  integration_branch: "auto/integration",
  as_of: "2026-10-20T00:00:00Z",
  computed_at: "2026-10-28T00:00:00Z"
};
var ORIGINAL = {
  pr_url: harvestedSurvivalLabelFixture.prUrl,
  merge_sha: harvestedSurvivalLabelFixture.envelope.merge_sha,
  merged_at: "2026-09-01T00:00:00Z"
};
var FIX = {
  pr_url: "https://github.com/example-org/example-repo/pull/131",
  sha: "e".repeat(40),
  merged_at: "2026-09-04T00:00:00Z"
};
var BACKPORT = {
  pr_url: "https://github.com/example-org/example-repo/pull/140",
  sha: "f".repeat(40),
  merged_at: "2026-09-06T00:00:00Z"
};
var acceptedCorrectiveCandidateFixture = {
  schema_version: ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION,
  record_type: "candidate",
  candidate_id: correctiveCandidateId(ORIGINAL, FIX, "repair_reference"),
  original: ORIGINAL,
  fix: FIX,
  lag_seconds: 3 * 86400,
  proxy: "repair_reference",
  confidence: "high",
  evidence: [
    { kind: "cites_original_pr", ref: ORIGINAL.pr_url, count: null },
    { kind: "regression_in_marker", ref: null, count: null }
  ],
  status: "accepted",
  exclusion_code: null,
  envelope: ENVELOPE
};
var rejectedCorrectiveCandidateFixture = {
  schema_version: ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION,
  record_type: "candidate",
  candidate_id: correctiveCandidateId(ORIGINAL, BACKPORT, "revert"),
  original: ORIGINAL,
  fix: BACKPORT,
  lag_seconds: 5 * 86400,
  proxy: "revert",
  confidence: "high",
  evidence: [{ kind: "revert_message", ref: ORIGINAL.merge_sha, count: null }],
  status: "rejected",
  exclusion_code: "backport",
  envelope: ENVELOPE
};
var repairPairFixture = {
  schema_version: ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION,
  record_type: "repair_pair",
  candidate_id: acceptedCorrectiveCandidateFixture.candidate_id,
  original: ORIGINAL,
  fix: FIX,
  lag_seconds: 3 * 86400,
  proxy: "repair_reference",
  confidence: "high",
  files: {
    original: ["src/module.ts", "src/new-module.ts"],
    fix: ["src/caller.ts", "src/module.ts", "test/module.test.ts"],
    fix_only: ["src/caller.ts", "test/module.test.ts"],
    original_only: ["src/new-module.ts"],
    fix_preexisting: ["src/caller.ts", "src/module.ts"]
  },
  line_survival: 0.8,
  fix_tests: { added: 1, modified: 0, deleted: 0 },
  original_review: { reviewed: true, review_count: 2, reviewer_count: 1, first_review_latency_seconds: 3600 },
  graph_distance: null,
  envelope: ENVELOPE
};
var DERIVE_BASE = {
  prUrl: ORIGINAL.pr_url,
  base_label_hash: canonicalHash(harvestedSurvivalLabelFixture),
  repair_pairs: [repairPairFixture],
  envelope: {
    definition_version: ENVELOPE.definition_version,
    labeller_version: ENVELOPE.labeller_version,
    integration_branch: ENVELOPE.integration_branch,
    as_of: ENVELOPE.as_of,
    computed_at: ENVELOPE.computed_at
  }
};
var correctiveTrueFixture = deriveCorrectiveLabel({
  ...DERIVE_BASE,
  horizon_days: 14,
  base_label_present: true
});
var correctiveFalseFixture = deriveCorrectiveLabel({
  ...DERIVE_BASE,
  horizon_days: 30,
  base_label_present: true,
  repair_pairs: []
});
var correctiveMissingFixture = deriveCorrectiveLabel({
  ...DERIVE_BASE,
  horizon_days: 60,
  base_label_present: false
});

// ../core/src/fixtures/candidate-features.ts
var completeCandidateFeaturesV1Fixture = finalizeCandidateFeaturesV1({
  files_touched: 4,
  lines_added: 80,
  lines_deleted: 12,
  loc_touched: 92,
  dependency_depth: 2,
  module_hotspot_score: 37.5,
  diff_uncertain: false,
  type_errors: 0,
  lint_errors: 0,
  build_ok: true,
  complexity_delta: -1.25,
  tests_changed: true,
  test_pass_rate: 1,
  test_runtime_seconds: 12.4,
  task_type: "feature",
  language: "typescript",
  domain: "backend",
  complexity: 5,
  repo_size_bucket: "medium",
  files_touched_bucket: "2_5",
  description_length_bucket: "medium",
  is_greenfield: false,
  is_migration: false,
  requires_tests: true,
  cross_service: false,
  ui_heavy: false,
  risk_level: "medium",
  touched_out_of_scope_files: 0,
  human_intervention_count: 0,
  review_rounds: 1,
  change_requests: 0,
  self_review_iterations: 1,
  agent_iterations: 3
});
var sparseCandidateFeaturesV1Fixture = finalizeCandidateFeaturesV1({
  files_touched: 1,
  lines_added: 0,
  lines_deleted: 0,
  loc_touched: 0,
  diff_uncertain: true
});
var observedZeroCandidateFeaturesV1Fixture = finalizeCandidateFeaturesV1({
  files_touched: 0,
  lines_added: 0,
  lines_deleted: 0,
  loc_touched: 0,
  diff_uncertain: false,
  type_errors: 0,
  lint_errors: 0,
  build_ok: false,
  complexity_delta: 0,
  tests_changed: false,
  test_pass_rate: 0,
  test_runtime_seconds: 0,
  touched_out_of_scope_files: 0,
  human_intervention_count: 0,
  review_rounds: 0,
  change_requests: 0,
  self_review_iterations: 0,
  agent_iterations: 0
});

// ../core/src/task-cost/schema-version.ts
var TASK_COST_EVENT_SCHEMA_VERSION = "task_cost_event/v1";
var TASK_COST_SUMMARY_SCHEMA_VERSION = "task_cost_summary/v1";
var TASK_COST_LEDGER_SCHEMA_VERSION = "task_cost_ledger/v1";
var PROVIDER_CONTRACT_VERSIONS = Object.freeze({
  "claude-code": "claude-code/1",
  codex: "codex/2",
  native: "native/1",
  pi: "pi/1"
});

// ../core/src/task-cost/token-usage.ts
var TASK_COST_TOKEN_FIELDS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens"
];
function deriveUsageAvailability(usage) {
  const values = TASK_COST_TOKEN_FIELDS.map((field) => usage[field]);
  if (values.every((value) => value === null)) return "unavailable";
  if (values.some((value) => value === null)) return "partial";
  return values.every((value) => value === 0) ? "known_zero" : "available";
}

// ../core/src/task-cost/validators.ts
var TaskCostValidationError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "TaskCostValidationError";
    this.code = code;
  }
};
var TASK_COST_FORBIDDEN_KEYS = /* @__PURE__ */ new Set([
  // Shared with contribution rows.
  "prompt",
  "messages",
  "tasktext",
  "rawinput",
  "evalrecord",
  "originalprompt",
  "description",
  "issuebody",
  // Transcript / content.
  "transcript",
  "content",
  "text",
  "prompthash",
  // Filesystem and repository locations.
  "path",
  "filepath",
  "cwd",
  "directory",
  "dir",
  "repo",
  "repository",
  "workspace",
  "worktree",
  "branch",
  // Credentials and identity.
  "token",
  "apikey",
  "secret",
  "password",
  "credentials",
  "authorization",
  "email",
  "accountid",
  "userid",
  "username",
  "hostname"
]);
function normalizeKey(key) {
  return key.toLowerCase().replaceAll("_", "").replaceAll("-", "");
}
function assertNoForbiddenKeys(value, path4 = []) {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      assertNoForbiddenKeys(item, [...path4, String(index)]);
    }
    return;
  }
  if (!isPlainObject3(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (TASK_COST_FORBIDDEN_KEYS.has(normalizeKey(key))) {
      throw new TaskCostValidationError(
        "forbidden_field",
        `Forbidden field at ${[...path4, key].join(".")}`
      );
    }
    assertNoForbiddenKeys(child, [...path4, key]);
  }
}
var ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
var MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,127}$/;
var VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
var PROVIDER_CONTRACT_PATTERN = /^[a-z][a-z0-9-]{0,31}\/[0-9]{1,4}$/;
var MINTED_ID_PATTERN = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-7][0-9A-HJKMNP-TV-Z]{25})$/;
var TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/;
function isPlainObject3(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function fail(message, code = "schema_validation_failed") {
  throw new TaskCostValidationError(code, message);
}
function requireObject(value, label2) {
  if (!isPlainObject3(value)) fail(`${label2} must be an object`);
  return value;
}
function requireEnum(value, allowed, label2) {
  if (typeof value !== "string" || !allowed.includes(value)) {
    fail(`${label2} must be one of: ${allowed.join(", ")}`);
  }
  return value;
}
function requireId(value, label2) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    fail(`${label2} must be an identifier matching ${ID_PATTERN}`);
  }
  return value;
}
function requireMintedId(value, label2) {
  if (typeof value !== "string" || !MINTED_ID_PATTERN.test(value)) {
    fail(`${label2} must be a minted UUID or ULID, not a derived value`);
  }
  return value;
}
function optionalId(value, label2) {
  return value === void 0 ? void 0 : requireId(value, label2);
}
function requirePattern(value, pattern, label2) {
  if (typeof value !== "string" || !pattern.test(value)) {
    fail(`${label2} must match ${pattern}`);
  }
  return value;
}
function requireModel(value, label2) {
  const model = requirePattern(value, MODEL_PATTERN, label2);
  if (model.includes("..") || model.includes("//")) {
    fail(`${label2} must not contain path-like sequences`);
  }
  return model;
}
function requireTimestamp(value, label2) {
  if (typeof value !== "string") fail(`${label2} must be an ISO-8601 UTC timestamp`, "invalid_timestamp");
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match) fail(`${label2} must be an ISO-8601 UTC timestamp`, "invalid_timestamp");
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match.slice(1).map(Number);
  const date2 = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const roundTrips = date2.getUTCFullYear() === year && date2.getUTCMonth() === month - 1 && date2.getUTCDate() === day && date2.getUTCHours() === hour && date2.getUTCMinutes() === minute && date2.getUTCSeconds() === second;
  if (!roundTrips) fail(`${label2} is not a real calendar time`, "invalid_timestamp");
  return value;
}
function requireBoolean(value, label2) {
  if (typeof value !== "boolean") fail(`${label2} must be a boolean`);
  return value;
}
function requireCount(value, label2) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    fail(`${label2} must be a non-negative integer`, "usage_out_of_range");
  }
  return value;
}
function requireNullableCount(value, label2) {
  return value === null ? null : requireCount(value, label2);
}
function requireNullableUsd(value, label2) {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail(`${label2} must be null or a finite non-negative number`, "usage_out_of_range");
  }
  return value;
}
function requireDiagnostics(value, label2) {
  if (!Array.isArray(value)) fail(`${label2} must be an array`);
  for (const [index, code] of value.entries()) {
    requireEnum(code, TASK_COST_DIAGNOSTIC_CODES, `${label2}[${index}]`);
  }
}
function requireStringArray(value, label2, item) {
  if (!Array.isArray(value)) fail(`${label2} must be an array`);
  return value.map((entry2, index) => item(entry2, `${label2}[${index}]`));
}
function requireTokenUsage(value, label2) {
  const record = requireObject(value, label2);
  const usage = {};
  for (const field of TASK_COST_TOKEN_FIELDS) {
    if (!(field in record)) fail(`${label2}.${field} is required (use null for missing)`);
    usage[field] = requireNullableCount(record[field], `${label2}.${field}`);
  }
  return usage;
}
function checkSchemaVersion(record, expected, label2) {
  const version = record.schema_version;
  if (typeof version !== "string") fail(`${label2}.schema_version is required`);
  if (version !== expected) {
    fail(`${label2}.schema_version "${version}" is not supported (expected ${expected})`, "unknown_schema_version");
  }
}
function validateTaskCostEventV1(value) {
  const record = requireObject(value, "event");
  assertNoForbiddenKeys(record);
  checkSchemaVersion(record, TASK_COST_EVENT_SCHEMA_VERSION, "event");
  const eventId2 = requireId(record.event_id, "event.event_id");
  requireId(record.task_id, "event.task_id");
  requireId(record.session_id, "event.session_id");
  requireId(record.turn_id, "event.turn_id");
  requireCount(record.sequence, "event.sequence");
  optionalId(record.parent_event_id, "event.parent_event_id");
  if (record.is_subagent !== void 0) requireBoolean(record.is_subagent, "event.is_subagent");
  const replayOf = optionalId(record.replay_of_event_id, "event.replay_of_event_id");
  if (replayOf === eventId2) fail("event.replay_of_event_id must not reference the event itself");
  if (record.run_id !== void 0) requireMintedId(record.run_id, "event.run_id");
  if (record.stage_attempt_id !== void 0) {
    if (record.run_id === void 0) fail("event.stage_attempt_id requires event.run_id");
    requireMintedId(record.stage_attempt_id, "event.stage_attempt_id");
  }
  requireEnum(record.harness, TASK_COST_HARNESSES, "event.harness");
  if (record.harness_version !== void 0) {
    requirePattern(record.harness_version, VERSION_PATTERN, "event.harness_version");
  }
  requirePattern(record.provider_contract_version, PROVIDER_CONTRACT_PATTERN, "event.provider_contract_version");
  requireModel(record.observed_model, "event.observed_model");
  requireEnum(record.usage_kind, TASK_COST_USAGE_KINDS, "event.usage_kind");
  const usage = requireTokenUsage(record.usage, "event.usage");
  const usageCoverage = requireEnum(record.usage_coverage, TASK_COST_FIELD_AVAILABILITIES, "event.usage_coverage");
  const derivedCoverage = deriveUsageAvailability(usage);
  if (usageCoverage !== derivedCoverage) {
    fail(`event.usage_coverage is "${usageCoverage}" but usage implies "${derivedCoverage}"`);
  }
  const actual = requireNullableUsd(record.actual_cost_usd, "event.actual_cost_usd");
  const estimated = requireNullableUsd(record.estimated_cost_usd, "event.estimated_cost_usd");
  const costSource2 = requireEnum(record.cost_source, TASK_COST_EVENT_SOURCES, "event.cost_source");
  const expectedSource = actual !== null ? "provider_reported" : estimated !== null ? "local_estimate" : "none";
  if (costSource2 !== expectedSource) {
    fail(`event.cost_source is "${costSource2}" but the cost fields imply "${expectedSource}"`);
  }
  const basis2 = requireEnum(record.cost_basis, TASK_COST_BASES, "event.cost_basis");
  if (basis2 === "subscription" && actual !== null) {
    fail('event.actual_cost_usd must be null when cost_basis is "subscription"');
  }
  const pricingSource = requireEnum(record.pricing_source, TASK_COST_PRICING_SOURCES, "event.pricing_source");
  if (pricingSource === "mixed") fail('event.pricing_source "mixed" is only legal on summaries');
  if (pricingSource === "none" !== (estimated === null)) {
    fail('event.pricing_source must be "none" exactly when estimated_cost_usd is null');
  }
  if (record.pricing_revision !== void 0) {
    requirePattern(record.pricing_revision, VERSION_PATTERN, "event.pricing_revision");
  }
  if (record.price_table !== void 0) {
    requireEnum(record.price_table, TASK_COST_PRICE_TABLES, "event.price_table");
  }
  requireTimestamp(record.observed_at, "event.observed_at");
  if (record.diagnostics !== void 0) requireDiagnostics(record.diagnostics, "event.diagnostics");
}
function validateTaskCostSummaryV1(value) {
  const record = requireObject(value, "summary");
  assertNoForbiddenKeys(record);
  checkSchemaVersion(record, TASK_COST_SUMMARY_SCHEMA_VERSION, "summary");
  requireId(record.task_id, "summary.task_id");
  requireStringArray(record.session_ids, "summary.session_ids", requireId);
  optionalId(record.root_session_id, "summary.root_session_id");
  requireEnum(record.harness, TASK_COST_HARNESSES, "summary.harness");
  if (record.harness_version !== void 0) {
    requirePattern(record.harness_version, VERSION_PATTERN, "summary.harness_version");
  }
  requirePattern(record.provider_contract_version, PROVIDER_CONTRACT_PATTERN, "summary.provider_contract_version");
  requireStringArray(record.models, "summary.models", requireModel);
  if (!Array.isArray(record.model_segments)) fail("summary.model_segments must be an array");
  for (const [index, entry2] of record.model_segments.entries()) {
    const label2 = `summary.model_segments[${index}]`;
    const segment = requireObject(entry2, label2);
    requireModel(segment.model, `${label2}.model`);
    requireCount(segment.turn_count, `${label2}.turn_count`);
    requireTokenUsage(segment.usage, `${label2}.usage`);
    requireNullableUsd(segment.actual_cost_usd, `${label2}.actual_cost_usd`);
    requireNullableUsd(segment.estimated_cost_usd, `${label2}.estimated_cost_usd`);
    requireEnum(segment.cost_source, TASK_COST_SOURCES, `${label2}.cost_source`);
  }
  requireCount(record.turn_count, "summary.turn_count");
  requireBoolean(record.turns_truncated, "summary.turns_truncated");
  requireTokenUsage(record.usage, "summary.usage");
  requireNullableUsd(record.actual_cost_usd, "summary.actual_cost_usd");
  requireNullableUsd(record.estimated_cost_usd, "summary.estimated_cost_usd");
  requireNullableUsd(record.total_cost_usd, "summary.total_cost_usd");
  requireEnum(record.cost_source, TASK_COST_SOURCES, "summary.cost_source");
  requireEnum(record.cost_basis, TASK_COST_BASES, "summary.cost_basis");
  requireEnum(record.coverage, TASK_COST_COVERAGES, "summary.coverage");
  const availability = requireObject(record.field_availability, "summary.field_availability");
  for (const key of ["usage", "actual_cost", "estimated_cost", "pricing"]) {
    requireEnum(availability[key], TASK_COST_FIELD_AVAILABILITIES, `summary.field_availability.${key}`);
  }
  if (record.pricing_revision !== void 0) {
    requirePattern(record.pricing_revision, VERSION_PATTERN, "summary.pricing_revision");
  }
  if (record.pricing_timestamp !== void 0) requireTimestamp(record.pricing_timestamp, "summary.pricing_timestamp");
  requireEnum(record.pricing_source, TASK_COST_PRICING_SOURCES, "summary.pricing_source");
  requireEnum(record.join_confidence, TASK_COST_JOIN_CONFIDENCES, "summary.join_confidence");
  requireTimestamp(record.collected_at, "summary.collected_at");
  const eventCount = requireCount(record.event_count, "summary.event_count");
  const eventIds2 = requireStringArray(record.event_ids, "summary.event_ids", requireId);
  if (eventIds2.length !== eventCount) fail("summary.event_count must equal event_ids.length");
  requireDiagnostics(record.diagnostics, "summary.diagnostics");
}
function validateTaskCostLedgerV1(value) {
  const record = requireObject(value, "ledger");
  assertNoForbiddenKeys(record);
  checkSchemaVersion(record, TASK_COST_LEDGER_SCHEMA_VERSION, "ledger");
  const harness = requireEnum(record.harness, TASK_COST_HARNESSES, "ledger.harness");
  if (record.harness_version !== void 0) {
    requirePattern(record.harness_version, VERSION_PATTERN, "ledger.harness_version");
  }
  const providerContract = requirePattern(
    record.provider_contract_version,
    PROVIDER_CONTRACT_PATTERN,
    "ledger.provider_contract_version"
  );
  const sessionId = requireId(record.session_id, "ledger.session_id");
  const taskIds = requireStringArray(record.task_ids, "ledger.task_ids", requireId);
  requireTimestamp(record.opened_at, "ledger.opened_at");
  if (record.closed_at !== void 0) requireTimestamp(record.closed_at, "ledger.closed_at");
  requireBoolean(record.truncated, "ledger.truncated");
  const eventCount = requireCount(record.event_count, "ledger.event_count");
  if (!Array.isArray(record.events)) fail("ledger.events must be an array");
  if (record.events.length !== eventCount) fail("ledger.event_count must equal events.length");
  const seenTaskIds = /* @__PURE__ */ new Set();
  for (const [index, event17] of record.events.entries()) {
    validateTaskCostEventV1(event17);
    const label2 = `ledger.events[${index}]`;
    if (event17.session_id !== sessionId) fail(`${label2}.session_id must match ledger.session_id`);
    if (event17.harness !== harness) fail(`${label2}.harness must match ledger.harness`);
    if (event17.provider_contract_version !== providerContract) {
      fail(`${label2}.provider_contract_version must match ledger.provider_contract_version`);
    }
    seenTaskIds.add(event17.task_id);
  }
  const expected = [...seenTaskIds].sort();
  if (taskIds.length !== expected.length || taskIds.some((id2, index) => id2 !== expected[index])) {
    fail("ledger.task_ids must be the sorted, de-duplicated task_ids of its events");
  }
}
function makeGuard(validate) {
  return (value) => {
    try {
      validate(value);
      return true;
    } catch (error) {
      if (error instanceof TaskCostValidationError) return false;
      throw error;
    }
  };
}
var isTaskCostEventV1 = makeGuard(validateTaskCostEventV1);
var isTaskCostSummaryV1 = makeGuard(validateTaskCostSummaryV1);
var isTaskCostLedgerV1 = makeGuard(validateTaskCostLedgerV1);

// ../core/src/task-cost/attempt-schema.ts
var TASK_ATTEMPT_V1_JSON_SCHEMA = Object.freeze(
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "task-attempt.v1.schema.json",
    "title": "TaskAttemptLogEntryV1",
    "description": "Attempt identity for the task-cost contract (task_attempt/v1, contract 1.1.0, HOK-3372). One schema, four record types discriminated by record_type: attempt (the launch of a minted pair, arm, run or stage attempt), control (a write that changes execution state; accepted only for the current, unsettled attempt), evidence (a write that describes an attempt; always accepted against its own identity) and derived (a result computed from evidence versions). IDs are minted UUIDs or ULIDs, never derived. Single-record shape only: currency, settlement and edge targets are reducer rules (reduceTaskAttemptLog). Rules: packages/core/src/task-cost/attempt-identity.md. Readers ignore unknown fields.",
    "oneOf": [
      {
        "$ref": "#/$defs/attempt"
      },
      {
        "$ref": "#/$defs/control"
      },
      {
        "$ref": "#/$defs/evidence"
      },
      {
        "$ref": "#/$defs/derived"
      }
    ],
    "$defs": {
      "schemaVersion": {
        "const": "task_attempt/v1"
      },
      "mintedId": {
        "type": "string",
        "pattern": "^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-7][0-9A-HJKMNP-TV-Z]{25})$",
        "description": "Lowercase RFC 9562 UUID (v7 recommended) or ULID, minted before the launch. Never computed from a head, timestamp or session."
      },
      "identifier": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"
      },
      "slug": {
        "type": "string",
        "pattern": "^[a-z][a-z0-9_-]{0,63}$"
      },
      "utcTimestamp": {
        "type": "string",
        "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?Z$"
      },
      "gitSha": {
        "type": "string",
        "pattern": "^(?:[0-9a-f]{40}|[0-9a-f]{64})$"
      },
      "evidenceKind": {
        "enum": [
          "executed_model",
          "session_resolution",
          "cost",
          "review_findings",
          "check_run",
          "code_identity"
        ]
      },
      "evidenceVersion": {
        "type": "integer",
        "minimum": 1
      },
      "codeIdentity": {
        "type": "object",
        "description": "The code an attempt saw. Associated with the attempt, never part of its identity.",
        "properties": {
          "head_sha": {
            "$ref": "#/$defs/gitSha"
          },
          "base_sha": {
            "$ref": "#/$defs/gitSha"
          },
          "change_id": {
            "type": "string",
            "pattern": "^[a-z0-9-]{1,16}:[0-9a-f]{16,128}$"
          }
        }
      },
      "sessionRef": {
        "type": "object",
        "required": [
          "harness",
          "session_id"
        ],
        "properties": {
          "harness": {
            "type": "string",
            "pattern": "^[a-z][a-z0-9-]{0,31}$"
          },
          "session_id": {
            "$ref": "#/$defs/identifier"
          },
          "resolves": {
            "type": "string",
            "pattern": "^pending:[A-Za-z0-9._-]{1,120}$"
          }
        },
        "if": {
          "required": [
            "resolves"
          ]
        },
        "then": {
          "properties": {
            "session_id": {
              "not": {
                "pattern": "^pending:"
              }
            }
          }
        }
      },
      "sessionRefs": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/sessionRef"
        }
      },
      "attemptRef": {
        "type": "object",
        "description": "How any record names the attempt it belongs to. Downstream records embed this instead of defining their own run or attempt id.",
        "required": [
          "task_id",
          "run_id"
        ],
        "properties": {
          "task_id": {
            "$ref": "#/$defs/identifier"
          },
          "run_id": {
            "$ref": "#/$defs/mintedId"
          },
          "stage_attempt_id": {
            "$ref": "#/$defs/mintedId"
          }
        }
      },
      "attempt": {
        "type": "object",
        "required": [
          "schema_version",
          "record_type",
          "observed_at",
          "kind",
          "id",
          "task_id",
          "parent_id"
        ],
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "record_type": {
            "const": "attempt"
          },
          "observed_at": {
            "$ref": "#/$defs/utcTimestamp"
          },
          "kind": {
            "enum": [
              "pair",
              "arm",
              "run",
              "stage_attempt"
            ]
          },
          "id": {
            "$ref": "#/$defs/mintedId"
          },
          "task_id": {
            "$ref": "#/$defs/identifier"
          },
          "parent_id": {
            "$ref": "#/$defs/identifier"
          },
          "stage": {
            "$ref": "#/$defs/slug"
          },
          "role": {
            "enum": [
              "primary",
              "challenger"
            ]
          },
          "retry_of": {
            "$ref": "#/$defs/mintedId"
          },
          "code_identity": {
            "$ref": "#/$defs/codeIdentity"
          },
          "session_refs": {
            "$ref": "#/$defs/sessionRefs"
          },
          "legacy_ids": {
            "type": "array",
            "description": "Producer-local labels (e.g. Wavemill's kind@head7#epoch). Not unique; never a key.",
            "items": {
              "type": "string",
              "pattern": "^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,127}$",
              "not": {
                "pattern": "@[^@]*\\.[A-Za-z]{2,}$"
              }
            }
          }
        },
        "allOf": [
          {
            "if": {
              "properties": {
                "kind": {
                  "const": "stage_attempt"
                }
              }
            },
            "then": {
              "required": [
                "stage"
              ],
              "properties": {
                "parent_id": {
                  "$ref": "#/$defs/mintedId"
                }
              }
            },
            "else": {
              "not": {
                "required": [
                  "stage"
                ]
              }
            }
          },
          {
            "if": {
              "properties": {
                "kind": {
                  "const": "arm"
                }
              }
            },
            "then": {
              "required": [
                "role"
              ],
              "properties": {
                "parent_id": {
                  "$ref": "#/$defs/mintedId"
                }
              }
            },
            "else": {
              "not": {
                "required": [
                  "role"
                ]
              }
            }
          },
          {
            "if": {
              "properties": {
                "kind": {
                  "enum": [
                    "pair",
                    "arm"
                  ]
                }
              }
            },
            "then": {
              "not": {
                "required": [
                  "retry_of"
                ]
              }
            }
          }
        ]
      },
      "control": {
        "type": "object",
        "required": [
          "schema_version",
          "record_type",
          "observed_at",
          "write_id",
          "attempt",
          "action"
        ],
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "record_type": {
            "const": "control"
          },
          "observed_at": {
            "$ref": "#/$defs/utcTimestamp"
          },
          "write_id": {
            "$ref": "#/$defs/mintedId"
          },
          "attempt": {
            "$ref": "#/$defs/attemptRef"
          },
          "action": {
            "enum": [
              "outcome",
              "phase",
              "next_action",
              "linear_transition",
              "merge_decision"
            ]
          },
          "outcome": {
            "enum": [
              "succeeded",
              "failed",
              "aborted",
              "abandoned"
            ]
          },
          "value": {
            "$ref": "#/$defs/slug"
          }
        },
        "if": {
          "properties": {
            "action": {
              "const": "outcome"
            }
          }
        },
        "then": {
          "required": [
            "outcome"
          ],
          "not": {
            "required": [
              "value"
            ]
          }
        },
        "else": {
          "required": [
            "value"
          ],
          "not": {
            "required": [
              "outcome"
            ]
          }
        }
      },
      "evidence": {
        "type": "object",
        "required": [
          "schema_version",
          "record_type",
          "observed_at",
          "write_id",
          "attempt",
          "evidence_kind",
          "evidence_version"
        ],
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "record_type": {
            "const": "evidence"
          },
          "observed_at": {
            "$ref": "#/$defs/utcTimestamp"
          },
          "write_id": {
            "$ref": "#/$defs/mintedId"
          },
          "attempt": {
            "$ref": "#/$defs/attemptRef"
          },
          "evidence_kind": {
            "$ref": "#/$defs/evidenceKind"
          },
          "evidence_version": {
            "$ref": "#/$defs/evidenceVersion"
          },
          "executed_model": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,127}$"
          },
          "session_refs": {
            "$ref": "#/$defs/sessionRefs"
          },
          "code_identity": {
            "$ref": "#/$defs/codeIdentity"
          },
          "cost_event_ids": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/identifier"
            }
          }
        }
      },
      "derived": {
        "type": "object",
        "required": [
          "schema_version",
          "record_type",
          "observed_at",
          "derived_id",
          "derived_kind",
          "inputs"
        ],
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "record_type": {
            "const": "derived"
          },
          "observed_at": {
            "$ref": "#/$defs/utcTimestamp"
          },
          "derived_id": {
            "$ref": "#/$defs/mintedId"
          },
          "derived_kind": {
            "$ref": "#/$defs/slug"
          },
          "inputs": {
            "type": "array",
            "minItems": 1,
            "items": {
              "type": "object",
              "required": [
                "attempt",
                "evidence_kind",
                "evidence_version"
              ],
              "properties": {
                "attempt": {
                  "$ref": "#/$defs/attemptRef"
                },
                "evidence_kind": {
                  "$ref": "#/$defs/evidenceKind"
                },
                "evidence_version": {
                  "$ref": "#/$defs/evidenceVersion"
                }
              }
            }
          },
          "supersedes": {
            "$ref": "#/$defs/mintedId"
          }
        }
      }
    }
  }
);

// ../core/src/task-cost/queue-lifecycle.ts
var QUEUE_LIFECYCLE_EVENT_WRITE_CLASS = Object.freeze({
  enqueued: "control",
  candidate_prepared: "control",
  check_run_completed: "evidence",
  ejected: "control",
  rerun_requested: "control",
  rebase_performed: "evidence",
  repair_commit_pushed: "evidence",
  recovery_decision: "control",
  merged: "control",
  dequeued: "control",
  abandoned: "control",
  review_round_started: "control",
  review_round_completed: "evidence"
});
var QUEUE_LIFECYCLE_EVENT_SCOPES = Object.freeze({
  enqueued: ["pr"],
  candidate_prepared: ["candidate"],
  check_run_completed: ["pr", "candidate"],
  ejected: ["pr"],
  rerun_requested: ["pr", "candidate"],
  rebase_performed: ["pr"],
  repair_commit_pushed: ["pr"],
  recovery_decision: ["pr", "candidate"],
  merged: ["pr"],
  dequeued: ["pr"],
  abandoned: ["pr"],
  review_round_started: ["pr"],
  review_round_completed: ["pr"]
});

// ../core/src/task-cost/queue-lifecycle-schema.ts
var QUEUE_LIFECYCLE_EVENT_V1_JSON_SCHEMA = Object.freeze(
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "queue-lifecycle-event.v1.schema.json",
    "title": "QueueLifecycleEventV1",
    "description": "Queue, CI and repair lifecycle events for the task-cost contract (queue_lifecycle_event/v1, contract 1.2.0, HOK-3338 / MQ-1.2). Identity is task_attempt/v1: every event names its attempt (PR scope) or attempt_refs (candidate scope); event_id and candidate_id are minted idempotency keys. Control events (enqueued, candidate_prepared, ejected, rerun_requested, recovery_decision, merged, dequeued, abandoned, review_round_started) are accepted only for the current, unsettled run; evidence events (check_run_completed, rebase_performed, repair_commit_pushed, review_round_completed) are always accepted against their own attempt. Facts only: durations, failure classes and time-to-land are derived elsewhere. Absent means not reported; null is not used. Single-record shape only: cross-record rules are in reduceQueueLifecycleLog. Rules: packages/core/src/task-cost/queue-lifecycle.md. Readers ignore unknown fields.",
    "oneOf": [
      {
        "$ref": "#/$defs/enqueued"
      },
      {
        "$ref": "#/$defs/candidate_prepared"
      },
      {
        "$ref": "#/$defs/check_run_completed"
      },
      {
        "$ref": "#/$defs/ejected"
      },
      {
        "$ref": "#/$defs/rerun_requested"
      },
      {
        "$ref": "#/$defs/rebase_performed"
      },
      {
        "$ref": "#/$defs/repair_commit_pushed"
      },
      {
        "$ref": "#/$defs/recovery_decision"
      },
      {
        "$ref": "#/$defs/merged"
      },
      {
        "$ref": "#/$defs/dequeued"
      },
      {
        "$ref": "#/$defs/abandoned"
      },
      {
        "$ref": "#/$defs/review_round_started"
      },
      {
        "$ref": "#/$defs/review_round_completed"
      }
    ],
    "$defs": {
      "schemaVersion": {
        "const": "queue_lifecycle_event/v1"
      },
      "mintedId": {
        "type": "string",
        "pattern": "^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-7][0-9A-HJKMNP-TV-Z]{25})$",
        "description": "Lowercase RFC 9562 UUID (v7 recommended) or ULID. Minted, never a hash of anything."
      },
      "identifier": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"
      },
      "slug": {
        "type": "string",
        "pattern": "^[a-z][a-z0-9_-]{0,63}$"
      },
      "harness": {
        "type": "string",
        "pattern": "^[a-z][a-z0-9-]{0,31}$"
      },
      "model": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,127}$"
      },
      "version": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$"
      },
      "checkKey": {
        "type": "string",
        "pattern": "^[a-z0-9][a-z0-9._:-]{0,127}$"
      },
      "providerId": {
        "type": "string",
        "pattern": "^[0-9]{1,20}$"
      },
      "utcTimestamp": {
        "type": "string",
        "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?Z$"
      },
      "gitSha": {
        "type": "string",
        "pattern": "^(?:[0-9a-f]{40}|[0-9a-f]{64})$"
      },
      "positiveInt": {
        "type": "integer",
        "minimum": 1
      },
      "count": {
        "type": "integer",
        "minimum": 0
      },
      "probability": {
        "type": "number",
        "minimum": 0,
        "maximum": 1
      },
      "recoveryAction": {
        "enum": [
          "retry",
          "rebase",
          "fix",
          "split",
          "wait_for_predecessor",
          "escalate"
        ]
      },
      "propensitySource": {
        "enum": [
          "exact",
          "deterministic",
          "none"
        ]
      },
      "attemptRef": {
        "type": "object",
        "properties": {
          "task_id": {
            "$ref": "#/$defs/identifier"
          },
          "run_id": {
            "$ref": "#/$defs/mintedId"
          },
          "stage_attempt_id": {
            "$ref": "#/$defs/mintedId"
          }
        },
        "required": [
          "task_id",
          "run_id"
        ],
        "description": "TaskAttemptRef from task_attempt/v1. Never a parallel run id."
      },
      "policy": {
        "type": "object",
        "properties": {
          "name": {
            "$ref": "#/$defs/slug"
          },
          "version": {
            "$ref": "#/$defs/version"
          }
        },
        "required": [
          "name",
          "version"
        ]
      },
      "modelAttribution": {
        "description": "Intended and observed models are separate. executed_model is present iff executed_model_evidence is not not_observed.",
        "type": "object",
        "properties": {
          "harness": {
            "$ref": "#/$defs/harness"
          },
          "intended_model": {
            "$ref": "#/$defs/model"
          },
          "executed_model_evidence": {
            "enum": [
              "provider_response",
              "harness_session",
              "not_observed"
            ]
          },
          "executed_model": {
            "$ref": "#/$defs/model"
          }
        },
        "required": [
          "harness",
          "executed_model_evidence"
        ],
        "if": {
          "properties": {
            "executed_model_evidence": {
              "const": "not_observed"
            }
          }
        },
        "then": {
          "not": {
            "required": [
              "executed_model"
            ]
          }
        },
        "else": {
          "required": [
            "executed_model"
          ]
        }
      },
      "actor": {
        "oneOf": [
          {
            "allOf": [
              {
                "$ref": "#/$defs/modelAttribution"
              },
              {
                "type": "object",
                "properties": {
                  "kind": {
                    "const": "agent"
                  }
                },
                "required": [
                  "kind"
                ]
              }
            ]
          },
          {
            "type": "object",
            "properties": {
              "kind": {
                "const": "operator"
              }
            },
            "required": [
              "kind"
            ],
            "description": "A human. Carries no identity.",
            "not": {
              "$ref": "#/$defs/anyModelField"
            }
          },
          {
            "type": "object",
            "properties": {
              "kind": {
                "enum": [
                  "tend",
                  "monitor"
                ]
              },
              "component": {
                "$ref": "#/$defs/slug"
              }
            },
            "required": [
              "kind"
            ],
            "not": {
              "$ref": "#/$defs/anyModelField"
            }
          },
          {
            "type": "object",
            "properties": {
              "kind": {
                "const": "github"
              },
              "app": {
                "$ref": "#/$defs/slug"
              }
            },
            "required": [
              "kind"
            ],
            "not": {
              "$ref": "#/$defs/anyModelField"
            }
          }
        ]
      },
      "anyModelField": {
        "anyOf": [
          {
            "required": [
              "harness"
            ]
          },
          {
            "required": [
              "intended_model"
            ]
          },
          {
            "required": [
              "executed_model"
            ]
          },
          {
            "required": [
              "executed_model_evidence"
            ]
          }
        ]
      },
      "prScope": {
        "description": "An event about one PR of one run.",
        "type": "object",
        "properties": {
          "attempt": {
            "$ref": "#/$defs/attemptRef"
          },
          "pr_number": {
            "$ref": "#/$defs/positiveInt"
          },
          "head_sha": {
            "$ref": "#/$defs/gitSha"
          }
        },
        "required": [
          "attempt",
          "pr_number",
          "head_sha"
        ],
        "not": {
          "required": [
            "attempt_refs"
          ]
        }
      },
      "candidateScope": {
        "description": "An event about a merge candidate: one ref per run, predecessors first. A candidate is not a run.",
        "type": "object",
        "properties": {
          "candidate_id": {
            "$ref": "#/$defs/mintedId"
          },
          "attempt_refs": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/attemptRef"
            },
            "minItems": 1
          }
        },
        "required": [
          "candidate_id",
          "attempt_refs"
        ],
        "not": {
          "anyOf": [
            {
              "required": [
                "attempt"
              ]
            },
            {
              "required": [
                "pr_number"
              ]
            }
          ]
        }
      },
      "noCandidateLink": {
        "not": {
          "required": [
            "candidate_id"
          ]
        }
      },
      "base": {
        "type": "object",
        "properties": {
          "schema_version": {
            "$ref": "#/$defs/schemaVersion"
          },
          "event_id": {
            "$ref": "#/$defs/mintedId"
          },
          "event_type": {
            "enum": [
              "enqueued",
              "candidate_prepared",
              "check_run_completed",
              "ejected",
              "rerun_requested",
              "rebase_performed",
              "repair_commit_pushed",
              "recovery_decision",
              "merged",
              "dequeued",
              "abandoned",
              "review_round_started",
              "review_round_completed"
            ]
          },
          "observed_at": {
            "$ref": "#/$defs/utcTimestamp"
          },
          "actor": {
            "$ref": "#/$defs/actor"
          }
        },
        "required": [
          "schema_version",
          "event_id",
          "event_type",
          "observed_at",
          "actor"
        ]
      },
      "enqueued": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "enqueued"
              },
              "base_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "queue_depth": {
                "$ref": "#/$defs/count"
              }
            },
            "required": [
              "event_type"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          },
          {
            "$ref": "#/$defs/noCandidateLink"
          }
        ],
        "description": "Control. The run's PR entered the queue."
      },
      "candidate_prepared": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "candidate_prepared"
              },
              "base_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "entries": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "pr_number": {
                      "$ref": "#/$defs/positiveInt"
                    },
                    "head_sha": {
                      "$ref": "#/$defs/gitSha"
                    }
                  },
                  "required": [
                    "pr_number",
                    "head_sha"
                  ]
                },
                "minItems": 1
              },
              "candidate_sha": {
                "$ref": "#/$defs/gitSha"
              }
            },
            "required": [
              "event_type",
              "base_sha",
              "entries"
            ]
          },
          {
            "$ref": "#/$defs/candidateScope"
          }
        ],
        "description": "Control. The composition of a merge candidate; entries[i] is the PR of attempt_refs[i] (alignment is a validator rule)."
      },
      "check_run_completed": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "check_run_completed"
              },
              "check_run_id": {
                "$ref": "#/$defs/providerId"
              },
              "check_key": {
                "$ref": "#/$defs/checkKey"
              },
              "run_attempt": {
                "$ref": "#/$defs/positiveInt"
              },
              "head_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "trigger": {
                "enum": [
                  "pull_request",
                  "merge_group",
                  "push",
                  "other"
                ]
              },
              "conclusion": {
                "enum": [
                  "success",
                  "failure",
                  "neutral",
                  "cancelled",
                  "skipped",
                  "timed_out",
                  "action_required",
                  "stale",
                  "startup_failure"
                ]
              },
              "started_at": {
                "$ref": "#/$defs/utcTimestamp"
              },
              "completed_at": {
                "$ref": "#/$defs/utcTimestamp"
              }
            },
            "required": [
              "event_type",
              "check_run_id",
              "check_key",
              "run_attempt",
              "head_sha",
              "trigger",
              "conclusion",
              "completed_at"
            ]
          },
          {
            "oneOf": [
              {
                "allOf": [
                  {
                    "$ref": "#/$defs/prScope"
                  },
                  {
                    "$ref": "#/$defs/noCandidateLink"
                  }
                ]
              },
              {
                "$ref": "#/$defs/candidateScope"
              }
            ]
          }
        ],
        "description": "Evidence. One completed check run attempt, verbatim from the provider."
      },
      "ejected": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "ejected"
              },
              "trigger": {
                "enum": [
                  "check_failed",
                  "merge_conflict",
                  "predecessor_ejected",
                  "base_moved",
                  "operator",
                  "timeout",
                  "policy",
                  "unknown"
                ]
              },
              "candidate_id": {
                "$ref": "#/$defs/mintedId"
              },
              "cause_event_ids": {
                "type": "array",
                "items": {
                  "$ref": "#/$defs/mintedId"
                },
                "uniqueItems": true
              }
            },
            "required": [
              "event_type",
              "trigger"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          }
        ],
        "description": "Control. The PR left the queue or a candidate involuntarily. trigger is what the queue reported, not a failure class."
      },
      "rerun_requested": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "rerun_requested"
              },
              "check_run_id": {
                "$ref": "#/$defs/providerId"
              },
              "check_key": {
                "$ref": "#/$defs/checkKey"
              },
              "run_attempt": {
                "$ref": "#/$defs/positiveInt"
              }
            },
            "required": [
              "event_type",
              "check_run_id",
              "check_key",
              "run_attempt"
            ]
          },
          {
            "oneOf": [
              {
                "allOf": [
                  {
                    "$ref": "#/$defs/prScope"
                  },
                  {
                    "$ref": "#/$defs/noCandidateLink"
                  }
                ]
              },
              {
                "$ref": "#/$defs/candidateScope"
              }
            ]
          }
        ],
        "description": "Control. A check run attempt was re-run; the rerun is a later check_run_completed."
      },
      "rebase_performed": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "rebase_performed"
              },
              "previous_head_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "previous_base_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "base_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "method": {
                "enum": [
                  "rebase",
                  "merge"
                ]
              },
              "had_conflicts": {
                "type": "boolean"
              }
            },
            "required": [
              "event_type",
              "previous_head_sha",
              "base_sha",
              "method"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          },
          {
            "$ref": "#/$defs/noCandidateLink"
          }
        ],
        "description": "Evidence. A head move onto a new base. Not a new attempt."
      },
      "repair_commit_pushed": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "repair_commit_pushed"
              },
              "parent_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "commits_pushed": {
                "$ref": "#/$defs/positiveInt"
              },
              "cause_event_ids": {
                "type": "array",
                "items": {
                  "$ref": "#/$defs/mintedId"
                },
                "uniqueItems": true
              },
              "cost_event_ids": {
                "type": "array",
                "items": {
                  "$ref": "#/$defs/identifier"
                }
              }
            },
            "required": [
              "event_type",
              "parent_sha"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          },
          {
            "$ref": "#/$defs/noCandidateLink"
          }
        ],
        "description": "Evidence. A repair push; actor is the commit author."
      },
      "recovery_decision": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "recovery_decision"
              },
              "policy": {
                "$ref": "#/$defs/policy"
              },
              "context": {
                "type": "object",
                "properties": {
                  "as_of": {
                    "$ref": "#/$defs/utcTimestamp"
                  },
                  "event_ids": {
                    "type": "array",
                    "items": {
                      "$ref": "#/$defs/mintedId"
                    },
                    "uniqueItems": true
                  },
                  "failing_check_keys": {
                    "type": "array",
                    "items": {
                      "$ref": "#/$defs/checkKey"
                    }
                  },
                  "failure_class": {
                    "type": "object",
                    "properties": {
                      "label": {
                        "$ref": "#/$defs/slug"
                      },
                      "labeler_version": {
                        "$ref": "#/$defs/version"
                      }
                    },
                    "required": [
                      "label",
                      "labeler_version"
                    ]
                  },
                  "attempt_number": {
                    "$ref": "#/$defs/positiveInt"
                  },
                  "base_moved_since_candidate": {
                    "type": "boolean"
                  },
                  "queue_depth": {
                    "$ref": "#/$defs/count"
                  },
                  "provenance": {
                    "type": "object",
                    "properties": {
                      "harness": {
                        "$ref": "#/$defs/harness"
                      },
                      "executed_model": {
                        "$ref": "#/$defs/model"
                      },
                      "task_type": {
                        "$ref": "#/$defs/slug"
                      }
                    },
                    "required": []
                  },
                  "flake_history": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "check_key": {
                          "$ref": "#/$defs/checkKey"
                        },
                        "window_runs": {
                          "$ref": "#/$defs/count"
                        },
                        "window_failures": {
                          "$ref": "#/$defs/count"
                        }
                      },
                      "required": [
                        "check_key",
                        "window_runs",
                        "window_failures"
                      ]
                    }
                  }
                },
                "required": [
                  "as_of",
                  "event_ids"
                ],
                "description": "Frozen decision-time snapshot. as_of <= observed_at and every event_id precedes the decision (validator and reducer rules)."
              },
              "available_actions": {
                "type": "array",
                "items": {
                  "$ref": "#/$defs/recoveryAction"
                },
                "minItems": 1,
                "uniqueItems": true
              },
              "chosen_action": {
                "$ref": "#/$defs/recoveryAction"
              },
              "propensity_source": {
                "$ref": "#/$defs/propensitySource"
              },
              "propensities": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "action": {
                      "$ref": "#/$defs/recoveryAction"
                    },
                    "probability": {
                      "$ref": "#/$defs/probability"
                    }
                  },
                  "required": [
                    "action",
                    "probability"
                  ]
                },
                "minItems": 1
              }
            },
            "required": [
              "event_type",
              "policy",
              "context",
              "available_actions",
              "chosen_action",
              "propensity_source"
            ]
          },
          {
            "oneOf": [
              {
                "allOf": [
                  {
                    "$ref": "#/$defs/prScope"
                  },
                  {
                    "$ref": "#/$defs/noCandidateLink"
                  }
                ]
              },
              {
                "$ref": "#/$defs/candidateScope"
              }
            ]
          },
          {
            "if": {
              "properties": {
                "propensity_source": {
                  "const": "none"
                }
              }
            },
            "then": {
              "not": {
                "required": [
                  "propensities"
                ]
              }
            },
            "else": {
              "required": [
                "propensities"
              ]
            }
          }
        ],
        "description": "Control. A self-contained recovery decision. propensities cover exactly available_actions and sum to 1 (validator rule); absent iff propensity_source is none."
      },
      "merged": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "merged"
              },
              "merge_commit_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "base_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "candidate_id": {
                "$ref": "#/$defs/mintedId"
              },
              "method": {
                "enum": [
                  "merge",
                  "squash",
                  "rebase"
                ]
              }
            },
            "required": [
              "event_type",
              "merge_commit_sha"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          }
        ],
        "description": "Control. The PR landed."
      },
      "dequeued": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "dequeued"
              },
              "trigger": {
                "enum": [
                  "pr_closed",
                  "head_changed",
                  "operator",
                  "policy",
                  "unknown"
                ]
              }
            },
            "required": [
              "event_type",
              "trigger"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          },
          {
            "$ref": "#/$defs/noCandidateLink"
          }
        ],
        "description": "Control. Left the queue; the run may enqueue again."
      },
      "abandoned": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "abandoned"
              },
              "trigger": {
                "enum": [
                  "retry_budget_exhausted",
                  "superseded",
                  "operator",
                  "policy",
                  "unknown"
                ]
              }
            },
            "required": [
              "event_type",
              "trigger"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          },
          {
            "$ref": "#/$defs/noCandidateLink"
          }
        ],
        "description": "Control. The run stops trying to land this PR."
      },
      "review_round_started": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "review_round_started"
              },
              "round": {
                "$ref": "#/$defs/positiveInt"
              },
              "reviewers": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "reviewer_key": {
                      "$ref": "#/$defs/slug"
                    },
                    "stage": {
                      "$ref": "#/$defs/slug"
                    },
                    "stage_attempt_id": {
                      "$ref": "#/$defs/mintedId"
                    },
                    "harness": {
                      "$ref": "#/$defs/harness"
                    },
                    "intended_model": {
                      "$ref": "#/$defs/model"
                    },
                    "challenge": {
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "reviewer_key",
                    "stage"
                  ],
                  "not": {
                    "anyOf": [
                      {
                        "required": [
                          "executed_model"
                        ]
                      },
                      {
                        "required": [
                          "executed_model_evidence"
                        ]
                      }
                    ]
                  }
                },
                "minItems": 1
              },
              "selection": {
                "type": "object",
                "properties": {
                  "policy": {
                    "$ref": "#/$defs/policy"
                  },
                  "propensity_source": {
                    "$ref": "#/$defs/propensitySource"
                  },
                  "propensity": {
                    "type": "number",
                    "exclusiveMinimum": 0,
                    "maximum": 1
                  }
                },
                "required": [
                  "policy",
                  "propensity_source"
                ],
                "if": {
                  "properties": {
                    "propensity_source": {
                      "const": "none"
                    }
                  }
                },
                "then": {
                  "not": {
                    "required": [
                      "propensity"
                    ]
                  }
                },
                "else": {
                  "required": [
                    "propensity"
                  ]
                }
              }
            },
            "required": [
              "event_type",
              "round",
              "reviewers"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          },
          {
            "$ref": "#/$defs/noCandidateLink"
          }
        ],
        "description": "Control. Which reviewers a round runs (intent) and the policy that chose them."
      },
      "review_round_completed": {
        "allOf": [
          {
            "$ref": "#/$defs/base"
          },
          {
            "type": "object",
            "properties": {
              "event_type": {
                "const": "review_round_completed"
              },
              "round": {
                "$ref": "#/$defs/positiveInt"
              },
              "first_round_head_sha": {
                "$ref": "#/$defs/gitSha"
              },
              "reviewers": {
                "type": "array",
                "items": {
                  "allOf": [
                    {
                      "$ref": "#/$defs/modelAttribution"
                    },
                    {
                      "type": "object",
                      "properties": {
                        "reviewer_key": {
                          "$ref": "#/$defs/slug"
                        },
                        "stage": {
                          "$ref": "#/$defs/slug"
                        },
                        "stage_attempt_id": {
                          "$ref": "#/$defs/mintedId"
                        }
                      },
                      "required": [
                        "reviewer_key",
                        "stage"
                      ]
                    }
                  ]
                },
                "minItems": 1
              },
              "findings": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "finding_id": {
                      "$ref": "#/$defs/mintedId"
                    },
                    "reviewer_key": {
                      "$ref": "#/$defs/slug"
                    },
                    "blocking": {
                      "type": "boolean"
                    },
                    "location": {
                      "enum": [
                        "first_round",
                        "changed_since_first_round",
                        "unchanged_since_first_round",
                        "unknown"
                      ]
                    },
                    "reflag_of": {
                      "$ref": "#/$defs/mintedId"
                    }
                  },
                  "required": [
                    "finding_id",
                    "reviewer_key",
                    "blocking",
                    "location"
                  ]
                }
              }
            },
            "required": [
              "event_type",
              "round",
              "first_round_head_sha",
              "reviewers",
              "findings"
            ]
          },
          {
            "$ref": "#/$defs/prScope"
          },
          {
            "$ref": "#/$defs/noCandidateLink"
          },
          {
            "if": {
              "properties": {
                "round": {
                  "const": 1
                }
              },
              "required": [
                "round"
              ]
            },
            "then": {
              "properties": {
                "findings": {
                  "items": {
                    "properties": {
                      "location": {
                        "enum": [
                          "first_round",
                          "unknown"
                        ]
                      }
                    },
                    "not": {
                      "required": [
                        "reflag_of"
                      ]
                    }
                  }
                }
              }
            },
            "else": {
              "properties": {
                "findings": {
                  "items": {
                    "properties": {
                      "location": {
                        "not": {
                          "const": "first_round"
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        ],
        "description": "Evidence. What a round's reviewers found; findings: [] is an observed clean round."
      }
    }
  }
);

// ../core/src/fixtures/task-cost/builders.ts
var FIXTURE_EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
var FIXTURE_TASK_ID = "task-0001";
var FIXTURE_SESSION_ID = "session-0001";
var FIXTURE_PRICING_REVISION = "2026-07-15";
function isoAt(offsetSeconds) {
  return new Date(FIXTURE_EPOCH_MS + offsetSeconds * 1e3).toISOString().replace(".000Z", "Z");
}
function pad(n, width = 4) {
  return String(n).padStart(width, "0");
}
function tokens(input, output, cacheRead, cacheWrite, reasoning) {
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    reasoning_tokens: reasoning
  };
}
function eventId(n) {
  return `01900000-0000-7000-8000-${pad(n, 12)}`;
}
function defaultTable(model) {
  if (model.startsWith("claude-")) return "anthropic";
  if (model.startsWith("gemini-")) return "google";
  return "openai";
}
function eventFactory(profile17) {
  return (spec) => {
    const actual = spec.actual ?? null;
    const estimated = spec.estimated ?? null;
    return {
      schema_version: TASK_COST_EVENT_SCHEMA_VERSION,
      event_id: eventId(spec.n),
      task_id: spec.task ?? FIXTURE_TASK_ID,
      session_id: spec.session ?? FIXTURE_SESSION_ID,
      turn_id: spec.turn ?? `turn-${pad(spec.n)}`,
      sequence: spec.sequence ?? spec.n,
      ...spec.parent !== void 0 ? { parent_event_id: spec.parent } : {},
      ...spec.isSubagent !== void 0 ? { is_subagent: spec.isSubagent } : {},
      ...spec.replayOf !== void 0 ? { replay_of_event_id: spec.replayOf } : {},
      harness: profile17.harness,
      ...profile17.harnessVersion !== void 0 ? { harness_version: profile17.harnessVersion } : {},
      provider_contract_version: profile17.providerContractVersion,
      observed_model: spec.model,
      usage_kind: spec.kind ?? "delta",
      usage: spec.usage,
      usage_coverage: deriveUsageAvailability(spec.usage),
      actual_cost_usd: actual,
      estimated_cost_usd: estimated,
      cost_source: actual !== null ? "provider_reported" : estimated !== null ? "local_estimate" : "none",
      cost_basis: spec.basis ?? "per_token_api",
      pricing_source: estimated !== null ? spec.pricingSource ?? "local_estimate" : "none",
      ...estimated !== null ? {
        pricing_revision: FIXTURE_PRICING_REVISION,
        price_table: spec.table ?? defaultTable(spec.model)
      } : {},
      observed_at: isoAt(spec.atSeconds ?? spec.n * 60),
      ...spec.diagnostics !== void 0 ? { diagnostics: spec.diagnostics } : {}
    };
  };
}
function ledgerFor(profile17, events17, sessionId = FIXTURE_SESSION_ID) {
  const first = events17[0];
  const last = events17[events17.length - 1];
  if (!first || !last) throw new Error("ledgerFor requires at least one event");
  return {
    schema_version: TASK_COST_LEDGER_SCHEMA_VERSION,
    harness: profile17.harness,
    ...profile17.harnessVersion !== void 0 ? { harness_version: profile17.harnessVersion } : {},
    provider_contract_version: profile17.providerContractVersion,
    session_id: sessionId,
    task_ids: [...new Set(events17.map((event17) => event17.task_id))].sort(),
    opened_at: first.observed_at,
    closed_at: last.observed_at,
    truncated: false,
    event_count: events17.length,
    events: [...events17]
  };
}

// ../core/src/fixtures/task-cost/claude-code-cache-tiers.ts
var profile = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event = eventFactory(profile);
var events = [
  // 1000 in, 8000 cache write, 500 out
  event({ n: 1, model: "claude-opus-4-8", usage: tokens(1e3, 500, 0, 8e3, 0), estimated: 0.0675 }),
  // 200 in, 8000 cache read, 600 out
  event({ n: 2, model: "claude-opus-4-8", usage: tokens(200, 600, 8e3, 0, 0), estimated: 0.02 }),
  // 300 in, 8000 cache read, 1000 cache write, 400 out
  event({ n: 3, model: "claude-opus-4-8", usage: tokens(300, 400, 8e3, 1e3, 0), estimated: 0.02175 })
];
var claudeCodeCacheTiersFixture = {
  name: "claude-code-cache-tiers",
  description: "Cache writes (1.25x) and reads (0.1x) tallied separately and priced per tier.",
  events,
  ledger: ledgerFor(profile, events),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-opus-4-8"],
      model_segments: [
        {
          model: "claude-opus-4-8",
          turn_count: 3,
          usage: tokens(1500, 1500, 16e3, 9e3, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.10925,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 3,
      turns_truncated: false,
      usage: tokens(1500, 1500, 16e3, 9e3, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 0.10925,
      total_cost_usd: 0.10925,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:03:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:03:00Z",
      event_count: 3,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002",
        "01900000-0000-7000-8000-000000000003"
      ],
      diagnostics: []
    }
  ]
};

// ../core/src/fixtures/task-cost/claude-code-cumulative-snapshot.ts
var profile2 = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event2 = eventFactory(profile2);
var events2 = [
  event2({ n: 1, kind: "cumulative", model: "claude-sonnet-5", usage: tokens(1e3, 500, 0, 0, 0), actual: 0.0108, estimated: 0.0105 }),
  event2({ n: 2, kind: "cumulative", model: "claude-sonnet-5", usage: tokens(2500, 1300, 0, 0, 0), actual: 0.0275, estimated: 0.027 }),
  event2({ n: 3, kind: "cumulative", model: "claude-sonnet-5", usage: tokens(2400, 1500, 0, 0, 0), actual: 0.027, estimated: 0.0297 }),
  event2({ n: 4, kind: "cumulative", model: "claude-sonnet-5", usage: tokens(3e3, 1800, 0, 0, 0), actual: 0.033, estimated: 0.036 })
];
var claudeCodeCumulativeSnapshotFixture = {
  name: "claude-code-cumulative-snapshot",
  description: "Cumulative snapshots are differenced; a backward jump is clamped to zero and flagged.",
  events: events2,
  ledger: ledgerFor(profile2, events2),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-sonnet-5"],
      model_segments: [
        {
          model: "claude-sonnet-5",
          turn_count: 4,
          usage: tokens(3100, 1800, 0, 0, 0),
          actual_cost_usd: 0.0335,
          estimated_cost_usd: 0.036,
          cost_source: "provider_reported"
        }
      ],
      turn_count: 4,
      turns_truncated: false,
      usage: tokens(3100, 1800, 0, 0, 0),
      actual_cost_usd: 0.0335,
      estimated_cost_usd: 0.036,
      total_cost_usd: 0.0335,
      cost_source: "provider_reported",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "available",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:04:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:04:00Z",
      event_count: 4,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002",
        "01900000-0000-7000-8000-000000000003",
        "01900000-0000-7000-8000-000000000004"
      ],
      diagnostics: ["provider_reported_cost", "cumulative_backward_jump"]
    }
  ]
};

// ../core/src/fixtures/task-cost/claude-code-model-switch.ts
var profile3 = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event3 = eventFactory(profile3);
var events3 = [
  event3({ n: 1, model: "claude-opus-4-8", usage: tokens(3e3, 1200, 0, 0, 0), estimated: 0.045 }),
  event3({ n: 2, model: "claude-opus-4-8", usage: tokens(2e3, 800, 0, 0, 0), estimated: 0.03 }),
  event3({ n: 3, model: "claude-sonnet-5", usage: tokens(4e3, 1500, 0, 0, 0), estimated: 0.0345 }),
  event3({ n: 4, model: "claude-sonnet-5", usage: tokens(1e3, 400, 0, 0, 0), estimated: 9e-3 })
];
var claudeCodeModelSwitchFixture = {
  name: "claude-code-model-switch",
  description: "Mid-task Opus -> Sonnet switch; model_segments preserve the switch structure.",
  events: events3,
  ledger: ledgerFor(profile3, events3),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-opus-4-8", "claude-sonnet-5"],
      model_segments: [
        {
          model: "claude-opus-4-8",
          turn_count: 2,
          usage: tokens(5e3, 2e3, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.075,
          cost_source: "local_estimate"
        },
        {
          model: "claude-sonnet-5",
          turn_count: 2,
          usage: tokens(5e3, 1900, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.0435,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 4,
      turns_truncated: false,
      usage: tokens(1e4, 3900, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 0.1185,
      total_cost_usd: 0.1185,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:04:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:04:00Z",
      event_count: 4,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002",
        "01900000-0000-7000-8000-000000000003",
        "01900000-0000-7000-8000-000000000004"
      ],
      diagnostics: []
    }
  ]
};

// ../core/src/fixtures/task-cost/claude-code-retry.ts
var profile4 = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event4 = eventFactory(profile4);
var events4 = [
  event4({ n: 1, model: "claude-sonnet-5", usage: tokens(1e3, 500, 0, 0, 0), estimated: 0.0105 }),
  event4({ n: 2, model: "claude-sonnet-5", usage: tokens(2e3, 900, 0, 0, 0), estimated: 0.0195 }),
  event4({
    n: 3,
    turn: "turn-0002",
    model: "claude-sonnet-5",
    usage: tokens(2e3, 1100, 0, 0, 0),
    estimated: 0.0225,
    replayOf: eventId(2)
  }),
  event4({ n: 4, model: "claude-sonnet-5", usage: tokens(800, 300, 0, 0, 0), estimated: 69e-4 })
];
var claudeCodeRetryFixture = {
  name: "claude-code-retry",
  description: "A retried turn supersedes its first attempt; the superseded usage and cost are not counted.",
  events: events4,
  ledger: ledgerFor(profile4, events4),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-sonnet-5"],
      model_segments: [
        {
          model: "claude-sonnet-5",
          turn_count: 3,
          usage: tokens(3800, 1900, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.0399,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 3,
      turns_truncated: false,
      usage: tokens(3800, 1900, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 0.0399,
      total_cost_usd: 0.0399,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:04:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:04:00Z",
      event_count: 3,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000003",
        "01900000-0000-7000-8000-000000000004"
      ],
      diagnostics: []
    }
  ]
};

// ../core/src/fixtures/task-cost/claude-code-simple.ts
var profile5 = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event5 = eventFactory(profile5);
var events5 = [
  event5({ n: 1, model: "claude-sonnet-5", usage: tokens(1e3, 500, 0, 0, 0), actual: 0.0108, estimated: 0.0105 }),
  event5({ n: 2, model: "claude-sonnet-5", usage: tokens(2e3, 1e3, 0, 0, 0), actual: 0.0215, estimated: 0.021 }),
  event5({ n: 3, model: "claude-sonnet-5", usage: tokens(1500, 800, 0, 0, 0), actual: 0.0166, estimated: 0.0165 })
];
var claudeCodeSimpleFixture = {
  name: "claude-code-simple",
  description: "Happy path: one model, delta events, provider-reported cost wins over the estimate.",
  events: events5,
  ledger: ledgerFor(profile5, events5),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-sonnet-5"],
      model_segments: [
        {
          model: "claude-sonnet-5",
          turn_count: 3,
          usage: tokens(4500, 2300, 0, 0, 0),
          actual_cost_usd: 0.0489,
          estimated_cost_usd: 0.048,
          cost_source: "provider_reported"
        }
      ],
      turn_count: 3,
      turns_truncated: false,
      usage: tokens(4500, 2300, 0, 0, 0),
      actual_cost_usd: 0.0489,
      estimated_cost_usd: 0.048,
      total_cost_usd: 0.0489,
      cost_source: "provider_reported",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "available",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:03:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:03:00Z",
      event_count: 3,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002",
        "01900000-0000-7000-8000-000000000003"
      ],
      diagnostics: ["provider_reported_cost"]
    }
  ]
};

// ../core/src/fixtures/task-cost/claude-code-subscription.ts
var profile6 = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event6 = eventFactory(profile6);
var events6 = [
  event6({ n: 1, model: "claude-sonnet-5", basis: "subscription", usage: tokens(5e3, 2e3, 0, 0, 0), estimated: 0.045 }),
  event6({ n: 2, model: "claude-sonnet-5", basis: "subscription", usage: tokens(3e3, 1500, 0, 0, 0), estimated: 0.0315 })
];
var claudeCodeSubscriptionFixture = {
  name: "claude-code-subscription",
  description: "Subscription cost basis: no actual charge exists; the estimate is token-equivalent only.",
  events: events6,
  ledger: ledgerFor(profile6, events6),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-sonnet-5"],
      model_segments: [
        {
          model: "claude-sonnet-5",
          turn_count: 2,
          usage: tokens(8e3, 3500, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.0765,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 2,
      turns_truncated: false,
      usage: tokens(8e3, 3500, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 0.0765,
      total_cost_usd: 0.0765,
      cost_source: "local_estimate",
      cost_basis: "subscription",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:02:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:02:00Z",
      event_count: 2,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002"
      ],
      diagnostics: ["subscription_basis_no_charge"]
    }
  ]
};

// ../core/src/fixtures/task-cost/codex-provider-override.ts
var profile7 = {
  harness: "codex",
  providerContractVersion: "codex/2",
  harnessVersion: "0.50.0"
};
var event7 = eventFactory(profile7);
var events7 = [
  event7({ n: 1, model: "gpt-5", usage: tokens(1e3, 500, 0, 0, 0), actual: 61e-4, estimated: 625e-5, pricingSource: "openrouter_api", table: "openrouter" }),
  event7({ n: 2, model: "gpt-5", usage: tokens(2e3, 800, 0, 0, 0), actual: 0.0102, estimated: 0.0105, pricingSource: "openrouter_api", table: "openrouter" })
];
var codexProviderOverrideFixture = {
  name: "codex-provider-override",
  description: "A provider-reported charge supersedes the local/OpenRouter estimate as the resolved cost.",
  events: events7,
  ledger: ledgerFor(profile7, events7),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "codex",
      harness_version: "0.50.0",
      provider_contract_version: "codex/2",
      models: ["gpt-5"],
      model_segments: [
        {
          model: "gpt-5",
          turn_count: 2,
          usage: tokens(3e3, 1300, 0, 0, 0),
          actual_cost_usd: 0.0163,
          estimated_cost_usd: 0.01675,
          cost_source: "provider_reported"
        }
      ],
      turn_count: 2,
      turns_truncated: false,
      usage: tokens(3e3, 1300, 0, 0, 0),
      actual_cost_usd: 0.0163,
      estimated_cost_usd: 0.01675,
      total_cost_usd: 0.0163,
      cost_source: "provider_reported",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "available",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:02:00Z",
      pricing_source: "openrouter_api",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:02:00Z",
      event_count: 2,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002"
      ],
      diagnostics: ["provider_reported_cost"]
    }
  ]
};

// ../core/src/fixtures/task-cost/codex-real-cache.ts
var profile8 = {
  harness: "codex",
  providerContractVersion: "codex/2",
  harnessVersion: "0.50.0"
};
var event8 = eventFactory(profile8);
var events8 = [
  event8({
    n: 1,
    model: "gpt-5-codex",
    usage: tokens(133579, 8343, 2844672, 0, 545),
    estimated: 0.605988
  })
];
var codexRealCacheFixture = {
  name: "codex-real-cache",
  description: "Sanitized real `token_count` with cache-heavy input; disjoint buckets per codex/2 (HOK-3104).",
  events: events8,
  ledger: ledgerFor(profile8, events8),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "codex",
      harness_version: "0.50.0",
      provider_contract_version: "codex/2",
      models: ["gpt-5-codex"],
      model_segments: [
        {
          model: "gpt-5-codex",
          turn_count: 1,
          usage: tokens(133579, 8343, 2844672, 0, 545),
          actual_cost_usd: null,
          estimated_cost_usd: 0.605988,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 1,
      turns_truncated: false,
      usage: tokens(133579, 8343, 2844672, 0, 545),
      actual_cost_usd: null,
      estimated_cost_usd: 0.605988,
      total_cost_usd: 0.605988,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:01:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:01:00Z",
      event_count: 1,
      event_ids: ["01900000-0000-7000-8000-000000000001"],
      diagnostics: []
    }
  ]
};

// ../core/src/fixtures/task-cost/codex-simple.ts
var profile9 = {
  harness: "codex",
  providerContractVersion: "codex/2",
  harnessVersion: "0.50.0"
};
var event9 = eventFactory(profile9);
var events9 = [
  event9({ n: 1, model: "gpt-5-codex", usage: tokens(2e3, 600, 0, 0, 150), estimated: 85e-4 }),
  event9({ n: 2, model: "gpt-5-codex", usage: tokens(3e3, 900, 0, 0, 300), estimated: 0.01275 })
];
var codexSimpleFixture = {
  name: "codex-simple",
  description: "OpenAI-priced happy path; Codex reports no charge, so the estimate stands.",
  events: events9,
  ledger: ledgerFor(profile9, events9),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "codex",
      harness_version: "0.50.0",
      provider_contract_version: "codex/2",
      models: ["gpt-5-codex"],
      model_segments: [
        {
          model: "gpt-5-codex",
          turn_count: 2,
          usage: tokens(5e3, 1500, 0, 0, 450),
          actual_cost_usd: null,
          estimated_cost_usd: 0.02125,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 2,
      turns_truncated: false,
      usage: tokens(5e3, 1500, 0, 0, 450),
      actual_cost_usd: null,
      estimated_cost_usd: 0.02125,
      total_cost_usd: 0.02125,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:02:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:02:00Z",
      event_count: 2,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002"
      ],
      diagnostics: []
    }
  ]
};

// ../core/src/fixtures/task-cost/codex-unknown-pricing.ts
var profile10 = {
  harness: "codex",
  providerContractVersion: "codex/2",
  harnessVersion: "0.50.0"
};
var event10 = eventFactory(profile10);
var events10 = [
  event10({ n: 1, model: "gpt-5", usage: tokens(1e3, 400, 0, 0, 0), estimated: 525e-5 }),
  event10({ n: 2, model: "codex-unlisted-model", usage: tokens(2e3, 700, 0, 0, 0) })
];
var codexUnknownPricingFixture = {
  name: "codex-unknown-pricing",
  description: "A model missing from the price table yields a null cost, partial coverage, and no total.",
  events: events10,
  ledger: ledgerFor(profile10, events10),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "codex",
      harness_version: "0.50.0",
      provider_contract_version: "codex/2",
      models: ["gpt-5", "codex-unlisted-model"],
      model_segments: [
        {
          model: "gpt-5",
          turn_count: 1,
          usage: tokens(1e3, 400, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 525e-5,
          cost_source: "local_estimate"
        },
        {
          model: "codex-unlisted-model",
          turn_count: 1,
          usage: tokens(2e3, 700, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: null,
          cost_source: "none"
        }
      ],
      turn_count: 2,
      turns_truncated: false,
      usage: tokens(3e3, 1100, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 525e-5,
      total_cost_usd: null,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "partial",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "partial",
        pricing: "partial"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:02:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:02:00Z",
      event_count: 2,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002"
      ],
      diagnostics: ["unpriced_model", "mixed_coverage"]
    }
  ]
};

// ../core/src/fixtures/task-cost/concurrent-tasks.ts
var profile11 = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event11 = eventFactory(profile11);
var events11 = [
  event11({ n: 1, task: "task-0001", model: "claude-sonnet-5", usage: tokens(1e3, 400, 0, 0, 0), estimated: 9e-3 }),
  event11({ n: 2, task: "task-0002", model: "claude-sonnet-5", usage: tokens(4e3, 1e3, 0, 0, 0), estimated: 0.027 }),
  event11({ n: 3, task: "task-0001", model: "claude-sonnet-5", usage: tokens(2e3, 600, 0, 0, 0), estimated: 0.015 }),
  event11({ n: 4, task: "task-0002", model: "claude-sonnet-5", usage: tokens(1500, 500, 0, 0, 0), estimated: 0.012 }),
  event11({ n: 5, task: "task-0001", model: "claude-sonnet-5", usage: tokens(500, 200, 0, 0, 0), estimated: 45e-4 }),
  event11({ n: 6, task: "task-0002", model: "claude-sonnet-5", usage: tokens(800, 300, 0, 0, 0), estimated: 69e-4 })
];
var concurrentTasksFixture = {
  name: "concurrent-tasks",
  description: "One session, two interleaved tasks: one ledger, two disjoint summaries.",
  events: events11,
  ledger: ledgerFor(profile11, events11),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-sonnet-5"],
      model_segments: [
        {
          model: "claude-sonnet-5",
          turn_count: 3,
          usage: tokens(3500, 1200, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.0285,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 3,
      turns_truncated: false,
      usage: tokens(3500, 1200, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 0.0285,
      total_cost_usd: 0.0285,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:05:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:05:00Z",
      event_count: 3,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000003",
        "01900000-0000-7000-8000-000000000005"
      ],
      diagnostics: []
    },
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0002",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-sonnet-5"],
      model_segments: [
        {
          model: "claude-sonnet-5",
          turn_count: 3,
          usage: tokens(6300, 1800, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.0459,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 3,
      turns_truncated: false,
      usage: tokens(6300, 1800, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 0.0459,
      total_cost_usd: 0.0459,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:06:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:06:00Z",
      event_count: 3,
      event_ids: [
        "01900000-0000-7000-8000-000000000002",
        "01900000-0000-7000-8000-000000000004",
        "01900000-0000-7000-8000-000000000006"
      ],
      diagnostics: []
    }
  ]
};

// ../core/src/fixtures/task-cost/mixed-model.ts
var profile12 = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event12 = eventFactory(profile12);
var events12 = [
  event12({ n: 1, model: "claude-sonnet-5", usage: tokens(2e3, 1e3, 0, 0, 0), actual: 0.0212, estimated: 0.021 }),
  event12({ n: 2, model: "claude-sonnet-5", usage: tokens(1e3, 200, 0, 0, 0), actual: 61e-4, estimated: 6e-3 }),
  event12({ n: 3, model: "gpt-5", usage: tokens(3e3, 1e3, 0, 0, 0), estimated: 0.01375 })
];
var mixedModelFixture = {
  name: "mixed-model",
  description: "Anthropic (charged) then OpenAI (estimated) turns: cost_source mixed, two model segments.",
  events: events12,
  ledger: ledgerFor(profile12, events12),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-sonnet-5", "gpt-5"],
      model_segments: [
        {
          model: "claude-sonnet-5",
          turn_count: 2,
          usage: tokens(3e3, 1200, 0, 0, 0),
          actual_cost_usd: 0.0273,
          estimated_cost_usd: 0.027,
          cost_source: "provider_reported"
        },
        {
          model: "gpt-5",
          turn_count: 1,
          usage: tokens(3e3, 1e3, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.01375,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 3,
      turns_truncated: false,
      usage: tokens(6e3, 2200, 0, 0, 0),
      actual_cost_usd: 0.0273,
      estimated_cost_usd: 0.04075,
      total_cost_usd: 0.04105,
      cost_source: "mixed",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "partial",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:03:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:03:00Z",
      event_count: 3,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002",
        "01900000-0000-7000-8000-000000000003"
      ],
      diagnostics: ["provider_reported_cost"]
    }
  ]
};

// ../core/src/fixtures/task-cost/native-simple.ts
var profile13 = {
  harness: "native",
  providerContractVersion: "native/1",
  harnessVersion: "1.0.0"
};
var event13 = eventFactory(profile13);
var events13 = [
  event13({ n: 1, model: "claude-haiku-4-5", usage: tokens(1200, 300, 0, 0, 0), estimated: 27e-4 }),
  event13({ n: 2, model: "claude-haiku-4-5", usage: tokens(0, 0, 0, 0, 0), estimated: 0 })
];
var nativeSimpleFixture = {
  name: "native-simple",
  description: "Native harness: known-zero counters and a known-zero turn stay distinct from missing.",
  events: events13,
  ledger: ledgerFor(profile13, events13),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "native",
      harness_version: "1.0.0",
      provider_contract_version: "native/1",
      models: ["claude-haiku-4-5"],
      model_segments: [
        {
          model: "claude-haiku-4-5",
          turn_count: 2,
          usage: tokens(1200, 300, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 27e-4,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 2,
      turns_truncated: false,
      usage: tokens(1200, 300, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 27e-4,
      total_cost_usd: 27e-4,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:02:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:02:00Z",
      event_count: 2,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002"
      ],
      diagnostics: []
    }
  ]
};

// ../core/src/fixtures/task-cost/partial-usage.ts
var profile14 = {
  harness: "codex",
  providerContractVersion: "codex/2",
  harnessVersion: "0.50.0"
};
var event14 = eventFactory(profile14);
var events14 = [
  event14({ n: 1, model: "gpt-5", usage: tokens(1e3, null, 0, 0, null) }),
  event14({ n: 2, model: "gpt-5", usage: tokens(2e3, 500, 0, 0, 0), estimated: 75e-4 })
];
var partialUsageFixture = {
  name: "partial-usage",
  description: "Missing (null) output tokens stay null, mark usage partial, and block pricing for that turn.",
  events: events14,
  ledger: ledgerFor(profile14, events14),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "codex",
      harness_version: "0.50.0",
      provider_contract_version: "codex/2",
      models: ["gpt-5"],
      model_segments: [
        {
          model: "gpt-5",
          turn_count: 2,
          usage: tokens(3e3, 500, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 75e-4,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 2,
      turns_truncated: false,
      usage: tokens(3e3, 500, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 75e-4,
      total_cost_usd: null,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "partial",
      field_availability: {
        usage: "partial",
        actual_cost: "unavailable",
        estimated_cost: "partial",
        pricing: "partial"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:02:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:02:00Z",
      event_count: 2,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002"
      ],
      diagnostics: ["missing_token_usage", "mixed_coverage"]
    }
  ]
};

// ../core/src/fixtures/task-cost/pi-simple.ts
var profile15 = {
  harness: "pi",
  providerContractVersion: "pi/1",
  harnessVersion: "0.9.0"
};
var event15 = eventFactory(profile15);
var events15 = [
  event15({ n: 1, model: "gemini-2.5-flash", usage: tokens(1e4, 2e3, 0, 0, 0), estimated: 8e-3 }),
  event15({
    n: 2,
    model: "gemini-2.5-flash",
    usage: tokens(6e3, 1500, 0, 0, 0),
    estimated: 555e-5,
    parent: eventId(1),
    isSubagent: true
  })
];
var piSimpleFixture = {
  name: "pi-simple",
  description: "Pi harness contract (pi/1) with a nested subagent turn.",
  events: events15,
  ledger: ledgerFor(profile15, events15),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "pi",
      harness_version: "0.9.0",
      provider_contract_version: "pi/1",
      models: ["gemini-2.5-flash"],
      model_segments: [
        {
          model: "gemini-2.5-flash",
          turn_count: 2,
          usage: tokens(16e3, 3500, 0, 0, 0),
          actual_cost_usd: null,
          estimated_cost_usd: 0.01355,
          cost_source: "local_estimate"
        }
      ],
      turn_count: 2,
      turns_truncated: false,
      usage: tokens(16e3, 3500, 0, 0, 0),
      actual_cost_usd: null,
      estimated_cost_usd: 0.01355,
      total_cost_usd: 0.01355,
      cost_source: "local_estimate",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "unavailable",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:02:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:02:00Z",
      event_count: 2,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002"
      ],
      diagnostics: []
    }
  ]
};

// ../core/src/fixtures/task-cost/wavemill-parity.ts
var profile16 = {
  harness: "claude-code",
  providerContractVersion: "claude-code/1",
  harnessVersion: "2.1.0"
};
var event16 = eventFactory(profile16);
var events16 = [
  event16({ n: 1, model: "claude-opus-4-8", usage: tokens(2500, 900, 12e3, 3e3, 200), actual: 0.0601, estimated: 0.05975 }),
  event16({ n: 2, model: "claude-opus-4-8", usage: tokens(1200, 700, 15e3, 0, 100), actual: 0.0312, estimated: 0.031 }),
  event16({ n: 3, model: "claude-sonnet-4-6", usage: tokens(3e3, 1e3, 2e4, 500, 0), actual: 0.032, estimated: 0.031875 })
];
var wavemillParityFixture = {
  name: "wavemill-parity",
  description: "Multi-model, cache-tier session with provider-reported cost; matches a real Wavemill golden.",
  events: events16,
  ledger: ledgerFor(profile16, events16),
  expectedSummaries: [
    {
      schema_version: "task_cost_summary/v1",
      task_id: "task-0001",
      session_ids: ["session-0001"],
      harness: "claude-code",
      harness_version: "2.1.0",
      provider_contract_version: "claude-code/1",
      models: ["claude-opus-4-8", "claude-sonnet-4-6"],
      model_segments: [
        {
          model: "claude-opus-4-8",
          turn_count: 2,
          usage: tokens(3700, 1600, 27e3, 3e3, 300),
          actual_cost_usd: 0.0913,
          estimated_cost_usd: 0.09075,
          cost_source: "provider_reported"
        },
        {
          model: "claude-sonnet-4-6",
          turn_count: 1,
          usage: tokens(3e3, 1e3, 2e4, 500, 0),
          actual_cost_usd: 0.032,
          estimated_cost_usd: 0.031875,
          cost_source: "provider_reported"
        }
      ],
      turn_count: 3,
      turns_truncated: false,
      usage: tokens(6700, 2600, 47e3, 3500, 300),
      actual_cost_usd: 0.1233,
      estimated_cost_usd: 0.122625,
      total_cost_usd: 0.1233,
      cost_source: "provider_reported",
      cost_basis: "per_token_api",
      coverage: "complete",
      field_availability: {
        usage: "available",
        actual_cost: "available",
        estimated_cost: "available",
        pricing: "available"
      },
      pricing_revision: "2026-07-15",
      pricing_timestamp: "2026-01-01T00:03:00Z",
      pricing_source: "local_estimate",
      join_confidence: "unattributed",
      collected_at: "2026-01-01T00:03:00Z",
      event_count: 3,
      event_ids: [
        "01900000-0000-7000-8000-000000000001",
        "01900000-0000-7000-8000-000000000002",
        "01900000-0000-7000-8000-000000000003"
      ],
      diagnostics: ["provider_reported_cost"]
    }
  ]
};

// ../core/src/fixtures/task-cost/attempt/builders.ts
function mint(n) {
  return `019a3c00-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
}
function at2(seconds) {
  const date2 = new Date(Date.UTC(2026, 9, 31, 12, 0, 0) + seconds * 1e3);
  return date2.toISOString().replace(".000Z", "Z");
}
var TASK = "HOK-9001";
var OTHER_TASK = "HOK-9002";
var HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
var BASE = "0f1e2d3c4b5a69788796a5b4c3d2e1f001234567";
function attempt(input) {
  return {
    schema_version: "task_attempt/v1",
    record_type: "attempt",
    observed_at: at2(input.t),
    kind: input.kind,
    id: input.id,
    task_id: input.task ?? TASK,
    parent_id: input.parent,
    ...input.stage !== void 0 ? { stage: input.stage } : {},
    ...input.role !== void 0 ? { role: input.role } : {},
    ...input.retryOf !== void 0 ? { retry_of: input.retryOf } : {},
    ...input.code !== void 0 ? { code_identity: input.code } : {},
    ...input.sessions !== void 0 ? { session_refs: input.sessions } : {},
    ...input.legacy !== void 0 ? { legacy_ids: input.legacy } : {}
  };
}
function ref2(runId, stageAttemptId, task = TASK) {
  return {
    task_id: task,
    run_id: runId,
    ...stageAttemptId !== void 0 ? { stage_attempt_id: stageAttemptId } : {}
  };
}
function outcome(writeId, attemptRef, value, t) {
  return {
    schema_version: "task_attempt/v1",
    record_type: "control",
    observed_at: at2(t),
    write_id: writeId,
    attempt: attemptRef,
    action: "outcome",
    outcome: value
  };
}
function control(writeId, attemptRef, action, value, t) {
  return {
    schema_version: "task_attempt/v1",
    record_type: "control",
    observed_at: at2(t),
    write_id: writeId,
    attempt: attemptRef,
    action,
    value
  };
}
function evidence(writeId, attemptRef, kind, version, t, payload = {}) {
  return {
    schema_version: "task_attempt/v1",
    record_type: "evidence",
    observed_at: at2(t),
    write_id: writeId,
    attempt: attemptRef,
    evidence_kind: kind,
    evidence_version: version,
    ...payload
  };
}
function derivedResult(derivedId, inputs, t, supersedes) {
  return {
    schema_version: "task_attempt/v1",
    record_type: "derived",
    observed_at: at2(t),
    derived_id: derivedId,
    derived_kind: "challenge_comparison",
    inputs,
    ...supersedes !== void 0 ? { supersedes } : {}
  };
}
function decision(index, entry2, value, reasons2) {
  const key = entry2.record_type === "attempt" ? entry2.id : entry2.record_type === "derived" ? entry2.derived_id : entry2.write_id;
  return {
    index,
    record_type: entry2.record_type,
    key,
    decision: value,
    ...reasons2 !== void 0 ? { reasons: reasons2 } : {}
  };
}
function state(record, overrides) {
  return {
    id: record.id,
    kind: record.kind,
    task_id: record.task_id,
    parent_id: record.parent_id,
    ...record.stage !== void 0 ? { stage: record.stage } : {},
    ...record.role !== void 0 ? { role: record.role } : {},
    ...record.retry_of !== void 0 ? { retry_of: record.retry_of } : {},
    outcome: null,
    ...record.code_identity !== void 0 ? { code_identity: record.code_identity } : {},
    session_refs: record.session_refs ?? [],
    ...overrides
  };
}

// ../core/src/fixtures/task-cost/attempt/fixtures.ts
var stageRetry = (() => {
  const run = attempt({ kind: "run", id: mint(1), parent: TASK, t: 0 });
  const plan1 = attempt({ kind: "stage_attempt", id: mint(2), parent: run.id, stage: "planning", t: 1 });
  const plan1Failed = outcome(mint(101), ref2(run.id, plan1.id), "failed", 2);
  const plan2 = attempt({
    kind: "stage_attempt",
    id: mint(3),
    parent: run.id,
    stage: "planning",
    retryOf: plan1.id,
    t: 3
  });
  const impl = attempt({ kind: "stage_attempt", id: mint(4), parent: run.id, stage: "implementation", t: 4 });
  const crossStageRetry = attempt({
    kind: "stage_attempt",
    id: mint(5),
    parent: run.id,
    stage: "implementation",
    retryOf: plan1.id,
    t: 5
  });
  const plan2Done = outcome(mint(102), ref2(run.id, plan2.id), "succeeded", 6);
  const lateFirstPlan = outcome(mint(103), ref2(run.id, plan1.id), "succeeded", 7);
  const log = [run, plan1, plan1Failed, plan2, impl, crossStageRetry, plan2Done, lateFirstPlan];
  return {
    name: "stage-retry-vs-child",
    description: "Planning fails and is retried (retry_of): the retry supersedes it. Implementation is a child of the run (parent_id), not a retry. A retry across stages is rejected, and a late completion of the superseded planning attempt cannot settle it.",
    log,
    expected: {
      decisions: [
        decision(0, run, "accepted"),
        decision(1, plan1, "accepted"),
        decision(2, plan1Failed, "accepted"),
        decision(3, plan2, "accepted"),
        decision(4, impl, "accepted"),
        decision(5, crossStageRetry, "rejected", ["retry_target_invalid"]),
        decision(6, plan2Done, "accepted"),
        decision(7, lateFirstPlan, "rejected", ["stale_stage_attempt"])
      ],
      attempts: [
        state(run, { current: true }),
        state(plan1, { current: false, superseded_by: plan2.id, outcome: "failed" }),
        state(plan2, { current: true, outcome: "succeeded" }),
        state(impl, { current: true })
      ],
      evidence: [],
      derived: []
    }
  };
})();
var relaunchSettled = (() => {
  const run1 = attempt({ kind: "run", id: mint(11), parent: TASK, t: 0, code: { head_sha: HEAD, base_sha: BASE } });
  const run1Done = outcome(mint(111), ref2(run1.id), "succeeded", 1);
  const reuse = attempt({ kind: "run", id: run1.id, parent: TASK, t: 2 });
  const retryOfSucceeded = attempt({ kind: "run", id: mint(12), parent: TASK, retryOf: run1.id, t: 3 });
  const run2 = attempt({ kind: "run", id: mint(13), parent: TASK, t: 4 });
  const run2Phase = control(mint(112), ref2(run2.id), "phase", "planning", 5);
  const log = [run1, run1Done, reuse, retryOfSucceeded, run2, run2Phase];
  return {
    name: "relaunch-settled-task",
    description: "A settled task is relaunched. The launch cannot reuse the settled run id, and cannot claim to retry a run that succeeded; it is a new run that supersedes the old one, and inherits none of its state.",
    log,
    expected: {
      decisions: [
        decision(0, run1, "accepted"),
        decision(1, run1Done, "accepted"),
        decision(2, reuse, "rejected", ["id_reused"]),
        decision(3, retryOfSucceeded, "rejected", ["retry_of_succeeded"]),
        decision(4, run2, "accepted"),
        decision(5, run2Phase, "accepted")
      ],
      attempts: [
        state(run1, { current: false, superseded_by: run2.id, outcome: "succeeded" }),
        state(run2, { current: true })
      ],
      evidence: [],
      derived: []
    }
  };
})();
var staleAfterRelaunch = (() => {
  const run1 = attempt({ kind: "run", id: mint(21), parent: TASK, t: 0 });
  const impl1 = attempt({ kind: "stage_attempt", id: mint(22), parent: run1.id, stage: "implementation", t: 1 });
  const run2 = attempt({ kind: "run", id: mint(23), parent: TASK, retryOf: run1.id, t: 10 });
  const impl2 = attempt({ kind: "stage_attempt", id: mint(24), parent: run2.id, stage: "implementation", t: 11 });
  const staleCompletion = outcome(mint(121), ref2(run1.id, impl1.id), "succeeded", 12);
  const staleAbort = outcome(mint(122), ref2(run1.id), "aborted", 13);
  const staleCost = evidence(mint(123), ref2(run1.id, impl1.id), "cost", 1, 14, {
    cost_event_ids: ["event-0001", "event-0002"]
  });
  const currentCost = evidence(mint(124), ref2(run2.id, impl2.id), "cost", 1, 15, {
    cost_event_ids: ["event-0003"]
  });
  const impl2Done = outcome(mint(125), ref2(run2.id, impl2.id), "succeeded", 16);
  const log = [run1, impl1, run2, impl2, staleCompletion, staleAbort, staleCost, currentCost, impl2Done];
  return {
    name: "stale-control-and-evidence-after-relaunch",
    description: "Run 1 is abandoned and relaunched as run 2. A completion and an abort from run 1 arrive late: both are control writes for a run that is not current and are rejected, so they cannot settle or abort run 2. A late cost report for run 1 is evidence: accepted, attributed to run 1, not run 2.",
    log,
    expected: {
      decisions: [
        decision(0, run1, "accepted"),
        decision(1, impl1, "accepted"),
        decision(2, run2, "accepted"),
        decision(3, impl2, "accepted"),
        decision(4, staleCompletion, "rejected", ["stale_run"]),
        decision(5, staleAbort, "rejected", ["stale_run"]),
        decision(6, staleCost, "accepted"),
        decision(7, currentCost, "accepted"),
        decision(8, impl2Done, "accepted")
      ],
      attempts: [
        state(run1, { current: false, superseded_by: run2.id }),
        // Latest in its stage group, but its run is not current.
        state(impl1, { current: false }),
        state(run2, { current: true }),
        state(impl2, { current: true, outcome: "succeeded" })
      ],
      evidence: [
        { attempt_id: impl1.id, evidence_kind: "cost", latest_version: 1, write_ids: [staleCost.write_id] },
        { attempt_id: impl2.id, evidence_kind: "cost", latest_version: 1, write_ids: [currentCost.write_id] }
      ],
      derived: []
    }
  };
})();
var pendingSessionResolved = (() => {
  const pending = { harness: "codex", session_id: "pending:7f3a9c21" };
  const resolved = {
    harness: "codex",
    session_id: "019a3c11-2222-7333-8444-555566667777",
    resolves: "pending:7f3a9c21"
  };
  const run = attempt({ kind: "run", id: mint(31), parent: TASK, t: 0 });
  const review = attempt({
    kind: "stage_attempt",
    id: mint(32),
    parent: run.id,
    stage: "review",
    t: 1,
    sessions: [pending]
  });
  const firstSessions = evidence(mint(131), ref2(run.id, review.id), "session_resolution", 1, 2, {
    session_refs: [pending]
  });
  const reviewDone = outcome(mint(132), ref2(run.id, review.id), "succeeded", 3);
  const runDone = outcome(mint(133), ref2(run.id), "succeeded", 4);
  const resolution = evidence(mint(134), ref2(run.id, review.id), "session_resolution", 2, 60, {
    session_refs: [resolved]
  });
  const lateModel = evidence(mint(135), ref2(run.id, review.id), "executed_model", 1, 61, {
    executed_model: "gpt-5.5-codex"
  });
  const latePhase = control(mint(136), ref2(run.id, review.id), "phase", "review", 62);
  const replayedResolution = { ...resolution };
  const log = [run, review, firstSessions, reviewDone, runDone, resolution, lateModel, latePhase, replayedResolution];
  return {
    name: "codex-pending-session-resolved",
    description: "A review stage launches a Codex session known only as pending:<nonce>. The run settles. The session resolves a minute later: the resolution is evidence for the same stage_attempt_id at evidence_version 2, adds a session ref, and changes no ID or outcome. A control write after settlement is rejected; a replayed write is a duplicate.",
    log,
    expected: {
      decisions: [
        decision(0, run, "accepted"),
        decision(1, review, "accepted"),
        decision(2, firstSessions, "accepted"),
        decision(3, reviewDone, "accepted"),
        decision(4, runDone, "accepted"),
        decision(5, resolution, "accepted"),
        decision(6, lateModel, "accepted"),
        decision(7, latePhase, "rejected", ["settled"]),
        decision(8, replayedResolution, "duplicate")
      ],
      attempts: [
        state(run, { current: true, outcome: "succeeded" }),
        state(review, { current: true, outcome: "succeeded", session_refs: [pending, resolved] })
      ],
      evidence: [
        {
          attempt_id: review.id,
          evidence_kind: "session_resolution",
          latest_version: 2,
          write_ids: [firstSessions.write_id, resolution.write_id]
        },
        { attempt_id: review.id, evidence_kind: "executed_model", latest_version: 1, write_ids: [lateModel.write_id] }
      ],
      derived: []
    }
  };
})();
var sameSecondLaunches = (() => {
  const legacy = "planning@a1b2c3d#1793396483";
  const run = attempt({ kind: "run", id: mint(41), parent: TASK, t: 0 });
  const first = attempt({
    kind: "stage_attempt",
    id: mint(42),
    parent: run.id,
    stage: "planning",
    t: 5,
    legacy: [legacy]
  });
  const second = attempt({
    kind: "stage_attempt",
    id: mint(43),
    parent: run.id,
    stage: "planning",
    t: 5,
    legacy: [legacy]
  });
  const firstDone = outcome(mint(141), ref2(run.id, first.id), "succeeded", 6);
  const firstCost = evidence(mint(142), ref2(run.id, first.id), "cost", 1, 6);
  const secondDone = outcome(mint(143), ref2(run.id, second.id), "succeeded", 7);
  const log = [run, first, second, firstDone, firstCost, secondDone];
  return {
    name: "same-second-launches",
    description: "Two planning launches in the same second share Wavemill's derived label (kind@head7#epoch-seconds) but get distinct minted stage_attempt_ids. The later launch is current; the earlier one keeps its own evidence and cannot settle the stage.",
    log,
    expected: {
      decisions: [
        decision(0, run, "accepted"),
        decision(1, first, "accepted"),
        decision(2, second, "accepted"),
        decision(3, firstDone, "rejected", ["stale_stage_attempt"]),
        decision(4, firstCost, "accepted"),
        decision(5, secondDone, "accepted")
      ],
      attempts: [
        state(run, { current: true }),
        state(first, { current: false, superseded_by: second.id }),
        state(second, { current: true, outcome: "succeeded" })
      ],
      evidence: [{ attempt_id: first.id, evidence_kind: "cost", latest_version: 1, write_ids: [firstCost.write_id] }],
      derived: []
    }
  };
})();
var challengePair = (() => {
  const pair = attempt({ kind: "pair", id: mint(51), parent: TASK, t: 0 });
  const primary = attempt({ kind: "arm", id: mint(52), parent: pair.id, role: "primary", t: 1 });
  const challenger = attempt({ kind: "arm", id: mint(53), parent: pair.id, role: "challenger", t: 1 });
  const primaryRun = attempt({ kind: "run", id: mint(54), parent: primary.id, t: 2 });
  const challengerRun = attempt({ kind: "run", id: mint(55), parent: challenger.id, t: 2 });
  const challengerAborted = outcome(mint(151), ref2(challengerRun.id), "aborted", 30);
  const challengerRelaunch = attempt({
    kind: "run",
    id: mint(56),
    parent: challenger.id,
    retryOf: challengerRun.id,
    t: 40
  });
  const relaunchPhase = control(mint(152), ref2(challengerRelaunch.id), "phase", "planning", 41);
  const lateAbort = outcome(mint(153), ref2(challengerRun.id), "aborted", 42);
  const primaryDone = outcome(mint(154), ref2(primaryRun.id), "succeeded", 50);
  const challengerDone = outcome(mint(155), ref2(challengerRelaunch.id), "succeeded", 60);
  const log = [
    pair,
    primary,
    challenger,
    primaryRun,
    challengerRun,
    challengerAborted,
    challengerRelaunch,
    relaunchPhase,
    lateAbort,
    primaryDone,
    challengerDone
  ];
  return {
    name: "challenge-pair",
    description: "One pair, a primary and a challenger arm, each with its own run. Both runs are current at once. The challenger is aborted and relaunched as a new run under the same arm (retry_of): it does not inherit the abort, a late repeat of the abort cannot reach it, and the primary is unaffected.",
    log,
    expected: {
      decisions: [
        decision(0, pair, "accepted"),
        decision(1, primary, "accepted"),
        decision(2, challenger, "accepted"),
        decision(3, primaryRun, "accepted"),
        decision(4, challengerRun, "accepted"),
        decision(5, challengerAborted, "accepted"),
        decision(6, challengerRelaunch, "accepted"),
        decision(7, relaunchPhase, "accepted"),
        decision(8, lateAbort, "rejected", ["stale_run"]),
        decision(9, primaryDone, "accepted"),
        decision(10, challengerDone, "accepted")
      ],
      attempts: [
        state(pair, { current: true }),
        state(primary, { current: true }),
        state(challenger, { current: true }),
        state(primaryRun, { current: true, outcome: "succeeded" }),
        state(challengerRun, { current: false, superseded_by: challengerRelaunch.id, outcome: "aborted" }),
        state(challengerRelaunch, { current: true, outcome: "succeeded" })
      ],
      evidence: [],
      derived: []
    }
  };
})();
var comparisonRecomputed = (() => {
  const pair = attempt({ kind: "pair", id: mint(61), parent: TASK, t: 0 });
  const primary = attempt({ kind: "arm", id: mint(62), parent: pair.id, role: "primary", t: 0 });
  const challenger = attempt({ kind: "arm", id: mint(63), parent: pair.id, role: "challenger", t: 0 });
  const primaryRun = attempt({ kind: "run", id: mint(64), parent: primary.id, t: 1 });
  const challengerRun = attempt({ kind: "run", id: mint(65), parent: challenger.id, t: 1 });
  const primaryDone = outcome(mint(161), ref2(primaryRun.id), "succeeded", 10);
  const challengerDone = outcome(mint(162), ref2(challengerRun.id), "succeeded", 11);
  const primaryCost = evidence(mint(163), ref2(primaryRun.id), "cost", 1, 12, { cost_event_ids: ["event-0101"] });
  const challengerCost1 = evidence(mint(164), ref2(challengerRun.id), "cost", 1, 12, {
    cost_event_ids: ["event-0201"]
  });
  const comparison1 = derivedResult(
    mint(165),
    [
      { attempt: ref2(primaryRun.id), evidence_kind: "cost", evidence_version: 1 },
      { attempt: ref2(challengerRun.id), evidence_kind: "cost", evidence_version: 1 }
    ],
    13
  );
  const challengerCost2 = evidence(mint(166), ref2(challengerRun.id), "cost", 2, 120, {
    cost_event_ids: ["event-0201", "event-0202"]
  });
  const comparison2 = derivedResult(
    mint(167),
    [
      { attempt: ref2(primaryRun.id), evidence_kind: "cost", evidence_version: 1 },
      { attempt: ref2(challengerRun.id), evidence_kind: "cost", evidence_version: 2 }
    ],
    121,
    comparison1.derived_id
  );
  const log = [
    pair,
    primary,
    challenger,
    primaryRun,
    challengerRun,
    primaryDone,
    challengerDone,
    primaryCost,
    challengerCost1,
    comparison1,
    challengerCost2,
    comparison2
  ];
  return {
    name: "comparison-recomputed",
    description: "A challenge comparison is computed from incomplete challenger cost (evidence_version 1). Corrected cost arrives as version 2 after both runs settled: the outcomes do not change, the comparison becomes stale, and a recomputed comparison supersedes it.",
    log,
    prefixExpectations: [
      {
        length: 10,
        derived: [{ derived_id: comparison1.derived_id, derived_kind: "challenge_comparison", status: "current" }]
      },
      {
        length: 11,
        derived: [
          {
            derived_id: comparison1.derived_id,
            derived_kind: "challenge_comparison",
            status: "stale",
            stale_inputs: [{ attempt: ref2(challengerRun.id), evidence_kind: "cost", evidence_version: 1 }]
          }
        ]
      }
    ],
    expected: {
      decisions: log.map((entry2, index) => decision(index, entry2, "accepted")),
      attempts: [
        state(pair, { current: true }),
        state(primary, { current: true }),
        state(challenger, { current: true }),
        state(primaryRun, { current: true, outcome: "succeeded" }),
        state(challengerRun, { current: true, outcome: "succeeded" })
      ],
      evidence: [
        { attempt_id: primaryRun.id, evidence_kind: "cost", latest_version: 1, write_ids: [primaryCost.write_id] },
        {
          attempt_id: challengerRun.id,
          evidence_kind: "cost",
          latest_version: 2,
          write_ids: [challengerCost1.write_id, challengerCost2.write_id]
        }
      ],
      derived: [
        {
          derived_id: comparison1.derived_id,
          derived_kind: "challenge_comparison",
          status: "superseded",
          superseded_by: comparison2.derived_id
        },
        { derived_id: comparison2.derived_id, derived_kind: "challenge_comparison", status: "current" }
      ]
    }
  };
})();
var twoPrMergeCandidate = (() => {
  const runA = attempt({ kind: "run", id: mint(71), parent: TASK, t: 0 });
  const runB = attempt({ kind: "run", id: mint(72), parent: OTHER_TASK, task: OTHER_TASK, t: 0 });
  const runADone = outcome(mint(171), ref2(runA.id), "succeeded", 10);
  const runBDone = outcome(mint(172), ref2(runB.id, void 0, OTHER_TASK), "succeeded", 11);
  const checkA = evidence(mint(173), ref2(runA.id), "check_run", 1, 20);
  const checkB = evidence(mint(174), ref2(runB.id, void 0, OTHER_TASK), "check_run", 1, 20);
  const wrongTask = evidence(mint(175), ref2(runB.id), "check_run", 2, 21);
  const log = [runA, runB, runADone, runBDone, checkA, checkB, wrongTask];
  return {
    name: "two-pr-merge-candidate",
    description: "A merge-queue candidate spans two PRs from two tasks. The candidate references both runs (attempt_refs); it is not itself a run or attempt. Check-run evidence lands on each run. A ref naming a run under the wrong task is rejected as a mismatch.",
    log,
    extensionRecords: [
      {
        event_id: mint(176),
        candidate_id: mint(177),
        attempt_refs: [ref2(runA.id), ref2(runB.id, void 0, OTHER_TASK)]
      }
    ],
    expected: {
      decisions: [
        decision(0, runA, "accepted"),
        decision(1, runB, "accepted"),
        decision(2, runADone, "accepted"),
        decision(3, runBDone, "accepted"),
        decision(4, checkA, "accepted"),
        decision(5, checkB, "accepted"),
        decision(6, wrongTask, "rejected", ["ref_mismatch"])
      ],
      attempts: [
        state(runA, { current: true, outcome: "succeeded" }),
        state(runB, { current: true, outcome: "succeeded" })
      ],
      evidence: [
        { attempt_id: runA.id, evidence_kind: "check_run", latest_version: 1, write_ids: [checkA.write_id] },
        { attempt_id: runB.id, evidence_kind: "check_run", latest_version: 1, write_ids: [checkB.write_id] }
      ],
      derived: []
    }
  };
})();

// ../core/src/fixtures/task-cost/queue/builders.ts
function sha(n) {
  return `c0de${n.toString(16).padStart(36, "0")}`;
}
var TEND = { kind: "tend", component: "merge-lane" };
var WATCHDOG = { kind: "monitor", component: "ready-watchdog" };
var GITHUB = { kind: "github", app: "merge-queue" };
var ACTIONS = { kind: "github", app: "actions" };
var OPERATOR = { kind: "operator" };
function agent(executed, intended = executed, harness = "claude-code") {
  return {
    kind: "agent",
    harness,
    intended_model: intended,
    executed_model_evidence: "provider_response",
    executed_model: executed
  };
}
function qe(input) {
  const { t, ...rest } = input;
  return { schema_version: "queue_lifecycle_event/v1", observed_at: at2(t), ...rest };
}
function pr(attempt2, prNumber, headSha) {
  return { attempt: attempt2, pr_number: prNumber, head_sha: headSha };
}
function decided(index, event17, decision2, reasons2) {
  if (event17.schema_version !== "queue_lifecycle_event/v1") {
    throw new TypeError(`stream entry ${index} is not a queue event`);
  }
  return {
    index,
    event_id: event17.event_id,
    event_type: event17.event_type,
    decision: decision2,
    ...reasons2 !== void 0 ? { reasons: reasons2 } : {}
  };
}
function decisionsFor(stream, overrides = {}) {
  const out = [];
  for (const [index, entry2] of stream.entries()) {
    if (entry2.schema_version !== "queue_lifecycle_event/v1") continue;
    const [decision2, reasons2] = overrides[index] ?? ["accepted"];
    out.push(decided(index, entry2, decision2, reasons2));
  }
  return out;
}
function eventIds(...events17) {
  return events17.map((event17) => event17.event_id);
}

// ../core/src/fixtures/task-cost/queue/fixtures.ts
var BASE2 = sha(100);
function candidateState(candidate, ejected = [], merged = []) {
  const prepared = candidate;
  return {
    candidate_id: prepared.candidate_id,
    base_sha: prepared.base_sha,
    attempt_refs: prepared.attempt_refs,
    entries: prepared.entries,
    ejected_run_ids: ejected,
    merged_run_ids: merged
  };
}
var cleanMerge = (() => {
  const run = attempt({ kind: "run", id: mint(1001), parent: TASK, t: 0 });
  const runRef = ref2(run.id);
  const enqueued = qe({
    event_id: mint(1101),
    event_type: "enqueued",
    t: 10,
    actor: TEND,
    ...pr(runRef, 101, sha(1)),
    base_sha: BASE2,
    queue_depth: 0
  });
  const candidate = qe({
    event_id: mint(1102),
    event_type: "candidate_prepared",
    t: 20,
    actor: GITHUB,
    candidate_id: mint(1201),
    attempt_refs: [runRef],
    base_sha: BASE2,
    entries: [{ pr_number: 101, head_sha: sha(1) }],
    candidate_sha: sha(2)
  });
  const check = qe({
    event_id: mint(1103),
    event_type: "check_run_completed",
    t: 91,
    actor: ACTIONS,
    candidate_id: mint(1201),
    attempt_refs: [runRef],
    head_sha: sha(2),
    check_run_id: "5001",
    check_key: "ci-test",
    trigger: "merge_group",
    run_attempt: 1,
    conclusion: "success",
    started_at: at2(30),
    completed_at: at2(90)
  });
  const merged = qe({
    event_id: mint(1104),
    event_type: "merged",
    t: 95,
    actor: GITHUB,
    ...pr(runRef, 101, sha(1)),
    merge_commit_sha: sha(2),
    base_sha: BASE2,
    candidate_id: mint(1201),
    method: "merge"
  });
  const settled = outcome(mint(1301), runRef, "succeeded", 100);
  const stream = [run, enqueued, candidate, check, merged, settled];
  return {
    name: "clean-merge",
    description: "One PR is enqueued, prepared as a single-entry candidate, passes its merge_group check and merges. The run settles after the merge.",
    stream,
    expected: {
      decisions: decisionsFor(stream),
      accepted_event_ids: eventIds(enqueued, candidate, check, merged),
      candidates: [candidateState(candidate, [], [run.id])]
    }
  };
})();
var flakeRerun = (() => {
  const run = attempt({ kind: "run", id: mint(2001), parent: TASK, t: 0 });
  const runRef = ref2(run.id);
  const candidateId = mint(2201);
  const scope = { candidate_id: candidateId, attempt_refs: [runRef] };
  const enqueued = qe({
    event_id: mint(2101),
    event_type: "enqueued",
    t: 10,
    actor: TEND,
    ...pr(runRef, 102, sha(1)),
    base_sha: BASE2
  });
  const candidate = qe({
    event_id: mint(2102),
    event_type: "candidate_prepared",
    t: 20,
    actor: GITHUB,
    ...scope,
    base_sha: BASE2,
    entries: [{ pr_number: 102, head_sha: sha(1) }],
    candidate_sha: sha(2)
  });
  const unit = qe({
    event_id: mint(2103),
    event_type: "check_run_completed",
    t: 81,
    actor: ACTIONS,
    ...scope,
    head_sha: sha(2),
    check_run_id: "6001",
    check_key: "ci-unit",
    trigger: "merge_group",
    run_attempt: 1,
    conclusion: "success",
    started_at: at2(25),
    completed_at: at2(80)
  });
  const e2eFailed = qe({
    event_id: mint(2104),
    event_type: "check_run_completed",
    t: 121,
    actor: ACTIONS,
    ...scope,
    head_sha: sha(2),
    check_run_id: "6002",
    check_key: "ci-e2e",
    trigger: "merge_group",
    run_attempt: 1,
    conclusion: "failure",
    started_at: at2(25),
    completed_at: at2(120)
  });
  const decision2 = qe({
    event_id: mint(2105),
    event_type: "recovery_decision",
    t: 125,
    actor: TEND,
    ...scope,
    policy: { name: "merge-lane-recovery", version: "1.0.0" },
    context: {
      as_of: at2(121),
      event_ids: [e2eFailed.event_id],
      failing_check_keys: ["ci-e2e"],
      attempt_number: 1,
      base_moved_since_candidate: false,
      queue_depth: 0,
      flake_history: [{ check_key: "ci-e2e", window_runs: 20, window_failures: 3 }]
    },
    available_actions: ["retry", "rebase", "escalate"],
    chosen_action: "retry",
    propensity_source: "exact",
    propensities: [
      { action: "retry", probability: 0.8 },
      { action: "rebase", probability: 0.2 },
      { action: "escalate", probability: 0 }
    ]
  });
  const rerun = qe({
    event_id: mint(2106),
    event_type: "rerun_requested",
    t: 126,
    actor: TEND,
    ...scope,
    check_run_id: "6002",
    check_key: "ci-e2e",
    run_attempt: 1
  });
  const e2ePassed = qe({
    event_id: mint(2107),
    event_type: "check_run_completed",
    t: 231,
    actor: ACTIONS,
    ...scope,
    head_sha: sha(2),
    check_run_id: "6003",
    check_key: "ci-e2e",
    trigger: "merge_group",
    run_attempt: 2,
    conclusion: "success",
    started_at: at2(130),
    completed_at: at2(230)
  });
  const merged = qe({
    event_id: mint(2108),
    event_type: "merged",
    t: 240,
    actor: GITHUB,
    ...pr(runRef, 102, sha(1)),
    merge_commit_sha: sha(2),
    candidate_id: candidateId
  });
  const settled = outcome(mint(2301), runRef, "succeeded", 250);
  const stream = [run, enqueued, candidate, unit, e2eFailed, decision2, rerun, e2ePassed, merged, settled];
  return {
    name: "flake-rerun",
    description: "A merge_group e2e check fails on attempt 1. A randomized (exact-propensity) recovery decision chooses retry over rebase; the rerun is attempt 2 of the same check_key with a new check_run_id, passes, and the PR merges. Both attempts stay as facts.",
    stream,
    expected: {
      decisions: decisionsFor(stream),
      accepted_event_ids: eventIds(enqueued, candidate, unit, e2eFailed, decision2, rerun, e2ePassed, merged),
      candidates: [candidateState(candidate, [], [run.id])]
    }
  };
})();
var baseDriftRebase = (() => {
  const run = attempt({ kind: "run", id: mint(3001), parent: TASK, t: 0 });
  const runRef = ref2(run.id);
  const enqueued = qe({
    event_id: mint(3101),
    event_type: "enqueued",
    t: 10,
    actor: TEND,
    ...pr(runRef, 103, sha(1)),
    base_sha: BASE2
  });
  const first = qe({
    event_id: mint(3102),
    event_type: "candidate_prepared",
    t: 20,
    actor: TEND,
    candidate_id: mint(3201),
    attempt_refs: [runRef],
    base_sha: BASE2,
    entries: [{ pr_number: 103, head_sha: sha(1) }]
  });
  const ejected = qe({
    event_id: mint(3103),
    event_type: "ejected",
    t: 60,
    actor: TEND,
    ...pr(runRef, 103, sha(1)),
    trigger: "base_moved",
    candidate_id: mint(3201)
  });
  const decision2 = qe({
    event_id: mint(3104),
    event_type: "recovery_decision",
    t: 62,
    actor: TEND,
    ...pr(runRef, 103, sha(1)),
    policy: { name: "merge-lane-recovery", version: "1.0.0" },
    context: { as_of: at2(60), event_ids: [ejected.event_id], attempt_number: 1, base_moved_since_candidate: true },
    available_actions: ["retry", "rebase", "escalate"],
    chosen_action: "rebase",
    propensity_source: "deterministic",
    propensities: [
      { action: "retry", probability: 0 },
      { action: "rebase", probability: 1 },
      { action: "escalate", probability: 0 }
    ]
  });
  const rebased = qe({
    event_id: mint(3105),
    event_type: "rebase_performed",
    t: 70,
    actor: TEND,
    ...pr(runRef, 103, sha(3)),
    previous_head_sha: sha(1),
    previous_base_sha: BASE2,
    base_sha: sha(101),
    method: "rebase",
    had_conflicts: false
  });
  const requeued = qe({
    event_id: mint(3106),
    event_type: "enqueued",
    t: 75,
    actor: TEND,
    ...pr(runRef, 103, sha(3)),
    base_sha: sha(101)
  });
  const second = qe({
    event_id: mint(3107),
    event_type: "candidate_prepared",
    t: 80,
    actor: TEND,
    candidate_id: mint(3202),
    attempt_refs: [runRef],
    base_sha: sha(101),
    entries: [{ pr_number: 103, head_sha: sha(3) }]
  });
  const check = qe({
    event_id: mint(3108),
    event_type: "check_run_completed",
    t: 141,
    actor: ACTIONS,
    ...pr(runRef, 103, sha(3)),
    check_run_id: "7001",
    check_key: "ci-test",
    trigger: "pull_request",
    run_attempt: 1,
    conclusion: "success",
    completed_at: at2(140)
  });
  const merged = qe({
    event_id: mint(3109),
    event_type: "merged",
    t: 150,
    actor: TEND,
    ...pr(runRef, 103, sha(3)),
    merge_commit_sha: sha(4),
    base_sha: sha(101),
    candidate_id: mint(3202),
    method: "squash"
  });
  const settled = outcome(mint(3301), runRef, "succeeded", 160);
  const stream = [run, enqueued, first, ejected, decision2, rebased, requeued, second, check, merged, settled];
  return {
    name: "base-drift-rebase",
    description: "The base moves under a prepared candidate, so the PR is ejected (trigger base_moved). A deterministic decision rebases it; the head move is a rebase_performed evidence fact on the same run, not a new attempt. It re-enters in a new candidate on the new base and merges.",
    stream,
    expected: {
      decisions: decisionsFor(stream),
      accepted_event_ids: eventIds(enqueued, first, ejected, decision2, rebased, requeued, second, check, merged),
      candidates: [candidateState(first, [run.id]), candidateState(second, [], [run.id])]
    }
  };
})();
var realFailureRepair = (() => {
  const run = attempt({ kind: "run", id: mint(4001), parent: TASK, t: 0 });
  const runRef = ref2(run.id);
  const enqueued = qe({
    event_id: mint(4101),
    event_type: "enqueued",
    t: 10,
    actor: TEND,
    ...pr(runRef, 104, sha(1)),
    base_sha: BASE2
  });
  const first = qe({
    event_id: mint(4102),
    event_type: "candidate_prepared",
    t: 20,
    actor: TEND,
    candidate_id: mint(4201),
    attempt_refs: [runRef],
    base_sha: BASE2,
    entries: [{ pr_number: 104, head_sha: sha(1) }]
  });
  const failed = qe({
    event_id: mint(4103),
    event_type: "check_run_completed",
    t: 91,
    actor: ACTIONS,
    ...pr(runRef, 104, sha(1)),
    check_run_id: "8001",
    check_key: "ci-unit",
    trigger: "pull_request",
    run_attempt: 1,
    conclusion: "failure",
    started_at: at2(30),
    completed_at: at2(90)
  });
  const ejected = qe({
    event_id: mint(4104),
    event_type: "ejected",
    t: 92,
    actor: TEND,
    ...pr(runRef, 104, sha(1)),
    trigger: "check_failed",
    candidate_id: mint(4201),
    cause_event_ids: [failed.event_id]
  });
  const decision2 = qe({
    event_id: mint(4105),
    event_type: "recovery_decision",
    t: 95,
    actor: TEND,
    ...pr(runRef, 104, sha(1)),
    policy: { name: "merge-lane-recovery", version: "1.0.0" },
    context: {
      as_of: at2(92),
      event_ids: [failed.event_id, ejected.event_id],
      failing_check_keys: ["ci-unit"],
      failure_class: { label: "test-assertion", labeler_version: "mq-0.2.0" },
      attempt_number: 1,
      base_moved_since_candidate: false,
      queue_depth: 2,
      provenance: { harness: "claude-code", executed_model: "claude-sonnet-5-5", task_type: "bugfix" },
      flake_history: [{ check_key: "ci-unit", window_runs: 40, window_failures: 0 }]
    },
    available_actions: ["retry", "fix", "escalate"],
    chosen_action: "fix",
    propensity_source: "deterministic",
    propensities: [
      { action: "retry", probability: 0 },
      { action: "fix", probability: 1 },
      { action: "escalate", probability: 0 }
    ]
  });
  const repair = attempt({ kind: "stage_attempt", id: mint(4002), parent: run.id, stage: "repair", t: 100 });
  const repairRef = ref2(run.id, repair.id);
  const pushed = qe({
    event_id: mint(4106),
    event_type: "repair_commit_pushed",
    t: 300,
    actor: agent("claude-sonnet-5-5"),
    ...pr(repairRef, 104, sha(5)),
    parent_sha: sha(1),
    commits_pushed: 1,
    cause_event_ids: [decision2.event_id],
    cost_event_ids: ["evt-repair-0001", "evt-repair-0002"]
  });
  const repairDone = outcome(mint(4301), repairRef, "succeeded", 301);
  const requeued = qe({
    event_id: mint(4107),
    event_type: "enqueued",
    t: 310,
    actor: TEND,
    ...pr(runRef, 104, sha(5)),
    base_sha: BASE2
  });
  const second = qe({
    event_id: mint(4108),
    event_type: "candidate_prepared",
    t: 320,
    actor: TEND,
    candidate_id: mint(4202),
    attempt_refs: [runRef],
    base_sha: BASE2,
    entries: [{ pr_number: 104, head_sha: sha(5) }]
  });
  const passed = qe({
    event_id: mint(4109),
    event_type: "check_run_completed",
    t: 391,
    actor: ACTIONS,
    ...pr(runRef, 104, sha(5)),
    check_run_id: "8002",
    check_key: "ci-unit",
    trigger: "pull_request",
    run_attempt: 1,
    conclusion: "success",
    started_at: at2(330),
    completed_at: at2(390)
  });
  const merged = qe({
    event_id: mint(4110),
    event_type: "merged",
    t: 400,
    actor: TEND,
    ...pr(runRef, 104, sha(5)),
    merge_commit_sha: sha(6),
    candidate_id: mint(4202),
    method: "squash"
  });
  const settled = outcome(mint(4302), runRef, "succeeded", 410);
  const stream = [
    run,
    enqueued,
    first,
    failed,
    ejected,
    decision2,
    repair,
    pushed,
    repairDone,
    requeued,
    second,
    passed,
    merged,
    settled
  ];
  return {
    name: "real-failure-repair",
    description: "A unit check fails for real; the PR is ejected with the failed check as cause. A recovery decision snapshots only what preceded it and chooses fix. A repair stage attempt pushes a commit attributed to the agent with its provider-observed model and the cost events of the repair; the PR re-enters and merges.",
    stream,
    expected: {
      decisions: decisionsFor(stream),
      accepted_event_ids: eventIds(enqueued, first, failed, ejected, decision2, pushed, requeued, second, passed, merged),
      candidates: [candidateState(first, [run.id]), candidateState(second, [], [run.id])]
    }
  };
})();
var cumulativePredecessorEjects = (() => {
  const runA = attempt({ kind: "run", id: mint(5001), parent: TASK, t: 0 });
  const runB = attempt({ kind: "run", id: mint(5002), parent: OTHER_TASK, task: OTHER_TASK, t: 1 });
  const refA = ref2(runA.id);
  const refB = ref2(runB.id, void 0, OTHER_TASK);
  const enqA = qe({ event_id: mint(5101), event_type: "enqueued", t: 10, actor: TEND, ...pr(refA, 105, sha(1)), queue_depth: 0 });
  const enqB = qe({ event_id: mint(5102), event_type: "enqueued", t: 11, actor: TEND, ...pr(refB, 106, sha(2)), queue_depth: 1 });
  const c1 = mint(5201);
  const cumulative = qe({
    event_id: mint(5103),
    event_type: "candidate_prepared",
    t: 20,
    actor: GITHUB,
    candidate_id: c1,
    attempt_refs: [refA, refB],
    base_sha: BASE2,
    entries: [{ pr_number: 105, head_sha: sha(1) }, { pr_number: 106, head_sha: sha(2) }],
    candidate_sha: sha(3)
  });
  const failed = qe({
    event_id: mint(5104),
    event_type: "check_run_completed",
    t: 91,
    actor: ACTIONS,
    candidate_id: c1,
    attempt_refs: [refA, refB],
    head_sha: sha(3),
    check_run_id: "9001",
    check_key: "ci-unit",
    trigger: "merge_group",
    run_attempt: 1,
    conclusion: "failure",
    completed_at: at2(90)
  });
  const ejectA = qe({
    event_id: mint(5105),
    event_type: "ejected",
    t: 92,
    actor: GITHUB,
    ...pr(refA, 105, sha(1)),
    trigger: "check_failed",
    candidate_id: c1,
    cause_event_ids: [failed.event_id]
  });
  const ejectB = qe({
    event_id: mint(5106),
    event_type: "ejected",
    t: 92,
    actor: GITHUB,
    ...pr(refB, 106, sha(2)),
    trigger: "predecessor_ejected",
    candidate_id: c1,
    cause_event_ids: [ejectA.event_id]
  });
  const wrongComposition = qe({
    event_id: mint(5107),
    event_type: "check_run_completed",
    t: 95,
    actor: ACTIONS,
    candidate_id: c1,
    attempt_refs: [refB],
    head_sha: sha(3),
    check_run_id: "9002",
    check_key: "ci-lint",
    trigger: "merge_group",
    run_attempt: 1,
    conclusion: "success",
    completed_at: at2(94)
  });
  const c2 = mint(5202);
  const alone = qe({
    event_id: mint(5108),
    event_type: "candidate_prepared",
    t: 100,
    actor: GITHUB,
    candidate_id: c2,
    attempt_refs: [refB],
    base_sha: BASE2,
    entries: [{ pr_number: 106, head_sha: sha(2) }],
    candidate_sha: sha(4)
  });
  const passed = qe({
    event_id: mint(5109),
    event_type: "check_run_completed",
    t: 171,
    actor: ACTIONS,
    candidate_id: c2,
    attempt_refs: [refB],
    head_sha: sha(4),
    check_run_id: "9003",
    check_key: "ci-unit",
    trigger: "merge_group",
    run_attempt: 1,
    conclusion: "success",
    completed_at: at2(170)
  });
  const staleMerge = qe({
    event_id: mint(5110),
    event_type: "merged",
    t: 175,
    actor: GITHUB,
    ...pr(refB, 106, sha(2)),
    merge_commit_sha: sha(3),
    candidate_id: c1
  });
  const merged = qe({
    event_id: mint(5111),
    event_type: "merged",
    t: 176,
    actor: GITHUB,
    ...pr(refB, 106, sha(2)),
    merge_commit_sha: sha(4),
    candidate_id: c2
  });
  const settled = outcome(mint(5301), refB, "succeeded", 180);
  const stream = [
    runA,
    runB,
    enqA,
    enqB,
    cumulative,
    failed,
    ejectA,
    ejectB,
    wrongComposition,
    alone,
    passed,
    staleMerge,
    merged,
    settled
  ];
  return {
    name: "cumulative-candidate-predecessor-ejects",
    description: "Two PRs from two tasks form one cumulative candidate (B is tested on top of A). The candidate check fails; A is ejected for the failure and B because its predecessor was ejected. B lands alone in a new candidate. A check naming a different composition under the old candidate id is rejected, as is a merge claimed under the candidate B was ejected from.",
    stream,
    expected: {
      decisions: decisionsFor(stream, {
        [stream.indexOf(wrongComposition)]: ["rejected", ["candidate_mismatch"]],
        [stream.indexOf(staleMerge)]: ["rejected", ["ejected_from_candidate"]]
      }),
      accepted_event_ids: eventIds(enqA, enqB, cumulative, failed, ejectA, ejectB, alone, passed, merged),
      candidates: [candidateState(cumulative, [runA.id, runB.id]), candidateState(alone, [], [runB.id])]
    }
  };
})();
var operatorManualCommit = (() => {
  const run = attempt({ kind: "run", id: mint(6001), parent: TASK, t: 0 });
  const runRef = ref2(run.id);
  const enqueued = qe({ event_id: mint(6101), event_type: "enqueued", t: 10, actor: TEND, ...pr(runRef, 107, sha(1)) });
  const failed = qe({
    event_id: mint(6102),
    event_type: "check_run_completed",
    t: 61,
    actor: ACTIONS,
    ...pr(runRef, 107, sha(1)),
    check_run_id: "10001",
    check_key: "ci-typecheck",
    trigger: "pull_request",
    run_attempt: 1,
    conclusion: "failure",
    completed_at: at2(60)
  });
  const dequeued = qe({
    event_id: mint(6103),
    event_type: "dequeued",
    t: 62,
    actor: TEND,
    ...pr(runRef, 107, sha(1)),
    trigger: "policy"
  });
  const escalate = qe({
    event_id: mint(6104),
    event_type: "recovery_decision",
    t: 65,
    actor: WATCHDOG,
    ...pr(runRef, 107, sha(1)),
    policy: { name: "ready-watchdog", version: "3.2.0" },
    context: { as_of: at2(62), event_ids: [failed.event_id, dequeued.event_id], failing_check_keys: ["ci-typecheck"], attempt_number: 3 },
    available_actions: ["retry", "fix", "escalate"],
    chosen_action: "escalate",
    propensity_source: "deterministic",
    propensities: [
      { action: "retry", probability: 0 },
      { action: "fix", probability: 0 },
      { action: "escalate", probability: 1 }
    ]
  });
  const manual = qe({
    event_id: mint(6105),
    event_type: "repair_commit_pushed",
    t: 900,
    actor: OPERATOR,
    ...pr(runRef, 107, sha(7)),
    parent_sha: sha(1),
    commits_pushed: 2,
    cause_event_ids: [escalate.event_id]
  });
  const requeued = qe({ event_id: mint(6106), event_type: "enqueued", t: 910, actor: OPERATOR, ...pr(runRef, 107, sha(7)) });
  const passed = qe({
    event_id: mint(6107),
    event_type: "check_run_completed",
    t: 961,
    actor: ACTIONS,
    ...pr(runRef, 107, sha(7)),
    check_run_id: "10002",
    check_key: "ci-typecheck",
    trigger: "pull_request",
    run_attempt: 1,
    conclusion: "success",
    completed_at: at2(960)
  });
  const merged = qe({
    event_id: mint(6108),
    event_type: "merged",
    t: 970,
    actor: TEND,
    ...pr(runRef, 107, sha(7)),
    merge_commit_sha: sha(8)
  });
  const settled = outcome(mint(6301), runRef, "succeeded", 980);
  const stream = [run, enqueued, failed, dequeued, escalate, manual, requeued, passed, merged, settled];
  return {
    name: "operator-manual-commit",
    description: "The watchdog escalates after a third failure. A human pushes the fix: the repair commit is attributed to the operator (no model, no stage attempt), so the agent is never credited with it. The PR then lands without a merge candidate.",
    stream,
    expected: {
      decisions: decisionsFor(stream),
      accepted_event_ids: eventIds(enqueued, failed, dequeued, escalate, manual, requeued, passed, merged),
      candidates: []
    }
  };
})();
var crashResumeDuplicate = (() => {
  const run1 = attempt({ kind: "run", id: mint(7001), parent: TASK, t: 0 });
  const ref1 = ref2(run1.id);
  const enqueued = qe({
    event_id: mint(7101),
    event_type: "enqueued",
    t: 10,
    actor: TEND,
    ...pr(ref1, 108, sha(1)),
    queue_depth: 1
  });
  const candidate = qe({
    event_id: mint(7102),
    event_type: "candidate_prepared",
    t: 20,
    actor: TEND,
    candidate_id: mint(7201),
    attempt_refs: [ref1],
    base_sha: BASE2,
    entries: [{ pr_number: 108, head_sha: sha(1) }]
  });
  const check = qe({
    event_id: mint(7103),
    event_type: "check_run_completed",
    t: 81,
    actor: ACTIONS,
    ...pr(ref1, 108, sha(1)),
    check_run_id: "11001",
    check_key: "ci-test",
    trigger: "pull_request",
    run_attempt: 1,
    conclusion: "success",
    completed_at: at2(80)
  });
  const replayEnqueued = { ...enqueued };
  const replayCandidate = JSON.parse(JSON.stringify(candidate));
  const reorderedCheck = Object.fromEntries(Object.entries(check).reverse());
  const conflicting = qe({
    event_id: mint(7101),
    event_type: "enqueued",
    t: 85,
    actor: TEND,
    ...pr(ref1, 108, sha(1)),
    queue_depth: 0
  });
  const run2 = attempt({ kind: "run", id: mint(7002), parent: TASK, t: 100 });
  const ref22 = ref2(run2.id);
  const staleMerge = qe({
    event_id: mint(7104),
    event_type: "merged",
    t: 110,
    actor: TEND,
    ...pr(ref1, 108, sha(1)),
    merge_commit_sha: sha(2)
  });
  const lateCheck = qe({
    event_id: mint(7105),
    event_type: "check_run_completed",
    t: 111,
    actor: ACTIONS,
    ...pr(ref1, 108, sha(1)),
    check_run_id: "11002",
    check_key: "ci-lint",
    trigger: "pull_request",
    run_attempt: 1,
    conclusion: "success",
    completed_at: at2(79)
  });
  const enqueued2 = qe({ event_id: mint(7106), event_type: "enqueued", t: 200, actor: TEND, ...pr(ref22, 108, sha(9)) });
  const merged2 = qe({
    event_id: mint(7107),
    event_type: "merged",
    t: 260,
    actor: TEND,
    ...pr(ref22, 108, sha(9)),
    merge_commit_sha: sha(10)
  });
  const settled = outcome(mint(7301), ref22, "succeeded", 270);
  const lateDequeue = qe({
    event_id: mint(7108),
    event_type: "dequeued",
    t: 280,
    actor: TEND,
    ...pr(ref22, 108, sha(9)),
    trigger: "pr_closed"
  });
  const stream = [
    run1,
    enqueued,
    candidate,
    check,
    replayEnqueued,
    replayCandidate,
    reorderedCheck,
    conflicting,
    run2,
    staleMerge,
    lateCheck,
    enqueued2,
    merged2,
    settled,
    lateDequeue
  ];
  return {
    name: "crash-resume-duplicate",
    description: "After a crash the writer re-emits three events (one with reordered keys): each is a duplicate by event_id and changes nothing. A different fact under a reused event_id is rejected, never overwriting. After a relaunch, a control write from the old run is stale while its late check-run evidence is kept; once run 2 settles, a late dequeue is rejected.",
    stream,
    expected: {
      decisions: decisionsFor(stream, {
        [stream.indexOf(replayEnqueued)]: ["duplicate"],
        [stream.indexOf(replayCandidate)]: ["duplicate"],
        [stream.indexOf(reorderedCheck)]: ["duplicate"],
        [stream.indexOf(conflicting)]: ["rejected", ["event_id_conflict"]],
        [stream.indexOf(staleMerge)]: ["rejected", ["stale_run"]],
        [stream.indexOf(lateDequeue)]: ["rejected", ["settled"]]
      }),
      accepted_event_ids: eventIds(enqueued, candidate, check, lateCheck, enqueued2, merged2),
      candidates: [candidateState(candidate)]
    }
  };
})();
var multiRoundReview = (() => {
  const run = attempt({ kind: "run", id: mint(8001), parent: TASK, t: 0 });
  const runRef = ref2(run.id);
  const reviewFlow = { kind: "monitor", component: "review-flow" };
  const r1Correctness = attempt({ kind: "stage_attempt", id: mint(8002), parent: run.id, stage: "review", t: 10 });
  const r1Security = attempt({ kind: "stage_attempt", id: mint(8003), parent: run.id, stage: "security-review", t: 10 });
  const started1 = qe({
    event_id: mint(8101),
    event_type: "review_round_started",
    t: 11,
    actor: reviewFlow,
    ...pr(runRef, 109, sha(1)),
    round: 1,
    reviewers: [
      { reviewer_key: "correctness", stage: "review", stage_attempt_id: r1Correctness.id, harness: "codex", intended_model: "gpt-5.5" },
      {
        reviewer_key: "security",
        stage: "security-review",
        stage_attempt_id: r1Security.id,
        harness: "claude-code",
        intended_model: "claude-opus-5-5",
        challenge: true
      }
    ],
    selection: { policy: { name: "review-intensity", version: "0.3.0" }, propensity_source: "exact", propensity: 0.25 }
  });
  const f1 = mint(8401);
  const f2 = mint(8402);
  const completed1 = qe({
    event_id: mint(8102),
    event_type: "review_round_completed",
    t: 200,
    actor: reviewFlow,
    ...pr(runRef, 109, sha(1)),
    round: 1,
    first_round_head_sha: sha(1),
    reviewers: [
      {
        reviewer_key: "correctness",
        stage: "review",
        stage_attempt_id: r1Correctness.id,
        harness: "codex",
        intended_model: "gpt-5.5",
        executed_model_evidence: "provider_response",
        executed_model: "gpt-5.5-2026-08-01"
      },
      {
        reviewer_key: "security",
        stage: "security-review",
        stage_attempt_id: r1Security.id,
        harness: "claude-code",
        intended_model: "claude-opus-5-5",
        executed_model_evidence: "not_observed"
      }
    ],
    findings: [
      { finding_id: f1, reviewer_key: "correctness", blocking: true, location: "first_round" },
      { finding_id: f2, reviewer_key: "security", blocking: false, location: "first_round" }
    ]
  });
  const fix1 = qe({
    event_id: mint(8103),
    event_type: "repair_commit_pushed",
    t: 400,
    actor: agent("claude-sonnet-5-5"),
    ...pr(runRef, 109, sha(11)),
    parent_sha: sha(1),
    cause_event_ids: [completed1.event_id]
  });
  const r2Correctness = attempt({ kind: "stage_attempt", id: mint(8004), parent: run.id, stage: "review", t: 410 });
  const started2 = qe({
    event_id: mint(8104),
    event_type: "review_round_started",
    t: 411,
    actor: reviewFlow,
    ...pr(runRef, 109, sha(11)),
    round: 2,
    reviewers: [{ reviewer_key: "correctness", stage: "review", stage_attempt_id: r2Correctness.id, harness: "codex", intended_model: "gpt-5.5" }],
    selection: { policy: { name: "review-intensity", version: "0.3.0" }, propensity_source: "deterministic", propensity: 1 }
  });
  const completed2 = qe({
    event_id: mint(8105),
    event_type: "review_round_completed",
    t: 600,
    actor: reviewFlow,
    ...pr(runRef, 109, sha(11)),
    round: 2,
    first_round_head_sha: sha(1),
    reviewers: [
      {
        reviewer_key: "correctness",
        stage: "review",
        stage_attempt_id: r2Correctness.id,
        harness: "codex",
        intended_model: "gpt-5.5",
        executed_model_evidence: "provider_response",
        executed_model: "gpt-5.5-2026-08-01"
      }
    ],
    findings: [
      { finding_id: mint(8403), reviewer_key: "correctness", blocking: true, location: "unchanged_since_first_round", reflag_of: f2 },
      { finding_id: mint(8404), reviewer_key: "correctness", blocking: false, location: "unchanged_since_first_round" },
      { finding_id: mint(8405), reviewer_key: "correctness", blocking: true, location: "changed_since_first_round" }
    ]
  });
  const fix2 = qe({
    event_id: mint(8106),
    event_type: "repair_commit_pushed",
    t: 800,
    actor: agent("claude-sonnet-5-5"),
    ...pr(runRef, 109, sha(12)),
    parent_sha: sha(11),
    cause_event_ids: [completed2.event_id]
  });
  const r3Correctness = attempt({ kind: "stage_attempt", id: mint(8005), parent: run.id, stage: "review", t: 810 });
  const started3 = qe({
    event_id: mint(8107),
    event_type: "review_round_started",
    t: 811,
    actor: reviewFlow,
    ...pr(runRef, 109, sha(12)),
    round: 3,
    reviewers: [{ reviewer_key: "correctness", stage: "review", stage_attempt_id: r3Correctness.id, harness: "codex", intended_model: "gpt-5.5" }]
  });
  const completed3 = qe({
    event_id: mint(8108),
    event_type: "review_round_completed",
    t: 950,
    actor: reviewFlow,
    ...pr(runRef, 109, sha(12)),
    round: 3,
    first_round_head_sha: sha(1),
    reviewers: [
      {
        reviewer_key: "correctness",
        stage: "review",
        stage_attempt_id: r3Correctness.id,
        harness: "codex",
        intended_model: "gpt-5.5",
        executed_model_evidence: "provider_response",
        executed_model: "gpt-5.5-2026-08-01"
      }
    ],
    findings: []
  });
  const stream = [
    run,
    r1Correctness,
    r1Security,
    started1,
    completed1,
    fix1,
    r2Correctness,
    started2,
    completed2,
    fix2,
    r3Correctness,
    started3,
    completed3
  ];
  return {
    name: "multi-round-review",
    description: "Three review rounds. Round 1 runs two reviewers chosen with an exact propensity; the challenge reviewer has no observed model, so none is recorded. Round 2 re-flags a round-1 finding and raises a new one on code round 1 already saw (unchanged_since_first_round), plus one on changed lines. Round 3 is an observed clean round (findings: []).",
    stream,
    expected: {
      decisions: decisionsFor(stream),
      accepted_event_ids: eventIds(started1, completed1, fix1, started2, completed2, fix2, started3, completed3),
      candidates: []
    }
  };
})();

// ../core/src/fixtures/contribution-v4.ts
var TASK_ID = "task-0001";
var INFERENCE_LOG_ID = "0f8e2c1a-5b3d-4e7f-9a1b-2c3d4e5f6a80";
var CONTRIBUTION_V4_CHALLENGE_PAIR_ID = "01a1a6d0-0000-7000-8000-000000000001";
var descriptor = {
  task_type: "bugfix",
  language: "typescript",
  domain: "backend",
  complexity: 3,
  repo_size_bucket: "large",
  files_touched_bucket: "2_5",
  description_length_bucket: "medium",
  is_greenfield: false,
  is_migration: false,
  requires_tests: true,
  cross_service: false,
  ui_heavy: false,
  risk_level: "medium"
};
var pool = ["claude-haiku-4-5", "claude-sonnet-5", "claude-opus-4-8", "gpt-5-codex"];
function summaryOf(fixture) {
  const [summary] = fixture.expectedSummaries;
  if (!summary) throw new Error(`task-cost fixture ${fixture.name} has no summary`);
  return summary;
}
function stage(name, executedModel, harness, source, modelEvidence = "session_telemetry") {
  return {
    stage: name,
    executed_model: executedModel,
    model_evidence: modelEvidence,
    harness,
    task_cost: summaryOf(source)
  };
}
function v4Row(fields) {
  return {
    schema_version: "technical_task_router_row/v4",
    task_descriptor: descriptor,
    allowed_models: pool,
    available_models: { planner_models: pool, coder_models: pool, reviewer_models: pool },
    budget_usd: 5,
    wall_clock_seconds: 1840,
    success_under_budget: true,
    completion_result: "success",
    candidate_pool: { scenario_id: "wavemill-default", scenario_kind: "production", pool_size: pool.length },
    sparse_cell: {
      cell_id: "bugfix-typescript",
      descriptor_signature: "bugfix|typescript|backend",
      observed_count: 41,
      is_sparse: false
    },
    observed_at: "2026-11-04T18:00:00.000Z",
    task_id: TASK_ID,
    harness: "wavemill",
    ...fields
  };
}
var lowCostLabels = {
  budget_label: "under_budget",
  cost_label: "low",
  time_label: "slow",
  success_label: "success"
};
var singleHarnessV4Fixture = v4Row({
  inference_log_id: INFERENCE_LOG_ID,
  overrides: [],
  selected_models: { planner: "claude-sonnet-5", coder: "claude-sonnet-5", reviewer: "claude-opus-4-8" },
  stage_executions: [
    stage("planning", "claude-sonnet-5", "claude-code", claudeCodeSimpleFixture),
    stage("coding", "claude-sonnet-5", "claude-code", claudeCodeModelSwitchFixture),
    stage("review", "claude-opus-4-8", "claude-code", claudeCodeCacheTiersFixture)
  ],
  // 0.0489 + 0.1185 + 0.10925
  actual_cost_usd: 0.27665,
  outcome_labels: lowCostLabels
});
var mixedHarnessV4Fixture = v4Row({
  inference_log_id: INFERENCE_LOG_ID,
  overrides: [],
  selected_models: { planner: "claude-sonnet-5", coder: "claude-haiku-4-5", reviewer: "claude-sonnet-5" },
  stage_executions: [
    stage("planning", "claude-sonnet-5", "claude-code", claudeCodeSimpleFixture),
    stage("coding", "claude-haiku-4-5", "native", nativeSimpleFixture, "provider_response"),
    stage("review", "claude-sonnet-5", "claude-code", claudeCodeRetryFixture)
  ],
  // 0.0489 + 0.0027 + 0.0399
  actual_cost_usd: 0.0915,
  outcome_labels: lowCostLabels
});
var challengePrimaryV4Fixture = v4Row({
  inference_log_id: INFERENCE_LOG_ID,
  overrides: [],
  comparison_group: { id: CONTRIBUTION_V4_CHALLENGE_PAIR_ID, role_varied: "coder" },
  selected_models: { coder: "claude-sonnet-5", reviewer: "claude-opus-4-8" },
  stage_executions: [
    stage("coding", "claude-sonnet-5", "claude-code", claudeCodeSimpleFixture),
    stage("review", "claude-opus-4-8", "claude-code", claudeCodeCacheTiersFixture)
  ],
  // 0.0489 + 0.10925
  actual_cost_usd: 0.15815,
  outcome_labels: lowCostLabels
});
var challengeChallengerV4Fixture = v4Row({
  inference_log_id: INFERENCE_LOG_ID,
  overrides: [
    { role: "coder", source: "challenge", from: "claude-sonnet-5", to: "gpt-5-codex", reason: "challenge_arm" }
  ],
  comparison_group: { id: CONTRIBUTION_V4_CHALLENGE_PAIR_ID, role_varied: "coder" },
  selected_models: { coder: "gpt-5-codex", reviewer: "claude-opus-4-8" },
  stage_executions: [
    stage("coding", "gpt-5-codex", "codex", codexSimpleFixture),
    stage("review", "claude-opus-4-8", "claude-code", claudeCodeCacheTiersFixture)
  ],
  // 0.02125 + 0.10925
  actual_cost_usd: 0.1305,
  outcome_labels: lowCostLabels
});
var ciFixRepairV4Fixture = v4Row({
  selected_models: { coder: "gpt-5-codex", reviewer: "claude-opus-4-8" },
  stage_executions: [
    stage("coding", "gpt-5-codex", "codex", codexSimpleFixture),
    stage("review", "claude-opus-4-8", "claude-code", claudeCodeCacheTiersFixture),
    stage("ci-fix", "gpt-5-codex", "codex", codexRealCacheFixture)
  ],
  // 0.02125 + 0.10925 + 0.605988
  actual_cost_usd: 0.736488,
  outcome_labels: lowCostLabels
});

// ../core/src/fixtures/routing-outcome.ts
var descriptor2 = {
  task_type: "bugfix",
  language: "typescript",
  domain: "backend",
  complexity: 3,
  repo_size_bucket: "large",
  files_touched_bucket: "2_5",
  description_length_bucket: "medium",
  is_greenfield: false,
  is_migration: false,
  requires_tests: true,
  cross_service: false,
  ui_heavy: false,
  risk_level: "medium"
};
var pool2 = ["claude-haiku-4-5", "claude-sonnet-4-6", "claude-opus-4-7", "glm-5.3-flash"];
function routerRow(routing, success) {
  return {
    schema_version: "technical_task_router_row/v3",
    task_descriptor: descriptor2,
    allowed_models: pool2,
    available_models: { planner_models: pool2, coder_models: pool2, reviewer_models: pool2 },
    budget_usd: 5,
    actual_cost_usd: 2.29,
    wall_clock_seconds: 1840,
    success_under_budget: success,
    completion_result: success ? "success" : "failure",
    outcome_labels: {
      budget_label: "under_budget",
      cost_label: "medium",
      time_label: "slow",
      success_label: success ? "success" : "failure"
    },
    candidate_pool: { scenario_id: "wavemill-default", scenario_kind: "production", pool_size: pool2.length },
    sparse_cell: { cell_id: "bugfix-typescript", descriptor_signature: "bugfix|typescript|backend", observed_count: 41, is_sparse: false },
    observed_at: "2026-10-30T18:00:00.000Z",
    harness: "wavemill",
    ...routing
  };
}
var followedRecommendationRoutingFixture = routerRow(
  {
    inference_log_id: "0f8e2c1a-5b3d-4e7f-9a1b-2c3d4e5f6a70",
    overrides: [],
    selected_models: { planner: "claude-sonnet-4-6", coder: "claude-sonnet-4-6", reviewer: "claude-sonnet-4-6" }
  },
  true
);
var escalationOverrideRoutingFixture = routerRow(
  {
    inference_log_id: "0f8e2c1a-5b3d-4e7f-9a1b-2c3d4e5f6a71",
    overrides: [
      { role: "coder", source: "escalation", from: "claude-haiku-4-5", to: "glm-5.3-flash", reason: "stage_failed" }
    ],
    selected_models: { coder: "glm-5.3-flash", reviewer: "claude-sonnet-4-6" }
  },
  false
);
var challengeOverrideRoutingFixture = routerRow(
  {
    inference_log_id: "0f8e2c1a-5b3d-4e7f-9a1b-2c3d4e5f6a72",
    overrides: [
      { role: "coder", source: "challenge", from: "claude-opus-4-7", to: "claude-haiku-4-5", reason: "challenge_arm" }
    ],
    selected_models: { coder: "claude-haiku-4-5", reviewer: "claude-sonnet-4-6" }
  },
  false
);
var operatorRerouteRoutingFixture = routerRow(
  {
    inference_log_id: "0f8e2c1a-5b3d-4e7f-9a1b-2c3d4e5f6a73",
    overrides: [
      { role: "reviewer", source: "operator", from: "claude-haiku-4-5", to: "claude-opus-4-7", reason: "operator_reroute" }
    ],
    selected_models: { coder: "claude-sonnet-4-6", reviewer: "claude-opus-4-7" }
  },
  true
);
var unroutedTelemetryRoutingFixture = routerRow(
  { selected_models: { coder: "claude-sonnet-4-6", reviewer: "claude-sonnet-4-6" } },
  true
);

// ../core/src/contribution/schema.ts
var RECOMMENDATION_COPY_KEYS = Object.freeze([
  "recommended_model",
  "recommended_models",
  "recommended_model_id",
  "recommendation",
  "recommendation_accepted",
  "recommendedmodel",
  "recommendedmodels",
  "recommendationaccepted"
]);
var HARNESS_OUTCOME_ROW_FIELDS = Object.freeze([
  "schema_version",
  "task_descriptor",
  "allowed_models",
  "selected_models",
  "budget_usd",
  "actual_cost_usd",
  "wall_clock_seconds",
  "completion_result",
  "success_under_budget",
  "inference_log_id",
  "harness",
  "task_id",
  "observed_at",
  "harness_metadata"
]);
var HARNESS_OUTCOME_ROW_V2_FIELDS = Object.freeze([
  ...HARNESS_OUTCOME_ROW_FIELDS,
  "overrides"
]);
var FORBIDDEN_KEYS = /* @__PURE__ */ new Set([
  "prompt",
  "messages",
  "task_text",
  "raw_input",
  "eval_record",
  "originalprompt",
  "original_prompt",
  "description",
  "issue_body"
]);
var STAGE_EXECUTION_BASE_STAGES = ["planning", "coding", "review"];
var STAGE_EXECUTION_REPAIR_STAGES = [
  "ci-fix",
  "conflict-resolution",
  "ready-remediation"
];
var STAGE_EXECUTION_STAGES = [
  ...STAGE_EXECUTION_BASE_STAGES,
  ...STAGE_EXECUTION_REPAIR_STAGES
];
var STAGE_TO_ROLE = Object.freeze({
  planning: "planner",
  coding: "coder",
  review: "reviewer"
});
var RICH_ROUTER_ROW_FIELDS = [
  "schema_version",
  "task_descriptor",
  "allowed_models",
  "selected_models",
  "available_models",
  "budget_usd",
  "actual_cost_usd",
  "wall_clock_seconds",
  "success_under_budget",
  "completion_result",
  "outcome_labels",
  "candidate_pool",
  "sparse_cell",
  "scorer_ref",
  "observed_at",
  "task_id",
  "harness"
];
var ROUTER_ROW_V3_EXTRA_FIELDS = ["inference_log_id", "overrides"];
var ROUTER_ROW_V4_EXTRA_FIELDS = [
  ...ROUTER_ROW_V3_EXTRA_FIELDS,
  "stage_executions",
  "comparison_group",
  "integration",
  "sdk_version"
];
var TECHNICAL_TASK_ROUTER_ROW_V4_FIELDS = Object.freeze([
  ...RICH_ROUTER_ROW_FIELDS,
  ...ROUTER_ROW_V4_EXTRA_FIELDS
]);
var STAGE_EXECUTION_FIELDS = Object.freeze([
  "provider_executions",
  "failure",
  "stage",
  "executed_model",
  "model_evidence",
  "harness",
  "task_cost"
]);
var CONTRIBUTION_FORBIDDEN_KEYS = Object.freeze([...FORBIDDEN_KEYS]);
var RECOMMENDATION_COPY_KEY_SET = new Set(
  RECOMMENDATION_COPY_KEYS.map((key) => key.replaceAll("_", ""))
);

// ../core/src/plugin-commands/cli.ts
var CLI_EXIT_CODES = {
  OK: 0,
  AUTH_REQUIRED: 2,
  CONSENT_REQUIRED: 3,
  NETWORK_ERROR: 4,
  UNSUPPORTED_MODEL: 5,
  EMPTY_TASK: 6,
  UNKNOWN_ERROR: 1
};

// ../core/src/plugin-commands/report-cli.ts
var REPORT_CLI_EXIT_CODES = {
  ...CLI_EXIT_CODES,
  OUTCOME_VALIDATION_ERROR: 7
};

// ../core/src/plugin-commands/privacy-cli.ts
var PRIVACY_CLI_EXIT_CODES = {
  ...CLI_EXIT_CODES,
  OUTCOME_VALIDATION_ERROR: 7,
  PRIVACY_USAGE_ERROR: 8
};

// src/candidate-features.ts
import { statSync as statSync2 } from "node:fs";
import { resolve as resolve2 } from "node:path";

// src/static-features.ts
import { readFileSync, existsSync, statSync } from "node:fs";
import { join as join2, resolve } from "node:path";

// src/shell-utils.ts
import { execFileSync, execSync } from "node:child_process";
function commandOutputToString(value) {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString();
  return "";
}
function execArgvCommand(file, args, options) {
  try {
    const stdout = execFileSync(file, [...args], {
      ...options,
      shell: false
    });
    return { stdout: commandOutputToString(stdout), stderr: "", exitCode: 0, failed: false };
  } catch (error) {
    const commandError = error;
    const failed = commandError.code === "ENOENT";
    return {
      stdout: commandOutputToString(commandError.stdout),
      stderr: commandOutputToString(commandError.stderr),
      exitCode: typeof commandError.status === "number" ? commandError.status : -1,
      failed,
      ...commandError.code === "ETIMEDOUT" ? { timedOut: true } : {}
    };
  }
}

// src/static-features.ts
var SCAN_CONFIG_FILENAME = ".hokusai-scan.json";
var LEGACY_SCAN_CONFIG_FILENAME = ".wavemill-config.json";
var COMPLEXITY_METRIC_ID = "wavemill-cyclomatic/v1";
var COMPLEXITY_EXTENSIONS = /* @__PURE__ */ new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".rb",
  ".php",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".swift",
  ".kt",
  ".sh",
  ".bash"
]);
var DEFAULT_TIMEOUTS_MS = {
  typecheck: 18e4,
  lint: 12e4,
  build: 3e5,
  complexity: 6e4
};
function parseStaticAnalysisConfig(configPath) {
  try {
    const raw = readFileSync(configPath, "utf-8");
    const parsed = JSON.parse(raw);
    return parsed?.staticAnalysis ?? {};
  } catch {
    return {};
  }
}
function readCommittedStaticAnalysisConfig(checkoutDir, onDiagnostic) {
  const primaryPath = join2(checkoutDir, SCAN_CONFIG_FILENAME);
  if (existsSync(primaryPath)) {
    return parseStaticAnalysisConfig(primaryPath);
  }
  const legacyPath = join2(checkoutDir, LEGACY_SCAN_CONFIG_FILENAME);
  if (existsSync(legacyPath)) {
    (onDiagnostic ?? defaultDiagnostic)(
      `using legacy ${LEGACY_SCAN_CONFIG_FILENAME}; rename it to ${SCAN_CONFIG_FILENAME} (same contents) in the target repo`
    );
    return parseStaticAnalysisConfig(legacyPath);
  }
  return {};
}
function defaultDiagnostic(message) {
  process.stderr.write(`warn: ${message}
`);
}
function countTscErrors(output) {
  if (!output) return 0;
  const matches2 = output.match(/\berror TS\d+/g);
  return matches2 ? matches2.length : 0;
}
function sumEslintErrors(jsonText) {
  if (!jsonText) return null;
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  let total = 0;
  for (const entry2 of parsed) {
    if (entry2 && typeof entry2 === "object" && "errorCount" in entry2) {
      const value = entry2.errorCount;
      if (typeof value === "number" && Number.isFinite(value)) total += value;
    }
  }
  return total;
}
function fileComplexity(source, extension) {
  if (!COMPLEXITY_EXTENSIONS.has(extension)) return null;
  const stripped = stripCommentsAndStrings(source, extension);
  const patterns = [
    /\bif\b/g,
    /\belse\s+if\b/g,
    /\belif\b/g,
    /\bfor\b/g,
    /\bwhile\b/g,
    /\bcase\b/g,
    /\bwhen\b/g,
    /\bcatch\b/g,
    /\bexcept\b/g,
    /\brescue\b/g,
    /\?[^:]/g,
    // ternary "?" heuristically (not preceded by string context due to stripping)
    /&&/g,
    /\|\|/g
  ];
  let branches = 0;
  for (const pattern of patterns) {
    const matches2 = stripped.match(pattern);
    if (matches2) branches += matches2.length;
  }
  return 1 + branches;
}
function stripCommentsAndStrings(source, extension) {
  const hashComment = /* @__PURE__ */ new Set([".py", ".rb", ".sh", ".bash"]);
  const isHash = hashComment.has(extension);
  const chars = source.split("");
  const out = [];
  let i = 0;
  const N = chars.length;
  while (i < N) {
    const c = chars[i];
    const next = i + 1 < N ? chars[i + 1] : "";
    if (!isHash && c === "/" && next === "/") {
      while (i < N && chars[i] !== "\n") i++;
      continue;
    }
    if (isHash && c === "#") {
      while (i < N && chars[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < N && !(chars[i] === "*" && chars[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      if (extension === ".py" && chars[i + 1] === c && chars[i + 2] === c) {
        i += 3;
        while (i < N && !(chars[i] === c && chars[i + 1] === c && chars[i + 2] === c)) {
          i++;
        }
        i += 3;
        continue;
      }
      const quote = c;
      i++;
      while (i < N && chars[i] !== quote) {
        if (chars[i] === "\\") i += 2;
        else i++;
      }
      i++;
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join("");
}
function collectTypeErrors(checkoutDir, config, timeoutMs) {
  if (config.typecheckCommand) {
    const result3 = runShellCommand(config.typecheckCommand, checkoutDir, timeoutMs);
    if (result3 === null) return null;
    const combined = `${result3.stdout}
${result3.stderr}`;
    if (result3.failed || result3.exitCode < 0) return null;
    return countTscErrors(combined);
  }
  const staticConfig = join2(checkoutDir, "tsconfig.static.json");
  const rootConfig = join2(checkoutDir, "tsconfig.json");
  const project = existsSync(staticConfig) ? "tsconfig.static.json" : existsSync(rootConfig) ? "tsconfig.json" : null;
  if (!project) return null;
  const result2 = execArgvCommand(
    "npx",
    ["--no-install", "tsc", "--noEmit", "-p", project],
    { cwd: checkoutDir, timeout: timeoutMs, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
  );
  if (result2.failed || result2.exitCode < 0) return null;
  return countTscErrors(`${result2.stdout}
${result2.stderr}`);
}
function collectLintErrors(checkoutDir, config, timeoutMs) {
  if (config.lintCommand) {
    const result3 = runShellCommand(config.lintCommand, checkoutDir, timeoutMs);
    if (result3 === null) return null;
    if (result3.failed || result3.exitCode < 0) return null;
    return sumEslintErrors(result3.stdout);
  }
  const eslintConfigs = [
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    "eslint.config.ts",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yml",
    ".eslintrc.yaml",
    ".eslintrc"
  ];
  const hasConfig = eslintConfigs.some((name) => existsSync(join2(checkoutDir, name)));
  if (!hasConfig) return null;
  const result2 = execArgvCommand(
    "npx",
    ["--no-install", "eslint", ".", "--format", "json"],
    { cwd: checkoutDir, timeout: timeoutMs, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
  );
  if (result2.failed || result2.exitCode < 0) return null;
  return sumEslintErrors(result2.stdout);
}
function collectBuildOk(checkoutDir, config, timeoutMs, ciEvidence) {
  if (config.buildCommand) {
    const result2 = runShellCommand(config.buildCommand, checkoutDir, timeoutMs);
    if (result2 === null) return { value: null, evidence: null };
    if (result2.failed || result2.exitCode < 0) return { value: null, evidence: null };
    return { value: result2.exitCode === 0, evidence: "local-build" };
  }
  const pkgPath = join2(checkoutDir, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
      if (pkg.scripts?.build) {
        const result2 = execArgvCommand(
          "npm",
          ["run", "build", "--silent"],
          { cwd: checkoutDir, timeout: timeoutMs, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
        );
        if (result2.failed || result2.exitCode < 0) return { value: null, evidence: null };
        return { value: result2.exitCode === 0, evidence: "local-build" };
      }
    } catch {
    }
  }
  if (ciEvidence) {
    const evidence3 = ciEvidence();
    if (evidence3) return { value: evidence3.value, evidence: evidence3.provenance };
  }
  return { value: null, evidence: null };
}
function collectCiBuildEvidence(prNumber, repoDir) {
  const result2 = execArgvCommand(
    "gh",
    ["pr", "checks", prNumber, "--json", "name,state,bucket"],
    { cwd: repoDir, timeout: 3e4, encoding: "utf-8", maxBuffer: 8 * 1024 * 1024 }
  );
  if (result2.failed || result2.exitCode < 0 || !result2.stdout.trim()) return null;
  let checks;
  try {
    checks = JSON.parse(result2.stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(checks) || checks.length === 0) return null;
  const buildCheck = checks.find((c) => /build|compile/i.test(c.name));
  if (buildCheck) {
    const conclusion = bucketToBool(buildCheck.bucket);
    if (conclusion === null) return null;
    return { value: conclusion, provenance: "ci-build-check" };
  }
  const conclusions = checks.map((c) => bucketToBool(c.bucket));
  if (conclusions.some((c) => c === null)) return null;
  if (conclusions.length === 0) return null;
  return {
    value: conclusions.every((c) => c === true),
    provenance: "ci-pipeline"
  };
}
function bucketToBool(bucket) {
  switch (bucket) {
    case "pass":
      return true;
    case "fail":
      return false;
    case "skipping":
      return null;
    case "cancel":
      return false;
    case "pending":
      return null;
    default:
      return null;
  }
}
function collectComplexityDelta(checkoutDir, baseRef, timeoutMs) {
  const mergeBase = runGit(checkoutDir, ["merge-base", baseRef, "HEAD"], timeoutMs);
  if (!mergeBase) return null;
  const nameStatus = runGit(
    checkoutDir,
    ["diff", "--name-status", "--find-renames", `${mergeBase}...HEAD`],
    timeoutMs
  );
  if (nameStatus === null) return null;
  if (!nameStatus.trim()) return 0;
  const changes = parseNameStatus(nameStatus);
  let baseTotal = 0;
  let headTotal = 0;
  let anyMeasured = false;
  for (const change2 of changes) {
    const ext = getExtension(change2.headPath || change2.basePath || "");
    if (!COMPLEXITY_EXTENSIONS.has(ext)) continue;
    if (change2.basePath && change2.status !== "A") {
      const baseSource = runGit(
        checkoutDir,
        ["show", `${mergeBase}:${change2.basePath}`],
        timeoutMs,
        { allowFailure: true }
      );
      if (baseSource !== null) {
        const c = fileComplexity(baseSource, ext);
        if (c !== null) {
          baseTotal += c;
          anyMeasured = true;
        }
      }
    }
    if (change2.headPath && change2.status !== "D") {
      const absPath = join2(checkoutDir, change2.headPath);
      try {
        const stat = statSync(absPath);
        if (stat.isFile()) {
          const headSource = readFileSync(absPath, "utf-8");
          const c = fileComplexity(headSource, ext);
          if (c !== null) {
            headTotal += c;
            anyMeasured = true;
          }
        }
      } catch {
      }
    }
  }
  if (!anyMeasured) return 0;
  return headTotal - baseTotal;
}
function parseNameStatus(output) {
  const results = [];
  const lines = output.split("\n").filter((line) => line.length > 0);
  for (const line of lines) {
    const parts = line.split("	");
    if (parts.length < 2) continue;
    const rawStatus = parts[0];
    const status = rawStatus.charAt(0);
    if (status === "R" || status === "C") {
      results.push({
        status: "R",
        basePath: parts[1] ?? null,
        headPath: parts[2] ?? null
      });
    } else if (status === "A") {
      results.push({ status: "A", basePath: null, headPath: parts[1] ?? null });
    } else if (status === "D") {
      results.push({ status: "D", basePath: parts[1] ?? null, headPath: null });
    } else if (status === "M" || status === "T") {
      results.push({ status: "M", basePath: parts[1] ?? null, headPath: parts[1] ?? null });
    }
  }
  return results;
}
function getExtension(path4) {
  const lastSlash = path4.lastIndexOf("/");
  const base = lastSlash >= 0 ? path4.slice(lastSlash + 1) : path4;
  const lastDot = base.lastIndexOf(".");
  if (lastDot <= 0) return "";
  return base.slice(lastDot).toLowerCase();
}
function runShellCommand(command, cwd, timeoutMs) {
  const result2 = execArgvCommand(
    "/bin/sh",
    ["-c", command],
    { cwd, timeout: timeoutMs, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
  );
  return result2;
}
function runGit(cwd, args, timeoutMs, options = {}) {
  const result2 = execArgvCommand(
    "git",
    args,
    { cwd, timeout: timeoutMs, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
  );
  if (result2.failed) return null;
  if (result2.exitCode !== 0 && !options.allowFailure) return null;
  if (result2.exitCode !== 0 && options.allowFailure) return null;
  return result2.stdout.trimEnd();
}
function collectStaticFeatures(options) {
  const checkoutDir = resolve(options.checkoutDir);
  const config = options.configPath ? parseStaticAnalysisConfig(resolve(options.configPath)) : readCommittedStaticAnalysisConfig(checkoutDir, options.onDiagnostic);
  const committedTypecheck = config.timeoutSeconds?.typecheck;
  const committedLint = config.timeoutSeconds?.lint;
  const committedBuild = config.timeoutSeconds?.build;
  const committedComplexity = config.timeoutSeconds?.complexity;
  const typecheckMs = options.timeouts?.typecheck ?? (committedTypecheck ? committedTypecheck * 1e3 : DEFAULT_TIMEOUTS_MS.typecheck);
  const lintMs = options.timeouts?.lint ?? (committedLint ? committedLint * 1e3 : DEFAULT_TIMEOUTS_MS.lint);
  const buildMs = options.timeouts?.build ?? (committedBuild ? committedBuild * 1e3 : DEFAULT_TIMEOUTS_MS.build);
  const complexityMs = options.timeouts?.complexity ?? (committedComplexity ? committedComplexity * 1e3 : DEFAULT_TIMEOUTS_MS.complexity);
  const type_errors = safelyCollect(() => collectTypeErrors(checkoutDir, config, typecheckMs));
  const lint_errors = safelyCollect(() => collectLintErrors(checkoutDir, config, lintMs));
  const ciEvidence = !options.offline && options.prNumber ? () => collectCiBuildEvidence(options.prNumber, options.repoDir ?? checkoutDir) : null;
  const build = safelyCollectObject(
    () => collectBuildOk(checkoutDir, config, buildMs, ciEvidence),
    { value: null, evidence: null }
  );
  const baseRef = options.baseRef ?? tryFallbackBaseRef(checkoutDir, complexityMs) ?? "HEAD^";
  const complexity_delta = safelyCollect(
    () => collectComplexityDelta(checkoutDir, baseRef, complexityMs)
  );
  return {
    type_errors,
    lint_errors,
    build_ok: build.value,
    complexity_delta,
    build_evidence: build.evidence,
    complexity_metric: complexity_delta === null ? null : COMPLEXITY_METRIC_ID
  };
}
function tryFallbackBaseRef(checkoutDir, timeoutMs) {
  for (const candidate of ["origin/main", "main", "origin/HEAD"]) {
    const output = runGit(
      checkoutDir,
      ["rev-parse", "--verify", candidate],
      timeoutMs,
      { allowFailure: true }
    );
    if (output) return candidate;
  }
  return null;
}
function safelyCollect(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}
function safelyCollectObject(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

// src/candidate-features.ts
var TASK_TYPES = new Set(HOKUSAI_TASK_TYPES);
var LANGUAGES = new Set(HOKUSAI_LANGUAGES);
var DOMAINS = new Set(HOKUSAI_DOMAINS);
var REPO_SIZE_BUCKETS = new Set(HOKUSAI_REPO_SIZE_BUCKETS);
var FILES_TOUCHED_BUCKETS = new Set(HOKUSAI_FILES_TOUCHED_BUCKETS);
var DESCRIPTION_LENGTH_BUCKETS = new Set(
  HOKUSAI_DESCRIPTION_LENGTH_BUCKETS
);
var RISK_LEVELS = new Set(HOKUSAI_RISK_LEVELS);
var TEST_FILE_PATTERN = /(^|\/)(__tests__|tests?)\/|(\.|-)(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$/i;
function extractCandidateFeatures(options) {
  const checkoutDir = resolve2(options.checkoutDir);
  const repoDir = resolve2(options.repoDir ?? checkoutDir);
  const prNumber = String(options.prNumber);
  const prEvidence = options.offline ? null : safe(() => fetchPullRequestEvidence(prNumber, repoDir), null);
  const baseRef = resolveBaseRef(checkoutDir, prEvidence?.baseRefName, options.baseRef);
  const diffStats = safe(() => collectDiffStats(checkoutDir, baseRef, options.headRef ?? "HEAD"), null);
  const staticFeatures = options.staticFeatures ?? collectStaticFeatures({
    checkoutDir,
    prNumber,
    repoDir,
    ...baseRef ? { baseRef } : {},
    offline: options.offline,
    configPath: options.configPath,
    onDiagnostic: options.onDiagnostic
  });
  const reviewEvidence = options.offline ? null : safe(() => collectReviewEvidence(prNumber, repoDir), null);
  const candidate = {
    schema_version: CANDIDATE_FEATURES_SCHEMA_VERSION,
    files_touched: diffStats?.filesTouched ?? null,
    lines_added: diffStats?.linesAdded ?? null,
    lines_deleted: diffStats?.linesDeleted ?? null,
    loc_touched: diffStats?.locTouched ?? null,
    dependency_depth: null,
    module_hotspot_score: null,
    diff_uncertain: diffStats?.diffUncertain ?? null,
    type_errors: staticFeatures.type_errors,
    lint_errors: staticFeatures.lint_errors,
    build_ok: staticFeatures.build_ok,
    complexity_delta: staticFeatures.complexity_delta,
    tests_changed: diffStats ? diffStats.changedFiles.some(isTestFile) : null,
    test_pass_rate: options.offline ? null : safe(() => collectTestPassRate(prNumber, repoDir), null),
    test_runtime_seconds: null,
    ...nullIntent(),
    touched_out_of_scope_files: collectTouchedOutOfScopeFiles(diffStats, options.contract),
    human_intervention_count: normalizeNonNegativeInteger(options.contract?.provenance?.human_intervention_count),
    review_rounds: normalizeNonNegativeInteger(
      options.contract?.provenance?.review_rounds ?? reviewEvidence?.reviewRounds
    ),
    change_requests: normalizeNonNegativeInteger(
      options.contract?.provenance?.change_requests ?? reviewEvidence?.changeRequests
    ),
    self_review_iterations: normalizeNonNegativeInteger(options.contract?.provenance?.self_review_iterations),
    agent_iterations: normalizeNonNegativeInteger(options.contract?.provenance?.agent_iterations)
  };
  const intent = deriveIntent(options.contract, diffStats);
  Object.assign(candidate, intent);
  const issues = validateCandidateFeatures(candidate);
  if (issues.length > 0) {
    const details = issues.map((issue) => `${issue.field}: ${issue.message}`).join("; ");
    throw new Error(`candidate_features/v1 validation failed: ${details}`);
  }
  return candidate;
}
function validateCandidateFeatures(value) {
  const result2 = validateCandidateFeaturesV1(value);
  if (result2.ok) return [];
  return result2.errors.map((error) => ({ field: error.path, message: error.message }));
}
function collectDiffStats(checkoutDir, baseRef, headRef) {
  if (!baseRef || !isExistingDir(checkoutDir)) return null;
  const mergeBase = runGit2(checkoutDir, ["merge-base", baseRef, headRef]);
  if (!mergeBase) return null;
  const numstat = runGit2(checkoutDir, ["diff", "--numstat", "--find-renames", `${mergeBase}...${headRef}`]);
  const names = runGit2(checkoutDir, ["diff", "--name-only", "--find-renames", `${mergeBase}...${headRef}`]);
  if (numstat === null || names === null) return null;
  const changedFiles2 = names.split("\n").map((line) => line.trim()).filter(Boolean).sort();
  let linesAdded = 0;
  let linesDeleted = 0;
  for (const line of numstat.split("\n").filter(Boolean)) {
    const [added, deleted] = line.split("	");
    linesAdded += parseNumstatCount(added);
    linesDeleted += parseNumstatCount(deleted);
  }
  return {
    changedFiles: changedFiles2,
    filesTouched: changedFiles2.length,
    linesAdded,
    linesDeleted,
    locTouched: linesAdded + linesDeleted,
    diffUncertain: changedFiles2.length > 0 && numstat.trim().length === 0
  };
}
function parseNumstatCount(value) {
  if (!value || value === "-") return 0;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}
function resolveBaseRef(checkoutDir, prBaseRefName, explicitBaseRef) {
  const candidates = [
    explicitBaseRef,
    prBaseRefName ? `origin/${prBaseRefName}` : void 0,
    prBaseRefName,
    "origin/main",
    "main",
    "origin/HEAD",
    "HEAD^"
  ].filter((candidate) => Boolean(candidate));
  for (const candidate of candidates) {
    const resolved = runGit2(checkoutDir, ["rev-parse", "--verify", candidate], { allowFailure: true });
    if (resolved) return candidate;
  }
  return null;
}
function fetchPullRequestEvidence(prNumber, repoDir) {
  if (!/^\d+$/.test(prNumber) || !isExistingDir(repoDir)) return null;
  const result2 = execArgvCommand(
    "gh",
    ["pr", "view", prNumber, "--json", "baseRefName"],
    { cwd: repoDir, timeout: 15e3, encoding: "utf-8" }
  );
  if (result2.failed || result2.exitCode !== 0 || !result2.stdout.trim()) return null;
  try {
    const parsed = JSON.parse(result2.stdout);
    return typeof parsed.baseRefName === "string" && parsed.baseRefName.length > 0 ? { baseRefName: parsed.baseRefName } : null;
  } catch {
    return null;
  }
}
function collectTestPassRate(prNumber, repoDir) {
  if (!/^\d+$/.test(prNumber) || !isExistingDir(repoDir)) return null;
  const result2 = execArgvCommand(
    "gh",
    ["pr", "checks", prNumber, "--json", "name,state,bucket"],
    { cwd: repoDir, timeout: 15e3, encoding: "utf-8", maxBuffer: 8 * 1024 * 1024 }
  );
  if (result2.failed || result2.exitCode < 0 || !result2.stdout.trim()) return null;
  let checks;
  try {
    checks = JSON.parse(result2.stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(checks)) return null;
  const testChecks = checks.filter((check) => /test|spec|jest|vitest|pytest/i.test(check.name ?? ""));
  if (testChecks.length === 0) return null;
  let passed = 0;
  let scored = 0;
  for (const check of testChecks) {
    if (check.bucket === "pass") {
      passed += 1;
      scored += 1;
    } else if (check.bucket === "fail") {
      scored += 1;
    }
  }
  if (scored === 0) return null;
  return passed / scored;
}
function collectReviewEvidence(prNumber, repoDir) {
  if (!/^\d+$/.test(prNumber) || !isExistingDir(repoDir)) return null;
  const result2 = execArgvCommand(
    "gh",
    ["pr", "view", prNumber, "--json", "reviews"],
    { cwd: repoDir, timeout: 15e3, encoding: "utf-8", maxBuffer: 8 * 1024 * 1024 }
  );
  if (result2.failed || result2.exitCode !== 0 || !result2.stdout.trim()) return null;
  let reviews;
  try {
    const parsed = JSON.parse(result2.stdout);
    reviews = Array.isArray(parsed.reviews) ? parsed.reviews : [];
  } catch {
    return null;
  }
  if (reviews.length === 0) return { reviewRounds: 0, changeRequests: 0 };
  const roundHours = /* @__PURE__ */ new Set();
  let changeRequests = 0;
  for (const review of reviews) {
    if (typeof review.submittedAt === "string") {
      const time = new Date(review.submittedAt).getTime();
      if (Number.isFinite(time)) roundHours.add(Math.floor(time / (1e3 * 60 * 60)));
    }
    if ((review.state ?? "").toUpperCase() === "CHANGES_REQUESTED") {
      changeRequests += 1;
    }
  }
  return { reviewRounds: roundHours.size, changeRequests };
}
function deriveIntent(contract, diffStats) {
  if (!contract) return nullIntent();
  const descriptor3 = deriveTaskDescriptor({
    taskText: contract.taskText,
    repositorySignals: contract.repositorySignals
  });
  const intent = nullIntent();
  intent.task_type = normalizeTaskType(contract.intent?.task_type ?? descriptor3.task_type);
  intent.language = normalizeLanguage(contract.intent?.language ?? descriptor3.language);
  intent.domain = normalizeDomain(contract.intent?.domain);
  intent.complexity = normalizeComplexityValue(contract.intent?.complexity ?? descriptor3.complexity);
  intent.repo_size_bucket = normalizeRepoSizeBucket(contract.intent?.repo_size_bucket ?? descriptor3.repo_size_bucket);
  intent.files_touched_bucket = normalizeFilesTouchedBucket(
    contract.intent?.files_touched_bucket ?? bucketFilesTouched(diffStats?.filesTouched)
  );
  intent.description_length_bucket = normalizeDescriptionLengthBucket(
    contract.intent?.description_length_bucket ?? bucketDescription(contract.taskText)
  );
  intent.is_greenfield = normalizeBoolean(contract.intent?.is_greenfield);
  intent.is_migration = normalizeBoolean(contract.intent?.is_migration);
  intent.requires_tests = normalizeBoolean(contract.intent?.requires_tests);
  intent.cross_service = normalizeBoolean(contract.intent?.cross_service);
  intent.ui_heavy = normalizeBoolean(contract.intent?.ui_heavy);
  intent.risk_level = normalizeRiskLevel(contract.intent?.risk_level);
  return intent;
}
function nullIntent() {
  return {
    task_type: null,
    language: null,
    domain: null,
    complexity: null,
    repo_size_bucket: null,
    files_touched_bucket: null,
    description_length_bucket: null,
    is_greenfield: null,
    is_migration: null,
    requires_tests: null,
    cross_service: null,
    ui_heavy: null,
    risk_level: null
  };
}
function collectTouchedOutOfScopeFiles(diffStats, contract) {
  if (!diffStats || !contract?.scope) return null;
  const allowedFiles = new Set((contract.scope.allowedFiles ?? []).map(normalizeRepoPath).filter(Boolean));
  const allowedPrefixes = (contract.scope.allowedPrefixes ?? []).map(normalizeRepoPath).filter((path4) => Boolean(path4)).map((path4) => path4.endsWith("/") ? path4 : `${path4}/`);
  if (allowedFiles.size === 0 && allowedPrefixes.length === 0) return null;
  let outOfScope = 0;
  for (const file of diffStats.changedFiles) {
    const normalized = normalizeRepoPath(file);
    if (!normalized) {
      outOfScope += 1;
      continue;
    }
    const allowed = allowedFiles.has(normalized) || allowedPrefixes.some((prefix) => normalized.startsWith(prefix));
    if (!allowed) outOfScope += 1;
  }
  return outOfScope;
}
function normalizeRepoPath(path4) {
  const normalized = path4.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/");
  if (!normalized || normalized === "." || normalized.startsWith("../") || normalized.includes("/../")) {
    return null;
  }
  return normalized;
}
function isTestFile(path4) {
  return TEST_FILE_PATTERN.test(path4);
}
function normalizeNonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}
function normalizeBoolean(value) {
  return typeof value === "boolean" ? value : null;
}
function normalizeTaskType(value) {
  if (value === "test") return "tests";
  return typeof value === "string" && TASK_TYPES.has(value) ? value : null;
}
function normalizeLanguage(value) {
  return typeof value === "string" && LANGUAGES.has(value) ? value : null;
}
function normalizeDomain(value) {
  if (value === "full-stack") return "fullstack";
  if (value === "infrastructure" || value === "devtools") return "devops";
  if (value === "data-pipeline") return "data";
  return typeof value === "string" && DOMAINS.has(value) ? value : null;
}
function normalizeComplexityValue(value) {
  const normalized = normalizeComplexity(
    typeof value === "string" || typeof value === "number" ? value : void 0
  );
  if (typeof normalized !== "number" || !Number.isFinite(normalized)) return null;
  return Math.max(0, Math.min(10, normalized));
}
function normalizeRepoSizeBucket(value) {
  return typeof value === "string" && REPO_SIZE_BUCKETS.has(value) ? value : null;
}
function normalizeFilesTouchedBucket(value) {
  return typeof value === "string" && FILES_TOUCHED_BUCKETS.has(value) ? value : null;
}
function normalizeDescriptionLengthBucket(value) {
  return typeof value === "string" && DESCRIPTION_LENGTH_BUCKETS.has(value) ? value : null;
}
function normalizeRiskLevel(value) {
  return typeof value === "string" && RISK_LEVELS.has(value) ? value : null;
}
function bucketFilesTouched(count) {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) return null;
  if (count === 1) return "1";
  if (count <= 5) return "2_5";
  if (count <= 15) return "6_15";
  return "16_plus";
}
function bucketDescription(taskText) {
  const trimmed = taskText?.trim();
  if (!trimmed) return null;
  const tokens2 = Math.ceil(trimmed.length / 4);
  if (tokens2 < 50) return "short";
  if (tokens2 < 200) return "medium";
  return "long";
}
function isExistingDir(path4) {
  try {
    return statSync2(path4).isDirectory();
  } catch {
    return false;
  }
}
function safe(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
function runGit2(cwd, args, options = {}) {
  const result2 = execArgvCommand(
    "git",
    args,
    { cwd, timeout: 3e4, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
  );
  if (result2.failed) return null;
  if (result2.exitCode !== 0 && !options.allowFailure) return null;
  if (result2.exitCode !== 0 && options.allowFailure) return null;
  return result2.stdout.trimEnd();
}

// src/diff-parsing.ts
function parseNameStatusOutput(output) {
  if (!output.trim()) {
    return [];
  }
  return output.trim().split(/\r?\n/).map((line) => {
    const [statusToken, firstPath = "", secondPath = ""] = line.split("	");
    const status = statusToken?.trim() ?? "";
    const normalizedStatus = status[0] ?? "";
    const path4 = normalizedStatus === "R" || normalizedStatus === "C" ? secondPath : firstPath;
    return {
      status: normalizedStatus,
      path: path4,
      previousPath: normalizedStatus === "R" || normalizedStatus === "C" ? firstPath : void 0
    };
  }).filter((entry2) => entry2.status && entry2.path);
}
function extractPrNumber(subject) {
  const match = subject.match(/merge pull request #(\d+)\b/i) ?? subject.match(/\(#(\d+)\)\s*$/i);
  if (!match) {
    return null;
  }
  const prNumber = Number(match[1]);
  return Number.isInteger(prNumber) ? prNumber : null;
}

// src/survival-labeller.ts
var SURVIVAL_LABELLER_VERSION = "1.4.0";
var SURVIVAL_NORMALIZATION_VERSION = "1.0.0";
var DAY_SECONDS = 86400;
var GIT_OUTPUT_MAX_BUFFER = 64 * 1024 * 1024;
function assertIntegrationBranch(target2) {
  if (target2.integrationBranch === "main" && target2.integrationMode !== "direct") {
    throw new Error(
      'survival-labeller: integrationBranch "main" requires integrationMode "direct" (S2 v1.1.0): squash promotion rewrites the SHA lineage the labeller needs'
    );
  }
}
function enumerateMergedPrs(target2, deps, options = {}) {
  assertIntegrationBranch(target2);
  const maxCount = options.maxCount ?? 1e3;
  const result2 = deps.runGit([
    "log",
    "--first-parent",
    `--max-count=${maxCount}`,
    "--pretty=format:%H%x09%P%x09%ct%x09%s",
    target2.integrationBranch
  ]);
  if (result2.exitCode !== 0) {
    throw new Error(`survival-labeller: cannot walk ${target2.integrationBranch}: ${result2.stderr.trim()}`);
  }
  const refs = [];
  for (const line of result2.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [sha2, parentsText = "", epochText = "", ...subjectParts] = line.split("	");
    const subject = subjectParts.join("	").trim();
    const parents = parentsText.trim().split(/\s+/).filter(Boolean);
    const mergedAtEpoch = Number(epochText);
    if (!sha2 || parents.length === 0 || !Number.isFinite(mergedAtEpoch)) continue;
    const prNumber = extractPrNumber(subject);
    if (prNumber === null) continue;
    refs.push({
      prNumber,
      prUrl: `https://github.com/${target2.owner}/${target2.repo}/pull/${prNumber}`,
      mergeSha: sha2,
      parentSha: parents[0],
      headSha: parents.length >= 2 ? parents[1] : sha2,
      mergedAtEpoch,
      subject
    });
  }
  return refs;
}
function resolveMergedPr(target2, deps, prUrl, options = {}) {
  assertIntegrationBranch(target2);
  const numberMatch = prUrl.match(/\/pull\/(\d+)\b/);
  const prNumber = numberMatch ? Number(numberMatch[1]) : null;
  if (prNumber !== null) {
    const enumerated = enumerateMergedPrs(target2, deps, { maxCount: options.searchLimit ?? 5e3 });
    const match = enumerated.find((ref3) => ref3.prNumber === prNumber);
    if (match) return { ...match, prUrl };
  }
  const metadata = deps.github.getPrMetadata(prUrl);
  if (!metadata) {
    return { prUrl, reason: "inaccessible_history", detail: "PR metadata unavailable" };
  }
  if (!metadata.mergedAt || !metadata.mergeCommitSha) {
    return { prUrl, reason: "unmerged_pr", detail: `PR state ${metadata.state || "unknown"} has no merge commit` };
  }
  const ancestor = deps.runGit([
    "merge-base",
    "--is-ancestor",
    metadata.mergeCommitSha,
    target2.integrationBranch
  ]);
  if (ancestor.exitCode !== 0) {
    return {
      prUrl,
      reason: "inaccessible_history",
      detail: `merge commit ${metadata.mergeCommitSha} is not on ${target2.integrationBranch}`
    };
  }
  const info = deps.runGit(["log", "-1", "--pretty=format:%H%x09%P%x09%ct%x09%s", metadata.mergeCommitSha]);
  const [sha2, parentsText = "", epochText = "", ...subjectParts] = info.stdout.split("	");
  const parents = parentsText.trim().split(/\s+/).filter(Boolean);
  if (info.exitCode !== 0 || !sha2 || parents.length === 0) {
    return { prUrl, reason: "inaccessible_history", detail: "cannot read merge commit" };
  }
  return {
    prNumber: metadata.number,
    prUrl,
    mergeSha: sha2,
    parentSha: parents[0],
    headSha: metadata.headSha ?? (parents.length >= 2 ? parents[1] : sha2),
    mergedAtEpoch: Number(epochText),
    subject: subjectParts.join("	").trim() || metadata.title
  };
}
function isSkippedPr(value) {
  return value.reason !== void 0;
}
function stripDiffPathPrefix(raw) {
  const trimmed = raw.replace(/\t.*$/, "").trim();
  if (trimmed === "/dev/null") return null;
  return trimmed.replace(/^[ab]\//, "");
}
function parseZeroContextDiff(diffText) {
  const entries = [];
  let current = null;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      current = { oldPath: null, newPath: null, hunks: [] };
      entries.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("--- ")) {
      current.oldPath = stripDiffPathPrefix(line.slice(4));
      continue;
    }
    if (line.startsWith("+++ ")) {
      current.newPath = stripDiffPathPrefix(line.slice(4));
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.oldPath = line.slice("rename from ".length).trim();
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.newPath = line.slice("rename to ".length).trim();
      continue;
    }
    const hunk = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunk) {
      const oldStart = Number(hunk[1]);
      const oldCount = hunk[2] === void 0 ? 1 : Number(hunk[2]);
      const newStart = Number(hunk[3]);
      const newCount = hunk[4] === void 0 ? 1 : Number(hunk[4]);
      current.hunks.push({
        old: oldCount > 0 ? { start: oldStart, end: oldStart + oldCount - 1 } : null,
        new: newCount > 0 ? { start: newStart, end: newStart + newCount - 1 } : null
      });
    }
  }
  return entries.filter((entry2) => entry2.oldPath !== null || entry2.newPath !== null);
}
function rangeLineCount(range) {
  return range.end - range.start + 1;
}
function countCoveredLines(range, covered) {
  let count = 0;
  for (const cover of covered) {
    const start = Math.max(range.start, cover.start);
    const end = Math.min(range.end, cover.end);
    if (end >= start) count += end - start + 1;
  }
  return count;
}
var WHITESPACE_DIFF_ARGS = ["-U0", "-w", "--ignore-blank-lines", "--find-renames", "--no-color"];
function buildSubstrate(deps, pr2) {
  const result2 = deps.runGit(["diff", ...WHITESPACE_DIFF_ARGS, pr2.parentSha, pr2.mergeSha]);
  if (result2.exitCode !== 0) return null;
  const files = [];
  for (const entry2 of parseZeroContextDiff(result2.stdout)) {
    if (entry2.hunks.length === 0) continue;
    const path4 = entry2.newPath ?? entry2.oldPath;
    if (!path4) continue;
    files.push({ path: path4, oldPath: entry2.oldPath ?? path4, hunks: entry2.hunks });
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const lineRanges = [];
  let totalLines = 0;
  for (const file of files) {
    for (const hunk of file.hunks) {
      lineRanges.push({
        path: file.path,
        old: hunk.old ? { start: hunk.old.start, end: hunk.old.end, sha: pr2.parentSha } : null,
        new: hunk.new ? { start: hunk.new.start, end: hunk.new.end, sha: pr2.mergeSha } : null
      });
      totalLines += hunk.new ? rangeLineCount(hunk.new) : hunk.old ? rangeLineCount(hunk.old) : 0;
    }
  }
  return { files, lineRanges, totalLines };
}
var LS_TREE_CHUNK = 400;
function blobsAt(deps, sha2, paths) {
  const out = new Map(paths.map((path4) => [path4, null]));
  const unique2 = [...new Set(paths)];
  for (let i = 0; i < unique2.length; i += LS_TREE_CHUNK) {
    const chunk = unique2.slice(i, i + LS_TREE_CHUNK);
    const result2 = deps.runGit(["--literal-pathspecs", "ls-tree", "-z", "--full-tree", sha2, "--", ...chunk]);
    if (result2.exitCode !== 0) continue;
    for (const entry2 of result2.stdout.split("\0")) {
      const tab = entry2.indexOf("	");
      if (tab < 0) continue;
      const oid = entry2.slice(0, tab).split(" ")[2];
      const path4 = entry2.slice(tab + 1);
      if (oid && out.has(path4)) out.set(path4, oid);
    }
  }
  return out;
}
function forwardFate(deps, pr2, substrate, terminalSha) {
  const toFate = (stdout) => {
    const fate = /* @__PURE__ */ new Map();
    for (const entry2 of parseNameStatusOutput(stdout)) {
      fate.set(entry2.previousPath ?? entry2.path, { status: entry2.status, newPath: entry2.path });
    }
    return fate;
  };
  const paths = [...new Set(substrate.files.map((file) => file.path))].sort();
  if (paths.length > 0) {
    const scoped = deps.runGit([
      "--literal-pathspecs",
      "diff",
      "--name-status",
      "--no-renames",
      pr2.mergeSha,
      terminalSha,
      "--",
      ...paths
    ]);
    if (scoped.exitCode !== 0) return null;
    const fate = toFate(scoped.stdout);
    if (![...fate.values()].some((entry2) => entry2.status === "D")) return fate;
  }
  const nameStatus = deps.runGit(["diff", "--name-status", "--find-renames", pr2.mergeSha, terminalSha]);
  if (nameStatus.exitCode !== 0) return null;
  return toFate(nameStatus.stdout);
}
function analyseForward(deps, pr2, substrate, terminalSha, baseBlobs) {
  const fate = forwardFate(deps, pr2, substrate, terminalSha);
  if (!fate) return null;
  const substratePathspec = /* @__PURE__ */ new Set();
  for (const file of substrate.files) {
    substratePathspec.add(file.path);
    const mapped = fate.get(file.path);
    if (mapped && mapped.status !== "D") substratePathspec.add(mapped.newPath);
  }
  const unified = deps.runGit([
    "diff",
    ...WHITESPACE_DIFF_ARGS,
    pr2.mergeSha,
    terminalSha,
    "--",
    ...[...substratePathspec].sort()
  ]);
  if (unified.exitCode !== 0) return null;
  const forwardByOldPath = /* @__PURE__ */ new Map();
  for (const entry2 of parseZeroContextDiff(unified.stdout)) {
    const key = entry2.oldPath ?? entry2.newPath;
    if (!key) continue;
    const ranges = forwardByOldPath.get(key) ?? [];
    for (const hunk of entry2.hunks) {
      if (hunk.old) ranges.push(hunk.old);
    }
    forwardByOldPath.set(key, ranges);
  }
  let survivingLines = 0;
  let rangeFollowup = false;
  let allFilesReverted = substrate.files.length > 0;
  const touchedPaths = /* @__PURE__ */ new Set();
  const mappedPaths = substrate.files.map((file) => {
    const fileFate = fate.get(file.path);
    return fileFate?.status === "D" ? null : fileFate?.newPath ?? file.path;
  });
  const { parent: parentBlobs, merge: mergeBlobs } = baseBlobs();
  const terminalBlobs = blobsAt(deps, terminalSha, mappedPaths.filter((path4) => path4 !== null));
  for (const [index, file] of substrate.files.entries()) {
    const mappedPath = mappedPaths[index];
    const parentBlob = parentBlobs.get(file.oldPath) ?? null;
    const mergeBlob = mergeBlobs.get(file.path) ?? null;
    const terminalBlob = mappedPath ? terminalBlobs.get(mappedPath) ?? null : null;
    const fileReverted = parentBlob !== mergeBlob && terminalBlob === parentBlob;
    if (!fileReverted) allFilesReverted = false;
    touchedPaths.add(file.path);
    if (mappedPath && mappedPath !== file.path) touchedPaths.add(mappedPath);
    const covered = forwardByOldPath.get(file.path) ?? [];
    const fileDeleted = mappedPath === null;
    for (const hunk of file.hunks) {
      if (hunk.new) {
        const total = rangeLineCount(hunk.new);
        const undone = fileDeleted ? total : countCoveredLines(hunk.new, covered);
        survivingLines += total - undone;
        if (undone > 0) rangeFollowup = true;
      } else if (hunk.old) {
        const total = rangeLineCount(hunk.old);
        if (fileReverted) {
          rangeFollowup = true;
        } else {
          survivingLines += total;
        }
      }
    }
  }
  return {
    survivingLines,
    totalLines: substrate.totalLines,
    reverted: allFilesReverted,
    rangeFollowup,
    touchedPaths: [...touchedPaths].sort()
  };
}
var BOT_LOGIN_PATTERN = /(?:\[bot\]|bot|robot)$/i;
function isFollowupReference(ref3, target2) {
  const sameRepo = new RegExp(`^https://github\\.com/${escapeRegExp(target2.owner)}/${escapeRegExp(target2.repo)}/(?:issues|pull)/\\d+`, "i");
  if (!sameRepo.test(ref3.url)) return false;
  if (ref3.sourceAuthorType === "Bot" || ref3.sourceAuthorLogin && BOT_LOGIN_PATTERN.test(ref3.sourceAuthorLogin)) return false;
  if (typeof ref3.sourceBaseRef === "string" && ref3.sourceBaseRef !== target2.integrationBranch) return false;
  return true;
}
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
var AGENT_NAME_PATTERN = /^(?:claude(?: code)?|codex|(?:github )?copilot|devin(?:-ai-integration)?|aider|cursor(?:-agent)?|openhands(?:-agent)?)(?:\[bot\])?$/i;
var AGENT_EMAIL_PATTERN = /@(?:anthropic|openai)\.com$|\bcopilot@users\.noreply\.github\.com$|devin-ai-integration/i;
var AUTOMATION_NAME_PATTERN = /\[bot\]$|(?:^|[\s_-])(?:bot|robot)$|mergebot$|^bors$/i;
var CO_AUTHOR_TRAILER = /^co-authored-by:\s*(.*?)\s*<([^>]*)>/gim;
function classifyIdentity(name, email) {
  if (AGENT_NAME_PATTERN.test(name.trim()) || AGENT_EMAIL_PATTERN.test(email.trim())) return "agent";
  if (AUTOMATION_NAME_PATTERN.test(name.trim())) return "automation";
  return "human";
}
function classifyCommitActor(commit) {
  const author = classifyIdentity(commit.authorName, commit.authorEmail);
  if (author === "agent") return "agent";
  for (const [, name = "", email = ""] of commit.body.matchAll(CO_AUTHOR_TRAILER)) {
    if (classifyIdentity(name, email) === "agent") return "agent";
  }
  return author;
}
function attributeUndoers(deps, pr2, terminalSha, touchedPaths, extraVotes) {
  const votes = new Set(extraVotes);
  if (touchedPaths.length > 0) {
    const result2 = deps.runGit([
      "log",
      "--no-merges",
      "--pretty=format:%H%x1f%an%x1f%ae%x1f%B%x1e",
      `${pr2.landedSha ?? pr2.mergeSha}..${terminalSha}`,
      "--",
      ...touchedPaths
    ]);
    if (result2.exitCode === 0) {
      for (const record of result2.stdout.split("")) {
        if (!record.trim()) continue;
        const [, authorName = "", authorEmail = "", body = ""] = record.split("");
        const actor = classifyCommitActor({ authorName, authorEmail, body });
        if (actor !== "automation") votes.add(actor);
      }
    }
  }
  if (votes.size === 1) return [...votes][0];
  return null;
}
var ISSUE_KEY_PATTERN = /\b[A-Z][A-Z0-9]+-\d+\b/g;
var NON_TASK_KEY_PREFIXES = /* @__PURE__ */ new Set([
  "CVE",
  "CWE",
  "GHSA",
  "PEP",
  "RFC",
  "ISO",
  "UTF",
  "SHA",
  "MD",
  "HTTP",
  "TLS",
  "SSL",
  "ECMA",
  "ES",
  "IEEE",
  "POSIX",
  "UCS",
  "WCAG",
  "FIPS",
  "NIST"
]);
function extractIssueKeys(text) {
  return new Set((text.match(ISSUE_KEY_PATTERN) ?? []).filter((key) => !NON_TASK_KEY_PREFIXES.has(key.slice(0, key.lastIndexOf("-")))));
}
var redispatchIndexes = /* @__PURE__ */ new WeakMap();
function redispatchIndex(all) {
  let index = redispatchIndexes.get(all);
  if (!index) {
    index = /* @__PURE__ */ new Map();
    for (const other of all) {
      for (const key of extractIssueKeys(other.subject)) {
        const list = index.get(key) ?? [];
        list.push({ epoch: other.mergedAtEpoch, mergeSha: other.mergeSha });
        index.set(key, list);
      }
    }
    redispatchIndexes.set(all, index);
  }
  return index;
}
function hasTaskRedispatch(pr2, all, cutoffEpoch, keys = extractIssueKeys(pr2.subject)) {
  if (keys.size === 0) return false;
  const index = redispatchIndex(all);
  return [...keys].some(
    (key) => (index.get(key) ?? []).some(
      (other) => other.mergeSha !== pr2.mergeSha && other.epoch > pr2.mergedAtEpoch && other.epoch <= cutoffEpoch
    )
  );
}
var REASON_CODE_ORDER = [
  "exact_revert",
  "line_range_followup",
  "linked_issue_or_pr",
  "pre_merge_human_edit",
  "task_redispatch",
  "substantial_rewrite",
  "no_evidence"
];
function missingLabel(pr2, target2, deps, horizon3, reason, options = {}) {
  return buildArbiterSurvivalLabel({
    prUrl: pr2.prUrl,
    horizon_days: horizon3,
    label_provenance: "harvested",
    line_ranges: options.lineRanges ?? [],
    outcome: {
      survived: null,
      survival_ratio: null,
      reverted: null,
      undone_by: null,
      followup: null,
      reason_codes: [reason]
    },
    envelope: {
      labeller_version: SURVIVAL_LABELLER_VERSION,
      normalization_version: SURVIVAL_NORMALIZATION_VERSION,
      pr_head_sha: pr2.headSha,
      merge_sha: pr2.mergeSha,
      horizon_terminal_sha: options.terminalSha ?? pr2.mergeSha,
      integration_branch: target2.integrationBranch,
      integration_mode: target2.integrationMode ?? "promotion",
      computed_at: deps.now().toISOString()
    }
  });
}
function buildHorizonTerminalIndex(deps, branch) {
  const result2 = deps.runGit(["log", "--first-parent", "--pretty=format:%H %ct", branch]);
  if (result2.exitCode !== 0) return null;
  const shas = [];
  const prefixMin = [];
  let min = Number.POSITIVE_INFINITY;
  for (const line of result2.stdout.split("\n")) {
    const [sha2, ct] = line.split(" ");
    const epoch = Number(ct);
    if (!sha2 || !Number.isFinite(epoch)) continue;
    min = Math.min(min, epoch);
    shas.push(sha2);
    prefixMin.push(min);
  }
  return { shas, prefixMin };
}
function lookupHorizonTerminal(index, cutoffEpoch) {
  let lo = 0;
  let hi = index.prefixMin.length;
  while (lo < hi) {
    const mid = lo + hi >> 1;
    if (index.prefixMin[mid] <= cutoffEpoch) hi = mid;
    else lo = mid + 1;
  }
  return index.shas[lo] ?? null;
}
function resolveHorizonTerminal(deps, target2, cutoffEpoch, index) {
  if (index) return lookupHorizonTerminal(index, cutoffEpoch);
  const cutoffIso = new Date(cutoffEpoch * 1e3).toISOString().replace(/\.\d{3}Z$/, "Z");
  const result2 = deps.runGit([
    "log",
    "--first-parent",
    "--max-count=1",
    `--until=${cutoffIso}`,
    "--pretty=format:%H",
    target2.integrationBranch
  ]);
  if (result2.exitCode !== 0) return null;
  return result2.stdout.trim() || null;
}
function labelMergedPr(target2, deps, pr2, options = {}) {
  assertIntegrationBranch(target2);
  const horizons = options.horizons ?? HORIZONS;
  const nowEpoch = Math.floor(deps.now().getTime() / 1e3);
  const substrate = buildSubstrate(deps, pr2);
  let base = null;
  const baseBlobs = () => base ??= {
    parent: blobsAt(deps, pr2.parentSha, substrate?.files.map((file) => file.oldPath) ?? []),
    merge: blobsAt(deps, pr2.mergeSha, substrate?.files.map((file) => file.path) ?? [])
  };
  let crossReferences = null;
  const linkedReferencesAt = (cutoffEpoch) => {
    if (options.includeLinkedReferences === false) return false;
    if (crossReferences === null) {
      try {
        crossReferences = deps.github.listCrossReferences(pr2.prNumber);
      } catch (error) {
        deps.onDiagnostic?.(`cross-reference lookup failed for #${pr2.prNumber}: ${String(error)}`);
        crossReferences = [];
      }
    }
    return crossReferences.some(
      (ref3) => ref3.createdAtEpoch > pr2.mergedAtEpoch && ref3.createdAtEpoch <= cutoffEpoch && isFollowupReference(ref3, target2)
    );
  };
  const issueKeys = extractIssueKeys(pr2.subject);
  const labels = [];
  for (const horizon3 of horizons) {
    const cutoffEpoch = pr2.mergedAtEpoch + horizon3 * DAY_SECONDS;
    if (cutoffEpoch > nowEpoch) {
      labels.push(missingLabel(pr2, target2, deps, horizon3, "missing_horizon", {
        lineRanges: substrate?.lineRanges
      }));
      continue;
    }
    if (!substrate) {
      labels.push(missingLabel(pr2, target2, deps, horizon3, "inaccessible_history"));
      continue;
    }
    if (substrate.totalLines === 0) {
      labels.push(missingLabel(pr2, target2, deps, horizon3, "insufficient_line_range_substrate"));
      continue;
    }
    const terminalSha = resolveHorizonTerminal(deps, target2, cutoffEpoch, options.horizonTerminalIndex);
    if (!terminalSha) {
      labels.push(missingLabel(pr2, target2, deps, horizon3, "inaccessible_history", {
        lineRanges: substrate.lineRanges
      }));
      continue;
    }
    const analysis = analyseForward(deps, pr2, substrate, terminalSha, baseBlobs);
    if (!analysis) {
      labels.push(missingLabel(pr2, target2, deps, horizon3, "inaccessible_history", {
        terminalSha,
        lineRanges: substrate.lineRanges
      }));
      continue;
    }
    const survivalRatio = analysis.totalLines === 0 ? 1 : analysis.survivingLines / analysis.totalLines;
    const linked = linkedReferencesAt(cutoffEpoch);
    const redispatched = options.allMergedPrs !== void 0 && hasTaskRedispatch(pr2, options.allMergedPrs, cutoffEpoch, issueKeys);
    const preMergeHumanEdit = options.preMergeHumanEdit === true;
    const followup = analysis.rangeFollowup || linked || redispatched || preMergeHumanEdit;
    const survived = !(analysis.reverted || followup);
    const undoneBy = analysis.rangeFollowup || analysis.reverted || preMergeHumanEdit ? attributeUndoers(
      deps,
      pr2,
      terminalSha,
      analysis.rangeFollowup || analysis.reverted ? analysis.touchedPaths : [],
      preMergeHumanEdit ? ["human"] : []
    ) : null;
    const codes = /* @__PURE__ */ new Set();
    if (analysis.reverted) codes.add("exact_revert");
    if (analysis.rangeFollowup) codes.add("line_range_followup");
    if (linked) codes.add("linked_issue_or_pr");
    if (preMergeHumanEdit) codes.add("pre_merge_human_edit");
    if (redispatched) codes.add("task_redispatch");
    if (!analysis.reverted && survivalRatio < SUBSTANTIAL_REWRITE_THRESHOLD) {
      codes.add("substantial_rewrite");
    }
    if (codes.size === 0) codes.add("no_evidence");
    labels.push(buildArbiterSurvivalLabel({
      prUrl: pr2.prUrl,
      horizon_days: horizon3,
      label_provenance: "harvested",
      line_ranges: substrate.lineRanges,
      outcome: {
        survived,
        survival_ratio: survivalRatio,
        reverted: analysis.reverted,
        undone_by: undoneBy,
        followup,
        reason_codes: REASON_CODE_ORDER.filter((code) => codes.has(code))
      },
      envelope: {
        labeller_version: SURVIVAL_LABELLER_VERSION,
        normalization_version: SURVIVAL_NORMALIZATION_VERSION,
        pr_head_sha: pr2.headSha,
        merge_sha: pr2.mergeSha,
        horizon_terminal_sha: terminalSha,
        integration_branch: target2.integrationBranch,
        integration_mode: target2.integrationMode ?? "promotion",
        computed_at: deps.now().toISOString()
      }
    }));
  }
  return labels;
}
function summarizeLabels(repo, labels) {
  const horizons = {};
  for (const label2 of labels) {
    const key = String(label2.horizon_days);
    const bucket = horizons[key] ?? {
      rows: 0,
      missing: 0,
      survived: 0,
      followup: 0,
      substantially_rewritten: 0,
      reverted: 0,
      survival_rate: null
    };
    bucket.rows += 1;
    const outcome2 = label2.outcome.report_outcome;
    if (outcome2 === null) bucket.missing += 1;
    else bucket[outcome2] += 1;
    horizons[key] = bucket;
  }
  for (const bucket of Object.values(horizons)) {
    const labelled = bucket.rows - bucket.missing;
    bucket.survival_rate = labelled > 0 ? bucket.survived / labelled : null;
  }
  return { repo, totalRows: labels.length, horizons };
}

// src/contract.ts
var LABELS_MAJOR = ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION.split(".")[0];
var SCAN_CONTRACT = Object.freeze({
  candidateFeatures: CANDIDATE_FEATURES_SCHEMA_VERSION,
  labels: `arbiter_survival_label/v${LABELS_MAJOR}`,
  labellerVersion: SURVIVAL_LABELLER_VERSION,
  normalizationVersion: SURVIVAL_NORMALIZATION_VERSION
});
function scanContractVersion() {
  return `${SCAN_CONTRACT.candidateFeatures}:${SCAN_CONTRACT.labels}`;
}

// src/default-deps.ts
var ScanUpstreamError = class extends Error {
  name = "ScanUpstreamError";
};
function classifyUpstreamFailure(result2) {
  const stderr = result2.stderr;
  if (result2.failed) {
    return "gh executable not found; install GitHub CLI or run with --offline";
  }
  if (/HTTP 401|authentication|not logged in|GH_TOKEN|GITHUB_TOKEN/i.test(stderr)) {
    return "GitHub authentication failed";
  }
  if (/rate limit/i.test(stderr)) {
    const reset = stderr.match(/resets? at ([0-9TZ:.+-]+)/i);
    return reset ? `GitHub rate limit exceeded; resets at ${reset[1]}` : "GitHub rate limit exceeded";
  }
  if (/HTTP 403/i.test(stderr)) {
    return "GitHub authorization failed (HTTP 403)";
  }
  if (/HTTP 404|could not resolve|no pull requests found|not found/i.test(stderr)) {
    return "GitHub resource not found";
  }
  if (result2.exitCode === -1 || /timed? ?out|ETIMEDOUT/i.test(stderr)) {
    return "GitHub request timed out";
  }
  return `GitHub request failed (gh exit ${result2.exitCode})`;
}
var isRateLimited = (stderr) => /rate limit|HTTP 429/i.test(stderr);
var SECONDARY_LIMIT_WAIT_MS = 6e4;
function ghRateLimitResetMs(env) {
  const result2 = execArgvCommand("gh", ["api", "rate_limit"], { env });
  if (result2.exitCode !== 0) return null;
  try {
    const resources = JSON.parse(result2.stdout).resources ?? {};
    const exhausted = Object.values(resources).filter((r) => r.remaining === 0 && typeof r.reset === "number");
    return exhausted.length ? Math.max(...exhausted.map((r) => r.reset * 1e3)) : null;
  } catch {
    return null;
  }
}
function withRateLimitWait(run, wait, env) {
  if (!wait) return run;
  const sleep = wait.sleep ?? ((ms2) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms2));
  const nowMs = wait.nowMs ?? Date.now;
  const resetAtMs = wait.resetAtMs ?? (() => ghRateLimitResetMs(env));
  let waited = 0;
  return (args) => {
    for (; ; ) {
      const result2 = run(args);
      if (result2.exitCode === 0 || !isRateLimited(result2.stderr) || waited >= wait.maxWaitMs) return result2;
      const reset = resetAtMs();
      const ms2 = Math.min(wait.maxWaitMs - waited, reset === null ? SECONDARY_LIMIT_WAIT_MS : Math.max(0, reset - nowMs()) + 5e3);
      wait.onWait?.(ms2);
      sleep(ms2);
      waited += ms2;
    }
  };
}
var CROSS_REFERENCE_LIMIT = 100;
var CROSS_REFERENCE_MAX_PAGES = 50;
function createDefaultDeps(target2, options = {}) {
  const env = target2.token ? { ...process.env, GH_TOKEN: target2.token } : process.env;
  const strict = options.strictUpstream === true;
  const runGit3 = (args) => execArgvCommand("git", ["-C", target2.repoDir, ...args], {
    env,
    maxBuffer: GIT_OUTPUT_MAX_BUFFER
  });
  const runGh = withRateLimitWait(
    options.runGh ?? ((args) => execArgvCommand("gh", [...args], { env, cwd: target2.repoDir })),
    options.rateLimitWait,
    env
  );
  const github = {
    getPrMetadata(prUrl) {
      const result2 = runGh([
        "pr",
        "view",
        prUrl,
        "--json",
        "number,title,state,mergedAt,mergeCommit,headRefOid"
      ]);
      if (result2.exitCode !== 0) {
        if (strict) throw new ScanUpstreamError(classifyUpstreamFailure(result2));
        return null;
      }
      try {
        const parsed = JSON.parse(result2.stdout);
        if (typeof parsed.number !== "number") return null;
        return {
          number: parsed.number,
          title: parsed.title ?? "",
          state: parsed.state ?? "",
          mergedAt: parsed.mergedAt ?? null,
          mergeCommitSha: parsed.mergeCommit?.oid ?? null,
          headSha: parsed.headRefOid ?? null
        };
      } catch {
        return null;
      }
    },
    listCrossReferences(prNumber) {
      const refs = [];
      for (let page = 1; page <= CROSS_REFERENCE_MAX_PAGES && refs.length < CROSS_REFERENCE_LIMIT; page++) {
        const result2 = runGh([
          "api",
          `repos/${target2.owner}/${target2.repo}/issues/${prNumber}/timeline?per_page=100${page > 1 ? `&page=${page}` : ""}`,
          "-H",
          "Accept: application/vnd.github+json"
        ]);
        if (result2.exitCode !== 0) {
          return [];
        }
        let events17;
        try {
          events17 = JSON.parse(result2.stdout);
          if (!Array.isArray(events17)) return [];
        } catch {
          return [];
        }
        refs.push(...events17.filter((event17) => event17.event === "cross-referenced" && event17.created_at).map((event17) => ({
          createdAtEpoch: Math.floor(Date.parse(event17.created_at) / 1e3),
          url: event17.source?.issue?.html_url ?? "",
          // The timeline does not carry a referencing PR's base branch; sourceBaseRef stays unknown.
          sourceAuthorLogin: event17.source?.issue?.user?.login ?? null,
          sourceAuthorType: event17.source?.issue?.user?.type ?? null
        })).filter((ref3) => Number.isFinite(ref3.createdAtEpoch)));
        if (events17.length < 100) break;
      }
      return refs.slice(0, CROSS_REFERENCE_LIMIT);
    }
  };
  return { runGit: runGit3, github, now: options.now ?? (() => /* @__PURE__ */ new Date()) };
}
function createOfflineGitHubClient() {
  return {
    getPrMetadata: () => null,
    listCrossReferences: () => []
  };
}
var GATEWAY_ERROR = /HTTP 50[234]/i;
var GATEWAY_RETRY_WAITS_MS = [2e3, 1e4, 3e4];
function withGatewayRetry(run, sleep = (ms2) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms2)) {
  return (args) => {
    for (let attempt2 = 0; ; attempt2++) {
      const result2 = run(args);
      const wait = GATEWAY_RETRY_WAITS_MS[attempt2];
      if (result2.exitCode === 0 || wait === void 0 || !GATEWAY_ERROR.test(result2.stderr)) return result2;
      sleep(wait);
    }
  };
}
function createDefaultScanGitHubClient(target2, options = {}) {
  const env = target2.token ? { ...process.env, GH_TOKEN: target2.token } : process.env;
  const runGh = withGatewayRetry(
    withRateLimitWait(
      options.runGh ?? ((args) => execArgvCommand("gh", [...args], { env, cwd: target2.repoDir, maxBuffer: 16 * 1024 * 1024 })),
      options.rateLimitWait,
      env
    ),
    options.gatewaySleep
  );
  const fail2 = (result2) => {
    throw new ScanUpstreamError(classifyUpstreamFailure(result2));
  };
  const api = (path4) => {
    const result2 = runGh(["api", path4, "-H", "Accept: application/vnd.github+json"]);
    if (result2.exitCode !== 0) {
      if (/HTTP 404/i.test(result2.stderr)) return "";
      return fail2(result2);
    }
    return result2.stdout;
  };
  const parse = (text) => {
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      throw new ScanUpstreamError("GitHub returned malformed JSON");
    }
  };
  const toPull = (raw) => {
    if (!raw) return null;
    if (!raw.number || !raw.head?.ref || !raw.head.sha) return null;
    return { number: raw.number, title: raw.title ?? "", body: raw.body ?? null, authorLogin: raw.user?.login ?? null, authorType: raw.user?.type ?? null, headRef: raw.head.ref, headSha: raw.head.sha, labels: (raw.labels ?? []).flatMap((label2) => label2.name ? [label2.name] : []), mergedAt: raw.merged_at ?? null };
  };
  const pullViaGraphql = (number) => {
    const query = "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){number title body author{login __typename} headRefName headRefOid labels(first:100){nodes{name}} mergedAt}}}";
    const result2 = runGh(["api", "graphql", "-f", `query=${query}`, "-f", `o=${target2.owner}`, "-f", `r=${target2.repo}`, "-F", `n=${number}`]);
    if (result2.exitCode !== 0) return fail2(result2);
    const pr2 = parse(result2.stdout)?.data?.repository?.pullRequest;
    if (!pr2) return null;
    return toPull({
      ...pr2.number !== void 0 ? { number: pr2.number } : {},
      ...pr2.title !== void 0 ? { title: pr2.title } : {},
      body: pr2.body ?? null,
      user: pr2.author ? { ...pr2.author.login !== void 0 ? { login: pr2.author.login } : {}, ...pr2.author.__typename !== void 0 ? { type: pr2.author.__typename } : {} } : null,
      head: { ...pr2.headRefName !== void 0 ? { ref: pr2.headRefName } : {}, ...pr2.headRefOid !== void 0 ? { sha: pr2.headRefOid } : {} },
      labels: pr2.labels?.nodes ?? [],
      merged_at: pr2.mergedAt ?? null
    });
  };
  return {
    graphql(query, variables) {
      const args = ["api", "graphql", "-f", `query=${query}`];
      for (const [key, value] of Object.entries(variables)) {
        if (value !== null) args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
      }
      const result2 = runGh(args);
      const partial = (() => {
        try {
          return result2.stdout ? JSON.parse(result2.stdout) : null;
        } catch {
          return null;
        }
      })();
      if (partial?.data && partial.errors?.length && partial.errors.every((error) => error.type === "NOT_FOUND")) return partial.data;
      if (result2.exitCode !== 0) return fail2(result2);
      const response = parse(result2.stdout);
      if (!response?.data || response.errors?.length) throw new ScanUpstreamError("GitHub historical evidence is unavailable");
      return response.data;
    },
    async getRepo() {
      await Promise.resolve();
      const repo = parse(api(`repos/${target2.owner}/${target2.repo}`));
      if (!repo?.default_branch) throw new ScanUpstreamError("GitHub repository metadata is unavailable");
      return { defaultBranch: repo.default_branch, private: repo.private === true, databaseId: typeof repo.id === "number" && Number.isSafeInteger(repo.id) && repo.id > 0 ? repo.id : null };
    },
    async getPullRequest(number) {
      await Promise.resolve();
      const result2 = runGh(["api", `repos/${target2.owner}/${target2.repo}/pulls/${number}`, "-H", "Accept: application/vnd.github+json"]);
      if (result2.exitCode !== 0) {
        if (/HTTP 404/i.test(result2.stderr)) return null;
        if (/HTTP 422/i.test(result2.stderr) && /too many files/i.test(result2.stderr)) return pullViaGraphql(number);
        return fail2(result2);
      }
      return toPull(parse(result2.stdout));
    },
    async listPullCommits(number) {
      await Promise.resolve();
      const messages = [];
      for (let page = 1; page <= 100; page++) {
        const commits = parse(api(`repos/${target2.owner}/${target2.repo}/pulls/${number}/commits?per_page=100&page=${page}`)) ?? [];
        messages.push(...commits.flatMap((commit) => commit.commit?.message ? [commit.commit.message] : []));
        if (commits.length < 100) break;
      }
      return messages;
    },
    async getCheckConclusion(sha2) {
      await Promise.resolve();
      const checks = parse(api(`repos/${target2.owner}/${target2.repo}/commits/${sha2}/check-runs?per_page=100`));
      const conclusions = (checks?.check_runs ?? []).map((check) => check.conclusion).filter((x) => typeof x === "string");
      if (!conclusions.length) return "none";
      if (conclusions.some((x) => x === "failure" || x === "timed_out" || x === "action_required")) return "failure";
      if (conclusions.every((x) => x === "success")) return "success";
      return "neutral";
    }
  };
}

// src/inputs.ts
var ScanInputError = class extends Error {
  name = "ScanInputError";
};
function validateRepoDir(value) {
  if (!value || !value.trim()) {
    throw new ScanInputError("--repo is required");
  }
  return value;
}
function validateIntegrationMode(value) {
  if (value === void 0 || value === "promotion") return "promotion";
  if (value === "direct") return "direct";
  throw new ScanInputError("--integration-mode must be promotion or direct");
}
function validateIntegrationBranch(value, mode = "promotion") {
  if (!value || !value.trim()) {
    throw new ScanInputError("--integration-branch is required");
  }
  if (value === "main" && mode !== "direct") {
    throw new ScanInputError("integration branch main requires --integration-mode direct (S2 v1.1.0): main is only safe to walk when PRs merge into it directly");
  }
  return value;
}
function validatePrNumber(value) {
  if (value === void 0 || value === "") {
    throw new ScanInputError("--pr is required");
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || !/^\d+$/.test(String(value).trim())) {
    throw new ScanInputError("--pr must be a positive integer");
  }
  return parsed;
}
function validateGithubRepo(value) {
  if (value === void 0 || value === "") return void 0;
  const match = value.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match) {
    throw new ScanInputError("--github-repo must be in owner/name form");
  }
  return { owner: match[1], repo: match[2] };
}
function validatePrUrl(value) {
  if (value === void 0 || value === "") return void 0;
  if (!/^https?:\/\/\S+\/pull\/\d+\b/.test(value)) {
    throw new ScanInputError("--pr-url must be a full PR URL (https://\u2026/pull/<n>)");
  }
  return value;
}
function validateAsOf(value) {
  if (value === void 0 || value === "") return void 0;
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2}))?$/.test(value)) {
    throw new ScanInputError("--as-of must be an ISO-8601 timestamp (e.g., 2026-03-01 or 2026-03-01T00:00:00Z)");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ScanInputError("--as-of must be an ISO-8601 timestamp");
  }
  return parsed;
}
function validateHorizons(value) {
  if (value === void 0 || value === "") return [...HORIZONS];
  const parsed = value.split(",").map((part) => Number(part.trim()));
  const invalid = parsed.filter((entry2) => !HORIZONS.includes(entry2));
  if (invalid.length > 0) {
    throw new ScanInputError(
      `invalid horizons ${invalid.join(", ")}: allowed values are ${HORIZONS.join(", ")}`
    );
  }
  return parsed;
}
function validateMaxPrs(value) {
  if (value === void 0 || value === "") return 1e3;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ScanInputError("--max-prs must be a positive integer");
  }
  return parsed;
}
function validateTokenEnvName(value) {
  if (value === void 0 || value === "") return "GITHUB_TOKEN";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new ScanInputError("--token-env must name an environment variable");
  }
  return value;
}

// src/serialize.ts
function serializeCandidateFeatures(features) {
  return `${JSON.stringify(features, collectKeysSorted(features), 2)}
`;
}
function collectKeysSorted(value) {
  const keys = /* @__PURE__ */ new Set();
  const visit = (node) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const [key, child] of Object.entries(node)) {
        keys.add(key);
        visit(child);
      }
    }
  };
  visit(value);
  return [...keys].sort();
}
function serializeSurvivalLabels(labels) {
  if (labels.length === 0) return "";
  return labels.map((label2) => `${JSON.stringify(label2)}
`).join("");
}
function sortMergedPrsForEmission(prs) {
  return [...prs].sort((a, b) => a.mergedAtEpoch - b.mergedAtEpoch || a.prNumber - b.prNumber);
}

// src/shadow/cli.ts
import { existsSync as existsSync3, statSync as statSync3 } from "node:fs";
import { resolve as resolve3 } from "node:path";
import { parseArgs } from "node:util";

// src/shadow/errors.ts
var ShadowError = class extends Error {
  code;
  constructor(code, message) {
    super(message || code);
    this.name = "ShadowError";
    this.code = code;
  }
};

// src/shadow/scorer.ts
var BASELINE_V0_WEIGHTS = Object.freeze({
  baseZ: 2,
  locPenalty: 0.35,
  locSaturation: 2e3,
  filePenalty: 0.25,
  fileSaturation: 50,
  testBonus: 0.4,
  uncertainPenalty: 0.5,
  typeErrorPenalty: 0.3,
  typeErrorSaturation: 20,
  lintErrorPenalty: 0.3,
  lintErrorSaturation: 50,
  buildFailPenalty: 0.6,
  complexityDeltaPenalty: 0.2,
  complexityDeltaSaturation: 50,
  changeRequestsPenalty: 0.15,
  changeRequestsSaturation: 5,
  reviewRoundsPenalty: 0.05,
  reviewRoundsSaturation: 10
});
var NULL_STATIC_FEATURES = Object.freeze({
  type_errors: null,
  lint_errors: null,
  build_ok: null,
  complexity_delta: null,
  build_evidence: null,
  complexity_metric: null
});
function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}
function logistic(z) {
  return 1 / (1 + Math.exp(-z));
}
function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}
var BASELINE_V0 = Object.freeze({
  id: "baseline-v0",
  version: "0.1.0",
  score(features) {
    const w = BASELINE_V0_WEIGHTS;
    let z = w.baseZ;
    const locTouched = features.loc_touched ?? 0;
    z -= w.locPenalty * Math.log2(1 + locTouched) / Math.log2(1 + w.locSaturation) * 4;
    const filesTouched = features.files_touched ?? 0;
    z -= w.filePenalty * Math.min(filesTouched, w.fileSaturation) / w.fileSaturation * 4;
    if (features.tests_changed) {
      z += w.testBonus;
    }
    if (features.diff_uncertain) {
      z -= w.uncertainPenalty;
    }
    const typeErrors = features.type_errors ?? 0;
    z -= w.typeErrorPenalty * Math.min(typeErrors, w.typeErrorSaturation) / w.typeErrorSaturation;
    const lintErrors = features.lint_errors ?? 0;
    z -= w.lintErrorPenalty * Math.min(lintErrors, w.lintErrorSaturation) / w.lintErrorSaturation;
    if (features.build_ok === false) {
      z -= w.buildFailPenalty;
    }
    const complexityDelta2 = features.complexity_delta ?? 0;
    z -= w.complexityDeltaPenalty * clamp(complexityDelta2, 0, w.complexityDeltaSaturation) / w.complexityDeltaSaturation;
    const changeRequests = features.change_requests ?? 0;
    z -= w.changeRequestsPenalty * Math.min(changeRequests, w.changeRequestsSaturation);
    const reviewRounds = features.review_rounds ?? 0;
    z -= w.reviewRoundsPenalty * Math.min(reviewRounds, w.reviewRoundsSaturation);
    const rawScore = logistic(z);
    const clamped = clamp(rawScore, 0, 1);
    return round6(clamped);
  }
});

// src/shadow/score.ts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as join4 } from "node:path";

// src/shadow/discover.ts
var EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
function isAncestor(runGit3, sha2, ref3) {
  try {
    const result2 = runGit3(["merge-base", "--is-ancestor", sha2, ref3]);
    return result2.exitCode === 0;
  } catch {
    return false;
  }
}
function discoverMerges(opts) {
  const { runGit: runGit3, ref: ref3, cursor, bootstrapDays, now, maxPrs } = opts;
  const merges = [];
  let cursorReset = false;
  let useBootstrapWindow = cursor === null;
  if (cursor !== null && !isAncestor(runGit3, cursor, ref3)) {
    cursorReset = true;
    useBootstrapWindow = true;
  }
  const cutoffEpoch = Math.floor(now().getTime() / 1e3) - bootstrapDays * 86400;
  const format = "%H%x09%P%x09%ct%x09%s";
  const sinceArgs = cutoffEpoch > 0 ? [`--since=${new Date(cutoffEpoch * 1e3).toISOString()}`] : [];
  const args = useBootstrapWindow ? ["log", "--first-parent", "--reverse", `--pretty=format:${format}`, ...sinceArgs, ref3] : ["log", "--first-parent", "--reverse", `--pretty=format:${format}`, `${cursor}..${ref3}`];
  const result2 = runGit3(args);
  if (result2.exitCode !== 0) {
    throw new ShadowError("NOT_A_GIT_REPO");
  }
  for (const line of result2.stdout.split("\n")) {
    if (!line.trim()) continue;
    const [mergeSha, parentsText = "", epochText = "", ...subjectParts] = line.split("	");
    if (!mergeSha || !/^[0-9a-f]{40}$/.test(mergeSha)) continue;
    const mergedAtEpoch = Number.parseInt(epochText, 10);
    if (!Number.isFinite(mergedAtEpoch)) continue;
    if (useBootstrapWindow && mergedAtEpoch < cutoffEpoch) continue;
    const parents = parentsText.trim().split(/\s+/).filter(Boolean);
    const parentSha = parents[0] ?? EMPTY_TREE_SHA;
    const subject = subjectParts.join("	");
    const prNumber = extractPrNumber(subject);
    merges.push({ mergeSha, parentSha, mergedAtEpoch, prNumber });
    if (merges.length >= maxPrs) break;
  }
  return { merges, cursorReset };
}

// src/shadow/store.ts
import * as fs from "node:fs";
import * as path from "node:path";
function ensureWritableDataDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    const probe = path.join(dir, `.probe-${process.pid}-${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(probe, "");
    fs.unlinkSync(probe);
  } catch {
    throw new ShadowError("DATA_DIR_UNWRITABLE");
  }
}
function writeFileAtomic(file, content) {
  const tempFile = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  let fd = null;
  try {
    fd = fs.openSync(tempFile, "w");
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tempFile, file);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
      }
    }
    try {
      fs.unlinkSync(tempFile);
    } catch {
    }
    throw error;
  }
}
function readJsonl(file, validate) {
  const rows = [];
  let malformed = 0;
  if (!fs.existsSync(file)) {
    return { rows, malformed };
  }
  try {
    const content = fs.readFileSync(file, "utf-8");
    const lines = content.split("\n").filter((line) => line.length > 0);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        const result2 = validate(parsed);
        if (result2.ok && result2.value) {
          rows.push(result2.value);
        } else {
          malformed++;
        }
      } catch {
        malformed++;
      }
    }
  } catch {
  }
  return { rows, malformed };
}
function appendJsonl(file, rows, validate) {
  for (const row of rows) {
    const result2 = validate(row);
    if (!result2.ok) {
      throw new ShadowError("INVALID_ROW");
    }
  }
  if (rows.length === 0) {
    return;
  }
  let existingContent = "";
  if (fs.existsSync(file)) {
    existingContent = fs.readFileSync(file, "utf-8");
  }
  const newLines = rows.map((row) => JSON.stringify(row));
  const trimmed = existingContent.length > 0 && !existingContent.endsWith("\n") ? `${existingContent}
` : existingContent;
  const newContent = `${trimmed}${newLines.join("\n")}
`;
  writeFileAtomic(file, newContent);
}
function readState(dir, repo, scorerId, scorerVersion) {
  const stateFile = path.join(dir, "state.json");
  if (!fs.existsSync(stateFile)) {
    return {
      state: initialShadowState(repo, scorerId, scorerVersion),
      corrupt: false
    };
  }
  try {
    const content = fs.readFileSync(stateFile, "utf-8");
    const parsed = JSON.parse(content);
    const result2 = validateShadowState(parsed);
    if (result2.ok) {
      return { state: result2.value, corrupt: false };
    } else {
      return {
        state: {
          ...initialShadowState(repo, scorerId, scorerVersion),
          last_run_status: "error",
          last_error_code: "STATE_CORRUPT"
        },
        corrupt: true
      };
    }
  } catch {
    return {
      state: {
        ...initialShadowState(repo, scorerId, scorerVersion),
        last_run_status: "error",
        last_error_code: "STATE_CORRUPT"
      },
      corrupt: true
    };
  }
}
function writeState(dir, state2) {
  const stateFile = path.join(dir, "state.json");
  const result2 = validateShadowState(state2);
  if (!result2.ok) {
    throw new ShadowError("INVALID_ROW");
  }
  writeFileAtomic(stateFile, JSON.stringify(state2, null, 2));
}
function writeReport(dir, date2, serialized) {
  const reportsDir = path.join(dir, "reports");
  fs.mkdirSync(reportsDir, { recursive: true });
  writeFileAtomic(path.join(reportsDir, `${date2}.json`), serialized);
}

// src/shadow/score.ts
function defaultMakeGitRunner(dir) {
  return (args) => execArgvCommand("git", ["-C", dir, ...args], { maxBuffer: GIT_OUTPUT_MAX_BUFFER });
}
function runShadowScore(opts) {
  const {
    dataDir,
    repo,
    integrationBranch,
    threshold,
    bootstrapDays,
    maxPrs,
    runGit: runGit3,
    now,
    log,
    scorer = BASELINE_V0,
    makeGitRunner: makeGitRunner2 = defaultMakeGitRunner,
    extract = extractCandidateFeatures
  } = opts;
  ensureWritableDataDir(dataDir);
  const { state: oldState, corrupt } = readState(dataDir, repo, scorer.id, scorer.version);
  const cursorBefore = oldState.last_seen_merge_sha;
  const scoresFile = join4(dataDir, "scores.jsonl");
  const existing = readJsonl(scoresFile, validateShadowScoreRow);
  const existingMergeShas = new Set(existing.rows.map((r) => r.merge_sha));
  let cursorAfter = cursorBefore;
  let scored = 0;
  let skipped = 0;
  let status = "ok";
  let lastError = null;
  let cursorReset = false;
  try {
    const discovered = discoverMerges({
      runGit: runGit3,
      ref: integrationBranch,
      cursor: cursorBefore,
      bootstrapDays,
      now,
      maxPrs
    });
    cursorReset = discovered.cursorReset;
    const rows = [];
    if (discovered.merges.length > 0) {
      runGit3(["worktree", "prune"]);
      const worktreeDir = mkdtempSync(join4(tmpdir(), "hokusai-shadow-"));
      const added = runGit3([
        "worktree",
        "add",
        "--detach",
        "--no-checkout",
        "--force",
        worktreeDir
      ]);
      if (added.exitCode !== 0) {
        throw new ShadowError("EXTRACT_FAILED");
      }
      const runWorktreeGit = makeGitRunner2(worktreeDir);
      try {
        for (const merge of discovered.merges) {
          if (existingMergeShas.has(merge.mergeSha)) {
            skipped++;
            cursorAfter = merge.mergeSha;
            continue;
          }
          try {
            const moved = runWorktreeGit(["update-ref", "--no-deref", "HEAD", merge.mergeSha]);
            if (moved.exitCode !== 0) {
              throw new ShadowError("EXTRACT_FAILED");
            }
            const features = extract({
              checkoutDir: worktreeDir,
              // The extractor stringifies this; offline mode never sends it
              // anywhere. Non-PR merges fall back to the SHA.
              prNumber: merge.prNumber ?? merge.mergeSha,
              baseRef: merge.parentSha,
              offline: true,
              staticFeatures: NULL_STATIC_FEATURES
            });
            const score = scorer.score(features);
            const row = {
              schema_version: "arbiter_shadow_score/v1",
              repo,
              pr_number: merge.prNumber,
              merge_sha: merge.mergeSha,
              merged_at: new Date(merge.mergedAtEpoch * 1e3).toISOString(),
              scored_at: now().toISOString(),
              scorer_id: scorer.id,
              scorer_version: scorer.version,
              score,
              threshold,
              would_flag: score < threshold,
              features
            };
            const validation = validateShadowScoreRow(row);
            if (!validation.ok) {
              log(`SHADOW_SKIP pr=${merge.prNumber ?? "none"} code=INVALID_ROW`);
              skipped++;
              status = "partial";
              cursorAfter = merge.mergeSha;
              continue;
            }
            rows.push(row);
            scored++;
            cursorAfter = merge.mergeSha;
          } catch {
            log(`SHADOW_SKIP pr=${merge.prNumber ?? "none"} code=EXTRACT_FAILED`);
            skipped++;
            status = "partial";
            cursorAfter = merge.mergeSha;
          }
        }
        if (rows.length > 0) {
          try {
            appendJsonl(scoresFile, rows, validateShadowScoreRow);
          } catch (error) {
            cursorAfter = cursorBefore;
            scored = 0;
            throw error;
          }
        }
      } finally {
        runGit3(["worktree", "remove", "--force", worktreeDir]);
        rmSync(worktreeDir, { recursive: true, force: true });
        runGit3(["worktree", "prune"]);
      }
    }
  } catch (error) {
    lastError = error instanceof ShadowError ? error.code : "INTERNAL";
    status = "error";
  }
  const newState = {
    schema_version: "arbiter_shadow_state/v1",
    repo,
    last_seen_merge_sha: cursorAfter,
    last_run_at: now().toISOString(),
    last_run_status: status,
    last_error_code: corrupt ? "STATE_CORRUPT" : cursorReset ? "CURSOR_RESET" : lastError,
    scorer_id: scorer.id,
    scorer_version: scorer.version
  };
  try {
    writeState(dataDir, newState);
  } catch {
  }
  return {
    scored,
    skipped,
    cursor_before: cursorBefore,
    cursor_after: cursorAfter,
    status
  };
}

// src/shadow/backfill.ts
import { join as join5 } from "node:path";
function runShadowBackfill(opts) {
  const {
    dataDir,
    horizonDays,
    target: target2,
    deps,
    now,
    log,
    maxCount = 1e4,
    enumerate = enumerateMergedPrs,
    label: label2 = labelMergedPr
  } = opts;
  ensureWritableDataDir(dataDir);
  const scoresFile = join5(dataDir, "scores.jsonl");
  const outcomesFile = join5(dataDir, "outcomes.jsonl");
  const scoresResult = readJsonl(scoresFile, validateShadowScoreRow);
  const outcomesResult = readJsonl(outcomesFile, validateShadowOutcomeRow);
  const existingOutcomes = new Set(
    outcomesResult.rows.map((r) => `${r.repo}:${r.merge_sha}:${r.horizon_days}`)
  );
  const nowEpoch = Math.floor(now().getTime() / 1e3);
  const horizonSeconds = horizonDays * 86400;
  const candidates = [];
  let pending = 0;
  let unlabellable = 0;
  for (const score of scoresResult.rows) {
    if (existingOutcomes.has(`${score.repo}:${score.merge_sha}:${horizonDays}`)) continue;
    const mergedAtEpoch = Math.floor(new Date(score.merged_at).getTime() / 1e3);
    if (mergedAtEpoch + horizonSeconds > nowEpoch) {
      pending++;
      continue;
    }
    if (score.pr_number === null) {
      unlabellable++;
      continue;
    }
    candidates.push(score);
  }
  const rows = [];
  let labelled = 0;
  let skipped = 0;
  if (candidates.length > 0) {
    const allMergedPrs = enumerate(target2, deps, { maxCount });
    const byMergeSha = new Map(allMergedPrs.map((p) => [p.mergeSha, p]));
    for (const score of candidates) {
      try {
        const prRef = byMergeSha.get(score.merge_sha);
        if (!prRef) {
          log(`SHADOW_SKIP pr=${score.pr_number} code=LABEL_FAILED`);
          skipped++;
          continue;
        }
        const labelResults = label2(target2, deps, prRef, {
          horizons: [horizonDays],
          allMergedPrs,
          includeLinkedReferences: false
        });
        const result2 = labelResults[0];
        if (!result2) {
          pending++;
          continue;
        }
        if (result2.outcome.reason_codes.includes("missing_horizon")) {
          pending++;
          continue;
        }
        const outcome2 = {
          schema_version: "arbiter_shadow_outcome/v1",
          repo: score.repo,
          pr_number: score.pr_number,
          merge_sha: score.merge_sha,
          horizon_days: horizonDays,
          labelled_at: now().toISOString(),
          survived: result2.outcome.survived,
          label: {
            schema_version: result2.schema_version,
            prUrl: result2.prUrl,
            horizon_days: result2.horizon_days,
            label_provenance: result2.label_provenance,
            outcome: result2.outcome,
            envelope: result2.envelope
          }
        };
        const validation = validateShadowOutcomeRow(outcome2);
        if (!validation.ok) {
          log(`SHADOW_SKIP pr=${score.pr_number} code=INVALID_ROW`);
          skipped++;
          continue;
        }
        rows.push(outcome2);
        labelled++;
      } catch {
        log(`SHADOW_SKIP pr=${score.pr_number} code=LABEL_FAILED`);
        skipped++;
      }
    }
    if (rows.length > 0) {
      appendJsonl(outcomesFile, rows, validateShadowOutcomeRow);
    }
  }
  return { labelled, pending, skipped, unlabellable };
}

// src/shadow/report.ts
import { join as join6 } from "node:path";
function ratio(n, d) {
  return d === 0 ? null : round4(n / d);
}
function round4(value) {
  return Math.round(value * 1e4) / 1e4;
}
var SWEEP_THRESHOLDS = Array.from({ length: 19 }, (_, i) => round4((i + 1) * 0.05));
function metricsAtThreshold({ scores, outcomeFor }, threshold) {
  let flagged = 0;
  let flaggedMatured = 0;
  let flaggedNotSurvived = 0;
  let flaggedSurvived = 0;
  let survived = 0;
  for (const score of scores) {
    const isFlagged = score.score < threshold;
    if (isFlagged) flagged++;
    const outcome2 = outcomeFor(score);
    if (!outcome2 || outcome2.survived === null) continue;
    if (outcome2.survived) survived++;
    if (isFlagged) {
      flaggedMatured++;
      if (outcome2.survived) flaggedSurvived++;
      else flaggedNotSurvived++;
    }
  }
  return { flagged, flaggedMatured, flaggedNotSurvived, flaggedSurvived, survived };
}
function computeShadowReport(scores, outcomes, opts) {
  const { windowDays, horizonDays, now, thresholds = SWEEP_THRESHOLDS } = opts;
  const nowTime = now();
  const cutoff = new Date(nowTime.getTime() - windowDays * 86400 * 1e3);
  const windowScores = scores.filter((s) => new Date(s.merged_at) >= cutoff);
  const outcomesByKey = /* @__PURE__ */ new Map();
  for (const o of outcomes) {
    if (o.horizon_days === horizonDays) {
      outcomesByKey.set(`${o.repo}:${o.merge_sha}`, o);
    }
  }
  const outcomeFor = (score) => outcomesByKey.get(`${score.repo}:${score.merge_sha}`);
  const repoScores = /* @__PURE__ */ new Map();
  for (const s of windowScores) {
    const list = repoScores.get(s.repo);
    if (list) list.push(s);
    else repoScores.set(s.repo, [s]);
  }
  const repos = [];
  for (const [repo, scored] of repoScores.entries()) {
    const inputs = { scores: scored, outcomeFor };
    const n_scored = scored.length;
    let n_matured = 0;
    let n_unlabelled = 0;
    for (const score of scored) {
      const outcome2 = outcomeFor(score);
      if (!outcome2) continue;
      if (outcome2.survived === null) n_unlabelled++;
      else n_matured++;
    }
    const lastScore = scored[scored.length - 1];
    const mainThreshold = lastScore ? lastScore.threshold : 0.5;
    const main2 = metricsAtThreshold(inputs, mainThreshold);
    const scorerCounts = /* @__PURE__ */ new Map();
    for (const score of scored) {
      const key = `${score.scorer_id}\0${score.scorer_version}`;
      scorerCounts.set(key, (scorerCounts.get(key) ?? 0) + 1);
    }
    let topScorerKey = "";
    let topScorerCount = -1;
    for (const [key, count] of scorerCounts.entries()) {
      if (count > topScorerCount) {
        topScorerKey = key;
        topScorerCount = count;
      }
    }
    const [topScorerId = "unknown", topScorerVersion = "unknown"] = topScorerKey.split("\0");
    const threshold_sweep = thresholds.map((t) => {
      const m = metricsAtThreshold(inputs, t);
      return {
        threshold: round4(t),
        would_flag_count: m.flagged,
        would_flag_rate: ratio(m.flagged, n_scored),
        precision: ratio(m.flaggedNotSurvived, m.flaggedMatured),
        false_positive_rate: ratio(m.flaggedSurvived, m.survived)
      };
    });
    repos.push({
      repo,
      n_scored,
      n_matured,
      n_unlabelled,
      n_flagged: main2.flagged,
      would_flag_rate: ratio(main2.flagged, n_scored),
      precision: ratio(main2.flaggedNotSurvived, main2.flaggedMatured),
      false_positive_rate: ratio(main2.flaggedSurvived, main2.survived),
      base_survival_rate: ratio(main2.survived, n_matured),
      scorer_id: topScorerId,
      scorer_version: topScorerVersion,
      scorer_mixed: scorerCounts.size > 1,
      threshold_sweep
    });
  }
  return {
    schema_version: "arbiter_shadow_report/v1",
    generated_at: nowTime.toISOString(),
    window_days: windowDays,
    horizon_days: horizonDays,
    malformed_lines: { scores: 0, outcomes: 0 },
    repos: repos.sort((a, b) => a.repo.localeCompare(b.repo))
  };
}
function runShadowReport(opts) {
  const { dataDir, windowDays, horizonDays, now, log } = opts;
  ensureWritableDataDir(dataDir);
  const scoresResult = readJsonl(join6(dataDir, "scores.jsonl"), validateShadowScoreRow);
  const outcomesResult = readJsonl(join6(dataDir, "outcomes.jsonl"), validateShadowOutcomeRow);
  const report = computeShadowReport(scoresResult.rows, outcomesResult.rows, {
    windowDays,
    horizonDays,
    now
  });
  report.malformed_lines.scores = scoresResult.malformed;
  report.malformed_lines.outcomes = outcomesResult.malformed;
  const serialized = JSON.stringify(report, null, 2);
  const date2 = now().toISOString().slice(0, 10);
  writeReport(dataDir, date2, serialized);
  log(serialized);
  return report;
}

// src/shadow/cli.ts
var SHADOW_COMMANDS = ["shadow-score", "shadow-backfill", "shadow-report"];
function isShadowCommand(command) {
  return SHADOW_COMMANDS.includes(command);
}
var SHADOW_OPTION_SPEC = {
  "data-dir": { type: "string" },
  "repo": { type: "string" },
  "github-repo": { type: "string" },
  "integration-branch": { type: "string" },
  "threshold": { type: "string" },
  "bootstrap-days": { type: "string" },
  "max-prs": { type: "string" },
  "horizon-days": { type: "string" },
  "window-days": { type: "string" }
};
function parseBoundedFloat(raw, fallback, min, max) {
  if (raw === void 0) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new ShadowError("INVALID_ARG");
  }
  return value;
}
function parsePositiveInt(raw, fallback) {
  if (raw === void 0) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new ShadowError("INVALID_ARG");
  }
  return value;
}
function parseHorizon(raw) {
  const value = raw === void 0 ? 30 : Number(raw);
  const horizon3 = HORIZONS.find((h) => h === value);
  if (horizon3 === void 0) {
    throw new ShadowError("INVALID_ARG");
  }
  return horizon3;
}
function makeGitRunner(dir) {
  return (args) => execArgvCommand("git", ["-C", dir, ...args], { maxBuffer: GIT_OUTPUT_MAX_BUFFER });
}
function checkRepoPreconditions(repoDir, runGit3) {
  if (!existsSync3(repoDir) || !statSync3(repoDir).isDirectory()) {
    throw new ShadowError("NOT_A_GIT_REPO");
  }
  const inside = runGit3(["rev-parse", "--is-inside-work-tree"]);
  if (inside.exitCode !== 0 || inside.stdout.trim() !== "true") {
    throw new ShadowError("NOT_A_GIT_REPO");
  }
  const shallow = runGit3(["rev-parse", "--is-shallow-repository"]);
  if (shallow.stdout.trim() === "true") {
    throw new ShadowError("SHALLOW_CLONE");
  }
}
function detectGithubRepo(runGit3) {
  const result2 = runGit3(["remote", "get-url", "origin"]);
  if (result2.exitCode !== 0) return null;
  const match = result2.stdout.trim().match(/[/:]([^/:]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}
function runShadowCli(command, args, io) {
  const log = io.log;
  const now = io.now ?? (() => /* @__PURE__ */ new Date());
  try {
    if (!isShadowCommand(command)) {
      throw new ShadowError("INVALID_ARG");
    }
    let values;
    try {
      ({ values } = parseArgs({
        args: [...args],
        options: SHADOW_OPTION_SPEC,
        strict: true,
        allowPositionals: false
      }));
    } catch {
      throw new ShadowError("INVALID_ARG");
    }
    const dataDir = values["data-dir"];
    if (!dataDir) {
      throw new ShadowError("INVALID_ARG");
    }
    const threshold = parseBoundedFloat(values["threshold"], 0.5, 0, 1);
    const bootstrapDays = parsePositiveInt(values["bootstrap-days"], 30);
    const maxPrs = parsePositiveInt(values["max-prs"], 200);
    const horizonDays = parseHorizon(values["horizon-days"]);
    const windowDays = parsePositiveInt(values["window-days"], 30);
    if (command === "shadow-report") {
      runShadowReport({ dataDir, windowDays, horizonDays, now, log });
      return { exitCode: 0 };
    }
    const repoDir = resolve3(io.cwd, values["repo"] ?? ".");
    const runGit3 = makeGitRunner(repoDir);
    checkRepoPreconditions(repoDir, runGit3);
    let githubRepo;
    try {
      githubRepo = validateGithubRepo(values["github-repo"]) ?? null;
    } catch {
      throw new ShadowError("INVALID_ARG");
    }
    githubRepo = githubRepo ?? detectGithubRepo(runGit3);
    if (!githubRepo) {
      throw new ShadowError("INVALID_ARG");
    }
    const repoSlug2 = `${githubRepo.owner}/${githubRepo.repo}`;
    const integrationBranch = values["integration-branch"];
    if (!integrationBranch || integrationBranch === "main") {
      throw new ShadowError("INVALID_ARG");
    }
    if (command === "shadow-score") {
      const result2 = runShadowScore({
        dataDir,
        repo: repoSlug2,
        integrationBranch,
        threshold,
        bootstrapDays,
        maxPrs,
        runGit: runGit3,
        now,
        log,
        scorer: BASELINE_V0
      });
      log(`SHADOW_OK scored=${result2.scored} skipped=${result2.skipped} status=${result2.status}`);
    } else {
      const target2 = {
        owner: githubRepo.owner,
        repo: githubRepo.repo,
        integrationBranch,
        repoDir
      };
      const deps = createDefaultDeps(target2, { now });
      deps.github = createOfflineGitHubClient();
      const result2 = runShadowBackfill({ dataDir, horizonDays, target: target2, deps, now, log });
      log(
        `SHADOW_OK labelled=${result2.labelled} pending=${result2.pending} skipped=${result2.skipped} unlabellable=${result2.unlabellable}`
      );
    }
    return { exitCode: 0 };
  } catch (error) {
    const code = error instanceof ShadowError ? error.code : "INTERNAL";
    log(`SHADOW_ERROR code=${code}`);
    return { exitCode: 0 };
  }
}

// src/corpus/feature-audit.ts
import { readFileSync as readFileSync3 } from "node:fs";
import { resolve as resolve4 } from "node:path";
import { parseArgs as parseArgs2 } from "node:util";
function runFeatureAudit(argv, io) {
  let values;
  try {
    ({ values } = parseArgs2({
      args: [...argv],
      options: {
        columns: { type: "string" },
        "allow-segments": { type: "boolean" },
        "print-manifest": { type: "boolean" }
      },
      strict: true,
      allowPositionals: false
    }));
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  if (values["print-manifest"]) {
    io.writeStdout(`${JSON.stringify(REWORK_RISK_FEATURE_MANIFEST, null, 2)}
`);
    return { exitCode: 0 };
  }
  if (!values.columns) {
    io.writeStderr("error: corpus-feature-audit needs --columns <json array of names> or --print-manifest\n");
    return { exitCode: 2 };
  }
  let columns;
  try {
    columns = JSON.parse(readFileSync3(resolve4(io.cwd, values.columns), "utf8"));
  } catch (error) {
    io.writeStderr(`error: --columns: ${error.message}
`);
    return { exitCode: 2 };
  }
  if (!Array.isArray(columns) || columns.length === 0 || !columns.every((name) => typeof name === "string")) {
    io.writeStderr("error: --columns must hold a non-empty JSON array of column names\n");
    return { exitCode: 2 };
  }
  const errors = validateFeatureColumns(columns, { allowSegments: values["allow-segments"] === true });
  io.writeStdout(`${JSON.stringify({ manifest_version: REWORK_RISK_FEATURE_MANIFEST_VERSION, ok: errors.length === 0, errors }, null, 2)}
`);
  return { exitCode: errors.length === 0 ? 0 : 1 };
}

// src/corpus/repo-report.ts
import { createHash as createHash7 } from "node:crypto";
import { existsSync as existsSync6, mkdirSync as mkdirSync4, readFileSync as readFileSync7, writeFileSync as writeFileSync4 } from "node:fs";
import { join as join10, resolve as resolve5 } from "node:path";
import { parseArgs as parseArgs3 } from "node:util";

// src/attribution/agent-markers.ts
var BOT_SUFFIX = String.raw`(?:\[bot\])?`;
var IDENTITIES = [
  {
    family: "claude",
    // A bare "Claude" needs the tool's email or the bot suffix: it is also a first name.
    name: /^(?:claude\[bot\]|claude\s+(?:code|opus|sonnet|haiku|fable|\d)[\w.\s-]*(?:\([^)]*\))?)$/i,
    email: /^(?:noreply|claude)@anthropic\.com$/i
  },
  { family: "copilot", name: new RegExp(`^(?:github )?copilot(?:-swe-agent|-autofix)?${BOT_SUFFIX}$`, "i"), email: /^(?:\d+\+)?copilot@users\.noreply\.github\.com$/i },
  { family: "cursor", name: new RegExp(`^cursor(?:[ -]agent)?${BOT_SUFFIX}$`, "i"), email: /^cursoragent@cursor\.com$/i },
  { family: "codex", name: new RegExp(`^(?:openai[ -])?codex${BOT_SUFFIX}$|^chatgpt-codex-connector${BOT_SUFFIX}$`, "i"), email: /^(?:codex|noreply)@openai\.com$/i },
  { family: "devin", name: new RegExp(`^devin-ai-integration${BOT_SUFFIX}$|^devin ai$`, "i"), email: /devin-ai-integration/i },
  { family: "gemini", name: new RegExp(`^(?:google[ -])?gemini(?:[ -](?:cli|code[ -]assist))?${BOT_SUFFIX}$`, "i") },
  { family: "aider", name: /^aider(?:\s*\([^)]*\))?$|\(aider\)$/i, email: /^noreply@aider\.chat$/i },
  { family: "openhands", name: new RegExp(`^openhands(?:-agent)?${BOT_SUFFIX}$`, "i"), email: /^openhands@all-hands\.dev$/i },
  { family: "other", name: new RegExp(`^(?:ai|coding)[ _-]agent${BOT_SUFFIX}$`, "i") }
];
var CO_AUTHOR_TRAILER2 = /^[ \t]*co-authored-by:[ \t]*(.*?)[ \t]*<([^>]*)>/gim;
var TOOL_WORDS = String.raw`Claude Code|Claude|GitHub Copilot|Copilot|Cursor|OpenAI Codex|Codex|Gemini CLI|Gemini|Devin|Aider|aider|OpenHands`;
var toolFamily = (word) => FOOTER_TOOLS[word.toLowerCase()];
var ASSISTED_TRAILER = new RegExp(String.raw`^[ \t]*(?:assisted|generated|co-developed)-by:[ \t]*.*?\b(${TOOL_WORDS})\b`, "gim");
var AUTHORSHIP = new RegExp(
  String.raw`(?<!\b(?:not|never|n't)[ \t]+)(?<!\bnot[ \t]+(?:been[ \t]+)?)\b(?:[Cc]o-?[Aa]uthored|[Aa]uthored|[Bb]uilt|[Ww]ritten|[Ii]mplemented|[Dd]eveloped)[ \t]+(?:by|with|using|via)\b[ \t]+(?:the[ \t]+)?(?:[\w-]+[ \t]+){0,3}?\(?(${TOOL_WORDS})\b`,
  "gm"
);
var TOOL_TOKENS = {
  claude: "claude",
  copilot: "copilot",
  cursor: "cursor",
  codex: "codex",
  devin: "devin",
  gemini: "gemini",
  aider: "aider",
  openhands: "openhands"
};
var AGENT_TOKENS = /* @__PURE__ */ new Set(["bot", "agent", "ai"]);
var FOOTER_TOOLS = {
  "claude code": "claude",
  claude: "claude",
  "github copilot": "copilot",
  copilot: "copilot",
  cursor: "cursor",
  "openai codex": "codex",
  codex: "codex",
  "gemini cli": "gemini",
  gemini: "gemini",
  devin: "devin",
  aider: "aider",
  openhands: "openhands"
};
var FOOTER = new RegExp(
  String.raw`^\W*(?:generated|created|written|authored|made)\s+(?:with|by|using)\W+(${Object.keys(FOOTER_TOOLS).join("|")})\]?(?:\([^)\s]*\))?\W*$`,
  "im"
);
var SESSION_LINKS = [
  { family: "claude", link: /https:\/\/claude\.ai\/code\/session/i },
  { family: "devin", link: /https:\/\/app\.devin\.ai\/sessions\//i },
  { family: "codex", link: /https:\/\/chatgpt\.com\/codex\/tasks\//i },
  { family: "cursor", link: /https:\/\/cursor\.com\/(?:agents|background-agent)/i }
];
var MODEL_TAG = /^[ \t]*model[ \t]*[=:][ \t]*((?:claude|gpt|gemini)-[\w.-]+|o[13](?:-[\w.-]+)?)[ \t]*$/gim;
var BRANCH_FAMILIES = {
  claude: "claude",
  "claude-code": "claude",
  copilot: "copilot",
  cursor: "cursor",
  codex: "codex",
  devin: "devin",
  // Not `bot/`: release and dependency automation use it (`bot/bump-version/...`).
  gemini: "gemini",
  aider: "aider",
  openhands: "openhands",
  agent: "other"
};
var DEPENDENCY_BOT = /^(?:dependabot(?:-preview)?|renovate(?:-bot)?|greenkeeper|pyup-bot|snyk-bot|depfu)(?:\[bot\])?$/i;
function isDependencyBotLogin(login) {
  return !!login && DEPENDENCY_BOT.test(login);
}
function botAccountFamily(name, email) {
  for (const text of [name, email.split("@")[0] ?? ""]) {
    const tokens2 = text.toLowerCase().replace(/\[bot\]$/, "-bot").split(/[^a-z0-9]+/).filter(Boolean);
    if (!tokens2.some((token) => AGENT_TOKENS.has(token))) continue;
    const tool = tokens2.find((token) => token in TOOL_TOKENS);
    if (tool) return TOOL_TOKENS[tool];
  }
  return null;
}
function identityFamily(name, email) {
  const trimmedName = name.trim();
  const trimmedEmail = email.trim();
  return IDENTITIES.find((rule) => rule.name?.test(trimmedName) || rule.email?.test(trimmedEmail))?.family ?? botAccountFamily(trimmedName, trimmedEmail);
}
function branchAgentFamily(headRef) {
  const prefix = headRef?.includes("/") ? headRef.split("/")[0]?.toLowerCase() : void 0;
  return prefix ? BRANCH_FAMILIES[prefix] ?? null : null;
}
function modelFromIdentity(name) {
  const aider = /^aider\s*\(([^)]+)\)/i.exec(name.trim());
  const raw = aider ? aider[1].split("/").at(-1) : /^claude\s+\S/i.test(name.trim()) ? name.replace(/\([^)]*\)/g, "") : null;
  if (!raw) return null;
  const slug = raw.trim().toLowerCase().replace(/[\s.]+/g, "-");
  if (slug === "claude-code") return null;
  return /^(?:claude-|gpt-|gemini-|o[13](?:-|$))/.test(slug) ? slug : null;
}
function withoutQuotedText(text) {
  return text.replace(/```[\s\S]*?(?:```|$)/g, "").replace(/<!--[\s\S]*?-->/g, "").split("\n").filter((line) => !line.trimStart().startsWith(">")).join("\n");
}
function signatureMatches(text) {
  const cleaned = withoutQuotedText(text);
  const found = [];
  const footer = FOOTER.exec(cleaned);
  if (footer) found.push({ family: FOOTER_TOOLS[footer[1].toLowerCase()], rule: "footer", text: footer[0] });
  for (const { family, link } of SESSION_LINKS) {
    const match = link.exec(cleaned);
    if (match) found.push({ family, rule: "session_link", text: match[0] });
  }
  for (const match of cleaned.matchAll(ASSISTED_TRAILER)) found.push({ family: toolFamily(match[1]), rule: "assisted_trailer", text: match[0] });
  for (const match of cleaned.matchAll(AUTHORSHIP)) found.push({ family: toolFamily(match[1]), rule: "authorship", text: match[0] });
  return found;
}
function signatureFamilies(text, evidence3, source = "signature") {
  return signatureMatches(text).map((match) => {
    evidence3?.push({ source, rule: match.rule, text: match.text.trim().slice(0, 200) });
    return match.family;
  });
}
function modelFamily(model) {
  return model.startsWith("claude-") ? "claude" : model.startsWith("gemini-") ? "gemini" : "other";
}
function detectAgentMarkers(input) {
  const families = /* @__PURE__ */ new Set();
  const modelIds = /* @__PURE__ */ new Set();
  const evidence3 = [];
  let coAuthorTrailer = false;
  let signature = false;
  const login = input.authorLogin ?? "";
  const isBotAccount = /\[bot\]$/i.test(login) || (input.authorType ?? "").toLowerCase() === "bot";
  const accountFamily = isBotAccount ? identityFamily(`${login.replace(/\[bot\]$/i, "")}[bot]`, "") : null;
  if (accountFamily) {
    families.add(accountFamily);
    evidence3.push({ source: "account", rule: "identity", text: login });
  }
  const branchFamily = branchAgentFamily(input.headRef);
  if (branchFamily) {
    families.add(branchFamily);
    evidence3.push({ source: "branch", rule: "prefix", text: input.headRef ?? "" });
  }
  let markedCommits = 0;
  for (const commit of input.commits ?? []) {
    let marked = false;
    const authorFamily = identityFamily(commit.authorName ?? "", commit.authorEmail ?? "");
    if (authorFamily) {
      families.add(authorFamily);
      evidence3.push({ source: "commit_author", rule: "identity", text: `${commit.authorName ?? ""} <${commit.authorEmail ?? ""}>` });
      marked = true;
      const model = modelFromIdentity(commit.authorName ?? "");
      if (model) modelIds.add(model);
    }
    for (const [, name = "", email = ""] of commit.message.matchAll(CO_AUTHOR_TRAILER2)) {
      const family = identityFamily(name, email);
      if (!family) continue;
      families.add(family);
      evidence3.push({ source: "co_author", rule: "identity", text: `${name} <${email}>` });
      coAuthorTrailer = true;
      marked = true;
      const model = modelFromIdentity(name);
      if (model) modelIds.add(model);
    }
    for (const family of signatureFamilies(commit.message, evidence3)) {
      families.add(family);
      signature = true;
      marked = true;
    }
    for (const [, model = ""] of commit.message.matchAll(MODEL_TAG)) {
      const normalized = model.toLowerCase();
      modelIds.add(normalized);
      families.add(modelFamily(normalized));
      evidence3.push({ source: "model_tag", rule: "model_tag", text: model });
      signature = true;
      marked = true;
    }
    if (marked) markedCommits += 1;
  }
  let markedByLanding = false;
  if (input.landingMessage) {
    for (const [, name = "", email = ""] of input.landingMessage.matchAll(CO_AUTHOR_TRAILER2)) {
      const family = identityFamily(name, email);
      if (!family) continue;
      families.add(family);
      coAuthorTrailer = true;
      markedByLanding = true;
      const model = modelFromIdentity(name);
      if (model) modelIds.add(model);
    }
    for (const family of signatureFamilies(input.landingMessage, evidence3, "landing")) {
      families.add(family);
      signature = true;
      markedByLanding = true;
    }
  }
  const bodyFamilies = input.bodyUnavailable ? [] : signatureFamilies(input.body ?? "", evidence3, "body");
  for (const family of bodyFamilies) {
    families.add(family);
    signature = true;
  }
  const commitsKnown = input.commits !== null;
  const specific = [...families].filter((family) => family !== "other");
  const named = specific.length > 1 ? "multiple" : specific[0] ?? (families.has("other") ? "other" : "none");
  const present2 = families.size > 0 ? true : commitsKnown && !input.bodyUnavailable ? false : null;
  const models = [...modelIds];
  return {
    present: present2,
    family: present2 === null ? null : named,
    markedCommitShare: !commitsKnown ? null : input.commits.length === 0 ? 0 : markedCommits / input.commits.length,
    modelIds: models,
    exactModel: models.length === 1 ? models[0] : null,
    markedByAccount: accountFamily !== null,
    markedByBranch: branchFamily !== null,
    markedByCommit: markedByLanding || markedCommits > 0 ? true : commitsKnown ? false : null,
    markedByBody: input.bodyUnavailable ? null : bodyFamilies.length > 0,
    coAuthorTrailer,
    signature,
    dependencyBot: isDependencyBotLogin(input.authorLogin),
    evidence: evidence3
  };
}
function agentMarkerColumns(markers) {
  return {
    "feature.agent.marker_present": markers.present,
    "feature.agent.tool_family": markers.family,
    "feature.agent.marked_commit_share": markers.markedCommitShare,
    "segment.agent.exact_model": markers.exactModel,
    "segment.agent.marked_by_account": markers.markedByAccount,
    "segment.agent.marked_by_branch": markers.markedByBranch,
    "segment.agent.marked_by_commit": markers.markedByCommit,
    "segment.agent.marked_by_body": markers.markedByBody,
    "segment.author.dependency_bot": markers.dependencyBot
  };
}

// src/attribution/disclosures.ts
function detectBodyDisclosure(body) {
  if (!body) return null;
  const text = body.replace(/```[\s\S]*?```/g, "").replace(/<!--[\s\S]*?-->/g, "");
  if (/^\s*(?:This (?:is an? |(?:PR|pull request|change|diff|patch) (?:is|was) (?:an? )?))AI[- ](?:generated|authored|assisted)\b/im.test(
    text
  ))
    return "explicit_ai_generated_change";
  if (/^\s*(?:[-*]\s*)?Agent[- ]authored\b/im.test(text))
    return "explicit_agent_authored";
  if (/^\s*Generated by Mintlify Agent[.!]?\s*$/im.test(text) || /^\s*This PR was created by the Inkeep Content Writer agent\b/im.test(text))
    return "explicit_named_agent_creator";
  const question = text.match(
    /Was generative AI tooling used to co-author this PR\?([\s\S]{0,1000})/i
  )?.[1];
  if (question && /^\s*-\s*\[x\]\s*Yes\b/im.test(question) && /\b(?:Cursor|Claude|Copilot|Codex|Aider|OpenHands|Gemini)\b/i.test(question))
    return "checked_airflow_ai_disclosure";
  return null;
}
function hasAiCodemodSubject(messages) {
  return messages.some((message) => /^\[AI Codemod\]/i.test(message));
}
function isUpstreamImportTitle(title) {
  if (!title) return false;
  return /\bsubtree (?:update|sync)\b/i.test(title) || /^\[[^\]]+\] Source code updates from \S+/i.test(title) || /\bsync upstream\b/i.test(title);
}

// src/attribution/metadata-block.ts
function extractMetadataBlock(body) {
  if (!body) return null;
  const match = body.match(/<!--\s*wavemill-meta\s*([\s\S]*?)\s*-->/i);
  if (!match) return null;
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^\s*([A-Za-z][\w.-]{0,63})\s*:\s*(.{1,256})\s*$/);
    if (pair) data[pair[1].toLowerCase()] = pair[2].trim().replace(/^['"]|['"]$/g, "");
  }
  return data;
}

// src/attribution/engine.ts
var AttributionConfigError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "AttributionConfigError";
  }
};
var HARNESS_REGISTRY = Object.freeze([
  "aider",
  "claude-code",
  "codex",
  "openhands",
  "wavemill"
]);
var MODEL_SIGNATURES = Object.freeze([
  "claude-",
  "gpt-",
  "o1",
  "o3",
  "gemini-"
]);
var GENERIC_AGENT_SIGNATURES = Object.freeze(["bot", "[bot]"]);
var known = /* @__PURE__ */ new Set([
  "botLogins",
  "branchPrefixes",
  "labels",
  "extraBotLogins",
  "extraBranchPrefixes"
]);
function resolveAttributionConfig(input = {}) {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new AttributionConfigError("Attribution config must be an object");
  const config = input;
  const unknown = Object.keys(config).filter((key) => !known.has(key));
  if (unknown.length)
    throw new AttributionConfigError(
      `Unknown attribution config key: ${unknown[0]}`
    );
  for (const key of [
    "botLogins",
    "branchPrefixes",
    "extraBotLogins",
    "extraBranchPrefixes"
  ]) {
    const values = config[key];
    if (values !== void 0 && (!Array.isArray(values) || values.some((value) => typeof value !== "string" || value.length > 200))) {
      throw new AttributionConfigError(
        `${key} must be an array of bounded strings`
      );
    }
  }
  if (config.labels !== void 0 && (!config.labels || typeof config.labels !== "object" || Array.isArray(config.labels)))
    throw new AttributionConfigError("labels must be an object");
  return config;
}
var unique = (values) => [...new Set(values)];
var recognizedModel = (value) => !!value && MODEL_SIGNATURES.some(
  (signature) => value.toLowerCase().startsWith(signature)
);
function attributePullRequest(pr2, config = {}) {
  const metadata = extractMetadataBlock(pr2.body);
  const markers = detectAgentMarkers({
    authorLogin: pr2.authorLogin,
    authorType: pr2.authorType,
    headRef: pr2.headRef,
    commits: pr2.commitMessages.map((message) => ({ message })),
    body: pr2.body
  });
  const agentMethods = [];
  const harnessMethods = [];
  const modelMethods = [];
  let identifiedAgent = false;
  const routeRole = typeof metadata?.["executedroute"] === "string" ? metadata["executedroute"].toLowerCase() : "";
  const metadataHead = typeof metadata?.["headsha"] === "string" ? metadata["headsha"].toLowerCase() : null;
  const routeVerified = routeRole === "coder" && recognizedModel(
    typeof metadata?.["model"] === "string" ? metadata["model"] : null
  ) && (!metadataHead || metadataHead === pr2.headSha.toLowerCase());
  if (routeVerified) {
    identifiedAgent = true;
    agentMethods.push("first_party_route_metadata");
    harnessMethods.push("first_party_route_metadata");
    modelMethods.push("first_party_route_metadata");
  }
  const login = (pr2.authorLogin ?? "").toLowerCase();
  const configuredBot = [
    ...config.botLogins ?? [],
    ...config.extraBotLogins ?? []
  ].some((value) => value.toLowerCase() === login);
  const botAuthor = configuredBot || markers.markedByAccount;
  if (botAuthor) {
    identifiedAgent = true;
    agentMethods.push(configuredBot ? "owner_config" : "bot_author");
  }
  if (markers.coAuthorTrailer) {
    identifiedAgent = true;
    agentMethods.push("co_authored_by_trailer");
  }
  const configuredPrefix = config.branchPrefixes?.find(
    (value) => pr2.headRef.startsWith(value)
  );
  const ownerPrefix = config.extraBranchPrefixes?.find(
    (value) => pr2.headRef.startsWith(value)
  );
  const builtInPrefix = branchAgentFamily(pr2.headRef) !== null;
  if (configuredPrefix || ownerPrefix || builtInPrefix) {
    identifiedAgent = true;
    agentMethods.push(ownerPrefix ? "owner_config" : "branch_prefix");
  }
  const matchedLabel = pr2.labels.find(
    (label2) => config.labels?.[label2] !== void 0
  );
  if (matchedLabel) {
    identifiedAgent = true;
    agentMethods.push("pr_label");
  }
  const signatureModels = markers.modelIds;
  if (markers.signature) {
    identifiedAgent = true;
    agentMethods.push("commit_signature");
  }
  if (detectBodyDisclosure(pr2.body) !== null || hasAiCodemodSubject(pr2.commitMessages)) {
    identifiedAgent = true;
    agentMethods.push("commit_signature");
  }
  const metadataHarness = typeof metadata?.["harness"] === "string" ? metadata["harness"].toLowerCase() : null;
  const labelHarness = matchedLabel ? config.labels?.[matchedLabel]?.harness?.toLowerCase() ?? null : null;
  const prefixFamily = branchAgentFamily(pr2.headRef);
  const prefixHarness = prefixFamily === "claude" ? "claude-code" : prefixFamily;
  const harnessEvidence = routeVerified ? [metadataHarness] : [metadataHarness, labelHarness, prefixHarness].filter(
    (value) => !!value
  );
  const harnessIds = [
    ...new Set(
      harnessEvidence.filter(
        (value) => typeof value === "string" && HARNESS_REGISTRY.includes(value)
      )
    )
  ];
  const harness = harnessIds.length === 1 ? harnessIds[0] : null;
  if (harness && !routeVerified)
    harnessMethods.push(
      metadataHarness ? "first_party_route_metadata" : labelHarness ? "pr_label" : "branch_prefix"
    );
  const metadataModel = typeof metadata?.["model"] === "string" ? metadata["model"].toLowerCase() : null;
  const labelModel = matchedLabel ? config.labels?.[matchedLabel]?.model?.toLowerCase() ?? null : null;
  const modelEvidence = routeVerified ? [metadataModel] : [labelModel, ...signatureModels].filter(
    (value) => !!value && recognizedModel(value)
  );
  const modelIds = [
    ...new Set(
      modelEvidence.filter((value) => recognizedModel(value))
    )
  ];
  const exactModel = modelIds.length === 1 ? modelIds[0] : null;
  if (exactModel && !routeVerified)
    modelMethods.push(
      signatureModels.includes(exactModel) ? "commit_signature" : "pr_label"
    );
  return {
    agent: {
      status: identifiedAgent ? "agent" : "unknown",
      confidence: identifiedAgent ? 1 : null,
      methods: unique(agentMethods)
    },
    harness: {
      id: harness,
      confidence: harness ? routeVerified ? 1 : 0.8 : null,
      methods: unique(harnessMethods)
    },
    exactModel: {
      id: exactModel,
      confidence: exactModel ? routeVerified ? 1 : 0.5 : null,
      methods: unique(modelMethods),
      evidence: exactModel ? routeVerified ? "first_party_executed" : "heuristic" : null
    }
  };
}
function toReportAttribution(value) {
  return {
    agent: value.agent,
    harness: value.harness,
    exact_model: value.exactModel
  };
}

// src/corpus/corrective-szz.ts
var TEST_PATH = /(?:^|\/)(?:tests?|__tests__|spec|testing)\/|(?:^|\/)test_[^/]*$|[._-](?:test|spec)s?\.[^/]+$|_test\.go$|Tests?\.(?:java|kt|cs|swift)$/;
var GENERATED_PATH = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.(?:mod|sum)|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock)$|(?:^|\/)(?:__snapshots__|__generated__|generated|openapi-gen|testdata|translations)\/|\.(?:snap|pb\.go|pb\.cc|pb\.h|min\.js|png|jpe?g|gif|svg|ico)$|[._]generated\.[^/]+$/;
var SZZ_MAX_FILES = 20;
var SZZ_MAX_CHANGED_LINES = 500;
var SZZ_SKIP_FILES = 100;
var SZZ_SKIP_CHANGED_LINES = 5e3;
var ISSUE_BATCH = 50;
function prefetchIssueMeta(repo, numbers, graphql, cache) {
  const [owner, name] = repo.split("/");
  const out = /* @__PURE__ */ new Map();
  const unique2 = [...new Set(numbers)].sort((a, b) => a - b);
  for (let i = 0; i < unique2.length; i += ISSUE_BATCH) {
    const batch = unique2.slice(i, i + ISSUE_BATCH);
    const key = `issues1:${batch.join(",")}`;
    let rows = cache?.get(key);
    if (!rows) {
      const fields = batch.map((n) => `i${n}: issueOrPullRequest(number:${n}){ __typename ... on Issue { url issueType{ name } labels(first:50){ nodes{ name } } } }`).join("\n");
      const data = graphql(`query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ ${fields} } }`, { owner, name });
      rows = batch.map((n) => {
        const node = data.repository[`i${n}`];
        if (!node || node.__typename !== "Issue" || !node.url) return [n, null];
        return [n, { url: node.url, labels: (node.labels?.nodes ?? []).map((l) => l.name), type: node.issueType?.name ?? null }];
      });
      cache?.set(key, rows);
    }
    for (const [n, meta] of rows) if (meta) out.set(n, meta);
  }
  return out;
}
var BUG_LABEL = /^(?:(?:type|kind|t|c|issue|category)\s*[:/-]\s*)?bug$|^bug[- ]unreleased$|^potential bug$|^(?:(?:type|kind|c|i)\s*[:/-]\s*)?(?:crash|ice)$/i;
var REGRESSION_LABEL = /regress|^incident\b/i;
var NOT_REGRESSION = /\b(?:not|non)[- ]?(?:a[- ])?regression/i;
function regressionLabels(issue) {
  return issue.labels.filter((l) => REGRESSION_LABEL.test(l) && !NOT_REGRESSION.test(l));
}
function isBugIssue(issue) {
  return issue.type === "Bug" || issue.labels.some((l) => BUG_LABEL.test(l)) || regressionLabels(issue).length > 0;
}
function diffHeaderPath(line) {
  const name = line.slice(4).replace(/\t$/, "");
  return name === "/dev/null" ? null : name.replace(/^[ab]\//, "");
}
function buildLandingIndex(runGit3, branch, originals) {
  const owners = /* @__PURE__ */ new Map();
  const own = (sha2, pr2) => {
    const set = owners.get(sha2) ?? /* @__PURE__ */ new Set();
    set.add(pr2);
    owners.set(sha2, set);
  };
  const rebased = originals.filter((pr2) => pr2.member_commits > 1);
  let position = null;
  let order = [];
  if (rebased.length) {
    const result2 = runGit3(["rev-list", "--first-parent", "--reverse", branch]);
    if (result2.exitCode !== 0) throw new Error(`szz: cannot list ${branch}: ${result2.stderr.trim()}`);
    order = result2.stdout.split("\n").filter(Boolean);
    position = new Map(order.map((sha2, i) => [sha2, i]));
  }
  for (const pr2 of originals) {
    if (pr2.landed_sha && pr2.landed_sha !== pr2.merge_sha) continue;
    own(pr2.merge_sha, pr2);
    for (const sha2 of pr2.relanded_merge_shas ?? []) own(sha2, pr2);
    if (pr2.member_commits > 1 && position) {
      const from = position.get(pr2.base_sha);
      const to = position.get(pr2.merge_sha);
      if (from !== void 0 && to !== void 0) for (let i = from + 1; i < to; i++) own(order[i], pr2);
    }
  }
  const out = /* @__PURE__ */ new Map();
  for (const [sha2, set] of owners) if (set.size === 1) out.set(sha2, [...set][0]);
  return out;
}
function blameFix(runGit3, fix, landing, sinceEpoch) {
  const diff = runGit3(["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", "--ignore-submodules", fix.parentSha, fix.tipSha]);
  if (diff.exitCode !== 0) throw new Error(`szz: cannot diff ${fix.parentSha}..${fix.tipSha}: ${diff.stderr.trim()}`);
  const ranges = /* @__PURE__ */ new Map();
  let oldFile = null;
  let anyFile = null;
  let inHeader = false;
  let changedLines = 0;
  const touched = /* @__PURE__ */ new Set();
  for (const line of diff.stdout.split("\n")) {
    if (line.startsWith("diff --git ")) {
      oldFile = anyFile = null;
      inHeader = true;
      continue;
    }
    if (inHeader && (line.startsWith("--- ") || line.startsWith("+++ "))) {
      const path4 = diffHeaderPath(line);
      if (path4 === null) continue;
      if (line.startsWith("--- ")) oldFile = path4;
      anyFile ??= path4;
      continue;
    }
    const hunk = line.match(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
    if (hunk) inHeader = false;
    if (!hunk || !anyFile || TEST_PATH.test(anyFile) || GENERATED_PATH.test(anyFile)) continue;
    const start = Number(hunk[1]);
    const deleted = hunk[2] === void 0 ? 1 : Number(hunk[2]);
    const added = hunk[3] === void 0 ? 1 : Number(hunk[3]);
    touched.add(anyFile);
    changedLines += deleted + added;
    if (oldFile && deleted > 0) {
      const list = ranges.get(oldFile) ?? [];
      list.push([start, start + deleted - 1]);
      ranges.set(oldFile, list);
    }
  }
  const files = touched.size;
  if (files > SZZ_SKIP_FILES || changedLines > SZZ_SKIP_CHANGED_LINES) return { status: "skipped", files, changedLines };
  const blamed = /* @__PURE__ */ new Map();
  for (const [path4, list] of ranges) {
    const result2 = runGit3([
      "blame",
      "--first-parent",
      "-w",
      "-M",
      "-C",
      "--line-porcelain",
      `--since=@${sinceEpoch}`,
      ...list.flatMap(([a, b]) => ["-L", `${a},${b}`]),
      fix.parentSha,
      "--",
      path4
    ]);
    if (result2.exitCode !== 0) throw new Error(`szz: cannot blame ${path4} at ${fix.parentSha}: ${result2.stderr.trim()}`);
    let sha2 = null;
    let boundary2 = false;
    for (const line of result2.stdout.split("\n")) {
      const header = line.match(/^([0-9a-f]{40}) \d+ \d+(?: \d+)?$/);
      if (header) {
        sha2 = header[1];
        boundary2 = false;
      } else if (line === "boundary") {
        boundary2 = true;
      } else if (line.startsWith("	")) {
        const original = sha2 && !boundary2 ? landing.get(sha2) : void 0;
        if (original && line.slice(1).trim()) blamed.set(original, (blamed.get(original) ?? 0) + 1);
        sha2 = null;
      }
    }
  }
  return { status: "blamed", tooLarge: files > SZZ_MAX_FILES || changedLines > SZZ_MAX_CHANGED_LINES, files, changedLines, blamed };
}

// src/corpus/corrective.ts
var CORRECTIVE_LABELLER_VERSION = "1.0.0";
var MAX_FIX_LAG_SECONDS = 60 * 86400;
var LINE_SURVIVAL_MAX_LINES = 2e4;
function readRevertCommits(runGit3, branch, from, until) {
  const result2 = runGit3([
    "log",
    "--first-parent",
    "--reverse",
    "-i",
    "-E",
    "--grep=^revert\\b",
    "--grep=^this reverts commit",
    "--grep=^reverted https://",
    `--since=${from.toISOString()}`,
    `--until=${until.toISOString()}`,
    "--pretty=format:%H%x1f%P%x1f%ct%x1f%s%x1f%b%x1e",
    branch
  ]);
  if (result2.exitCode !== 0) throw new Error(`corrective: cannot read reverts on ${branch}: ${result2.stderr.trim()}`);
  const out = [];
  for (const entry2 of result2.stdout.split("")) {
    const [sha2 = "", parents = "", epochText = "", subject = "", body = ""] = entry2.replace(/^\n/, "").split("");
    const epoch = Number.parseInt(epochText, 10);
    if (!/^[0-9a-f]{40}$/.test(sha2) || !Number.isFinite(epoch) || epoch * 1e3 < from.getTime() || epoch * 1e3 >= until.getTime()) continue;
    out.push({ sha: sha2, parents: parents.trim().split(/\s+/).filter(Boolean), epoch, subject, body });
  }
  return out;
}
function collectFixEvents(fixPrs, revertCommits) {
  const events17 = [];
  const bySha = /* @__PURE__ */ new Map();
  for (const pr2 of fixPrs) {
    const event17 = {
      pr: pr2,
      sha: pr2.landed_sha ?? pr2.merge_sha,
      parentSha: pr2.base_sha,
      epoch: Math.floor(Date.parse(pr2.merged_at) / 1e3),
      title: pr2.title,
      body: pr2.body ?? "",
      labels: pr2.labels,
      closingIssues: pr2.closing_issues,
      authorLogin: pr2.author_login
    };
    events17.push(event17);
    bySha.set(pr2.merge_sha, event17);
    if (pr2.landed_sha) bySha.set(pr2.landed_sha, event17);
  }
  for (const commit of revertCommits) {
    const landed = bySha.get(commit.sha);
    if (landed) {
      landed.body = `${landed.body}
${commit.subject}
${commit.body}`;
      continue;
    }
    events17.push({
      pr: null,
      sha: commit.sha,
      parentSha: commit.parents[0] ?? commit.sha,
      epoch: commit.epoch,
      title: commit.subject,
      body: commit.body,
      labels: [],
      closingIssues: [],
      authorLogin: null
    });
  }
  return events17;
}
var REVERT_TITLE = /^\s*(?:\[[^\]]*\]\s*)?revert\b|\brevert(?:ed|s)?\s+"/i;
var REVERTS_COMMIT = /^\s*this reverts commit ([0-9a-f]{7,40})/gim;
var REVERT_OF_REVERT = /^\s*(?:\[[^\]]*\]\s*)?(?:revert\s+"revert\b|re-?land\b|reapply\b|re-?apply\b)/i;
var FIX_TITLE = /^\s*(?:\[[^\]]*\]\s*)*(?:[\w.-]+(?:\([^)]*\))?!?:\s*)?(?:hot)?fix(?:e[sd])?\b|^\s*(?:\[[^\]]*\]\s*)*bug ?fix\b/i;
var isFixSubject = (subject) => FIX_TITLE.test(subject);
var FIX_LABEL = /\b(?:bug|regression|hotfix)\b|^fix$|^type: ?fix$|^kind\/(?:bug|regression)$/i;
var REGRESSION_CONTEXT = /\b(?:(?:regress(?:ion|ed)?|broke(?:n)?|breakage|bug|crash\w*|fail\w*)\s+(?:in|from|by|after|since|introduced|caused)|caused by|introduced (?:in|by))\b[^.\n]{0,25}$/i;
var MAX_ORIGINALS_PER_ISSUE = 3;
var BACKPORT2 = /^\s*(?:\[[^\]]*\]\s*)*\[?(?:backport|cherry[- ]?pick)\b|\(cherry picked from commit [0-9a-f]{7,40}\)/im;
var REVERT_REASON = /\bdue to\b([^\n]*)/i;
var NON_DEFECT_REASON = /merge conflict|conflicts? with|(?:to|in order to)(?: be able to)? (?:cleanly )?revert|dependen(?:cy|t) (?:of|on)|depends on|land ?race|stack (?:is )?in a (?:weird|bad|broken) state|wait(?:ing)? for .{0,40}(?:confirm|approv|review)|before merging|needs? to (?:be )?land(?:ed)? internally|ghfirst|diff train/i;
function evidence2(kind, ref3 = null, count = null) {
  return { kind, ref: ref3, count };
}
function escapeRegExp2(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
var OriginalIndex = class {
  byNumber = /* @__PURE__ */ new Map();
  byPrefix = /* @__PURE__ */ new Map();
  constructor(originals) {
    for (const pr2 of originals) {
      this.byNumber.set(pr2.pr_number, pr2);
      for (const sha2 of /* @__PURE__ */ new Set([pr2.merge_sha, pr2.landed_sha, pr2.head_sha, ...pr2.relanded_merge_shas ?? []])) {
        if (!sha2) continue;
        const bucket = this.byPrefix.get(sha2.slice(0, 7)) ?? [];
        bucket.push({ sha: sha2, pr: pr2 });
        this.byPrefix.set(sha2.slice(0, 7), bucket);
      }
    }
  }
  /** The one original a SHA or SHA prefix names; null when unknown or ambiguous. */
  bySha(token) {
    const hits = (this.byPrefix.get(token.slice(0, 7)) ?? []).filter((h) => h.sha.startsWith(token));
    const prs = new Set(hits.map((h) => h.pr));
    return prs.size === 1 ? hits[0] : null;
  }
};
function citedNumbers(text, repo) {
  const out = [];
  const pattern = new RegExp(
    `https://github\\.com/${escapeRegExp2(repo)}/(?:pull|issues)/(\\d+)|\\b${escapeRegExp2(repo)}#(\\d+)\\b|(?:^|[^\\w/.#-])#(\\d+)\\b`,
    "gi"
  );
  for (const m of text.matchAll(pattern)) out.push({ n: Number(m[1] ?? m[2] ?? m[3]), index: m.index ?? 0 });
  return out;
}
function shaTokens(text) {
  const out = [];
  for (const m of text.matchAll(/\b([0-9a-f]{7,40})\b/g)) if (/[a-f]/.test(m[1])) out.push({ token: m[1], index: m.index ?? 0 });
  return out;
}
function detectCandidates(input) {
  const index = new OriginalIndex(input.originals);
  const drafts = /* @__PURE__ */ new Map();
  const eventsById = /* @__PURE__ */ new Map();
  const issueCiters = issueCitations(input.repo, input.originals, input.crossReferences);
  const szzStats = { fixes: 0, skipped: 0, too_large: 0 };
  const add2 = (original, event17, proxy, items, exclusion) => {
    if (original.pr_url === event17.pr?.pr_url) return;
    const lag = event17.epoch - Math.floor(Date.parse(original.merged_at) / 1e3);
    if (lag < 1 || lag > MAX_FIX_LAG_SECONDS) return;
    const id2 = correctiveCandidateId(original, { pr_url: event17.pr?.pr_url ?? null, sha: event17.sha }, proxy);
    eventsById.set(id2, event17);
    const draft = drafts.get(id2);
    if (!draft) {
      drafts.set(id2, { original, event: event17, proxy, evidence: [...items], exclusion });
      return;
    }
    for (const item of items) if (!draft.evidence.some((e) => e.kind === item.kind && e.ref === item.ref)) draft.evidence.push(item);
    draft.exclusion ??= exclusion;
  };
  for (const event17 of input.events) {
    const text = `${event17.title}
${event17.body}`;
    const common = commonExclusion(event17);
    if (isRevert(event17)) {
      const exclusion = common ?? revertExclusion(event17);
      const reason = evidence2("revert_reason", revertReasonClass(event17));
      for (const target2 of revertTargets(event17, text, input.repo, index)) {
        const ofRevert = REVERT_TITLE.test(target2.original.title) ? "revert_of_revert" : null;
        add2(target2.original, event17, "revert", [target2.evidence, reason], ofRevert ?? exclusion);
      }
      continue;
    }
    const signals = [];
    if (FIX_TITLE.test(event17.title)) signals.push(evidence2("fix_title_prefix"));
    for (const label2 of event17.labels) if (FIX_LABEL.test(label2)) signals.push(evidence2("fix_label", label2));
    const cited = /* @__PURE__ */ new Map();
    const cite = (original, item, at3) => {
      if (!REGRESSION_CONTEXT.test(text.slice(Math.max(0, at3 - 60), at3))) return;
      const items = cited.get(original) ?? [];
      items.push(item, evidence2("regression_in_marker"));
      cited.set(original, items);
    };
    for (const { n, index: at3 } of citedNumbers(text, input.repo)) {
      const original = index.byNumber.get(n);
      if (original) cite(original, evidence2("cites_original_pr", original.pr_url), at3);
    }
    for (const { token, index: at3 } of shaTokens(text)) {
      const hit = index.bySha(token);
      if (hit) cite(hit.pr, evidence2("cites_original_sha", hit.sha), at3);
    }
    const fixShaped = signals.length > 0;
    for (const issue of fixShaped ? event17.closingIssues : []) {
      const citers = issueCiters.get(issue) ?? [];
      if (citers.length > MAX_ORIGINALS_PER_ISSUE) continue;
      for (const { original, url } of citers) {
        if (original.pr_url === event17.pr?.pr_url) continue;
        const items = cited.get(original) ?? [];
        items.push(evidence2("closes_issue_citing_original", url));
        cited.set(original, items);
      }
    }
    for (const [original, items] of cited) add2(original, event17, "repair_reference", dedupeEvidence([...items, ...signals]), common);
    const closed = event17.closingIssues.flatMap((n) => {
      const issue = input.issues.get(n);
      return issue ? [{ n, issue }] : [];
    });
    for (const { n, issue } of closed) {
      const labels = regressionLabels(issue);
      const citers = issueCiters.get(n) ?? [];
      if (!labels.length || citers.length > MAX_ORIGINALS_PER_ISSUE) continue;
      for (const { original, url } of citers) {
        add2(original, event17, "regression_issue", [...labels.map((l) => evidence2("regression_issue_label", l)), evidence2("closes_issue_citing_original", url)], common);
      }
    }
    const bugs = closed.filter(({ issue }) => isBugIssue(issue));
    if (!bugs.length || !input.blame || !event17.pr) continue;
    const szz = input.blame(event17);
    szzStats.fixes++;
    if (szz.status === "skipped") {
      szzStats.skipped++;
      continue;
    }
    if (szz.tooLarge) szzStats.too_large++;
    const bugEvidence = bugs.map(({ issue }) => evidence2("closes_bug_issue", issue.url));
    for (const [original, lines] of szz.blamed) {
      add2(original, event17, "szz", [...bugEvidence, evidence2("blamed_lines", original.merge_sha, lines)], common ?? (szz.tooLarge ? "fix_too_large" : null));
    }
  }
  const candidates = [...drafts.entries()].map(([id2, d]) => ({
    schema_version: ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION,
    record_type: "candidate",
    candidate_id: id2,
    original: originalRef(d.original),
    fix: fixRef(d.event),
    lag_seconds: d.event.epoch - Math.floor(Date.parse(d.original.merged_at) / 1e3),
    proxy: d.proxy,
    confidence: PROXY_CONFIDENCE[d.proxy],
    evidence: d.evidence,
    status: d.exclusion ? "rejected" : "accepted",
    exclusion_code: d.exclusion,
    envelope: input.envelope
  }));
  candidates.sort((a, b) => a.original.merged_at.localeCompare(b.original.merged_at) || a.candidate_id.localeCompare(b.candidate_id));
  return { candidates, events: eventsById, szz: szzStats };
}
function isRevert(event17) {
  return REVERT_TITLE.test(event17.title) || /^\s*this reverts commit [0-9a-f]{7,40}/im.test(event17.body) || /^\s*reverts [\w.-]+\/[\w.-]+#\d+/im.test(event17.body);
}
function commonExclusion(event17) {
  if (isDependencyBotLogin(event17.authorLogin)) return "dependency_bot";
  if (BACKPORT2.test(`${event17.title}
${event17.body}`)) return "backport";
  return null;
}
var AUTOREVERT = /autorevert/i;
var INTERNAL_BUILD = /internal(?:ly)?\b|internalfb|fbcode|\bD\d{7,}\b|\bdiff\b.{0,30}\b(?:reverted|backed out)/i;
var PUBLIC_CI = /\b(?:ci|trunk|tests?|builds?|jobs?|lint|failures?|fail(?:s|ed|ing)?|break(?:s|ing)?|broke(?:n)?|red|flak\w*|timeouts?|timed out|segfaults?|crash\w*)\b|actions\/runs|hud\.pytorch/i;
function revertReasonClass(event17) {
  const reason = event17.body.match(REVERT_REASON)?.[1];
  if (!reason) return AUTOREVERT.test(event17.body) ? "autorevert" : "unstated";
  if (NON_DEFECT_REASON.test(reason)) return "collateral";
  if (AUTOREVERT.test(reason)) return "autorevert";
  if (INTERNAL_BUILD.test(reason)) return "internal_build";
  if (PUBLIC_CI.test(reason)) return "public_ci";
  return "other";
}
function revertExclusion(event17) {
  if (REVERT_OF_REVERT.test(event17.title)) return "revert_of_revert";
  const reason = event17.body.match(REVERT_REASON)?.[1];
  if (reason && NON_DEFECT_REASON.test(reason)) return "revert_non_defect";
  return null;
}
function revertTargets(event17, text, repo, index) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (original, item) => {
    if (original && !seen.has(original)) {
      seen.add(original);
      out.push({ original, evidence: item });
    }
  };
  for (const m of text.matchAll(REVERTS_COMMIT)) {
    const hit = index.bySha(m[1]);
    if (hit) push(hit.pr, evidence2("revert_message", hit.sha));
  }
  const prRef = new RegExp(`^\\s*reverts? ${escapeRegExp2(repo)}#(\\d+)|^\\s*reverted https://github\\.com/${escapeRegExp2(repo)}/pull/(\\d+)`, "gim");
  for (const m of text.matchAll(prRef)) {
    const original = index.byNumber.get(Number(m[1] ?? m[2]));
    push(original, evidence2("reverts_pr_reference", original?.pr_url ?? null));
  }
  if (!out.length) {
    for (const { token } of shaTokens(text)) {
      const hit = index.bySha(token);
      if (hit) push(hit.pr, evidence2("revert_message", hit.sha));
    }
  }
  if (!out.length) {
    const quoted = event17.title.match(/^\s*(?:\[[^\]]*\]\s*)?revert\s+"(.*)"/i)?.[1];
    for (const { n } of quoted ? citedNumbers(quoted, repo) : []) {
      const original = index.byNumber.get(n);
      push(original, evidence2("reverts_pr_reference", original?.pr_url ?? null));
    }
  }
  return out;
}
function issueCitations(repo, originals, crossReferences) {
  const out = /* @__PURE__ */ new Map();
  const issuePrefix = `https://github.com/${repo}/issues/`;
  for (const original of originals) {
    const merged = Math.floor(Date.parse(original.merged_at) / 1e3);
    for (const ref3 of crossReferences.get(original.pr_number) ?? []) {
      if (!ref3.url.startsWith(issuePrefix) || ref3.createdAtEpoch <= merged) continue;
      const issue = Number(ref3.url.slice(issuePrefix.length));
      if (!Number.isInteger(issue)) continue;
      const list = out.get(issue) ?? [];
      if (!list.some((e) => e.original === original)) list.push({ original, url: ref3.url });
      out.set(issue, list);
    }
  }
  return out;
}
function dedupeEvidence(items) {
  const seen = /* @__PURE__ */ new Set();
  return items.filter((e) => {
    const key = `${e.kind}\0${e.ref}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function originalRef(pr2) {
  return { pr_url: pr2.pr_url, merge_sha: pr2.merge_sha, merged_at: utc(Date.parse(pr2.merged_at)) };
}
function fixRef(event17) {
  return { pr_url: event17.pr?.pr_url ?? null, sha: event17.sha, merged_at: utc(event17.epoch * 1e3) };
}
function utc(ms2) {
  return new Date(ms2).toISOString().replace(/\.\d{3}Z$/, "Z");
}
function buildRepairPair(candidate, original, fix, runGit3) {
  const originalFiles = changedFiles(runGit3, original.base_sha, original.merge_sha);
  const fixChanges = changedFiles(runGit3, fix.parentSha, fix.pr?.merge_sha ?? fix.sha);
  const originalPaths = new Set(originalFiles.map((f) => f.path));
  const fixPaths = new Set(fixChanges.map((f) => f.path));
  const tests = { added: 0, modified: 0, deleted: 0 };
  for (const f of fixChanges) {
    if (!TEST_PATH.test(f.path)) continue;
    if (f.status === "A") tests.added++;
    else if (f.status === "D") tests.deleted++;
    else tests.modified++;
  }
  return {
    schema_version: candidate.schema_version,
    record_type: "repair_pair",
    candidate_id: candidate.candidate_id,
    original: candidate.original,
    fix: candidate.fix,
    lag_seconds: candidate.lag_seconds,
    proxy: candidate.proxy,
    confidence: candidate.confidence,
    files: {
      original: [...originalPaths].sort(),
      fix: [...fixPaths].sort(),
      fix_only: [...fixPaths].filter((p) => !originalPaths.has(p)).sort(),
      original_only: [...originalPaths].filter((p) => !fixPaths.has(p)).sort(),
      fix_preexisting: existingPaths(runGit3, original.merge_sha, [...fixPaths]).sort()
    },
    line_survival: lineSurvival(runGit3, original, fix.parentSha),
    fix_tests: tests,
    // Review metadata is not in the corpus cache; null means not collected.
    original_review: { reviewed: null, review_count: null, reviewer_count: null, first_review_latency_seconds: null },
    graph_distance: null,
    envelope: candidate.envelope
  };
}
function changedFiles(runGit3, from, to) {
  const result2 = runGit3(["diff", "--name-status", "--no-renames", "-z", from, to]);
  if (result2.exitCode !== 0) throw new Error(`corrective: cannot diff ${from}..${to}: ${result2.stderr.trim()}`);
  const parts = result2.stdout.split("\0").filter(Boolean);
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i].charAt(0), path: parts[i + 1] });
  return out;
}
function existingPaths(runGit3, sha2, paths) {
  const out = [];
  for (let i = 0; i < paths.length; i += 200) {
    const result2 = runGit3(["ls-tree", "-r", "--name-only", "-z", sha2, "--", ...paths.slice(i, i + 200)]);
    if (result2.exitCode !== 0) throw new Error(`corrective: cannot list ${sha2}: ${result2.stderr.trim()}`);
    out.push(...result2.stdout.split("\0").filter(Boolean));
  }
  return out;
}
function lineSurvival(runGit3, original, fixParent) {
  if (addedLineCount(runGit3, original.base_sha, original.merge_sha) > LINE_SURVIVAL_MAX_LINES) return null;
  const added = diffLines(runGit3, original.base_sha, original.merge_sha, "+");
  let total = 0;
  for (const lines of added.values()) for (const count of lines.values()) total += count;
  if (total === 0 || total > LINE_SURVIVAL_MAX_LINES) return null;
  const removed = diffLines(runGit3, original.merge_sha, fixParent, "-", [...added.keys()]);
  let lost = 0;
  for (const [path4, lines] of removed) {
    const mine = added.get(path4);
    if (!mine) continue;
    for (const [line, count] of lines) lost += Math.min(count, mine.get(line) ?? 0);
  }
  return Math.round((1 - lost / total) * 1e4) / 1e4;
}
function addedLineCount(runGit3, from, to) {
  const result2 = runGit3(["diff", "--numstat", "--no-renames", from, to]);
  if (result2.exitCode !== 0) throw new Error(`corrective: cannot diff ${from}..${to}: ${result2.stderr.trim()}`);
  let total = 0;
  for (const line of result2.stdout.split("\n")) {
    const added = Number(line.split("	")[0]);
    if (Number.isFinite(added)) total += added;
  }
  return total;
}
function diffLines(runGit3, from, to, side, paths) {
  const out = /* @__PURE__ */ new Map();
  if (paths && paths.length === 0) return out;
  const result2 = runGit3(["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", from, to, ...paths ? ["--", ...paths] : []]);
  if (result2.exitCode !== 0) throw new Error(`corrective: cannot diff ${from}..${to}: ${result2.stderr.trim()}`);
  let file = null;
  let inHeader = false;
  for (const line of result2.stdout.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = null;
      inHeader = true;
      continue;
    }
    if (line.startsWith("@@")) {
      inHeader = false;
      continue;
    }
    if (inHeader) {
      if (line.startsWith(side === "+" ? "+++ " : "--- ")) {
        const path4 = diffHeaderPath(line);
        if (path4 === null) file = null;
        else {
          file = out.get(path4) ?? /* @__PURE__ */ new Map();
          out.set(path4, file);
        }
      }
      continue;
    }
    if (!file || !line.startsWith(side)) continue;
    const content = line.slice(1).trim();
    if (content) file.set(content, (file.get(content) ?? 0) + 1);
  }
  return out;
}
function deriveCorrectiveRows(s2Rows, pairs, envelope) {
  const bases = [];
  for (const row of s2Rows) bases.push({ prUrl: row.prUrl, horizon_days: row.horizon_days, base_label_hash: canonicalHash(row), base_label_present: row.outcome.report_outcome !== null });
  return deriveCorrectiveRowsFromBases(bases, pairs, envelope);
}
function deriveCorrectiveRowsFromBases(bases, pairs, envelope) {
  const byOriginal = /* @__PURE__ */ new Map();
  for (const pair of pairs) {
    const list = byOriginal.get(pair.original.pr_url) ?? [];
    list.push(pair);
    byOriginal.set(pair.original.pr_url, list);
  }
  const out = [];
  for (const base of bases) {
    out.push(
      deriveCorrectiveLabel({
        prUrl: base.prUrl,
        horizon_days: base.horizon_days,
        base_label_hash: base.base_label_hash,
        base_label_present: base.base_label_present,
        repair_pairs: byOriginal.get(base.prUrl) ?? [],
        envelope
      })
    );
  }
  return out;
}
function correctiveEnvelope(branch, asOf, now) {
  return {
    schema_version: ARBITER_CORRECTIVE_REWORK_SCHEMA_VERSION,
    definition_version: CORRECTIVE_REWORK_DEFINITION_VERSION,
    labeller_version: CORRECTIVE_LABELLER_VERSION,
    integration_branch: branch,
    as_of: utc(asOf.getTime()),
    computed_at: utc(now.getTime())
  };
}
function correctiveCorpusRepo(input, deps) {
  const envelope = correctiveEnvelope(input.branch, input.asOf, deps.now());
  const reverts = readRevertCommits(deps.runGit, input.branch, input.from, input.asOf);
  const events17 = collectFixEvents([...input.originals, ...input.laterPrs], reverts);
  deps.onDiagnostic?.(`info: ${input.repo}: ${events17.length} fix events (${reverts.length} revert commits)`);
  const landing = input.szz ? buildLandingIndex(deps.runGit, input.branch, input.originals) : null;
  let blameFailures = 0;
  let blamed = 0;
  const blame = landing ? (event17) => {
    if (++blamed % 500 === 0) deps.onDiagnostic?.(`info: ${input.repo}: blamed ${blamed} bug fixes`);
    try {
      return blameFix(deps.runGit, { parentSha: event17.parentSha, tipSha: event17.pr?.merge_sha ?? event17.sha }, landing, event17.epoch - MAX_FIX_LAG_SECONDS - 86400);
    } catch (error) {
      blameFailures++;
      deps.onDiagnostic?.(`error: ${input.repo}: cannot blame ${event17.pr?.pr_url ?? event17.sha}: ${String(error).slice(0, 200)}`);
      return { status: "skipped", files: 0, changedLines: 0 };
    }
  } : void 0;
  const { candidates, events: eventsById, szz } = detectCandidates({
    repo: input.repo,
    originals: input.originals,
    events: events17,
    crossReferences: input.crossReferences,
    issues: input.issues,
    ...blame ? { blame } : {},
    envelope
  });
  const byUrl = new Map(input.originals.map((pr2) => [pr2.pr_url, pr2]));
  const repairPairs = [];
  const failedPairs = [];
  const accepted2 = candidates.filter((c) => c.status === "accepted");
  for (const [i, candidate] of accepted2.entries()) {
    if (i > 0 && i % 500 === 0) deps.onDiagnostic?.(`info: ${input.repo}: measured ${i}/${accepted2.length} repair pairs`);
    try {
      repairPairs.push(buildRepairPair(candidate, byUrl.get(candidate.original.pr_url), eventsById.get(candidate.candidate_id), deps.runGit));
    } catch (error) {
      failedPairs.push(candidate.candidate_id);
      deps.onDiagnostic?.(`error: ${input.repo}: cannot measure pair ${candidate.candidate_id}: ${String(error).slice(0, 200)}`);
    }
  }
  return {
    candidates,
    repairPairs,
    corrective: deriveCorrectiveRows(input.s2Rows, repairPairs, envelope),
    failedPairs,
    szz: { ...szz, skipped: szz.skipped - blameFailures, failed: blameFailures }
  };
}
function summarizeCorrective(result2, originals) {
  const count = (items, key) => items.reduce((acc, item) => (acc[key(item)] = (acc[key(item)] ?? 0) + 1, acc), {});
  const byHorizon = {};
  for (const row of result2.corrective) {
    const h = byHorizon[row.horizon_days] ??= { rows: 0, true: 0, false: 0, null: 0, true_share: null };
    h.rows++;
    h[String(row.corrective)]++;
  }
  for (const h of Object.values(byHorizon)) h.true_share = h.true + h.false ? Math.round(h.true / (h.true + h.false) * 1e4) / 1e4 : null;
  const flagged = new Set(result2.repairPairs.map((p) => p.original.pr_url));
  return {
    candidates: result2.candidates.length,
    candidates_by_proxy_status: count(result2.candidates, (c) => `${c.proxy}:${c.status}`),
    exclusions: count(result2.candidates.filter((c) => c.exclusion_code), (c) => c.exclusion_code),
    revert_reasons: count(
      result2.candidates.filter((c) => c.proxy === "revert" && c.status === "accepted"),
      (c) => c.evidence.find((e) => e.kind === "revert_reason")?.ref ?? "unstated"
    ),
    szz: result2.szz,
    repair_pairs: result2.repairPairs.length,
    direct_push_fixes: result2.repairPairs.filter((p) => p.fix.pr_url === null).length,
    failed_pairs: result2.failedPairs.length,
    originals,
    originals_with_fix_60d: flagged.size,
    originals_with_fix_60d_share: originals ? Math.round(flagged.size / originals * 1e4) / 1e4 : null,
    corrective_by_horizon: byHorizon
  };
}

// src/report/stats.ts
function round42(value) {
  return Math.round((value + Number.EPSILON) * 1e4) / 1e4;
}
function roundedInterval(low, high, value) {
  let lo = round42(Math.max(0, Math.min(1, low)));
  let hi = round42(Math.max(0, Math.min(1, high)));
  if (value !== void 0) {
    lo = Math.min(lo, round42(value));
    hi = Math.max(hi, round42(value));
  }
  return { low: lo, high: hi };
}
function wilsonInterval(k, n, z = 1.959964) {
  if (!Number.isFinite(k) || !Number.isFinite(n) || n < 0 || k < 0 || k > n || !Number.isInteger(k) || !Number.isInteger(n) || z <= 0) {
    throw new RangeError("wilsonInterval requires integer counts with 0 <= k <= n and z > 0");
  }
  if (n === 0) return null;
  const p = k / n;
  const z2 = z * z;
  const den = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / den;
  const half = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n) / den;
  return roundedInterval(center - half, center + half, p);
}
function katzLogRatioInterval(k1, n1, k2, n2) {
  for (const [k, n] of [[k1, n1], [k2, n2]]) {
    if (!Number.isInteger(k) || !Number.isInteger(n) || n < 0 || k < 0 || k > n) {
      throw new RangeError("katzLogRatioInterval requires integer counts with 0 <= k <= n");
    }
  }
  const corrected = [k1, n1 - k1, k2, n2 - k2].some((x) => x === 0);
  const a = k1 + (corrected ? 0.5 : 0);
  const b = n1 - k1 + (corrected ? 0.5 : 0);
  const c = k2 + (corrected ? 0.5 : 0);
  const d = n2 - k2 + (corrected ? 0.5 : 0);
  const ratio3 = a / (a + b) / (c / (c + d));
  const se = Math.sqrt(1 / a - 1 / (a + b) + 1 / c - 1 / (c + d));
  const low = Math.exp(Math.log(ratio3) - 1.959964 * se);
  const high = Math.exp(Math.log(ratio3) + 1.959964 * se);
  const r = round42(ratio3);
  return { ratio: r, low: Math.min(r, round42(low)), high: Math.max(r, round42(high)) };
}
function nearestRankQuartiles(sorted) {
  if (!sorted.length) return null;
  for (let i = 0; i < sorted.length; i++) {
    if (!Number.isFinite(sorted[i]) || i > 0 && sorted[i] < sorted[i - 1]) {
      throw new RangeError("nearestRankQuartiles requires finite ascending values");
    }
  }
  const at3 = (q) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
  return [at3(0.25), at3(0.5), at3(0.75)];
}
function quartileOf(value, cuts) {
  if (!Number.isFinite(value) || cuts.some((n, i) => !Number.isFinite(n) || i > 0 && n < cuts[i - 1])) {
    throw new RangeError("quartileOf requires finite values and ascending cuts");
  }
  return value <= cuts[0] ? "q1" : value <= cuts[1] ? "q2" : value <= cuts[2] ? "q3" : "q4";
}

// src/retrospective/results.ts
var DAY_MS = 864e5;
var keyOf = (pr2) => `${pr2.pr_number}:${pr2.merge_sha}`;
var ordered = (reasons2) => REPORT_SUPPRESSION_REASONS.filter((reason) => reasons2.includes(reason));
function deriveRetrospectiveTarget(pr2, target2, horizonDays, labels) {
  const state2 = (status, positive = null) => ({ target: target2, horizon_days: horizonDays, status, positive });
  const rows = labels.s2Labels.filter(
    (base) => base.label.horizon_days === horizonDays && base.merge_sha === pr2.merge_sha && base.pr_number === pr2.pr_number
  );
  if (!rows.length) return state2("missing");
  let s2 = rows[0];
  if (rows.length > 1) {
    const at3 = (base) => Date.parse(base.computed_at ?? "");
    const newest = Math.max(...rows.map(at3));
    const latest = rows.filter((base) => at3(base) === newest);
    if (latest.length !== 1) return state2("missing");
    s2 = latest[0];
  }
  const pairs = labels.repairPairs.filter(
    (pair) => pair.original.pr_url === s2.pr_url
  );
  if (pairs.some((pair) => pair.original.merge_sha !== pr2.merge_sha))
    return state2("missing");
  const [row] = deriveCorrectiveRowsFromBases(
    [
      {
        prUrl: s2.pr_url,
        horizon_days: horizonDays,
        base_label_hash: s2.label.label_hash,
        base_label_present: s2.label.outcome.report_outcome !== null
      }
    ],
    pairs,
    { ...labels.envelope, definition_version: target2 }
  );
  if (!row || row.corrective === null)
    return state2(
      s2.label.outcome.reason_codes.includes("missing_horizon") ? "immature" : "missing"
    );
  const merged = Date.parse(pr2.merged_at);
  const asOf = Date.parse(labels.envelope.as_of);
  if (!Number.isFinite(merged) || !Number.isFinite(asOf))
    return state2("missing");
  if (merged + horizonDays * DAY_MS > asOf) return state2("immature");
  return state2("mature", row.corrective);
}
function cell2(n, value, k, reasons2) {
  const interval = value === null ? null : wilsonInterval(k, n);
  if (reasons2.length || value === null || interval === null)
    return {
      basis: "out_of_sample_prediction",
      n,
      value: null,
      ci: null,
      suppressed: true,
      // A zero denominator has no value to show, whatever the floor is.
      suppression_reasons: ordered(
        reasons2.length ? reasons2 : ["n_below_floor"]
      )
    };
  return {
    basis: "out_of_sample_prediction",
    n,
    value,
    ci: { ...interval, level: 0.95 },
    suppressed: false,
    suppression_reasons: []
  };
}
function buildRetrospectiveResult(rows, key, policy2, readerCutoff) {
  const d = deriveRetrospectiveCounts(rows, key, readerCutoff);
  const floor = policy2.min_reworked_for_retrospective;
  const whole = d.counts.positive < floor ? ["reworked_below_floor"] : [];
  const reasonsFor = (n, needsPositives) => [
    ...whole,
    ...n < policy2.min_cell_n ? ["n_below_floor"] : [],
    ...needsPositives && n < floor ? ["reworked_below_floor"] : []
  ];
  const precision = cell2(
    d.precision.n,
    d.precision.value,
    d.counts.tp,
    reasonsFor(d.precision.n, true)
  );
  const recall = cell2(
    d.recall.n,
    d.recall.value,
    d.counts.tp,
    reasonsFor(d.recall.n, true)
  );
  const flag_rate = cell2(
    d.flag_rate.n,
    d.flag_rate.value,
    d.counts.flagged,
    reasonsFor(d.flag_rate.n, false)
  );
  const base_rate = cell2(
    d.base_rate.n,
    d.base_rate.value,
    d.counts.positive,
    reasonsFor(d.base_rate.n, false)
  );
  const cells = [precision, recall, flag_rate, base_rate];
  const suppressed = cells.every((c) => c.suppressed);
  return {
    ...key,
    basis: "out_of_sample_prediction",
    status: suppressed ? "suppressed" : "shown",
    suppression_reasons: suppressed ? ordered([...whole, ...cells.flatMap((c) => c.suppression_reasons)]) : [],
    counts: d.counts,
    excluded: d.excluded,
    not_scored: d.not_scored,
    not_evaluable: d.not_evaluable,
    precision,
    recall,
    flag_rate,
    base_rate
  };
}
var SHA256 = /^[0-9a-f]{64}$/;
function provenanceGap(scoring, input) {
  const { head: head2, calibrations } = scoring;
  if (scoring.data_origin !== input.dataOrigin) return "artifact_unverified";
  if (!input.horizons.includes(head2.horizon_days))
    return "target_not_supported";
  const t = head2.training;
  const available = calibrations.filter((c) => c.status === "available");
  const complete = SHA256.test(head2.artifact_sha256) && (t.split_manifest_sha256 === null || SHA256.test(t.split_manifest_sha256)) && (t.dataset_version !== null || SHA256.test(t.dataset_sha256 ?? "")) && Number.isFinite(Date.parse(t.rows_merged_before)) && Number.isFinite(Date.parse(t.labels_observed_by)) && Number.isFinite(Date.parse(head2.trained_at)) && available.length > 0 && new Set(calibrations.map((c) => c.calibration_ref)).size === calibrations.length && calibrations.every((c) => c.head_ref === head2.head_ref) && available.every((c) => c.threshold !== null && c.version !== null);
  return complete ? null : "provenance_invalid";
}
function buildRetrospective(input) {
  const { scoring, policy: policy2 } = input;
  const agentAt = /* @__PURE__ */ new Map();
  for (const row of input.evidence)
    agentAt.set(
      keyOf(row),
      agentAt.has(keyOf(row)) ? void 0 : row.agent_at_merge
    );
  const seen = /* @__PURE__ */ new Set();
  for (const pr2 of input.prs) {
    if (seen.has(keyOf(pr2)))
      throw new TypeError("Retrospective results: duplicate PR");
    seen.add(keyOf(pr2));
  }
  const bare = (pr2) => ({
    pr_number: pr2.pr_number,
    merge_sha: pr2.merge_sha,
    merged_at: pr2.merged_at,
    agent_at_merge: agentAt.get(keyOf(pr2)) ?? "unknown",
    targets: [],
    predictions: []
  });
  const unavailable3 = (reasons2) => ({
    retrospective: {
      status: "unavailable",
      unavailable_reasons: reasons2,
      heads: [],
      calibrations: [],
      results: [],
      scored_not_reported: null
    },
    prs: input.prs.map(bare),
    eligibility: { retrospective: false, reasons: ["no_model_provenance"] }
  });
  if (scoring.status !== "ok") return unavailable3([...scoring.reasons]);
  const gap = provenanceGap(scoring, input);
  if (gap) return unavailable3([gap]);
  const { head: head2 } = scoring;
  const predictions = /* @__PURE__ */ new Map();
  for (const scored of scoring.prs) {
    if (predictions.has(keyOf(scored)))
      throw new TypeError("Retrospective results: PR scored twice");
    predictions.set(keyOf(scored), scored.predictions);
  }
  if (predictions.size !== input.prs.length || input.prs.some((pr2) => !predictions.has(keyOf(pr2))))
    throw new TypeError(
      "Retrospective results: predictions do not match the cohort"
    );
  const prs = input.prs.map(
    (pr2) => ({
      ...bare(pr2),
      targets: [
        deriveRetrospectiveTarget(
          pr2,
          head2.target,
          head2.horizon_days,
          input.labels
        )
      ],
      predictions: predictions.get(keyOf(pr2)).map((p) => ({ ...p }))
    })
  );
  const readerCutoff = head2.reader?.knowledge_cutoff ?? null;
  const periods = RETROSPECTIVE_PERIODS.filter(
    (period) => period === "all" || readerCutoff !== null
  );
  const results = scoring.calibrations.filter((c) => c.status === "available").flatMap(
    (c) => periods.flatMap(
      (period) => RETROSPECTIVE_SEGMENTS.map(
        (segment) => buildRetrospectiveResult(
          prs,
          {
            target: head2.target,
            horizon_days: head2.horizon_days,
            calibration_ref: c.calibration_ref,
            segment,
            period
          },
          policy2,
          readerCutoff
        )
      )
    )
  );
  const shown = results.some((r) => r.status === "shown");
  return {
    retrospective: {
      status: "available",
      unavailable_reasons: [],
      heads: [structuredClone(head2)],
      calibrations: structuredClone(scoring.calibrations),
      results,
      scored_not_reported: structuredClone(scoring.scored_not_reported ?? null)
    },
    prs,
    eligibility: {
      retrospective: shown,
      reasons: shown ? [] : ordered(results.flatMap((r) => r.suppression_reasons))
    }
  };
}
var RETROSPECTIVE_REASONS = [
  "reworked_below_floor",
  "no_model_provenance"
];
function composeReportV2(v12, build) {
  const {
    retrospective: _retrospective,
    model_provenance: _provenance,
    ...core
  } = structuredClone(v12);
  void _retrospective;
  void _provenance;
  const byNumber = /* @__PURE__ */ new Map();
  for (const row of build.prs)
    byNumber.set(row.pr_number, byNumber.has(row.pr_number) ? void 0 : row);
  if (build.prs.length !== v12.prs.length)
    throw new TypeError(
      "Retrospective results: cohort is not the report\u2019s PRs"
    );
  return {
    ...core,
    schema_version: ARBITER_REPORT_V2_SCHEMA_VERSION,
    policy: { ...core.policy, min_local_calibration_labels: null },
    prs: core.prs.map((pr2) => {
      const { prediction: _prediction, ...row } = pr2;
      void _prediction;
      const built = byNumber.get(pr2.pr_number);
      if (!built)
        throw new TypeError(
          "Retrospective results: cohort is not the report\u2019s PRs"
        );
      return {
        ...row,
        agent_at_merge: built.agent_at_merge,
        ...built.author_is_bot === void 0 ? {} : { author_is_bot: built.author_is_bot },
        ...built.dependency_bot === void 0 ? {} : { dependency_bot: built.dependency_bot },
        targets: built.targets,
        predictions: built.predictions
      };
    }),
    eligibility: {
      ...core.eligibility,
      retrospective: build.eligibility.retrospective,
      reasons: ordered([
        ...core.eligibility.reasons.filter(
          (reason) => !RETROSPECTIVE_REASONS.includes(reason)
        ),
        ...build.eligibility.reasons
      ])
    },
    retrospective: build.retrospective
  };
}

// src/report/suppression.ts
var DEFAULT_REPORT_POLICY = Object.freeze({
  policy_version: "1.0.0",
  min_cell_n: 20,
  min_agent_coverage: 0.6,
  min_harness_coverage: 0.6,
  min_exact_model_coverage: 0.6,
  min_cost_coverage: 0.6,
  min_reworked_for_retrospective: 20,
  ci_method: "wilson",
  ci_level: 0.95
});
var ArbiterReportBuildError = class extends Error {
  constructor(errors) {
    super(
      `Cannot build arbiter_report/v1: ${errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`
    );
    this.errors = errors;
    this.name = "ArbiterReportBuildError";
  }
  errors;
};
var ordered2 = (reasons2) => REPORT_SUPPRESSION_REASONS.filter((r) => reasons2.includes(r));
function hide(cell3, reasons2) {
  cell3.suppressed = true;
  cell3.value = null;
  cell3.ci = null;
  cell3.suppression_reasons = ordered2([...cell3.suppression_reasons, ...reasons2]);
}
function rowsCells(row) {
  return Object.entries(row).filter(
    ([key]) => key === "cell" || key === "ratio" || key.endsWith("_rate")
  ).map(([, value]) => value);
}
function applyReportSuppression(draft, policy2 = DEFAULT_REPORT_POLICY) {
  const report = structuredClone(draft);
  report.policy = structuredClone(policy2);
  const executed = report.prs.filter(
    (pr2) => pr2.attribution.exact_model.evidence === "first_party_executed"
  );
  const executedRate = executed.length / Math.max(1, report.coverage.prs_enumerated);
  const exact = report.coverage.attribution.exact_model.rate >= policy2.min_exact_model_coverage && executedRate >= policy2.min_exact_model_coverage;
  const harness = report.coverage.attribution.harness.rate >= policy2.min_harness_coverage;
  const comparablePriced = executed.filter(
    (pr2) => pr2.cost?.actual_usd !== null && pr2.cost?.actual_usd !== void 0
  ).length;
  const priced = Math.min(
    report.cost?.actual.prs_priced ?? 0,
    comparablePriced
  );
  const actualCoverage = priced / Math.max(1, executed.length);
  const actual = !!report.cost && !report.cost.actual.suppressed && priced >= policy2.min_cell_n && actualCoverage >= policy2.min_cost_coverage;
  const eligibility = report.eligibility;
  eligibility.exact_model_table = exact;
  eligibility.harness_table = harness;
  eligibility.cost_adjusted_by_model = exact && actual;
  eligibility.retrospective = !!report.model_provenance && !!report.retrospective && report.retrospective.n_reworked >= policy2.min_reworked_for_retrospective;
  const modelReasons = exact ? [] : harness ? ["exact_model_coverage_below_floor", "harness_only_evidence"] : ["exact_model_coverage_below_floor"];
  const harnessReasons = harness ? [] : ["harness_coverage_below_floor"];
  const costReasons = exact ? actual ? [] : ["cost_coverage_below_floor"] : modelReasons;
  const sectionReasons = {
    survival_by_horizon: [],
    risk_ratios: [],
    survival_by_model: modelReasons,
    survival_by_harness: harnessReasons,
    cost_adjusted_survival_by_model: costReasons
  };
  for (const [name, section2] of Object.entries(report.aggregates)) {
    const reason = sectionReasons[name];
    for (const row of section2.rows)
      for (const cell3 of rowsCells(row)) {
        if (cell3.n < policy2.min_cell_n) hide(cell3, ["n_below_floor"]);
        if (reason.length) hide(cell3, reason);
      }
    const cells = section2.rows.flatMap(
      rowsCells
    );
    if (reason.length || !cells.length || cells.every((c) => c.suppressed)) {
      section2.status = "suppressed";
      section2.suppression_reasons = ordered2([
        ...section2.suppression_reasons,
        ...reason,
        ...cells.flatMap((c) => c.suppression_reasons),
        ...!cells.length ? ["n_below_floor"] : []
      ]);
    } else {
      section2.status = "shown";
      section2.suppression_reasons = [];
    }
  }
  eligibility.cost_adjusted_by_model = eligibility.cost_adjusted_by_model && report.aggregates.cost_adjusted_survival_by_model.rows.some(
    (row) => !row.cell.suppressed
  );
  eligibility.model_routing_cta = exact && report.aggregates.survival_by_model.rows.some((r) => !r.cell.suppressed);
  eligibility.reasons = ordered2([
    ...modelReasons,
    ...harnessReasons,
    ...costReasons,
    ...report.coverage.attribution.agent.rate < policy2.min_agent_coverage ? ["agent_coverage_below_floor"] : []
  ]);
  if (report.retrospective) {
    const reasons2 = [];
    if (!report.model_provenance) reasons2.push("no_model_provenance");
    if (report.retrospective.n_reworked < policy2.min_reworked_for_retrospective)
      reasons2.push("reworked_below_floor");
    for (const [name, cell3] of Object.entries({
      precision: report.retrospective.precision,
      recall: report.retrospective.recall,
      flagged_share: report.retrospective.flagged_share
    })) {
      if (cell3.n < policy2.min_cell_n) hide(cell3, ["n_below_floor"]);
      if (name !== "flagged_share" && cell3.n < policy2.min_reworked_for_retrospective)
        hide(cell3, ["reworked_below_floor"]);
      if (reasons2.length) hide(cell3, reasons2);
    }
    report.retrospective.suppressed = !eligibility.retrospective || [
      report.retrospective.precision,
      report.retrospective.recall,
      report.retrospective.flagged_share
    ].every((c) => c.suppressed);
    report.retrospective.suppression_reasons = report.retrospective.suppressed ? ordered2([
      ...reasons2,
      ...report.retrospective.precision.suppression_reasons
    ]) : [];
  }
  if (report.cost) {
    for (const part of [report.cost.actual, report.cost.estimated])
      if (part.prs_priced < policy2.min_cell_n) {
        part.total_usd = null;
        part.suppressed = true;
        part.suppression_reasons = ordered2([
          ...part.suppression_reasons,
          "n_below_floor"
        ]);
      }
  }
  const valid = validateArbiterReportV1(report);
  if (!valid.ok) throw new ArbiterReportBuildError(valid.errors);
  return valid.value;
}

// src/report/aggregate.ts
var OUTCOMES = ["survived", "followup", "substantially_rewritten", "reverted"];
var emptySection = (rows) => ({ basis: "descriptive", status: "shown", suppression_reasons: [], rows });
function makeCell(k, n) {
  const ci2 = wilsonInterval(k, n);
  return { basis: "descriptive", n, value: n ? Math.round(k / n * 1e4) / 1e4 : null, ci: ci2 ? { ...ci2, level: 0.95 } : null, suppressed: false, suppression_reasons: [] };
}
function ratioCell(ratio3, n, ci2) {
  return { basis: "descriptive", n, value: ratio3, ci: ci2 ? { low: ci2.low, high: ci2.high, level: 0.95 } : null, suppressed: false, suppression_reasons: [] };
}
function labelAt(pr2, horizon3) {
  return pr2.labels.find((label2) => label2.horizon_days === horizon3);
}
function bucketFor(pr2, feature, cuts) {
  if (feature === "tests_changed") return pr2.features.tests_changed === null ? null : pr2.features.tests_changed ? "true" : "false";
  if (feature === "files_touched_bucket") return pr2.features.files_touched_bucket;
  if (pr2.features.loc_touched === null || !cuts) return null;
  return quartileOf(pr2.features.loc_touched, cuts);
}
var reworked = (label2) => ["followup", "substantially_rewritten", "reverted"].includes(label2.outcome.report_outcome ?? "");
function buildAggregates(prs, horizons) {
  const survival = [];
  const risks = [];
  const models = [];
  const harnesses = [];
  for (const h of [...horizons].sort((a, b) => a - b)) {
    const labelled = prs.flatMap((pr2) => {
      const l = labelAt(pr2, h);
      return l?.outcome.report_outcome ? [{ pr: pr2, l }] : [];
    });
    for (const outcome2 of OUTCOMES) {
      const selected = labelled.filter(({ l }) => l.outcome.report_outcome === outcome2);
      survival.push({ horizon_days: h, outcome: outcome2, cell: makeCell(selected.length, labelled.length) });
    }
    for (const feature of Object.keys(REPORT_FEATURE_BUCKETS)) {
      const locValues = feature === "loc_touched" ? labelled.map(({ pr: pr2 }) => pr2.features.loc_touched).filter((v) => v !== null).sort((a, b) => a - b) : [];
      const cuts = nearestRankQuartiles(locValues);
      const buckets = REPORT_FEATURE_BUCKETS[feature];
      for (const bucket of buckets) {
        const group = labelled.filter(({ pr: pr2 }) => bucketFor(pr2, feature, cuts) === bucket);
        const outside = labelled.filter(({ pr: pr2 }) => bucketFor(pr2, feature, cuts) !== null && bucketFor(pr2, feature, cuts) !== bucket);
        const ki = group.filter(({ l }) => reworked(l)).length;
        const ko = outside.filter(({ l }) => reworked(l)).length;
        const ciRate = wilsonInterval(ki, group.length);
        const ciBase = wilsonInterval(ko, outside.length);
        const rr = group.length && outside.length ? katzLogRatioInterval(ki, group.length, ko, outside.length) : null;
        risks.push({ horizon_days: h, feature, bucket, rework_rate: makeCell(ki, group.length), baseline_rate: makeCell(ko, outside.length), ratio: ratioCell(rr?.ratio ?? null, Math.min(group.length, outside.length), rr) });
        if (!ciRate || !ciBase) {
        }
      }
    }
    const modelIds = [...new Set(labelled.map(({ pr: pr2 }) => pr2.attribution.exact_model.id).filter((v) => !!v))].sort();
    for (const id2 of modelIds) {
      const group = labelled.filter(({ pr: pr2 }) => pr2.attribution.exact_model.id === id2);
      models.push({ horizon_days: h, model_id: id2, cell: makeCell(group.filter(({ l }) => l.outcome.survived === true).length, group.length) });
    }
    const harnessIds = [...new Set(labelled.map(({ pr: pr2 }) => pr2.attribution.harness.id).filter((v) => !!v))].sort();
    for (const id2 of harnessIds) {
      const group = labelled.filter(({ pr: pr2 }) => pr2.attribution.harness.id === id2);
      harnesses.push({ horizon_days: h, harness_id: id2, cell: makeCell(group.filter(({ l }) => l.outcome.survived === true).length, group.length) });
    }
  }
  return {
    survival_by_horizon: emptySection(survival),
    risk_ratios: emptySection(risks),
    survival_by_model: emptySection(models),
    survival_by_harness: emptySection(harnesses),
    cost_adjusted_survival_by_model: emptySection([])
  };
}
function buildCoverage(prs, horizons) {
  const missingByHorizon = [...horizons].sort((a, b) => a - b).map((h) => {
    const labels = prs.map((pr2) => labelAt(pr2, h)).filter((label2) => !!label2);
    const missing = /* @__PURE__ */ new Map();
    for (const label2 of labels) if (!label2.outcome.report_outcome) for (const reason of label2.outcome.reason_codes) missing.set(reason, (missing.get(reason) ?? 0) + 1);
    return { horizon_days: h, labelled: labels.filter((label2) => !!label2.outcome.report_outcome).length, missing: [...missing.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([reason, count]) => ({ reason, count })) };
  });
  const identifiedAgent = prs.filter((pr2) => pr2.attribution.agent.status === "agent").length;
  const identifiedHarness = prs.filter((pr2) => !!pr2.attribution.harness.id).length;
  const identifiedModel = prs.filter((pr2) => !!pr2.attribution.exact_model.id).length;
  const methods2 = [];
  const tallies = /* @__PURE__ */ new Map();
  for (const pr2 of prs) for (const [dimension2, values] of [["agent", pr2.attribution.agent.methods], ["harness", pr2.attribution.harness.methods], ["exact_model", pr2.attribution.exact_model.methods]]) for (const method of values) {
    const key = `${dimension2}	${method}`;
    tallies.set(key, (tallies.get(key) ?? 0) + 1);
  }
  for (const [key, count] of [...tallies.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const [dimension2, method] = key.split("	");
    methods2.push({ dimension: dimension2, method, count });
  }
  return {
    basis: "descriptive",
    prs_enumerated: prs.length,
    prs_eligible: prs.filter((pr2) => pr2.labels.some((label2) => !!label2.outcome.report_outcome)).length,
    labels_by_horizon: missingByHorizon,
    attribution: {
      agent: { identified_agent: identifiedAgent, identified_human_signal: 0, unknown: prs.length - identifiedAgent, rate: prs.length ? Math.round(identifiedAgent / prs.length * 1e4) / 1e4 : 0 },
      harness: { identified: identifiedHarness, unknown: prs.length - identifiedHarness, rate: prs.length ? Math.round(identifiedHarness / prs.length * 1e4) / 1e4 : 0 },
      exact_model: { identified: identifiedModel, unknown: prs.length - identifiedModel, rate: prs.length ? Math.round(identifiedModel / prs.length * 1e4) / 1e4 : 0 },
      methods: methods2
    }
  };
}

// src/report/build.ts
function buildReportDraft(input) {
  const horizons = [...input.horizons].sort((a, b) => a - b);
  const prs = [...input.prs].sort((a, b) => a.merged_at.localeCompare(b.merged_at) || a.pr_number - b.pr_number);
  return {
    schema_version: "arbiter_report/v1",
    data_origin: "scan",
    repo: { host: "github", owner: input.owner, name: input.repo },
    scan: {
      scanned_at: input.scannedAt,
      as_of: input.asOf,
      scanner: { package: "@hokusai/scan", version: input.scannerVersion },
      integration_branch: input.integrationBranch,
      lookback_days: input.lookbackDays,
      window: { merged_from: input.mergedFrom, merged_to: input.mergedTo },
      horizons_days: horizons,
      contracts: { candidate_features: "candidate_features/v1", survival_label: "1.0.0", labeller_version: SCAN_CONTRACT.labellerVersion, normalization_version: SCAN_CONTRACT.normalizationVersion }
    },
    policy: structuredClone(input.policy ?? DEFAULT_REPORT_POLICY),
    coverage: buildCoverage(prs, horizons),
    prs,
    aggregates: buildAggregates(prs, horizons),
    cost: null,
    retrospective: null,
    model_provenance: null,
    eligibility: { exact_model_table: false, harness_table: false, cost_adjusted_by_model: false, retrospective: false, model_routing_cta: false, reasons: [] }
  };
}
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object2 = value;
    return `{${Object.keys(object2).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object2[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function emitReport(draft, policy2 = DEFAULT_REPORT_POLICY) {
  const report = applyReportSuppression(draft, policy2);
  const validation = validateArbiterReportV1(report);
  if (!validation.ok) throw new Error(`Invalid arbiter_report/v1: ${validation.errors.map((error) => `${error.path}: ${error.message}`).join("; ")}`);
  return `${JSON.stringify(JSON.parse(canonicalJson(report)), null, 2)}
`;
}
function emitReportV2(draft, retrospective, policy2 = DEFAULT_REPORT_POLICY) {
  const v12 = applyReportSuppression(draft, policy2);
  const report = composeReportV2({ ...v12, data_origin: retrospective.dataOrigin === "fixture" ? "fixture" : v12.data_origin }, retrospective.build);
  const validation = validateArbiterReportV2(report);
  if (!validation.ok) throw new Error(`Invalid arbiter_report/v2: ${validation.errors.map((error) => `${error.path}: ${error.message}`).join("; ")}`);
  return `${JSON.stringify(JSON.parse(canonicalJson(report)), null, 2)}
`;
}

// src/corpus/feature-capture.ts
import { randomUUID } from "node:crypto";
import { existsSync as existsSync4, mkdirSync as mkdirSync2, readFileSync as readFileSync4, renameSync as renameSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join7 } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

// src/corpus/features.ts
import { createHash as createHash3 } from "node:crypto";
var MANIFEST_COLUMNS = REWORK_RISK_FEATURE_MANIFEST.entries.map((entry2) => entry2.name);
var CI_FAILED_STATES = ["FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ERROR"];
var sha2562 = (text) => createHash3("sha256").update(text).digest("hex");
var hours = (ms2) => Number((ms2 / 36e5).toFixed(4));
function ms(at3) {
  return Date.parse(at3);
}
function byTime(events17) {
  return events17.map((event17, index) => ({ event: event17, index })).sort((a, b) => ms(a.event.at) - ms(b.event.at) || a.index - b.index).map(({ event: event17 }) => event17);
}
function titleAt(evidence3, asOf, historicalOnly = false) {
  if (historicalOnly && evidence3.history_complete?.title !== true) return null;
  const renames = byTime(evidence3.renames);
  if (renames.length === 0) return evidence3.title;
  const cutoff = ms(asOf);
  const seen = renames.filter((rename) => ms(rename.at) <= cutoff);
  return seen.at(-1)?.to ?? renames[0].from;
}
function bodyAt(evidence3, asOf, historicalOnly = false) {
  if (historicalOnly && evidence3.history_complete?.body !== true) return null;
  const cutoff = ms(asOf);
  const lastEdit = typeof evidence3.last_edited_at === "string" ? ms(evidence3.last_edited_at) : null;
  if (evidence3.body_edits.length === 0) {
    if (lastEdit !== null && !(lastEdit <= cutoff)) return null;
    return evidence3.body ?? "";
  }
  const version = byTime(evidence3.body_edits).filter((edit) => ms(edit.at) <= cutoff).at(-1)?.body;
  if (version != null) return version;
  if (lastEdit !== null && lastEdit <= cutoff && evidence3.body_edits.every((edit) => ms(edit.at) <= lastEdit)) {
    return evidence3.body;
  }
  return null;
}
function labelsAt(evidence3, asOf) {
  const cutoff = ms(asOf);
  const labels = /* @__PURE__ */ new Set();
  for (const event17 of byTime(evidence3.label_events)) {
    if (ms(event17.at) > cutoff) continue;
    if (event17.label === null) return null;
    if (event17.action === "added") labels.add(event17.label);
    else labels.delete(event17.label);
  }
  return [...labels].sort();
}
function reviewsAt(evidence3, asOf) {
  const cutoff = ms(asOf);
  const dismissedLater = new Map(
    evidence3.dismissals.filter((event17) => ms(event17.at) > cutoff && event17.review_id).map((event17) => [event17.review_id, event17.previous_state])
  );
  return evidence3.reviews.filter((review) => review.submitted_at !== null && ms(review.submitted_at) <= cutoff).map((review) => ({
    state: dismissedLater.get(review.id) ?? review.state,
    submitted_at: review.submitted_at,
    author: review.author
  }));
}
function assertReadableEvidence(evidence3, ci2, asOf) {
  const events17 = [
    { source: "created_at", at: evidence3.created_at },
    ...evidence3.reviews.flatMap((review) => review.submitted_at ? [{ source: "review", at: review.submitted_at }] : []),
    ...evidence3.dismissals.map((event17) => ({ source: "dismissal", at: event17.at })),
    ...evidence3.label_events.map((event17) => ({ source: "label_event", at: event17.at })),
    ...evidence3.renames.map((event17) => ({ source: "rename", at: event17.at })),
    ...evidence3.body_edits.map((event17) => ({ source: "body_edit", at: event17.at })),
    ...(ci2?.contexts ?? []).flatMap((context) => context.at ? [{ source: "ci", at: context.at }] : [])
  ];
  const errors = validateEvidenceAsOf(events17, asOf).filter((error) => error.code !== "event_after_as_of");
  if (errors.length) throw new Error(`pr evidence: ${errors[0].message}`);
}
function processColumns(evidence3, ci2, asOf, historicalOnly) {
  const empty = {
    "feature.process.review_count": null,
    "feature.process.approvals": null,
    "feature.process.changes_requested": null,
    "feature.process.distinct_reviewers": null,
    "feature.process.hours_open": null,
    "feature.process.hours_to_first_review": null,
    "feature.process.github_label_count": null,
    "feature.process.title_chars": null,
    "feature.process.body_chars": null,
    "feature.content.title_sha256": null,
    "feature.content.body_sha256": null
  };
  const ciColumns = {
    "segment.ci.checks_completed_by_merge": null,
    "segment.ci.checks_failed_by_merge": null
  };
  if (ci2) {
    const cutoff = ms(asOf);
    const finished = ci2.contexts.filter((context) => context.at !== null && ms(context.at) <= cutoff);
    if (finished.length > 0) {
      ciColumns["segment.ci.checks_completed_by_merge"] = finished.length;
      ciColumns["segment.ci.checks_failed_by_merge"] = finished.filter((context) => context.failed).length;
    }
  }
  if (!evidence3) return { ...empty, ...ciColumns };
  const reviews = reviewsAt(evidence3, asOf);
  const reviewStatesKnown = !historicalOnly || !evidence3.dismissals.some((event17) => ms(event17.at) > ms(asOf) && event17.review_id !== null && event17.previous_state === null && evidence3.reviews.some((review) => review.id === event17.review_id && review.submitted_at !== null && ms(review.submitted_at) <= ms(asOf)));
  const created = ms(evidence3.created_at);
  const open = ms(asOf) - created;
  const first = reviews.length ? Math.min(...reviews.map((review) => ms(review.submitted_at))) : null;
  const labels = labelsAt(evidence3, asOf);
  const title = historicalOnly ? titleAt(evidence3, asOf, true) : titleAt(evidence3, asOf);
  const body = bodyAt(evidence3, asOf, historicalOnly);
  return {
    "feature.process.review_count": reviews.length,
    "feature.process.approvals": reviewStatesKnown ? reviews.filter((review) => review.state === "APPROVED").length : null,
    "feature.process.changes_requested": reviewStatesKnown ? reviews.filter((review) => review.state === "CHANGES_REQUESTED").length : null,
    "feature.process.distinct_reviewers": new Set(reviews.flatMap((review) => review.author ? [review.author] : [])).size,
    "feature.process.hours_open": open >= 0 ? hours(open) : null,
    "feature.process.hours_to_first_review": first !== null && first >= created ? hours(first - created) : null,
    "feature.process.github_label_count": labels ? labels.length : null,
    "feature.process.title_chars": title === null ? null : title.length,
    "feature.process.body_chars": body === null ? null : body.length,
    "feature.content.title_sha256": title === null ? null : sha2562(title),
    "feature.content.body_sha256": body === null ? null : sha2562(body),
    ...ciColumns
  };
}
var MERGE_SUBJECT = /^Merge (?:branch|remote-tracking branch|pull request|tag|commit)\b|^Merge .+ into .+/;
function markerCommits(evidence3, reachable) {
  if (!evidence3) return null;
  return evidence3.commits.filter((commit) => reachable === void 0 || reachable.has(commit.oid)).filter((commit) => !MERGE_SUBJECT.test(commit.message)).map((commit) => ({
    message: commit.message,
    ...commit.author_name ? { authorName: commit.author_name } : {},
    ...commit.author_email ? { authorEmail: commit.author_email } : {}
  }));
}
function extractPrFeatures(input) {
  const { record, evidence: evidence3, ci: ci2, git: git2 } = input;
  const asOf = record.merged_at;
  if (input.historicalOnly && validateEvidenceAsOf([], asOf).length) throw new Error("pr evidence: invalid merge timestamp");
  if (evidence3) {
    assertReadableEvidence(evidence3, ci2, asOf);
    if (evidence3.pr_number !== record.pr_number) throw new Error(`evidence is for PR ${evidence3.pr_number}, not ${record.pr_number}`);
    if (evidence3.merged_at !== null && ms(evidence3.merged_at) !== ms(asOf)) throw new Error(`PR ${record.pr_number}: GitHub's merge time disagrees with the corpus record`);
  } else if (ci2) {
    assertReadableEvidence({ pr_number: record.pr_number, created_at: asOf, merged_at: null, title: "", body: null, head_ref: null, reviews: [], dismissals: [], label_events: [], renames: [], body_edits: [], commits: [] }, ci2, asOf);
  }
  const body = evidence3 ? bodyAt(evidence3, asOf, input.historicalOnly) : null;
  const markers = detectAgentMarkers({
    authorLogin: record.author_login,
    authorType: record.author_type,
    headRef: evidence3?.head_ref ?? null,
    commits: input.historicalOnly && input.mergedHeadCommitOids === void 0 ? null : markerCommits(evidence3, input.historicalOnly ? input.mergedHeadCommitOids : void 0),
    body,
    ...body === null ? { bodyUnavailable: true } : {},
    ...input.landingMessage ? { landingMessage: input.landingMessage } : {}
  });
  const features = {
    ...Object.fromEntries(MANIFEST_COLUMNS.map((column) => [column, null])),
    "feature.shape.member_commits": record.member_commits,
    "feature.shape.diff_uncertain": record.batched,
    "feature.author.is_bot": record.author_type === null ? null : record.author_type === "Bot",
    ...git2,
    ...processColumns(evidence3, ci2, asOf, input.historicalOnly === true),
    ...agentMarkerColumns(markers)
  };
  const undeclared = Object.keys(features).filter((column) => !MANIFEST_COLUMNS.includes(column));
  if (undeclared.length) throw new Error(`undeclared feature columns: ${undeclared.join(", ")}`);
  return {
    manifest_version: REWORK_RISK_FEATURE_MANIFEST_VERSION,
    repo: record.repo,
    pr_number: record.pr_number,
    merge_sha: record.merge_sha,
    base_sha: record.base_sha,
    landed_by: record.landed_by,
    as_of: asOf,
    as_of_basis: evidence3 === null ? null : evidence3.merged_at !== null ? "github_merged_at" : "landing_commit_time",
    features: Object.fromEntries(MANIFEST_COLUMNS.map((column) => [column, features[column] ?? null]))
  };
}
function truncateEvidenceAt(evidence3, asOf) {
  const cutoff = ms(asOf);
  const before = (events17) => events17.filter((event17) => ms(event17.at) <= cutoff);
  const body = bodyAt(evidence3, asOf);
  const dismissedLater = new Map(
    evidence3.dismissals.filter((event17) => ms(event17.at) > cutoff && event17.review_id).map((event17) => [event17.review_id, event17.previous_state])
  );
  return {
    ...evidence3,
    title: titleAt(evidence3, asOf),
    body,
    reviews: evidence3.reviews.filter((review) => review.submitted_at !== null && ms(review.submitted_at) <= cutoff).map((review) => ({ ...review, state: dismissedLater.get(review.id) ?? review.state })),
    dismissals: before(evidence3.dismissals),
    label_events: before(evidence3.label_events),
    renames: before(evidence3.renames),
    // With no version left, an empty history would read the rolled-back body, null, as ''.
    body_edits: body === null ? [{ at: evidence3.created_at, body: null }] : before(evidence3.body_edits)
  };
}

// src/corpus/feature-capture.ts
var EVIDENCE_BATCH_SIZE = 25;
var CI_CAPTURE_FROM = "2025-07-01T00:00:00Z";
var CiCaptureDeferred = class extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
  reason;
};
var TIMELINE_SPLIT_NODES = 150;
var PAGE = "pageInfo{ hasNextPage endCursor }";
var REVIEWS = `${PAGE} nodes{ id state submittedAt author{ login } }`;
var TIMELINE = `${PAGE} nodes{ __typename
  ... on LabeledEvent{ createdAt label{ name } }
  ... on UnlabeledEvent{ createdAt label{ name } }
  ... on RenamedTitleEvent{ createdAt previousTitle currentTitle }
  ... on ReviewDismissedEvent{ createdAt previousReviewState review{ id } } }`;
var TIMELINE_TYPES = "itemTypes:[LABELED_EVENT,UNLABELED_EVENT,RENAMED_TITLE_EVENT,REVIEW_DISMISSED_EVENT]";
var EDITS = `${PAGE} nodes{ editedAt diff }`;
var COMMITS = `${PAGE} nodes{ commit{ oid message author{ name email user{ login } } } }`;
var CONTEXTS = `${PAGE} nodes{ __typename ... on CheckRun{ completedAt conclusion } ... on StatusContext{ createdAt state } }`;
var EVIDENCE_FIELDS = `number createdAt mergedAt title body lastEditedAt headRefName
  reviews(first:100){ ${REVIEWS} }
  userContentEdits(first:100){ ${EDITS} }
  commits(first:100){ ${COMMITS} }`;
var TIMELINE_FIELDS = `number timelineItems(first:100,${TIMELINE_TYPES}){ ${TIMELINE} }`;
var CI_FIELDS = `number commits(last:1){ nodes{ commit{ statusCheckRollup{ contexts(first:100){ ${CONTEXTS} } } } } }`;
var FOLLOW_UPS = {
  reviews: { args: "", nodes: REVIEWS },
  userContentEdits: { args: "", nodes: EDITS },
  commits: { args: "", nodes: COMMITS }
};
function runQuery(graphql, repo, fields) {
  const [owner, name] = repo.split("/");
  const data = graphql(`query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ ${fields} } }`, { owner, name });
  return data.repository;
}
var TIMELINE_FOLLOW_UP = { timelineItems: { args: `${TIMELINE_TYPES},`, nodes: TIMELINE } };
function drainConnections(pr2, repo, graphql, followUps = FOLLOW_UPS) {
  for (const key of Object.keys(followUps)) {
    const connection = pr2[key];
    let info = connection.pageInfo;
    while (info.hasNextPage) {
      const follow = followUps[key];
      const page = runQuery(graphql, repo, `pr: pullRequest(number:${pr2.number}){ ${key}(${follow.args}first:100,after:${JSON.stringify(info.endCursor)}){ ${follow.nodes} } }`);
      const next = page["pr"]?.[key];
      if (!next) throw new Error(`PR ${pr2.number}: ${key} page disappeared`);
      connection.nodes = [...connection.nodes ?? [], ...next.nodes ?? []];
      info = next.pageInfo;
    }
  }
}
function drainCompleteConnections(pr2, repo, graphql, followUps) {
  for (const [key, follow] of Object.entries(followUps)) {
    const first = pr2[key];
    if (!first) throw new Error("Missing evidence connection");
    let page = first;
    const seen = /* @__PURE__ */ new Set();
    for (; ; ) {
      if (!page.pageInfo || typeof page.pageInfo.hasNextPage !== "boolean" || !Array.isArray(page.nodes) || page.nodes.some((node) => node === null)) throw new Error("Incomplete evidence page");
      if (!page.pageInfo.hasNextPage) break;
      const cursor = page.pageInfo.endCursor;
      if (!cursor || seen.has(cursor)) throw new Error("Invalid evidence cursor");
      seen.add(cursor);
      const result2 = runQuery(graphql, repo, `pr: pullRequest(number:${pr2.number}){ ${key}(${follow.args}first:100,after:${JSON.stringify(cursor)}){ ${follow.nodes} } }`);
      const next = result2["pr"]?.[key];
      if (!next || !Array.isArray(next.nodes)) throw new Error("Missing evidence page");
      first.nodes = [...first.nodes ?? [], ...next.nodes];
      page = next;
    }
  }
}
var present = (connection) => (connection.nodes ?? []).filter((node) => node !== null);
function normalizeTimeline(pr2) {
  const timeline = present(pr2["timelineItems"]);
  return {
    pr_number: pr2.number,
    dismissals: timeline.filter((event17) => event17.__typename === "ReviewDismissedEvent").map((event17) => ({ at: event17.createdAt, previous_state: event17.previousReviewState ?? null, review_id: event17.review?.id ?? null })),
    label_events: timeline.filter((event17) => event17.__typename === "LabeledEvent" || event17.__typename === "UnlabeledEvent").map((event17) => ({ at: event17.createdAt, action: event17.__typename === "LabeledEvent" ? "added" : "removed", label: event17.label?.name ?? null })),
    renames: timeline.filter((event17) => event17.__typename === "RenamedTitleEvent").map((event17) => ({ at: event17.createdAt, from: event17.previousTitle ?? "", to: event17.currentTitle ?? "" }))
  };
}
function normalizeEvidence(pr2) {
  return {
    pr_number: pr2.number,
    created_at: pr2["createdAt"],
    merged_at: pr2["mergedAt"] ?? null,
    title: pr2["title"],
    body: pr2["body"] ?? null,
    ...pr2["lastEditedAt"] === null || typeof pr2["lastEditedAt"] === "string" ? { last_edited_at: pr2["lastEditedAt"] } : {},
    head_ref: pr2["headRefName"] ?? null,
    reviews: present(pr2["reviews"]).map((review) => ({ id: review.id, state: review.state, submitted_at: review.submittedAt, author: review.author?.login ?? null })),
    dismissals: [],
    label_events: [],
    renames: [],
    body_edits: present(pr2["userContentEdits"]).map((edit) => ({ at: edit.editedAt, body: edit.diff })),
    commits: present(pr2["commits"]).map(({ commit }) => ({ oid: commit.oid, message: commit.message, author_name: commit.author?.name ?? null, author_email: commit.author?.email ?? null, author_login: commit.author?.user?.login ?? null }))
  };
}
function normalizeCi(pr2) {
  const head2 = pr2["commits"].nodes?.[0];
  const rollup = head2?.commit.statusCheckRollup;
  if (!rollup) return null;
  return {
    pr_number: pr2.number,
    contexts: present(rollup.contexts).map((context) => ({
      at: context.completedAt ?? context.createdAt ?? null,
      failed: CI_FAILED_STATES.includes(context.conclusion ?? context.state ?? "")
    }))
  };
}
function ciContexts(pr2) {
  const commits = pr2?.["commits"];
  if (!Array.isArray(commits?.nodes)) throw new CiCaptureDeferred("incomplete_response");
  const rollup = commits.nodes[0]?.commit?.statusCheckRollup;
  if (rollup === null || commits.nodes.length === 0) return null;
  if (!rollup?.contexts) throw new CiCaptureDeferred("incomplete_response");
  return rollup.contexts;
}
function drainContexts(pr2, repo, graphql) {
  const first = ciContexts(pr2);
  if (!first) return;
  const seen = /* @__PURE__ */ new Set();
  let page = first;
  for (; ; ) {
    if (!Array.isArray(page.nodes) || page.nodes.some((node) => node === null) || typeof page.pageInfo?.hasNextPage !== "boolean") {
      throw new CiCaptureDeferred("incomplete_response");
    }
    if (!page.pageInfo.hasNextPage) return;
    const cursor = page.pageInfo.endCursor;
    if (!cursor || seen.has(cursor)) throw new CiCaptureDeferred("incomplete_response");
    seen.add(cursor);
    const next = runQuery(graphql, repo, `pr: pullRequest(number:${pr2.number}){ commits(last:1){ nodes{ commit{ statusCheckRollup{ contexts(first:100,after:${JSON.stringify(cursor)}){ ${CONTEXTS} } } } } } }`);
    const contexts = ciContexts(next?.["pr"]);
    if (!Array.isArray(contexts?.nodes)) throw new CiCaptureDeferred("incomplete_response");
    first.nodes = [...first.nodes ?? [], ...contexts.nodes];
    page = contexts;
  }
}
function finishStrictEvidence(pr2, timeline, number, repo, graphql) {
  if (!pr2 || !timeline) return null;
  drainCompleteConnections(pr2, repo, graphql, FOLLOW_UPS);
  drainCompleteConnections(timeline, repo, graphql, TIMELINE_FOLLOW_UP);
  if (pr2.number !== number || timeline.number !== number || typeof pr2["title"] !== "string" || pr2["body"] !== null && typeof pr2["body"] !== "string") return null;
  if (present(timeline["timelineItems"]).some((event17) => event17.__typename === "RenamedTitleEvent" && (typeof event17.previousTitle !== "string" || typeof event17.currentTitle !== "string"))) return null;
  return { ...normalizeEvidence(pr2), ...normalizeTimeline(timeline), history_complete: { title: true, body: true } };
}
function capturePrEvidence(repo, number, graphql) {
  try {
    const pr2 = runQuery(graphql, repo, `pr: pullRequest(number:${number}){ ${EVIDENCE_FIELDS} }`)["pr"];
    const timeline = runQuery(graphql, repo, `pr: pullRequest(number:${number}){ ${TIMELINE_FIELDS} }`)["pr"];
    return finishStrictEvidence(pr2, timeline, number, repo, graphql);
  } catch {
    return null;
  }
}
function capturePrEvidenceBatch(repo, numbers, graphql) {
  const out = /* @__PURE__ */ new Map();
  if (numbers.length === 0) return out;
  if (numbers.length === 1) return out.set(numbers[0], capturePrEvidence(repo, numbers[0], graphql));
  const split = () => {
    const middle = numbers.length >>> 1;
    return new Map([...capturePrEvidenceBatch(repo, numbers.slice(0, middle), graphql), ...capturePrEvidenceBatch(repo, numbers.slice(middle), graphql)]);
  };
  let prs;
  let timelines;
  try {
    prs = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${EVIDENCE_FIELDS} }`).join("\n"));
    timelines = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${TIMELINE_FIELDS} }`).join("\n"));
    const nodes = numbers.reduce((sum, number) => sum + (timelines[`pr${number}`]?.["timelineItems"]?.nodes ?? []).length, 0);
    if (nodes >= TIMELINE_SPLIT_NODES) return split();
  } catch {
    return split();
  }
  for (const number of numbers) {
    let value;
    try {
      value = finishStrictEvidence(prs[`pr${number}`], timelines[`pr${number}`], number, repo, graphql);
    } catch {
      value = null;
    }
    out.set(number, value ?? capturePrEvidence(repo, number, graphql));
  }
  return out;
}
function captureCommitCi(repo, number, sha2, graphql) {
  if (!/^[0-9a-f]{40}$/i.test(sha2)) throw new TypeError("Invalid commit SHA");
  const contexts = [];
  let cursor = null;
  const seen = /* @__PURE__ */ new Set();
  do {
    const after = cursor === null ? "" : `,after:${JSON.stringify(cursor)}`;
    const result2 = runQuery(graphql, repo, `commit: object(oid:${JSON.stringify(sha2)}){ ... on Commit { statusCheckRollup { contexts(first:100${after}){ ${CONTEXTS} } } } }`);
    const commit = result2["commit"];
    const connection = commit?.statusCheckRollup?.contexts;
    if (!connection) return null;
    for (const context of (connection.nodes ?? []).filter((node) => node !== null)) {
      contexts.push({ at: context.completedAt ?? context.createdAt ?? null, failed: CI_FAILED_STATES.includes(context.conclusion ?? context.state ?? "") });
    }
    cursor = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    if (connection.pageInfo.hasNextPage && cursor === null) throw new Error("CI pagination cursor unavailable");
    if (cursor !== null && seen.has(cursor)) throw new Error("CI pagination cursor repeated");
    if (cursor !== null) seen.add(cursor);
  } while (cursor !== null);
  return { pr_number: number, contexts };
}
function captureCommitCiBatch(repo, items, graphql) {
  const out = /* @__PURE__ */ new Map();
  const valid = items.filter((item) => /^[0-9a-f]{40}$/i.test(item.sha));
  if (valid.length === 0) return out;
  let result2;
  try {
    result2 = runQuery(graphql, repo, valid.map((item, index) => `c${index}: object(oid:${JSON.stringify(item.sha)}){ ... on Commit { statusCheckRollup { contexts(first:100){ ${CONTEXTS} } } } }`).join("\n"));
  } catch {
    if (valid.length === 1) return out;
    const middle = valid.length >>> 1;
    return new Map([...captureCommitCiBatch(repo, valid.slice(0, middle), graphql), ...captureCommitCiBatch(repo, valid.slice(middle), graphql)]);
  }
  valid.forEach((item, index) => {
    const commit = result2[`c${index}`];
    if (commit === void 0) return;
    const connection = commit?.statusCheckRollup?.contexts;
    if (!connection) {
      out.set(`${item.number}:${item.sha}`, null);
      return;
    }
    if (!connection.pageInfo || connection.pageInfo.hasNextPage !== false) return;
    out.set(`${item.number}:${item.sha}`, {
      pr_number: item.number,
      contexts: (connection.nodes ?? []).filter((node) => node !== null).map((context) => ({ at: context.completedAt ?? context.createdAt ?? null, failed: CI_FAILED_STATES.includes(context.conclusion ?? context.state ?? "") }))
    });
  });
  return out;
}
function fetchBatch(kind, repo, numbers, graphql, log) {
  if (kind === "timeline") return fetchTimeline(repo, numbers, graphql, log);
  try {
    const repository = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${EVIDENCE_FIELDS} }`).join("\n"));
    return numbers.map((number) => {
      const pr2 = repository[`pr${number}`];
      if (!pr2) return { pr_number: number, value: null, error: "not_found" };
      drainConnections(pr2, repo, graphql);
      return { pr_number: number, value: normalizeEvidence(pr2), error: null };
    });
  } catch (error) {
    if (numbers.length > 1) {
      const middle = numbers.length >>> 1;
      return [...fetchBatch(kind, repo, numbers.slice(0, middle), graphql, log), ...fetchBatch(kind, repo, numbers.slice(middle), graphql, log)];
    }
    log(`warn: ${repo}: PR ${numbers[0]} ${kind} capture failed: ${error.message.slice(0, 160)}`);
    return [{ pr_number: numbers[0], value: null, error: "capture_failed" }];
  }
}
function fetchTimeline(repo, numbers, graphql, log) {
  const split = () => {
    const middle = numbers.length >>> 1;
    return [...fetchTimeline(repo, numbers.slice(0, middle), graphql, log), ...fetchTimeline(repo, numbers.slice(middle), graphql, log)];
  };
  let repository;
  try {
    repository = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${TIMELINE_FIELDS} }`).join("\n"));
  } catch (error) {
    if (numbers.length > 1) return split();
    log(`warn: ${repo}: PR ${numbers[0]} timeline capture failed: ${error.message.slice(0, 160)}`);
    return [{ pr_number: numbers[0], value: null, error: "capture_failed" }];
  }
  const nodes = numbers.reduce((sum, number) => sum + (repository[`pr${number}`]?.["timelineItems"]?.nodes ?? []).length, 0);
  if (numbers.length > 1 && nodes >= TIMELINE_SPLIT_NODES) return split();
  return numbers.map((number) => {
    const pr2 = repository[`pr${number}`];
    if (!pr2) return { pr_number: number, value: null, error: "not_found" };
    try {
      drainConnections(pr2, repo, graphql, TIMELINE_FOLLOW_UP);
    } catch (error) {
      log(`warn: ${repo}: PR ${number} timeline capture failed: ${error.message.slice(0, 160)}`);
      return { pr_number: number, value: null, error: "capture_failed" };
    }
    return { pr_number: number, value: normalizeTimeline(pr2), error: null };
  });
}
var captureDir = (repoDir, kind) => join7(repoDir, "feature-evidence", kind);
var batchPath = (dir, numbers) => join7(dir, `${numbers[0]}-${numbers.at(-1)}.json.gz`);
function writeBatch(path4, items, now) {
  const scratch = `${path4}.${randomUUID()}.partial`;
  writeFileSync2(scratch, gzipSync(JSON.stringify({ captured_at: now().toISOString(), items })), { mode: 384 });
  renameSync2(scratch, path4);
}
function chunkNumbers(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const chunks = [];
  for (let i = 0; i < sorted.length; i += EVIDENCE_BATCH_SIZE) chunks.push(sorted.slice(i, i + EVIDENCE_BATCH_SIZE));
  return chunks;
}
function needsBodyProof(value) {
  if (!value || !("body_edits" in value) || !value.merged_at || value.last_edited_at !== void 0 || value.body === null) return false;
  const merged = Date.parse(value.merged_at);
  return value.body_edits.every((edit) => Date.parse(edit.at) <= merged) && bodyAt(value, value.merged_at) === null;
}
function captureRepo(kind, repo, repoDir, numbers, graphql, log, now = () => /* @__PURE__ */ new Date()) {
  const dir = captureDir(repoDir, kind);
  mkdirSync2(dir, { recursive: true, mode: 448 });
  const chunks = chunkNumbers(numbers);
  let fetched = 0;
  let failed = 0;
  chunks.forEach((chunk, index) => {
    const path4 = batchPath(dir, chunk);
    const cached = readCapturedBatch(repoDir, kind, chunk);
    const itemsByNumber = new Map(cached?.items.map((item) => [item.pr_number, item]));
    const pending = chunk.filter((number) => {
      const item = itemsByNumber.get(number);
      return !item || item.error === "capture_failed" || needsBodyProof(item.value);
    });
    if (!pending.length) return;
    const items = fetchBatch(kind, repo, pending, graphql, log);
    failed += items.filter((item) => item.error === "capture_failed").length;
    fetched += pending.length;
    for (const item of items) {
      if (item.error === "capture_failed" && itemsByNumber.get(item.pr_number)?.value) continue;
      itemsByNumber.set(item.pr_number, item);
    }
    writeBatch(path4, chunk.map((number) => itemsByNumber.get(number)), now);
    if (index % 100 === 0) log(`info: ${repo}: ${kind} batch ${index + 1}/${chunks.length}`);
  });
  return { batches: chunks.length, fetched, failed };
}
function fetchCiBatch(repo, numbers, graphql) {
  const repository = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${CI_FIELDS} }`).join("\n"));
  return numbers.map((number) => {
    const pr2 = repository?.[`pr${number}`];
    if (pr2 === null) return { pr_number: number, value: null, error: "not_found" };
    if (pr2?.number !== number) throw new CiCaptureDeferred("incomplete_response");
    drainContexts(pr2, repo, graphql);
    return { pr_number: number, value: normalizeCi(pr2), error: null };
  });
}
function readCiBatches(repoDir, numbers) {
  return chunkNumbers(numbers).map((chunk) => {
    const cached = readCapturedBatch(repoDir, "ci", chunk);
    const completed = new Map(cached?.items.filter((item) => chunk.includes(item.pr_number) && (item.error === null || item.error === "not_found")).map((item) => [item.pr_number, item]));
    return { chunk, completed };
  });
}
function captureRepoCi(repo, repoDir, batches, graphql, log, now = () => /* @__PURE__ */ new Date()) {
  const dir = captureDir(repoDir, "ci");
  mkdirSync2(dir, { recursive: true, mode: 448 });
  let fetched = 0;
  for (const [index, { chunk, completed }] of batches.entries()) {
    const pending = chunk.filter((number) => !completed.has(number));
    if (!pending.length) continue;
    let items;
    try {
      items = fetchCiBatch(repo, pending, graphql);
    } catch (error) {
      if (error instanceof CiCaptureDeferred) return { fetched, deferred: error.reason };
      throw error;
    }
    for (const item of items) completed.set(item.pr_number, item);
    writeBatch(batchPath(dir, chunk), chunk.map((number) => completed.get(number)), now);
    fetched += items.length;
    if (index % 100 === 0) log(`info: ${repo}: ci batch ${index + 1}/${batches.length}`);
  }
  return { fetched, deferred: null };
}
function readCapturedBatch(repoDir, kind, chunk) {
  const path4 = batchPath(captureDir(repoDir, kind), chunk);
  if (!existsSync4(path4)) return null;
  return JSON.parse(gunzipSync(readFileSync4(path4)).toString("utf8"));
}

// src/corpus/feature-run.ts
import { createHash as createHash5, randomUUID as randomUUID2 } from "node:crypto";
import { existsSync as existsSync5, mkdirSync as mkdirSync3, readFileSync as readFileSync5, renameSync as renameSync3, writeFileSync as writeFileSync3 } from "node:fs";
import { dirname, join as join8 } from "node:path";

// src/corpus/feature-git.ts
import { spawnSync } from "node:child_process";
import { closeSync as closeSync2, openSync as openSync2, readSync, rmSync as rmSync2 } from "node:fs";
import { createHash as createHash4 } from "node:crypto";
var DAY_MS2 = 864e5;
var WINDOW_MS = 90 * DAY_MS2;
var OUTPUT_LIMIT = 1024 ** 3;
var MAX_COMPLEXITY_FILE_BYTES = 2 * 1024 ** 2;
var EMPTY_TREE_SHA2 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
function gitBuffer(gitDir, args, input) {
  const result2 = spawnSync("git", ["--no-lazy-fetch", "-C", gitDir, ...args], {
    maxBuffer: OUTPUT_LIMIT,
    stdio: ["pipe", "pipe", "ignore"],
    ...input === void 0 ? {} : { input }
  });
  return { ok: result2.status === 0, stdout: result2.stdout ?? Buffer.alloc(0) };
}
function forEachGitRecord(gitDir, args, scratch, separator, onRecord) {
  const out = openSync2(scratch, "w");
  try {
    const result2 = spawnSync("git", ["--no-lazy-fetch", "-C", gitDir, ...args], { stdio: ["ignore", out, "pipe"], maxBuffer: 16 * 1024 ** 2 });
    if (result2.status !== 0) throw new Error(`git ${args[0]} failed: ${String(result2.stderr).trim().split("\n").pop()}`);
  } finally {
    closeSync2(out);
  }
  const fd = openSync2(scratch, "r");
  try {
    const chunk = Buffer.alloc(32 * 1024 ** 2);
    let carry = Buffer.alloc(0);
    for (let read = readSync(fd, chunk); read > 0; read = readSync(fd, chunk)) {
      const data = carry.length ? Buffer.concat([carry, chunk.subarray(0, read)]) : Buffer.from(chunk.subarray(0, read));
      let start = 0;
      for (let end = data.indexOf(separator, start); end !== -1; end = data.indexOf(separator, start)) {
        if (end > start) onRecord(data.toString("utf8", start, end));
        start = end + 1;
      }
      carry = data.subarray(start);
    }
    if (carry.length) onRecord(carry.toString("utf8"));
  } finally {
    closeSync2(fd);
    rmSync2(scratch, { force: true });
  }
}
var HistoryIndex = class {
  /** First-parent position of each commit on the line. */
  firstParentPosition = /* @__PURE__ */ new Map();
  /** Position at which each reachable commit landed on the line. */
  landingPosition = /* @__PURE__ */ new Map();
  /** Running maximum of landing times, so a mis-dated commit cannot reorder a window. */
  landingTimes = [];
  landingMessages = /* @__PURE__ */ new Map();
  commitPosition = [];
  commitAuthor = [];
  commitIsFix = [];
  authorIds = /* @__PURE__ */ new Map();
  authorCommits = [];
  files = /* @__PURE__ */ new Map();
  commitIds = /* @__PURE__ */ new Map();
  addLandingLine(lines) {
    let latest = 0;
    lines.forEach((line, position) => {
      this.firstParentPosition.set(line.sha, position);
      latest = Math.max(latest, line.epochSeconds * 1e3);
      this.landingTimes.push(latest);
    });
  }
  addCommit(sha2, email, subject, paths) {
    const position = this.landingPosition.get(sha2);
    if (position === void 0) return;
    const key = email.trim().toLowerCase();
    let author = this.authorIds.get(key);
    if (author === void 0) {
      author = this.authorIds.size;
      this.authorIds.set(key, author);
      this.authorCommits.push([]);
    }
    const id2 = this.commitPosition.length;
    this.commitIds.set(sha2, id2);
    this.commitPosition.push(position);
    this.commitAuthor.push(author);
    this.commitIsFix.push(isFixSubject(subject));
    this.authorCommits[author].push(position);
    for (const path4 of paths) {
      const list = this.files.get(path4);
      if (list) list.push(id2);
      else this.files.set(path4, [id2]);
    }
  }
  /** Sorts by landing position. Call once, after every commit is added. */
  seal() {
    for (const list of this.files.values()) list.sort((a, b) => this.commitPosition[a] - this.commitPosition[b]);
    for (const list of this.authorCommits) list.sort((a, b) => a - b);
  }
  /** The newest line position whose history is certainly within `base_sha`'s ancestors. */
  basePosition(baseSha) {
    if (baseSha === EMPTY_TREE_SHA2) return -1;
    const direct = this.firstParentPosition.get(baseSha);
    if (direct !== void 0) return direct;
    const landed = this.landingPosition.get(baseSha);
    return landed === void 0 ? null : landed - 1;
  }
  firstAtOrAfter(list, position, read) {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = low + high >>> 1;
      if (read(list[middle]) < position) low = middle + 1;
      else high = middle;
    }
    return low;
  }
  /** The first line position that landed inside the 90 days before `asOfMs`. */
  windowStart(asOfMs) {
    return this.firstAtOrAfter(this.landingTimes, asOfMs - WINDOW_MS, (time) => time);
  }
  historyColumns(input) {
    const { basePosition, asOfMs } = input;
    const windowStart = this.windowStart(asOfMs);
    const position = (id2) => this.commitPosition[id2];
    const recent = /* @__PURE__ */ new Set();
    for (const path4 of input.changedFiles) {
      const list = this.files.get(path4);
      if (!list) continue;
      const from = this.firstAtOrAfter(list, windowStart, position);
      const to = this.firstAtOrAfter(list, basePosition + 1, position);
      for (let i = from; i < to; i++) recent.add(list[i]);
    }
    let newestFileMs = null;
    for (const path4 of input.existingFiles) {
      const first = this.files.get(path4)?.[0];
      if (first === void 0 || position(first) > basePosition) continue;
      const created = this.landingTimes[position(first)];
      newestFileMs = newestFileMs === null ? created : Math.max(newestFileMs, created);
    }
    const authorIds = (input.authorEmails ?? []).flatMap((email) => {
      const id2 = this.authorIds.get(email.trim().toLowerCase());
      return id2 === void 0 ? [] : [id2];
    });
    let repoCommits = 0;
    for (const id2 of authorIds) {
      const list = this.authorCommits[id2];
      repoCommits += this.firstAtOrAfter(list, basePosition + 1, (value) => value);
    }
    const touched = /* @__PURE__ */ new Set();
    if (authorIds.length) {
      const ids = new Set(authorIds);
      for (const path4 of input.changedFiles) {
        const list = this.files.get(path4);
        if (!list) continue;
        const to = this.firstAtOrAfter(list, basePosition + 1, position);
        for (let i = 0; i < to; i++) if (ids.has(this.commitAuthor[list[i]])) touched.add(list[i]);
      }
    }
    return {
      "feature.history.file_commits_90d": recent.size,
      "feature.history.file_authors_90d": new Set([...recent].map((id2) => this.commitAuthor[id2])).size,
      "feature.history.file_fix_commits_90d": [...recent].filter((id2) => this.commitIsFix[id2]).length,
      "feature.history.newest_file_age_days": newestFileMs === null ? null : Number((Math.max(0, asOfMs - newestFileMs) / DAY_MS2).toFixed(2)),
      "feature.author.repo_commits_prior": input.authorEmails === null ? null : repoCommits,
      "feature.author.touched_file_commits_prior": input.authorEmails === null ? null : touched.size
    };
  }
  /** Author email of a non-merge commit in the index, for a PR whose own commits are unknown. */
  commitEmail(sha2) {
    const id2 = this.commitIds.get(sha2);
    if (id2 === void 0) return null;
    const author = this.commitAuthor[id2];
    for (const [email, value] of this.authorIds) if (value === author) return email;
    return null;
  }
};
function buildHistoryIndex(gitDir, tip, scratchPrefix, messagesFor) {
  const index = new HistoryIndex();
  const line = [];
  forEachGitRecord(gitDir, ["log", "--first-parent", "--reverse", "--format=%H%x1f%ct%x1f%B%x1e", tip], `${scratchPrefix}.line`, 30, (record) => {
    const [sha2 = "", epoch = "0", message = ""] = record.replace(/^\n/, "").split("");
    line.push({ sha: sha2, epochSeconds: Number(epoch) });
    if (messagesFor.has(sha2)) index.landingMessages.set(sha2, message.trim());
  });
  index.addLandingLine(line);
  const parents = /* @__PURE__ */ new Map();
  forEachGitRecord(gitDir, ["rev-list", "--parents", tip], `${scratchPrefix}.parents`, 10, (record) => {
    const [sha2 = "", ...rest] = record.split(" ");
    parents.set(sha2, rest);
  });
  line.forEach(({ sha: sha2 }, position) => {
    const stack = [sha2];
    while (stack.length) {
      const current = stack.pop();
      if (index.landingPosition.has(current)) continue;
      index.landingPosition.set(current, position);
      for (const parent of parents.get(current) ?? []) stack.push(parent);
    }
  });
  parents.clear();
  forEachGitRecord(
    gitDir,
    ["log", "--no-merges", "--no-renames", "-z", "--name-only", "--format=%x1e%H%x1f%ae%x1f%s%x1f", tip],
    `${scratchPrefix}.files`,
    30,
    (record) => {
      const [sha2 = "", email = "", subject = "", files = ""] = record.split("");
      index.addCommit(sha2, email, subject, files.split("\0").map((path4) => path4.replace(/^\n/, "")).filter(Boolean));
    }
  );
  index.seal();
  return index;
}
function parseRawNumstat(output) {
  const tokens2 = output.split("\0");
  const files = /* @__PURE__ */ new Map();
  for (let i = 0; i < tokens2.length; i++) {
    const token = tokens2[i];
    if (!token) continue;
    if (token.startsWith(":")) {
      const [, , oldOid = "", newOid = "", status = ""] = token.slice(1).split(" ");
      const path4 = tokens2[++i] ?? "";
      files.set(path4, { path: path4, status: status.charAt(0), oldOid, newOid, added: 0, deleted: 0 });
      continue;
    }
    const [added = "0", deleted = "0", ...rest] = token.split("	");
    const file = files.get(rest.join("	"));
    if (file) {
      file.added = Number(added) || 0;
      file.deleted = Number(deleted) || 0;
    }
  }
  return [...files.values()];
}
var DIFF_FLAGS = ["--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--full-index"];
function readDiff(gitDir, baseSha, mergeSha) {
  const facts = gitBuffer(gitDir, ["diff", ...DIFF_FLAGS, "--abbrev=40", "--raw", "--numstat", "-z", baseSha, mergeSha]);
  if (!facts.ok) return null;
  const patch = gitBuffer(gitDir, ["diff", ...DIFF_FLAGS, "-p", baseSha, mergeSha]);
  return {
    files: parseRawNumstat(facts.stdout.toString("utf8")),
    diffSha256: patch.ok ? createHash4("sha256").update(patch.stdout).digest("hex") : null
  };
}
var ZERO_OID = /^0+$/;
function complexityDelta(gitDir, files) {
  const measured = files.filter((file) => fileComplexity("", getExtension(file.path)) !== null);
  if (measured.length === 0) return null;
  const oids = [...new Set(measured.flatMap((file) => [file.oldOid, file.newOid]).filter((oid) => !ZERO_OID.test(oid)))];
  if (oids.length === 0) return null;
  const output = gitBuffer(gitDir, ["cat-file", "--batch"], `${oids.join("\n")}
`);
  if (!output.ok) return null;
  const blobs = /* @__PURE__ */ new Map();
  for (let offset = 0; offset < output.stdout.length; ) {
    const newline = output.stdout.indexOf(10, offset);
    if (newline === -1) return null;
    const [oid = "", type = "", size = ""] = output.stdout.toString("utf8", offset, newline).split(" ");
    if (type === "missing" || type !== "blob" && type !== "commit") return null;
    const bytes = Number(size);
    blobs.set(oid, bytes > MAX_COMPLEXITY_FILE_BYTES ? "oversized" : output.stdout.subarray(newline + 1, newline + 1 + bytes));
    offset = newline + 1 + bytes + 1;
  }
  let delta = 0;
  let any = false;
  for (const file of measured) {
    const extension = getExtension(file.path);
    const oldBlob = ZERO_OID.test(file.oldOid) ? null : blobs.get(file.oldOid);
    const newBlob = ZERO_OID.test(file.newOid) ? null : blobs.get(file.newOid);
    if (oldBlob === "oversized" || newBlob === "oversized") continue;
    if (oldBlob === void 0 || newBlob === void 0) return null;
    delta += (newBlob ? fileComplexity(newBlob.toString("utf8"), extension) ?? 0 : 0) - (oldBlob ? fileComplexity(oldBlob.toString("utf8"), extension) ?? 0 : 0);
    any = true;
  }
  return any ? delta : null;
}
function gitColumns(input) {
  const { index, gitDir, record } = input;
  const asOfMs = Date.parse(record.merged_at);
  const diff = readDiff(gitDir, record.base_sha, record.merge_sha);
  const shape = diff ? {
    "feature.shape.files_touched": diff.files.length,
    "feature.shape.lines_added": diff.files.reduce((sum, file) => sum + file.added, 0),
    "feature.shape.lines_deleted": diff.files.reduce((sum, file) => sum + file.deleted, 0),
    "feature.shape.loc_touched": diff.files.reduce((sum, file) => sum + file.added + file.deleted, 0),
    "feature.shape.tests_changed": diff.files.some((file) => isTestFile(file.path)),
    "feature.shape.complexity_delta": complexityDelta(gitDir, diff.files),
    "feature.content.diff_sha256": diff.diffSha256,
    "feature.history.new_files": diff.files.filter((file) => file.status === "A").length
  } : {};
  const basePosition = index.basePosition(record.base_sha);
  if (!diff || basePosition === null) return shape;
  const emails = input.authorEmails ?? (() => {
    const email = index.commitEmail(record.merge_sha);
    return email ? [email] : null;
  })();
  return {
    ...shape,
    ...index.historyColumns({
      basePosition,
      asOfMs,
      changedFiles: diff.files.map((file) => file.path),
      existingFiles: diff.files.filter((file) => file.status !== "A").map((file) => file.path),
      authorEmails: emails
    })
  };
}

// src/corpus/feature-run.ts
var FEATURE_STEPS = ["ci", "evidence", "timeline", "extract", "manifest"];
var ciNumbersFor = (records, from) => {
  const since = Date.parse(from);
  return records.filter((record) => Date.parse(record.merged_at) >= since).map((record) => record.pr_number);
};
var ciCensusHash = (batches) => createHash5("sha256").update(JSON.stringify(batches.map(({ chunk }) => chunk))).digest("hex");
function writeCiReceipt(repoDir, coverage, censusSha256) {
  const path4 = join8(repoDir, "ci.summary.json");
  const pending = `${path4}.${randomUUID2()}.partial`;
  writeFileSync3(pending, `${JSON.stringify({ coverage, census_sha256: censusSha256 }, null, 2)}
`, { mode: 384 });
  renameSync3(pending, path4);
}
function ciCoverage(batches, captureFrom, deferred) {
  let eligible = 0;
  let unavailable3 = 0;
  let pending = 0;
  let pendingBatches = 0;
  for (const { chunk, completed } of batches) {
    eligible += chunk.length;
    unavailable3 += [...completed.values()].filter((item) => item.value === null).length;
    pending += chunk.length - completed.size;
    if (completed.size < chunk.length) pendingBatches++;
  }
  return {
    capture_from: captureFrom,
    eligible_prs: eligible,
    captured_prs: eligible - pending - unavailable3,
    unavailable_prs: unavailable3,
    pending_prs: pending,
    pending_batches: pendingBatches,
    status: pending === 0 ? "complete" : deferred ? "deferred" : "incomplete",
    reason: pending === 0 ? null : deferred ?? "missing_capture"
  };
}
function readRecords(repoDir) {
  return readFileSync5(join8(repoDir, "prs.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => ({ ...JSON.parse(line), title: "", body: "" }));
}
function authorEmails(record, evidence3) {
  if (!evidence3) return null;
  const emails = evidence3.commits.filter((commit) => commit.author_login !== null && commit.author_login === record.author_login && commit.author_email).map((commit) => commit.author_email);
  return emails.length ? [...new Set(emails)] : null;
}
function loadEvidenceChunk(repoDir, chunk, failOnCaptureError = false) {
  const batch = readCapturedBatch(repoDir, "evidence", chunk);
  const out = new Map(chunk.map((number) => [number, null]));
  if (!batch) return { capturedAt: null, evidence: out };
  const timeline = readCapturedBatch(repoDir, "timeline", chunk);
  if (!timeline) throw new Error(`no timeline capture for PRs ${chunk[0]}-${chunk.at(-1)}; run --step timeline first`);
  if (failOnCaptureError && [...batch.items, ...timeline.items].some((item) => item.error === "capture_failed")) {
    throw new Error(`required evidence capture failed for PRs ${chunk[0]}-${chunk.at(-1)}; rerun --step evidence and --step timeline`);
  }
  const events17 = new Map(timeline.items.map((item) => [item.pr_number, item.value]));
  for (const item of batch.items) {
    const found = events17.get(item.pr_number);
    if (!item.value || !found) continue;
    out.set(item.pr_number, { ...item.value, dismissals: found.dismissals, label_events: found.label_events, renames: found.renames });
  }
  return { capturedAt: batch.captured_at < timeline.captured_at ? batch.captured_at : timeline.captured_at, evidence: out };
}
function landingMessage(record, index) {
  return record.batched ? null : index.landingMessages.get(record.merge_sha) ?? null;
}
function extractRepo(repo, repoDir, writeRows, log, ciCaptureFrom = CI_CAPTURE_FROM) {
  const manifestErrors = validateFeatureManifest(REWORK_RISK_FEATURE_MANIFEST);
  const columnErrors = validateFeatureColumns(MANIFEST_COLUMNS, { allowSegments: true });
  if (manifestErrors.length || columnErrors.length) throw new Error(`manifest failed validation: ${[...manifestErrors, ...columnErrors][0].message}`);
  const statsPath = join8(repoDir, "enumeration.json");
  if (!existsSync5(statsPath)) throw new Error("not enumerated yet; run corpus-enumerate first");
  const { branch } = JSON.parse(readFileSync5(statsPath, "utf8"));
  const records = readRecords(repoDir);
  const byNumber = new Map(records.map((record) => [record.pr_number, record]));
  const gitDir = join8(repoDir, "repo.git");
  log(`info: ${repo}: indexing history`);
  const index = buildHistoryIndex(gitDir, `refs/heads/${branch}`, join8(repoDir, ".feature-index"), new Set(records.map((record) => record.merge_sha)));
  const ciBatches = readCiBatches(repoDir, ciNumbersFor(records, ciCaptureFrom));
  const ciReceiptPath = join8(repoDir, "ci.summary.json");
  const receipt = existsSync5(ciReceiptPath) ? JSON.parse(readFileSync5(ciReceiptPath, "utf8")) : null;
  const previousReason = receipt?.coverage.reason;
  const deferred = receipt && previousReason && previousReason !== "missing_capture" && receipt.coverage.capture_from === ciCaptureFrom && receipt.census_sha256 === ciCensusHash(ciBatches) ? previousReason : null;
  const ci2 = /* @__PURE__ */ new Map();
  for (const { completed } of ciBatches) {
    for (const item of completed.values()) if (item.value) ci2.set(item.pr_number, item.value);
  }
  const rows = [];
  let failed = 0;
  let withoutEvidence = 0;
  let capturedFrom = null;
  let capturedUntil = null;
  const chunks = chunkNumbers(records.map((record) => record.pr_number));
  chunks.forEach((chunk, position) => {
    const { capturedAt, evidence: items } = loadEvidenceChunk(repoDir, chunk, true);
    if (capturedAt) {
      if (!capturedFrom || capturedAt < capturedFrom) capturedFrom = capturedAt;
      if (!capturedUntil || capturedAt > capturedUntil) capturedUntil = capturedAt;
    }
    for (const number of chunk) {
      const record = byNumber.get(number);
      const evidence3 = items.get(number) ?? null;
      if (!evidence3) withoutEvidence++;
      try {
        rows.push(extractPrFeatures({
          record,
          evidence: evidence3,
          ci: ci2.get(number) ?? null,
          landingMessage: landingMessage(record, index),
          git: gitColumns({ index, gitDir, record, authorEmails: authorEmails(record, evidence3) })
        }));
      } catch (error) {
        failed++;
        log(`warn: ${repo}: PR ${number}: ${error.message.slice(0, 160)}`);
      }
    }
    if (position % 200 === 0) log(`info: ${repo}: extracted ${rows.length}/${records.length}`);
  });
  const path4 = join8(repoDir, "features.jsonl.gz");
  writeRows(path4, rows);
  const bytes = readFileSync5(path4);
  const summary = {
    repo,
    manifest_version: REWORK_RISK_FEATURE_MANIFEST_VERSION,
    prs: records.length,
    rows: rows.length,
    failed_rows: failed,
    rows_without_evidence: withoutEvidence,
    evidence_captured_from: capturedFrom,
    evidence_captured_until: capturedUntil,
    file: "features.jsonl.gz",
    sha256: createHash5("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
    ci_capture: ciCoverage(ciBatches, ciCaptureFrom, deferred)
  };
  writeFileSync3(join8(repoDir, "features.summary.json"), `${JSON.stringify(summary, null, 2)}
`);
  return summary;
}
function runCorpusFeatures(input) {
  const { step, entries, cacheRoot, io, log } = input;
  const ciCaptureFrom = input.ciCaptureFrom ?? CI_CAPTURE_FROM;
  const repoDirOf = (repo) => join8(cacheRoot, repo.replace("/", "__"));
  if (step === "manifest") {
    const missing = entries.filter((entry2) => !existsSync5(join8(repoDirOf(entry2.repo), "features.summary.json"))).map((entry2) => entry2.repo);
    if (missing.length) {
      log(`error: no features yet for ${missing.length} repos`);
      return { exitCode: 3 };
    }
    const repos = entries.map((entry2) => JSON.parse(readFileSync5(join8(repoDirOf(entry2.repo), "features.summary.json"), "utf8")));
    const manifest = {
      issue: "HOK-3023",
      manifest_version: REWORK_RISK_FEATURE_MANIFEST_VERSION,
      cohort_manifest_sha256: input.cohortSha256,
      totals: {
        repos: repos.length,
        prs: repos.reduce((sum, repo) => sum + repo.prs, 0),
        rows: repos.reduce((sum, repo) => sum + repo.rows, 0),
        failed_rows: repos.reduce((sum, repo) => sum + repo.failed_rows, 0),
        rows_without_evidence: repos.reduce((sum, repo) => sum + repo.rows_without_evidence, 0)
      },
      repos
    };
    mkdirSync3(dirname(input.out), { recursive: true });
    writeFileSync3(input.out, `${JSON.stringify(manifest, null, 2)}
`);
    io.writeStdout(`${JSON.stringify(manifest.totals)}
`);
    return { exitCode: 0 };
  }
  let failures = 0;
  let skipCi = null;
  const ciReports = [];
  for (const entry2 of entries) {
    const repoDir = repoDirOf(entry2.repo);
    try {
      if (step === "extract") {
        const summary = extractRepo(entry2.repo, repoDir, input.writeRows, log, ciCaptureFrom);
        io.writeStdout(`${JSON.stringify({ repo: summary.repo, rows: summary.rows, failed_rows: summary.failed_rows, rows_without_evidence: summary.rows_without_evidence })}
`);
        if (summary.failed_rows) failures++;
        continue;
      }
      const records = readRecords(repoDir);
      if (step === "ci") {
        const numbers2 = ciNumbersFor(records, ciCaptureFrom);
        const batches = readCiBatches(repoDir, numbers2);
        const result3 = skipCi ? { fetched: 0, deferred: skipCi } : captureRepoCi(entry2.repo, repoDir, batches, input.graphql, log);
        if (result3.deferred && result3.deferred !== "incomplete_response" && result3.deferred !== "no_permission") skipCi = result3.deferred;
        const coverage = ciCoverage(batches, ciCaptureFrom, result3.deferred);
        if (coverage.status === "deferred") log(`warn: ${entry2.repo}: deferred CI for ${coverage.pending_prs} PRs (${coverage.reason})`);
        writeCiReceipt(repoDir, coverage, ciCensusHash(batches));
        ciReports.push({ repo: entry2.repo, ci_capture: coverage });
        io.writeStdout(`${JSON.stringify({ repo: entry2.repo, step, prs: numbers2.length, batches: batches.length, fetched: result3.fetched, failed: 0, ci_capture: coverage })}
`);
        continue;
      }
      const numbers = records.map((record) => record.pr_number);
      const result2 = captureRepo(step, entry2.repo, repoDir, numbers, input.graphql, log);
      io.writeStdout(`${JSON.stringify({ repo: entry2.repo, step, prs: numbers.length, ...result2 })}
`);
      if (result2.failed) failures++;
    } catch (error) {
      failures++;
      if (step === "ci") ciReports.push({ repo: entry2.repo, error: "capture_failed" });
      io.writeStdout(`${JSON.stringify({ repo: entry2.repo, step, error: error.message.slice(0, 200) })}
`);
      log(`error: ${entry2.repo}: ${error.message.slice(0, 200)}`);
    }
  }
  if (step === "ci" && input.out) {
    mkdirSync3(dirname(input.out), { recursive: true });
    writeFileSync3(input.out, `${JSON.stringify({ step, cohort_manifest_sha256: input.cohortSha256, failures, repos: ciReports }, null, 2)}
`);
  }
  return { exitCode: failures ? 3 : 0 };
}

// src/corpus/pr-measure.ts
import { createHash as createHash6 } from "node:crypto";
import { execFileSync as execFileSync2 } from "node:child_process";
import { readFileSync as readFileSync6 } from "node:fs";
import { join as join9 } from "node:path";
import { gunzipSync as gunzipSync2 } from "node:zlib";

// src/attribution/public-agents.ts
var PUBLIC_AGENT_ATTRIBUTION_VERSION = "2.0.0";
var PUBLIC_AGENTS = [
  "claude-code",
  "codex",
  "github-copilot",
  "devin",
  "cursor",
  "jules"
];
var MULTIPLE_AGENTS = "multiple";
var ATTRIBUTED_AGENTS = [...PUBLIC_AGENTS, MULTIPLE_AGENTS];
var rules = [
  {
    id: "claude-code",
    tool: "Claude Code",
    account: /^(?:claude|claude-code)$/,
    branch: /^claude(?:-code)?\//i,
    identity: /^(?:claude|noreply)@anthropic\.com$/i,
    session: "https://claude.ai/code/session"
  },
  {
    id: "codex",
    tool: "(?:OpenAI )?Codex",
    account: /^(?:codex|chatgpt-codex-connector)$/,
    branch: /^codex\//i,
    identity: /^(?:codex@openai\.com|(?:\d+\+)?chatgpt-codex-connector\[bot\]@users\.noreply\.github\.com)$/i,
    session: "https://chatgpt.com/codex/tasks/"
  },
  {
    id: "github-copilot",
    tool: "(?:GitHub )?Copilot (?:coding|cloud) agent",
    account: /^(?:copilot|copilot-swe-agent)$/,
    branch: /^copilot\//i,
    identity: /^(?:\d+\+)?copilot-swe-agent\[bot\]@users\.noreply\.github\.com$/i,
    generalIdentity: /^(?:\d+\+)?copilot@users\.noreply\.github\.com$/i
  },
  {
    id: "devin",
    tool: "Devin(?: AI)?",
    account: /^devin-ai-integration$/,
    branch: /^devin\//i,
    identity: /^(?:\d+\+)?devin-ai-integration\[bot\]@users\.noreply\.github\.com$/i,
    session: "https://app.devin.ai/sessions/"
  },
  {
    id: "cursor",
    tool: "Cursor (?:Background |Cloud )Agent",
    account: /^(?:cursor|cursoragent)$/,
    generalIdentity: /^(?:(?:cursoragent|cursor|noreply)@cursor\.com|(?:\d+\+)?(?:cursor\[bot\]|cursoragent)@users\.noreply\.github\.com)$/i,
    generalBranch: /^cursor\//i,
    session: "https://cursor.com/agents/"
  },
  {
    id: "jules",
    tool: "(?:Google (?:Labs )?)?Jules",
    account: /^google-labs-jules$/,
    branch: /^jules-[0-9]{8,}(?:-|$)/i,
    identity: /^(?:\d+\+)?google-labs-jules\[bot\]@users\.noreply\.github\.com$/i
  }
];
var AUTOFIX_NAME = /^Copilot Autofix\b/i;
var EDITOR_DEFAULT_IDENTITY = /^copilot@github\.com$/i;
var account = (login) => (login ?? "").toLowerCase().replace(/\[bot\]$/, "");
var isBot = (login) => /\[bot\]$/i.test(login ?? "");
var modelId2 = (value) => typeof value === "string" && /^(?:(?:claude|gpt|gemini)-[a-z0-9]+(?:[.-][a-z0-9]+)*|o[134](?:-[a-z0-9]+)*)$/i.test(
  value
) ? value.toLowerCase() : null;
function modelFromCoAuthor(agent2, name) {
  if (agent2 === "codex" && /^GPT[ -]\d/i.test(name))
    return name.replace(/ /g, "-");
  if (agent2 === "claude-code" && /^Claude (?:Opus|Sonnet|Haiku|Fable) \d/i.test(name)) {
    return name.replace(/ \([^)]*\)$/, "").replace(/[ .]+/g, "-");
  }
  return null;
}
function visibleLines(text) {
  let fence;
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/).filter((line) => {
    if (/^\s*>/.test(line)) return false;
    const run = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (run) {
      const marker = run[1][0];
      const width = run[1].length;
      if (!fence) fence = { marker, width };
      else if (fence.marker === marker && width >= fence.width && !run[2].trim())
        fence = void 0;
      return false;
    }
    return !fence;
  });
}
function trailingEvidence(message) {
  const lines = visibleLines(message).join("\n").trimEnd().split("\n");
  let breakAt = lines.length - 1;
  while (breakAt >= 0 && lines[breakAt].trim()) breakAt--;
  const tail2 = lines.slice(breakAt + 1);
  return breakAt >= 0 && tail2.every((line) => /^\s*[\w-]+\s*:\s*\S/.test(line)) ? tail2 : [];
}
var agentFooters = rules.map((rule) => ({
  rule,
  footer: new RegExp(
    String.raw`^\s*(?:[-*] )?(?:🤖[ \t]*)?(?:Generated|Created|Authored|Written|Built) (?:by|with|using) (?:\[${rule.tool}\]\(https:\/\/[^\s)]+\)|${rule.tool})(?: \(([\w.-]+)\))?[.!]?\s*$`,
    "i"
  ),
  trailer: new RegExp(
    String.raw`^(?:Assisted|Generated|Co-developed)-by:\s*(?:${rule.tool})(?: \(([\w.-]+)\))?[.!]?$`,
    "i"
  )
}));
function attributePublicAgent(input) {
  const matches2 = /* @__PURE__ */ new Map();
  const models = /* @__PURE__ */ new Map();
  let autofix = false;
  let editorDefault = false;
  function rememberModel(value, signal) {
    const explicit = modelId2(value);
    if (!explicit) return;
    const sources = models.get(explicit) ?? /* @__PURE__ */ new Set();
    sources.add(signal);
    models.set(explicit, sources);
  }
  function remember(agent3, signal, confidence, model2) {
    const signals2 = matches2.get(agent3) ?? /* @__PURE__ */ new Map();
    signals2.set(signal, confidence);
    matches2.set(agent3, signals2);
    rememberModel(model2, signal);
  }
  for (const rule of rules) {
    if ((isBot(input.authorLogin) || input.authorType?.toLowerCase() === "bot") && rule.account.test(account(input.authorLogin))) {
      remember(rule.id, "bot_account", "high");
    }
    if (input.headRef && rule.branch?.test(input.headRef))
      remember(rule.id, "branch_prefix", "medium");
    if (input.headRef && rule.generalBranch?.test(input.headRef))
      remember(rule.id, "general_branch", "medium");
  }
  for (const label2 of input.labels) {
    const mapped = input.ownerLabels?.[label2];
    if (mapped && PUBLIC_AGENTS.includes(mapped))
      remember(mapped, "owner_label", "medium");
  }
  const bodyLines = visibleLines(input.body ?? "");
  for (const { rule, footer } of agentFooters) {
    for (const line of bodyLines) {
      const match = footer.exec(line);
      const link = /^\s*(?:[-*] )?\[[^\]]+\]\((https:\/\/[^\s)]+)\)[.!]?\s*$/.exec(
        line
      )?.[1];
      if (match || rule.session && link?.startsWith(rule.session)) {
        remember(rule.id, "pr_body_footer", "medium", match?.[1]);
      }
    }
  }
  function readCommit(commit, landing = false) {
    if (!landing) {
      for (const rule of rules) {
        if (rule.identity?.test(commit.authorEmail ?? "") || rule.generalIdentity?.test(commit.authorEmail ?? "") || isBot(commit.authorLogin) && rule.account.test(account(commit.authorLogin))) {
          remember(rule.id, "commit_author", "high");
        }
      }
    }
    for (const line of visibleLines(commit.message)) {
      const coAuthor = /^\s*(?:[-*] )?Co-authored-by:\s*([^<]*)<([^>]+)>\s*$/i.exec(line);
      if (!coAuthor) continue;
      const name = coAuthor[1].trim();
      const email = coAuthor[2].trim();
      if (AUTOFIX_NAME.test(name)) autofix = true;
      else if (EDITOR_DEFAULT_IDENTITY.test(email)) editorDefault = true;
      else
        for (const rule of rules)
          if (rule.generalIdentity?.test(email))
            remember(rule.id, "general_co_author", "medium");
    }
    for (const line of trailingEvidence(commit.message)) {
      const coAuthor = /^\s*Co-authored-by:\s*([^<]+)<([^>]+)>\s*$/i.exec(line);
      for (const { rule, trailer } of agentFooters) {
        if (coAuthor && rule.identity?.test(coAuthor[2].trim())) {
          remember(
            rule.id,
            landing ? "landing_trailer" : "co_author_trailer",
            "high",
            modelFromCoAuthor(rule.id, coAuthor[1].trim())
          );
        }
        const match = trailer.exec(line.trim());
        if (match)
          remember(
            rule.id,
            landing ? "landing_trailer" : "commit_trailer",
            "medium",
            match[1]
          );
      }
      const model2 = /^\s*Model:\s*(\S+)\s*$/i.exec(line);
      rememberModel(model2?.[1], "model_trailer");
    }
  }
  for (const commit of input.commits) readCommit(commit);
  if (input.landingMessage) readCommit({ message: input.landingMessage }, true);
  const route = extractMetadataBlock(input.body);
  const harness = typeof route?.harness === "string" ? route.harness.toLowerCase() : null;
  if (input.headSha && /^[a-f0-9]{40}$/i.test(input.headSha) && typeof route?.headsha === "string" && route.headsha.toLowerCase() === input.headSha.toLowerCase() && typeof route.executedroute === "string" && route.executedroute.toLowerCase() === "coder") {
    const named = PUBLIC_AGENTS.find((agent3) => agent3 === harness);
    const model2 = modelId2(route.model);
    if (named) remember(named, "coder_route", "high", model2);
  }
  if (autofix && (!matches2.size || matches2.has("github-copilot")))
    remember("github-copilot", "autofix_co_author", "medium");
  const inherited = isUpstreamImportTitle(input.title);
  const agents = inherited ? [] : PUBLIC_AGENTS.filter((id2) => matches2.has(id2));
  const agent2 = agents.length > 1 ? MULTIPLE_AGENTS : agents.length ? agents[0] : null;
  const signals = /* @__PURE__ */ new Map();
  for (const id2 of agents)
    for (const [signal, confidence] of matches2.get(id2))
      if (signals.get(signal) !== "high") signals.set(signal, confidence);
  const model = agents.length === 1 && models.size === 1 ? [...models.keys()][0] : null;
  return {
    version: PUBLIC_AGENT_ATTRIBUTION_VERSION,
    agent: agent2,
    agents,
    model,
    signals: [...signals.keys()].sort(),
    modelSignals: model ? [...models.get(model)].sort() : [],
    confidence: agent2 ? [...signals.values()].includes("high") ? "high" : "medium" : null,
    unknownReason: agent2 ? null : inherited ? "inherited_upstream" : editorDefault ? "unreliable_marker" : "no_named_signal"
  };
}

// src/corpus/pr-measure.ts
var CORPUS_LABEL_DEFINITION = "cr-0.2.0";
var DAY_MS3 = 864e5;
function* readGzipJsonl(path4) {
  const raw = gunzipSync2(readFileSync6(path4));
  for (let start = 0; start < raw.length; ) {
    const end = raw.indexOf(10, start);
    const stop = end === -1 ? raw.length : end;
    if (stop > start) yield JSON.parse(raw.toString("utf8", start, stop));
    start = stop + 1;
  }
}
var sha2563 = (text) => createHash6("sha256").update(text).digest("hex");
var prNumberOf = (prUrl) => Number(prUrl.split("/").at(-1));
function landingMessages(repoDir, records) {
  const shas = [...new Set(records.filter((r) => !r.batched).map((r) => r.merge_sha))];
  if (shas.some((s) => !/^[0-9a-f]{40}$/.test(s))) throw new Error("Invalid SHA");
  if (!shas.length) return /* @__PURE__ */ new Map();
  const parts = execFileSync2("git", ["-C", join9(repoDir, "repo.git"), "log", "--no-walk=unsorted", "--stdin", "--format=%H%x00%B", "-z"], {
    input: shas.join("\n") + "\n",
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024
  }).split("\0");
  const map = /* @__PURE__ */ new Map();
  for (let i = 0; i < parts.length - 1; i += 2) map.set(parts[i], parts[i + 1]);
  if (shas.some((s) => !map.has(s))) throw new Error("Missing landing history");
  return map;
}
function measureCorpusRepo(input) {
  const { repoDir, horizons } = input;
  const definition = input.definition ?? CORPUS_LABEL_DEFINITION;
  const asOfMs = Date.parse(input.asOf);
  if (!Number.isFinite(asOfMs)) throw new Error("invalid asOf");
  const records = readRecords(repoDir);
  const index = new Map(records.map((r) => [r.pr_number, r]));
  const featureRows = [...readGzipJsonl(join9(repoDir, "features.jsonl.gz"))];
  const features = new Map(featureRows.map((r) => [r.pr_number, r]));
  const corrections = [...readGzipJsonl(join9(repoDir, `corrective.${definition}.jsonl.gz`))];
  if (corrections.some((r) => r.envelope.definition_version !== definition || Date.parse(r.envelope.as_of) !== asOfMs))
    throw new Error("Label provenance mismatch");
  const labels = new Map(corrections.map((r) => [`${prNumberOf(r.prUrl)}:${r.horizon_days}`, r]));
  if (labels.size !== corrections.length || labels.size !== records.length * horizons.length || index.size !== records.length || features.size !== featureRows.length)
    throw new Error("Incomplete or duplicate cohort identity");
  let baseCount = 0;
  const checkedBaseLabels = /* @__PURE__ */ new Set();
  for (const row of readGzipJsonl(join9(repoDir, "s2.jsonl.gz"))) {
    const key = `${prNumberOf(row.prUrl)}:${row.horizon_days}`;
    if (checkedBaseLabels.has(key) || labels.get(key)?.base_label_hash !== canonicalHash(row))
      throw new Error("Corrective row does not match its S2 label");
    checkedBaseLabels.add(key);
    baseCount++;
  }
  if (baseCount !== labels.size) throw new Error("Incomplete S2 label census");
  const landing = landingMessages(repoDir, records);
  const out = [];
  for (const chunk of chunkNumbers([...index.keys()])) {
    const { evidence: evidence3 } = loadEvidenceChunk(repoDir, chunk);
    for (const n of chunk) {
      const r = index.get(n);
      const e = evidence3.get(n) ?? null;
      const f = features.get(n);
      const mergedAt = r.merged_at;
      if (!f || f.merge_sha !== r.merge_sha || Date.parse(f.as_of) !== Date.parse(mergedAt))
        throw new Error("Feature identity mismatch");
      if (e?.merged_at && Date.parse(e.merged_at) !== Date.parse(mergedAt)) throw new Error("Evidence identity mismatch");
      const title = e && !e.renames.some((event17) => !event17.from || !event17.to) ? titleAt(e, mergedAt) : null;
      const body = e ? bodyAt(e, mergedAt) : null;
      const safeTitle = typeof title === "string" && f.features["feature.content.title_sha256"] === sha2563(title) ? title : null;
      const safeBody = typeof body === "string" && f.features["feature.content.body_sha256"] === sha2563(body) ? body : null;
      const attribution = attributePublicAgent({
        authorLogin: r.author_login,
        authorType: r.author_type,
        headRef: e?.head_ref ?? null,
        headSha: r.head_sha,
        title: safeTitle,
        body: safeBody,
        labels: e ? labelsAt(e, mergedAt) ?? [] : [],
        commits: e?.commits.map((c) => ({ message: c.message, authorEmail: c.author_email, authorLogin: c.author_login })) ?? [],
        landingMessage: r.batched ? null : landing.get(r.merge_sha) ?? null
      });
      const dependencyBot = f.features["segment.author.dependency_bot"] === true;
      const bot = f.features["feature.author.is_bot"] === true;
      const outcomes = {};
      for (const h of horizons) {
        const canResolve = (asOfMs - Date.parse(mergedAt)) / DAY_MS3 >= h;
        const label2 = labels.get(`${n}:${h}`);
        if (!canResolve && label2?.corrective != null) throw new Error("Immature label resolved");
        const corrective = canResolve ? label2?.corrective ?? null : null;
        outcomes[h] = { corrective, status: !canResolve ? "immature" : corrective === null ? "unresolved" : "resolved" };
      }
      out.push({
        pr_number: n,
        merge_sha: r.merge_sha,
        base_sha: r.base_sha,
        merged_at: mergedAt,
        author_login: r.author_login,
        author_type: r.author_type,
        primary: !dependencyBot && !bot,
        dependency_bot: dependencyBot,
        bot,
        captured: e !== null,
        has_text: { title: safeTitle !== null, body: safeBody !== null, diff: typeof f.features["feature.content.diff_sha256"] === "string" },
        attribution,
        leaderboard_agent: dependencyBot ? null : attribution.agent,
        outcomes
      });
    }
  }
  return out;
}
function agentAtMergeOf(measure) {
  if (measure.leaderboard_agent) return "agent";
  const noSignal = measure.attribution.agent === null && measure.attribution.unknownReason === "no_named_signal";
  return noSignal && measure.author_login !== null && measure.author_type !== null ? "not_agent_signal" : "unknown";
}

// src/corpus/repo-report.ts
var CORPUS_REPO_REPORT_VERSION = "2.1.0";
var DAY_MS4 = 864e5;
var METHOD_OF_SIGNAL = {
  bot_account: "bot_author",
  branch_prefix: "branch_prefix",
  pr_body_footer: "commit_signature",
  co_author_trailer: "co_authored_by_trailer",
  commit_author: "commit_signature",
  commit_trailer: "commit_signature",
  landing_trailer: "commit_signature",
  owner_label: "pr_label",
  coder_route: "first_party_route_metadata",
  general_co_author: "co_authored_by_trailer",
  general_branch: "branch_prefix",
  autofix_co_author: "co_authored_by_trailer"
};
function withNamedAgent(scanner, measure) {
  const id2 = measure.leaderboard_agent;
  if (!id2) return { ...scanner, harness: { id: null, confidence: null, methods: [] } };
  const { signals } = measure.attribution;
  const methods2 = [...new Set(signals.map((signal) => METHOD_OF_SIGNAL[signal]))].sort();
  const confidence = signals.includes("coder_route") ? 1 : measure.attribution.confidence === "high" ? 0.8 : 0.5;
  return {
    ...scanner,
    agent: scanner.agent.status === "agent" ? scanner.agent : { status: "agent", confidence: 1, methods: methods2 },
    harness: { id: id2, confidence, methods: methods2 }
  };
}
function targetOf(horizon3, outcome2) {
  const base = { target: CORPUS_LABEL_DEFINITION, horizon_days: horizon3 };
  if (outcome2?.status === "resolved") return { ...base, status: "mature", positive: outcome2.corrective };
  return { ...base, status: outcome2?.status === "immature" ? "immature" : "missing", positive: null };
}
function earlierFeatures(json, repo) {
  if (json === void 0) return /* @__PURE__ */ new Map();
  const report = JSON.parse(json);
  if (`${report.repo.owner}/${report.repo.name}` !== repo) throw new Error(`${repo}: the earlier report is for another repo`);
  if (report.scan.contracts.candidate_features !== "candidate_features/v1") throw new Error(`${repo}: the earlier report uses another feature contract`);
  return new Map(report.prs.map((pr2) => [`${pr2.pr_number}:${Date.parse(pr2.merged_at)}`, pr2.features]));
}
function buildCorpusRepoReport(input) {
  const [owner, name] = input.repo.split("/");
  if (!owner || !name) throw new Error(`repo must be owner/name, got ${input.repo}`);
  const { repoDir } = input;
  for (const file of ["enumeration.json", "prs.jsonl", "s2.jsonl.gz", "features.jsonl.gz", `corrective.${CORPUS_LABEL_DEFINITION}.jsonl.gz`, "repo.git"]) {
    if (!existsSync6(join10(repoDir, file))) throw new Error(`${input.repo}: missing ${file}; the corpus run is incomplete`);
  }
  const horizons = [...input.horizons ?? HORIZONS].sort((a, b) => a - b);
  const policy2 = input.policy ?? DEFAULT_REPORT_POLICY;
  const from = new Date(input.mergedFrom);
  const until = new Date(input.mergedUntil);
  const asOf = new Date(input.asOf);
  for (const [label2, date2] of [["mergedFrom", from], ["mergedUntil", until], ["asOf", asOf]]) {
    if (!Number.isFinite(date2.getTime())) throw new Error(`invalid ${label2}`);
  }
  const { branch } = JSON.parse(readFileSync7(join10(repoDir, "enumeration.json"), "utf8"));
  const gitDir = join10(repoDir, "repo.git");
  const measures = new Map(measureCorpusRepo({ repoDir, asOf: asOf.toISOString(), horizons }).map((m) => [m.pr_number, m]));
  const records = readRecords(repoDir).filter((record) => {
    const at3 = Date.parse(record.merged_at);
    return at3 >= from.getTime() && at3 < until.getTime();
  });
  const inWindow = new Set(records.map((record) => record.pr_url));
  const labelsByPr = /* @__PURE__ */ new Map();
  for (const row of readGzipJsonl(join10(repoDir, "s2.jsonl.gz"))) {
    if (!inWindow.has(row.prUrl)) continue;
    const byHorizon = labelsByPr.get(row.prUrl) ?? /* @__PURE__ */ new Map();
    byHorizon.set(row.horizon_days, projectSurvivalLabel(row));
    labelsByPr.set(row.prUrl, byHorizon);
  }
  const config = resolveAttributionConfig({});
  const earlier = earlierFeatures(input.featuresFrom, input.repo);
  const rows = [];
  const cohort = [];
  const evidenceRows = [];
  let withoutEvidence = 0;
  let withoutDiff = 0;
  let missingLabels = 0;
  {
    const byNumber = new Map(records.map((record) => [record.pr_number, record]));
    for (const chunk of chunkNumbers(records.map((record) => record.pr_number))) {
      const { evidence: evidence3 } = loadEvidenceChunk(repoDir, chunk);
      for (const number of chunk) {
        const record = byNumber.get(number);
        const ev = evidence3.get(number) ?? null;
        if (!ev) withoutEvidence++;
        const title = ev ? titleAt(ev, record.merged_at) : "";
        const body = ev ? bodyAt(ev, record.merged_at) : null;
        const attribution = withNamedAgent(toReportAttribution(attributePullRequest({
          number,
          authorLogin: record.author_login,
          authorType: record.author_type,
          headRef: ev?.head_ref ?? "",
          labels: record.labels,
          mergedAt: record.merged_at,
          commitMessages: ev ? ev.commits.map((commit) => commit.message) : [],
          body,
          headSha: record.head_sha ?? ""
        }, config)), measures.get(number));
        const features = earlier.get(`${number}:${Date.parse(record.merged_at)}`) ?? extractCandidateFeatures({
          checkoutDir: gitDir,
          prNumber: number,
          baseRef: `${record.merge_sha}^1`,
          headRef: record.merge_sha,
          offline: true,
          staticFeatures: NULL_STATIC_FEATURES,
          contract: { taskText: `${title}

${body ?? ""}` }
        });
        if (features.loc_touched === null) withoutDiff++;
        const byHorizon = labelsByPr.get(record.pr_url);
        const labels = horizons.flatMap((horizon3) => {
          const label2 = byHorizon?.get(horizon3);
          if (!label2) {
            missingLabels++;
            return [];
          }
          return [label2];
        });
        rows.push({ pr_number: number, merged_at: record.merged_at, attribution, features, labels, cost: null, prediction: null });
        cohort.push({ pr_number: number, merge_sha: record.merge_sha, merged_at: record.merged_at });
        evidenceRows.push({ pr_number: number, merge_sha: record.merge_sha, agent_at_merge: agentAtMergeOf(measures.get(number)) });
      }
    }
  }
  const dates = rows.map((row) => row.merged_at).sort();
  const draft = buildReportDraft({
    owner,
    repo: name,
    integrationBranch: branch,
    scannerVersion: input.scannerVersion,
    scannedAt: asOf.toISOString(),
    asOf: asOf.toISOString(),
    lookbackDays: Math.round((until.getTime() - from.getTime()) / DAY_MS4),
    mergedFrom: dates[0] ?? from.toISOString(),
    mergedTo: until.toISOString(),
    horizons,
    prs: rows,
    policy: policy2
  });
  const build = buildRetrospective({
    scoring: { status: "unavailable", reasons: ["no_artifact"], failed_checks: ["artifact_missing"] },
    prs: [...cohort].sort((a, b) => a.merged_at.localeCompare(b.merged_at) || a.pr_number - b.pr_number),
    evidence: evidenceRows,
    labels: { s2Labels: [], repairPairs: [], envelope: { labeller_version: CORRECTIVE_LABELLER_VERSION, integration_branch: branch, as_of: asOf.toISOString(), computed_at: asOf.toISOString() } },
    policy: policy2,
    dataOrigin: "scan",
    horizons
  });
  build.prs = build.prs.map((pr2) => {
    const measure = measures.get(pr2.pr_number);
    return {
      ...pr2,
      author_is_bot: measure.bot,
      dependency_bot: measure.dependency_bot,
      targets: horizons.map((horizon3) => targetOf(horizon3, measure.outcomes[horizon3]))
    };
  });
  const json = emitReportV2(draft, { build, dataOrigin: "scan" }, policy2);
  return { json, prs: rows.length, without_evidence: withoutEvidence, without_diff: withoutDiff, missing_labels: missingLabels };
}
function runCorpusRepoReportCli(argv, io, scannerVersion) {
  let values;
  try {
    ({ values } = parseArgs3({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: { "cache-dir": { type: "string" }, repo: { type: "string", multiple: true }, "merged-from": { type: "string" }, "merged-until": { type: "string" }, "as-of": { type: "string" }, out: { type: "string" }, "reuse-features": { type: "string" } }
    }));
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  const { "cache-dir": cacheDir, repo: repos, "merged-from": mergedFrom, "merged-until": mergedUntil, "as-of": asOf, out } = values;
  if (!cacheDir || !repos?.length || !mergedFrom || !mergedUntil || !asOf || !out) {
    io.writeStderr("error: corpus-repo-report needs --cache-dir, --repo, --merged-from, --merged-until, --as-of and --out\n");
    return { exitCode: 2 };
  }
  const outDir = resolve5(io.cwd, out);
  mkdirSync4(outDir, { recursive: true });
  let failures = 0;
  for (const repo of repos) {
    const slug = repo.replace("/", "__");
    try {
      const started = Date.now();
      const reuse = values["reuse-features"];
      const featuresFrom = reuse === void 0 ? void 0 : readFileSync7(join10(resolve5(io.cwd, reuse), `${slug}.json`), "utf8");
      const result2 = buildCorpusRepoReport({ repo, repoDir: join10(resolve5(io.cwd, cacheDir), slug), mergedFrom, mergedUntil, asOf, scannerVersion, featuresFrom });
      writeFileSync4(join10(outDir, `${slug}.json`), result2.json);
      const { json, ...counts } = result2;
      writeFileSync4(join10(outDir, `${slug}.summary.json`), `${JSON.stringify({ repo, report_version: CORPUS_REPO_REPORT_VERSION, sha256: createHash7("sha256").update(json).digest("hex"), seconds: (Date.now() - started) / 1e3, ...counts }, null, 2)}
`);
      io.writeStdout(`info: ${repo}: ${counts.prs} PRs
`);
    } catch (error) {
      failures++;
      io.writeStderr(`error: ${repo}: ${error.message.slice(0, 400)}
`);
    }
  }
  return { exitCode: failures ? 3 : 0 };
}

// src/version.ts
var SCAN_VERSION = "0.9.0";

// src/corpus/feature-replay.ts
import { createHash as createHash8, randomBytes } from "node:crypto";
import { existsSync as existsSync7, mkdirSync as mkdirSync5, readdirSync, readFileSync as readFileSync8, writeFileSync as writeFileSync5 } from "node:fs";
import { dirname as dirname2, join as join11 } from "node:path";
var REPLAY_VERSION = "rr-feature-replay/1.0.0";
var SECOND = 1e3;
function insideGitWorkTree(path4) {
  for (let dir = path4; ; dir = dirname2(dir)) {
    if (existsSync7(join11(dir, ".git"))) return true;
    if (dirname2(dir) === dir) return false;
  }
}
var shift = (at3, ms2) => new Date(Date.parse(at3) + ms2).toISOString();
function truncateCiAt(ci2, asOf) {
  if (!ci2) return null;
  const cutoff = Date.parse(asOf);
  return { ...ci2, contexts: ci2.contexts.filter((context) => context.at !== null && Date.parse(context.at) <= cutoff) };
}
function blankPostMergeRecord(record) {
  return { ...record, relanded_merge_shas: [], labels: [], closing_issues: [], title: "", body: "" };
}
function withPostMergeActivity(evidence3, asOf) {
  const latest = Math.max(
    Date.parse(asOf),
    ...[...evidence3.renames, ...evidence3.body_edits, ...evidence3.label_events, ...evidence3.dismissals].map((event17) => Date.parse(event17.at)),
    ...evidence3.reviews.flatMap((review) => review.submitted_at ? [Date.parse(review.submitted_at)] : [])
  );
  const after = new Date(latest + SECOND).toISOString();
  const later2 = new Date(latest + 30 * 86400 * SECOND).toISOString();
  const labels = labelsAt(evidence3, asOf) ?? [];
  const lastTitle = evidence3.renames.length ? evidence3.renames.at(-1).to : evidence3.title;
  return {
    ...evidence3,
    title: "CANARY TITLE",
    body: "CANARY BODY",
    reviews: [
      // Existing reviews, dismissed after the merge.
      ...evidence3.reviews.map((review) => review.state === "DISMISSED" ? review : { ...review, state: "DISMISSED" }),
      { id: "canary-approve", state: "APPROVED", submitted_at: after, author: "canary-reviewer" },
      { id: "canary-changes", state: "CHANGES_REQUESTED", submitted_at: later2, author: "canary-reviewer-2" }
    ],
    dismissals: [
      ...evidence3.dismissals,
      ...evidence3.reviews.filter((review) => review.state !== "DISMISSED").map((review) => ({ at: after, previous_state: review.state, review_id: review.id }))
    ],
    label_events: [
      ...evidence3.label_events,
      { at: after, action: "added", label: "canary-label" },
      ...labels.map((label2) => ({ at: later2, action: "removed", label: label2 }))
    ],
    renames: [...evidence3.renames, { at: after, from: lastTitle, to: "CANARY TITLE" }],
    body_edits: [
      ...evidence3.body_edits.length ? evidence3.body_edits : [{ at: evidence3.created_at, body: evidence3.body }],
      { at: after, body: "CANARY BODY" }
    ]
  };
}
function withPostMergeCi(ci2, number, asOf) {
  return {
    pr_number: number,
    contexts: [...ci2?.contexts ?? [], { at: shift(asOf, SECOND), failed: true }, { at: null, failed: false }]
  };
}
function withPostMergeRecord(record) {
  return { ...record, relanded_merge_shas: ["f".repeat(40)], labels: ["canary-label"], closing_issues: [999999999], title: "CANARY TITLE", body: "CANARY BODY" };
}
function withPreMergeReview(evidence3, asOf) {
  const at3 = Date.parse(asOf) - SECOND >= Date.parse(evidence3.created_at) ? shift(asOf, -SECOND) : asOf;
  return { ...evidence3, reviews: [...evidence3.reviews, { id: "control-review", state: "APPROVED", submitted_at: at3, author: "control-reviewer" }] };
}
function differingColumns(a, b) {
  const out = [];
  for (const key of ["manifest_version", "repo", "pr_number", "merge_sha", "base_sha", "landed_by", "as_of", "as_of_basis"]) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) out.push(key);
  }
  const columns = /* @__PURE__ */ new Set([...Object.keys(a.features), ...Object.keys(b.features)]);
  for (const column of columns) if (JSON.stringify(a.features[column]) !== JSON.stringify(b.features[column])) out.push(column);
  return out;
}
function rng(seed, label2) {
  let counter = 0;
  return () => {
    const digest2 = createHash8("sha256").update(`${seed}:${label2}:${counter++}`).digest();
    return digest2.readUInt32BE(0) / 2 ** 32;
  };
}
function shuffled(items, random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
var emptyTally = () => ({ sampled: 0, replay_identical: 0, perturbed_identical: 0, control_changed: 0, leaky_reading_differs: 0 });
function add(into, from) {
  for (const key of Object.keys(into)) into[key] += from[key];
}
function replayRepo(input) {
  const { repo, repoDir, seed, log, label: label2 } = input;
  const { branch } = JSON.parse(readFileSync8(join11(repoDir, "enumeration.json"), "utf8"));
  const records = readRecords(repoDir);
  const gitDir = join11(repoDir, "repo.git");
  const scratch = join11(repoDir, ".feature-index-replay");
  const merges = new Set(records.map((record) => record.merge_sha));
  log(`info: ${label2}: indexing full history`);
  const full = buildHistoryIndex(gitDir, `refs/heads/${branch}`, scratch, merges);
  const line = [];
  for (const [sha2, position] of full.firstParentPosition) line[position] = sha2;
  const landing = (record) => full.landingPosition.get(record.merge_sha);
  const placed = records.filter((record) => landing(record) !== void 0).sort((a, b) => landing(a) - landing(b));
  const random = rng(seed, repo);
  const types = [...new Set(placed.map((record) => record.landed_by))].sort();
  const anchors = [];
  for (const type of types) anchors.push(shuffled(placed.filter((record) => record.landed_by === type), random)[0]);
  for (const record of shuffled(placed, random)) {
    if (anchors.length >= Math.max(input.cuts, types.length)) break;
    if (!anchors.includes(record)) anchors.push(record);
  }
  const evidenceCache = /* @__PURE__ */ new Map();
  const ciCache = /* @__PURE__ */ new Map();
  const chunks = chunkNumbers(records.map((record) => record.pr_number));
  const chunkOf = /* @__PURE__ */ new Map();
  for (const chunk of chunks) for (const number of chunk) chunkOf.set(number, chunk);
  const ciNumbers = records.filter((record) => record.merged_at >= CI_CAPTURE_FROM).map((record) => record.pr_number);
  const ciChunkOf = /* @__PURE__ */ new Map();
  for (const chunk of chunkNumbers(ciNumbers)) for (const number of chunk) ciChunkOf.set(number, chunk);
  const load = (number) => {
    if (!evidenceCache.has(number)) {
      for (const [pr2, value] of loadEvidenceChunk(repoDir, chunkOf.get(number)).evidence) evidenceCache.set(pr2, value);
    }
    const ciChunk = ciChunkOf.get(number);
    if (!ciCache.has(number)) {
      if (ciChunk) for (const item of readCapturedBatch(repoDir, "ci", ciChunk)?.items ?? []) ciCache.set(item.pr_number, item.value);
      if (!ciCache.has(number)) ciCache.set(number, null);
    }
    return { evidence: evidenceCache.get(number), ci: ciCache.get(number) };
  };
  const row = (index, record, evidence3, ci2) => extractPrFeatures({
    record,
    evidence: evidence3,
    ci: ci2,
    landingMessage: landingMessage(record, index),
    git: gitColumns({ index, gitDir, record, authorEmails: authorEmails(record, evidence3) })
  });
  const result2 = { repo, cuts: anchors.length, totals: emptyTally(), by_landed_by: {}, items: [] };
  anchors.forEach((anchor, cutNumber) => {
    const cutPosition = landing(anchor);
    const cutSha = line[cutPosition];
    log(`info: ${label2}: cut ${cutNumber + 1}/${anchors.length}`);
    const cut = buildHistoryIndex(gitDir, cutSha, scratch, merges);
    const before = placed.filter((record) => record !== anchor && landing(record) <= cutPosition && landing(record) >= cutPosition - 300);
    const sample = [anchor, ...shuffled(before, random).slice(0, input.perCut - 1)];
    for (const record of sample) {
      const { evidence: evidence3, ci: ci2 } = load(record.pr_number);
      const asOf = record.merged_at;
      const tally2 = emptyTally();
      tally2.sampled = 1;
      const baseline = row(full, record, evidence3, ci2);
      const replay = differingColumns(baseline, row(cut, blankPostMergeRecord(record), evidence3 ? truncateEvidenceAt(evidence3, asOf) : null, truncateCiAt(ci2, asOf)));
      const perturbed = evidence3 ? differingColumns(baseline, row(full, withPostMergeRecord(record), withPostMergeActivity(evidence3, asOf), withPostMergeCi(ci2, record.pr_number, asOf))) : differingColumns(baseline, row(full, withPostMergeRecord(record), null, ci2));
      const controlChanged = evidence3 ? differingColumns(baseline, row(full, record, withPreMergeReview(evidence3, asOf), ci2)).length > 0 : false;
      const leaky = evidence3 ? evidence3.reviews.length !== reviewsAt(evidence3, asOf).length || JSON.stringify([...record.labels].sort()) !== JSON.stringify(labelsAt(evidence3, asOf)) : false;
      if (replay.length === 0) tally2.replay_identical = 1;
      if (perturbed.length === 0) tally2.perturbed_identical = 1;
      if (controlChanged) tally2.control_changed = 1;
      if (leaky) tally2.leaky_reading_differs = 1;
      add(result2.totals, tally2);
      add(result2.by_landed_by[record.landed_by] ??= emptyTally(), tally2);
      result2.items.push({ pr_number: record.pr_number, landed_by: record.landed_by, cut_sha: cutSha, replay, perturbed, control_changed: controlChanged, leaky_reading_differs: leaky });
    }
  });
  return result2;
}
function runFeatureReplay(input) {
  const { io, log } = input;
  let sliceRepos;
  let sliceSha;
  try {
    const bytes = readFileSync8(input.slicePath);
    sliceSha = createHash8("sha256").update(bytes).digest("hex");
    const slice = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(slice.repos) || !slice.repos.length || !slice.repos.every((r) => typeof r === "string")) throw new Error("--exclude-slice has no repos list");
    sliceRepos = new Set(slice.repos);
    if (insideGitWorkTree(input.outDir)) throw new Error("--out must be outside any git work tree; sampled PRs would reveal development repos");
    if (existsSync7(input.outDir) && readdirSync(input.outDir).length) throw new Error(`${input.outDir} is not empty`);
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  const development = input.entries.filter((entry2) => !sliceRepos.has(entry2.repo));
  const seed = input.seed ?? randomBytes(32).toString("hex");
  mkdirSync5(input.outDir, { recursive: true });
  const totals = emptyTally();
  const byLandedBy = {};
  let failures = 0;
  development.forEach((entry2, position) => {
    const label2 = `development repo ${position + 1}/${development.length}`;
    try {
      const result2 = replayRepo({ repo: entry2.repo, repoDir: join11(input.cacheRoot, entry2.repo.replace("/", "__")), seed, cuts: input.cuts, perCut: input.perCut, log, label: label2 });
      writeFileSync5(join11(input.outDir, `replay-${position + 1}.json`), `${JSON.stringify(result2, null, 2)}
`);
      add(totals, result2.totals);
      for (const [type, tally2] of Object.entries(result2.by_landed_by)) add(byLandedBy[type] ??= emptyTally(), tally2);
    } catch (error) {
      failures++;
      log(`error: ${label2}: ${error.message.slice(0, 200)}`);
    }
  });
  const summary = {
    replay_version: REPLAY_VERSION,
    excluded_slice_sha256: sliceSha,
    development_repos: development.length,
    failed_repos: failures,
    seed,
    totals,
    by_landed_by: Object.fromEntries(Object.entries(byLandedBy).sort(([a], [b]) => a.localeCompare(b)))
  };
  writeFileSync5(join11(input.outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}
`);
  io.writeStdout(`${JSON.stringify(summary)}
`);
  const passed = failures === 0 && totals.sampled > 0 && totals.replay_identical === totals.sampled && totals.perturbed_identical === totals.sampled;
  return { exitCode: passed ? 0 : 1 };
}

// src/corpus/cli.ts
import { createHash as createHash13, randomBytes as randomBytes3 } from "node:crypto";
import { chmodSync, closeSync as closeSync4, existsSync as existsSync10, mkdirSync as mkdirSync6, openSync as openSync4, readdirSync as readdirSync2, readFileSync as readFileSync11, realpathSync, rmSync as rmSync3, writeFileSync as writeFileSync7, writeSync as writeSync2 } from "node:fs";
import { join as join14, resolve as resolve6 } from "node:path";
import { parseArgs as parseArgs4 } from "node:util";
import { gzipSync as gzipSync2, inflateRawSync } from "node:zlib";

// src/corpus/calibration.ts
import { createHash as createHash9 } from "node:crypto";
var CALIBRATION_SAMPLER_VERSION = "1.0.0";
var CALIBRATION_STRATA = ["revert", "repair_reference", "regression_issue", "szz_strong", "szz_weak", "rejected", "negative"];
function parseCalibrationPlan(raw) {
  const plan = raw;
  if (!plan || typeof plan !== "object") throw new Error("plan must be an object");
  const allocation = plan.allocation;
  if (!allocation || typeof allocation !== "object") throw new Error("plan.allocation is required");
  for (const stratum of CALIBRATION_STRATA) {
    if (!Number.isInteger(allocation[stratum]) || allocation[stratum] < 0) throw new Error(`plan.allocation.${stratum} must be a non-negative integer`);
  }
  const extra = Object.keys(allocation).filter((k) => !CALIBRATION_STRATA.includes(k));
  if (extra.length) throw new Error(`plan.allocation has unknown strata: ${extra.join(", ")}`);
  const num2 = (key, ok) => {
    const v = plan[key];
    if (typeof v !== "number" || !ok(v)) throw new Error(`plan.${key} is out of range`);
    return v;
  };
  if (typeof plan.plan_version !== "string") throw new Error("plan.plan_version is required");
  const byStratum = plan.human_audit_share_by_stratum;
  if (byStratum !== void 0) {
    if (!byStratum || typeof byStratum !== "object") throw new Error("plan.human_audit_share_by_stratum must be an object");
    for (const [stratum, share] of Object.entries(byStratum)) {
      if (!CALIBRATION_STRATA.includes(stratum)) throw new Error(`plan.human_audit_share_by_stratum has unknown stratum ${stratum}`);
      if (typeof share !== "number" || !(share > 0 && share <= 1)) throw new Error(`plan.human_audit_share_by_stratum.${stratum} is out of range`);
    }
  }
  if (plan.pick_needs_human_precision !== void 0 && typeof plan.pick_needs_human_precision !== "boolean") throw new Error("plan.pick_needs_human_precision must be a boolean");
  const repoAllocation = plan.repo_allocation;
  if (repoAllocation !== void 0) {
    if (!repoAllocation || repoAllocation.mode !== "proportional") throw new Error("plan.repo_allocation.mode must be 'proportional'");
    if (!Number.isInteger(repoAllocation.min_per_repo) || repoAllocation.min_per_repo < 0) throw new Error("plan.repo_allocation.min_per_repo must be a non-negative integer");
  }
  return {
    plan_version: plan.plan_version,
    horizon_days: num2("horizon_days", (v) => Number.isInteger(v) && v > 0),
    allocation,
    double_label_share: num2("double_label_share", (v) => v >= 0 && v <= 1),
    human_audit_share: num2("human_audit_share", (v) => v > 0 && v <= 1),
    labellers: parseLabellers(plan.labellers),
    min_repos: num2("min_repos", (v) => Number.isInteger(v) && v >= 1),
    szz_strong_min_lines: num2("szz_strong_min_lines", (v) => Number.isInteger(v) && v >= 1),
    kappa_floor: num2("kappa_floor", (v) => v > 0 && v <= 1),
    definition_precision_floor: num2("definition_precision_floor", (v) => v > 0 && v <= 1),
    ...byStratum !== void 0 && { human_audit_share_by_stratum: plan.human_audit_share_by_stratum },
    ...plan.pick_needs_human_precision !== void 0 && { pick_needs_human_precision: plan.pick_needs_human_precision },
    ...repoAllocation !== void 0 && { repo_allocation: { mode: "proportional", min_per_repo: repoAllocation.min_per_repo } }
  };
}
function auditShare(plan, stratum) {
  return plan.human_audit_share_by_stratum?.[stratum] ?? plan.human_audit_share;
}
function auditedUrls(picked, plan, stratum, seed) {
  return new Set(
    seededOrder(picked, (u) => sha2564(seed, "audit", u.pr_url)).slice(0, Math.ceil(picked.length * auditShare(plan, stratum))).map((u) => u.pr_url)
  );
}
function extendAudit(items, plan, seed) {
  const audited = /* @__PURE__ */ new Set();
  for (const stratum of CALIBRATION_STRATA) for (const url of auditedUrls(items.filter((i) => i.stratum === stratum), plan, stratum, seed)) audited.add(url);
  const dropped = items.find((i) => i.audit && !audited.has(i.pr_url));
  if (dropped) throw new Error(`${dropped.item_id}: the new plan would drop an audited item`);
  return items.map((i) => ({ ...i, audit: audited.has(i.pr_url) }));
}
function parseLabellers(raw) {
  const l = raw;
  if (!l || typeof l.a !== "string" || typeof l.b !== "string" || !l.a || !l.b) throw new Error("plan.labellers needs model IDs for a and b");
  if (l.a === l.b) throw new Error("plan.labellers.a and .b must be different models");
  return { a: l.a, b: l.b };
}
var sha2564 = (...parts) => createHash9("sha256").update(parts.join("\0")).digest("hex");
function seededOrder(list, key) {
  return list.map((item) => [key(item), item]).sort((a, b) => a[0].localeCompare(b[0])).map(([, item]) => item);
}
var STRATUM_PRIORITY = ["revert", "repair_reference", "regression_issue", "szz"];
function classifyCalibrationRepo(input) {
  const horizonSeconds = input.horizonDays * 86400;
  const byOriginal = /* @__PURE__ */ new Map();
  for (const c of input.candidates) {
    if (c.lag_seconds > horizonSeconds) continue;
    const list = byOriginal.get(c.original.pr_url) ?? [];
    list.push({
      candidate_id: c.candidate_id,
      proxy: c.proxy,
      status: c.status,
      exclusion_code: c.exclusion_code,
      fix_url: c.fix.pr_url ?? `https://github.com/${input.repo}/commit/${c.fix.sha}`,
      lag_days: Math.round(c.lag_seconds / 86400 * 10) / 10,
      blamed_lines: c.evidence.find((e) => e.kind === "blamed_lines")?.count ?? null,
      revert_reason: c.evidence.find((e) => e.kind === "revert_reason")?.ref ?? null
    });
    byOriginal.set(c.original.pr_url, list);
  }
  const units = [];
  for (const row of input.correctiveRows) {
    if (row.horizon_days !== input.horizonDays || row.corrective === null) continue;
    const candidates = (byOriginal.get(row.prUrl) ?? []).sort((a, b) => a.candidate_id.localeCompare(b.candidate_id));
    const accepted2 = new Set(row.repair_pair_ids);
    const acceptedCandidates = candidates.filter((c) => accepted2.has(c.candidate_id));
    const proxies = [...new Set(acceptedCandidates.map((c) => c.proxy))].filter((p) => ADMITTED_PROXIES.includes(p)).sort();
    let stratum;
    if (row.corrective) {
      const top = STRATUM_PRIORITY.find((p) => proxies.includes(p));
      if (!top) throw new Error(`${row.prUrl}: corrective row without an accepted pair within ${input.horizonDays} days`);
      if (top === "szz") {
        const lines = Math.max(...acceptedCandidates.filter((c) => c.proxy === "szz").map((c) => c.blamed_lines ?? 0));
        stratum = lines >= input.szzStrongMinLines ? "szz_strong" : "szz_weak";
      } else stratum = top;
    } else stratum = candidates.length ? "rejected" : "negative";
    units.push({ repo: input.repo, pr_url: row.prUrl, stratum, proxies, candidates });
  }
  return units;
}
function proportionalQuotas(repos, population, want, min) {
  let floorLeft = want;
  const quota = new Map(
    repos.map((r) => {
      const q = Math.min(min, population(r), floorLeft);
      floorLeft -= q;
      return [r, q];
    })
  );
  let left = floorLeft;
  while (left > 0) {
    const open = repos.filter((r) => quota.get(r) < population(r));
    if (!open.length) break;
    const total = open.reduce((a, r) => a + population(r), 0);
    const share = open.map((r) => ({ r, exact: left * population(r) / total }));
    let given = 0;
    for (const { r, exact } of share) {
      const add2 = Math.min(Math.floor(exact), population(r) - quota.get(r));
      quota.set(r, quota.get(r) + add2);
      given += add2;
    }
    const byRemainder = share.filter(({ r }) => quota.get(r) < population(r)).sort((x, y) => y.exact % 1 - x.exact % 1);
    for (const { r } of byRemainder) {
      if (given >= left) break;
      quota.set(r, quota.get(r) + 1);
      given++;
    }
    left -= given;
    if (!given) break;
  }
  return quota;
}
function drawCalibrationSample(units, plan, seed) {
  const items = [];
  const cells = /* @__PURE__ */ new Map();
  const shortfalls = [];
  for (const stratum of CALIBRATION_STRATA) {
    const byRepo = /* @__PURE__ */ new Map();
    for (const u of units) {
      if (u.stratum !== stratum) continue;
      const list = byRepo.get(u.repo);
      if (list) list.push(u);
      else byRepo.set(u.repo, [u]);
    }
    for (const [repo, list] of byRepo) {
      byRepo.set(repo, seededOrder(list, (u) => sha2564(seed, stratum, u.pr_url)));
      cells.set(`${repo}\0${stratum}`, { repo, stratum, population: list.length, sampled: 0 });
    }
    const repos = seededOrder([...byRepo.keys()], (repo) => sha2564(seed, "repo", stratum, repo));
    const want = plan.allocation[stratum];
    const picked = [];
    if (plan.repo_allocation) {
      for (const [repo, quota] of proportionalQuotas(repos, (repo2) => byRepo.get(repo2).length, want, plan.repo_allocation.min_per_repo)) {
        picked.push(...byRepo.get(repo).slice(0, quota));
        cells.get(`${repo}\0${stratum}`).sampled += quota;
      }
    } else {
      for (let round = 0; picked.length < want; round++) {
        let any = false;
        for (const repo of repos) {
          const unit = byRepo.get(repo)[round];
          if (!unit || picked.length >= want) continue;
          picked.push(unit);
          cells.get(`${repo}\0${stratum}`).sampled++;
          any = true;
        }
        if (!any) break;
      }
    }
    if (picked.length < want) shortfalls.push({ stratum, allocated: want, drawn: picked.length });
    const doubles = new Set(
      seededOrder(picked, (u) => sha2564(seed, "double", u.pr_url)).slice(0, Math.ceil(picked.length * plan.double_label_share)).map((u) => u.pr_url)
    );
    const audited = auditedUrls(picked, plan, stratum, seed);
    for (const unit of picked) items.push({ ...unit, item_id: sha2564(seed, "item", unit.pr_url).slice(0, 12), double: doubles.has(unit.pr_url), audit: audited.has(unit.pr_url) });
  }
  return {
    items: seededOrder(items, (i) => sha2564(seed, "order", i.item_id)),
    cells: [...cells.values()].sort((x, y) => x.repo.localeCompare(y.repo) || CALIBRATION_STRATA.indexOf(x.stratum) - CALIBRATION_STRATA.indexOf(y.stratum)),
    shortfalls
  };
}
var SHEET_COLUMNS = ["item_id", "pr_url", "candidate_fixes", "related_prs", "corrective", "cause_code", "exclusion_code", "notes"];
var csvCell = (value) => /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
function renderLabelSheet(items, related = /* @__PURE__ */ new Map(), filled = /* @__PURE__ */ new Map()) {
  const rows = items.map((item) => {
    const row = {
      item_id: item.item_id,
      pr_url: item.pr_url,
      candidate_fixes: [...new Set(item.candidates.map((c) => c.fix_url))].sort().join(" "),
      related_prs: (related.get(item.item_id) ?? []).join(" "),
      ...filled.get(item.item_id)
    };
    return SHEET_COLUMNS.map((c) => row[c] ?? "");
  });
  return `${[SHEET_COLUMNS, ...rows].map((r) => r.map(csvCell).join(",")).join("\n")}
`;
}
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell3 = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell3 += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell3 += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell3);
      cell3 = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell3);
      rows.push(row);
      row = [];
      cell3 = "";
    } else cell3 += ch;
  }
  if (cell3 || row.length) {
    row.push(cell3);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}
function parseLabelSheet(text, items) {
  const [header, ...rows] = parseCsv(text);
  const col = (name) => header?.indexOf(name) ?? -1;
  const errors = [];
  const missing = ["item_id", "corrective", "cause_code", "exclusion_code"].filter((c) => col(c) < 0);
  if (missing.length) return { labels: /* @__PURE__ */ new Map(), unlabelled: [], errors: [`missing columns: ${missing.join(", ")}`] };
  const labels = /* @__PURE__ */ new Map();
  const unlabelled = [];
  const causes = CAUSE_CODES;
  const exclusions = HUMAN_EXCLUSION_CODES;
  for (const r of rows) {
    const get = (name) => (r[col(name)] ?? "").trim().toLowerCase();
    const id2 = (r[col("item_id")] ?? "").trim();
    const item = items.get(id2);
    if (!item) {
      errors.push(`${id2 || "(blank)"}: not in the sample`);
      continue;
    }
    if (labels.has(id2)) {
      errors.push(`${id2}: labelled twice on one sheet`);
      continue;
    }
    const verdict = get("corrective");
    const cause = get("cause_code");
    const exclusion = get("exclusion_code") || null;
    if (!verdict) {
      unlabelled.push(id2);
      continue;
    }
    if (!CALIBRATION_VERDICTS.includes(verdict)) {
      errors.push(`${id2}: corrective must be yes, no or unclear, not "${verdict}"`);
      continue;
    }
    if (verdict === "yes") {
      if (!causes.includes(cause) || cause === "not_rework") errors.push(`${id2}: a yes needs a cause code other than not_rework`);
      if (exclusion) errors.push(`${id2}: a yes takes no exclusion code`);
      labels.set(id2, { verdict, cause_code: cause, exclusion_code: null });
    } else if (verdict === "no") {
      if (cause && cause !== "not_rework") errors.push(`${id2}: a no takes cause not_rework (or blank)`);
      if (exclusion && !exclusions.includes(exclusion)) errors.push(`${id2}: unknown exclusion code "${exclusion}"`);
      if (!exclusion && item.candidates.length) errors.push(`${id2}: a no on an item with candidate fixes needs an exclusion code`);
      labels.set(id2, { verdict, cause_code: "not_rework", exclusion_code: exclusion });
    } else {
      if (cause && cause !== "unclear") errors.push(`${id2}: an unclear takes cause unclear (or blank)`);
      if (exclusion && !exclusions.includes(exclusion)) errors.push(`${id2}: unknown exclusion code "${exclusion}"`);
      labels.set(id2, { verdict: "unclear", cause_code: "unclear", exclusion_code: exclusion });
    }
  }
  return { labels, unlabelled, errors };
}
function cohensKappa(pairs) {
  if (!pairs.length) return null;
  const n = pairs.length;
  const a = /* @__PURE__ */ new Map();
  const b = /* @__PURE__ */ new Map();
  let agree = 0;
  for (const [x, y] of pairs) {
    if (x === y) agree++;
    a.set(x, (a.get(x) ?? 0) + 1);
    b.set(y, (b.get(y) ?? 0) + 1);
  }
  const po = agree / n;
  let pe = 0;
  for (const [k, count] of a) pe += count / n * ((b.get(k) ?? 0) / n);
  if (pe === 1) return null;
  return round43((po - pe) / (1 - pe));
}
function kappaWithCodes(pairs, codes, floor) {
  const per_code = {};
  for (const code of codes) {
    const used = pairs.filter(([x, y]) => x === code || y === code).length;
    const kappa = used ? cohensKappa(pairs.map(([x, y]) => [String(x === code), String(y === code)])) : null;
    per_code[code] = { used, kappa, verdict: !used ? "not_observed" : kappa === null ? "undefined" : kappa >= floor ? "pass" : "below_floor" };
  }
  return { pairs: pairs.length, kappa: cohensKappa(pairs), per_code };
}
function agreementBetween(items, x, y, floor) {
  const both = items.filter((i) => x.has(i.item_id) && y.has(i.item_id));
  const pairs = (pick) => both.flatMap((i) => {
    const a = pick(x.get(i.item_id));
    const b = pick(y.get(i.item_id));
    return a !== null && b !== null ? [[a, b]] : [];
  });
  return {
    corrective: kappaWithCodes(pairs((l) => l.verdict), CALIBRATION_VERDICTS, floor),
    cause_code: kappaWithCodes(pairs((l) => l.cause_code), CAUSE_CODES, floor),
    exclusion_code: kappaWithCodes(pairs((l) => l.verdict === "no" ? l.exclusion_code ?? "(none)" : null), HUMAN_EXCLUSION_CODES, floor)
  };
}
var round43 = (x) => Math.round(x * 1e4) / 1e4;
function definitionVariants(plan) {
  const strongSzz = (c) => c.proxy !== "szz" || (c.blamed_lines ?? 0) >= plan.szz_strong_min_lines;
  const notInternal = (c) => c.proxy !== "revert" || c.revert_reason !== "internal_build";
  return [
    { name: "cr-0.1.0", description: "all admitted proxies (P1\u2013P4)", keep: () => true },
    { name: "high_precision", description: "P1 revert and P2 repair_reference only", keep: (c) => c.proxy === "revert" || c.proxy === "repair_reference" },
    { name: `szz_min_${plan.szz_strong_min_lines}`, description: `SZZ links need \u2265${plan.szz_strong_min_lines} blamed lines`, keep: strongSzz },
    { name: "no_internal_build", description: "reverts for internal-build breakage excluded", keep: notInternal },
    { name: `szz_min_${plan.szz_strong_min_lines}+no_internal_build`, description: "both of the above", keep: (c) => strongSzz(c) && notInternal(c) },
    {
      name: "defect_repair",
      description: "P2 repair_reference and P4 regression_issue only (cr-0.3.0; reported, never picked)",
      keep: (c) => c.proxy === "repair_reference" || c.proxy === "regression_issue",
      reported_only: true
    }
  ];
}
var accepted = (item) => item.candidates.filter((c) => c.status === "accepted" && item.proxies.includes(c.proxy));
var precisionOf = (positive) => (rows) => {
  let num2 = 0;
  let den = 0;
  for (const r of rows) {
    if (!positive(r.item)) continue;
    den += r.weight;
    if (r.label.verdict === "yes") num2 += r.weight;
  }
  return den ? num2 / den : null;
};
var recallOf = (positive) => (rows) => {
  let num2 = 0;
  let den = 0;
  for (const r of rows) {
    if (r.label.verdict !== "yes") continue;
    den += r.weight;
    if (positive(r.item)) num2 += r.weight;
  }
  return den ? num2 / den : null;
};
function prng(seed) {
  let a = parseInt(sha2564(seed, "bootstrap").slice(0, 8), 16) >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function bootstrap(rows, estimator, relevant, seed, resamples) {
  const estimate = estimator(rows);
  const n = rows.filter(relevant).length;
  if (estimate === null) return { estimate: null, ci95: null, n };
  const cells = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const key = `${r.item.repo}\0${r.item.stratum}`;
    const cell3 = cells.get(key);
    if (cell3) cell3.push(r);
    else cells.set(key, [r]);
  }
  const groups = [...cells.values()];
  const rand = prng(seed);
  const values = [];
  for (let b = 0; b < resamples; b++) {
    const resampled = [];
    for (const g of groups) for (let i = 0; i < g.length; i++) resampled.push(g[Math.floor(rand() * g.length)]);
    const v = estimator(resampled);
    if (v !== null) values.push(v);
  }
  values.sort((x, y) => x - y);
  const at3 = (q) => values[Math.min(values.length - 1, Math.max(0, Math.floor(q * values.length)))];
  return { estimate: round43(estimate), ci95: values.length ? { low: round43(at3(0.025)), high: round43(at3(0.975)) } : null, n };
}
function scoreCalibration(input) {
  const { plan, items, sheetA, sheetB, seed } = input;
  const resamples = input.resamples ?? 2e3;
  const decided2 = (id2) => {
    const l = sheetA.get(id2);
    return l && l.verdict !== "unclear" ? l : null;
  };
  const decidedPerCell = /* @__PURE__ */ new Map();
  for (const item of items) if (decided2(item.item_id)) decidedPerCell.set(`${item.repo}\0${item.stratum}`, (decidedPerCell.get(`${item.repo}\0${item.stratum}`) ?? 0) + 1);
  const population = new Map(input.cells.map((c) => [`${c.repo}\0${c.stratum}`, c.population]));
  const rows = items.flatMap((item) => {
    const label2 = decided2(item.item_id);
    const key = `${item.repo}\0${item.stratum}`;
    return label2 ? [{ item, label: label2, weight: (population.get(key) ?? 0) / decidedPerCell.get(key) }] : [];
  });
  const unrepresented = input.cells.filter((c) => !decidedPerCell.get(`${c.repo}\0${c.stratum}`)).reduce((s, c) => s + c.population, 0);
  const est = (name, estimator, relevant, subset = rows) => bootstrap(subset, estimator, relevant, `${seed}\0${name}`, resamples);
  const strata = CALIBRATION_STRATA.map((stratum) => {
    const inStratum = items.filter((i) => i.stratum === stratum);
    const count = (v) => inStratum.filter((i) => sheetA.get(i.item_id)?.verdict === v).length;
    const yes = count("yes");
    const no = count("no");
    return {
      stratum,
      sampled: inStratum.length,
      yes,
      no,
      unclear: count("unclear"),
      unlabelled: inStratum.filter((i) => !sheetA.has(i.item_id)).length,
      yes_rate: yes + no ? round43(yes / (yes + no)) : null,
      yes_rate_ci95: wilsonInterval(yes, yes + no)
    };
  });
  const proxies = {};
  for (const proxy of ADMITTED_PROXIES) {
    const fired = (item) => item.proxies.includes(proxy);
    proxies[proxy] = {
      precision: est(`p:${proxy}`, precisionOf(fired), (r) => fired(r.item)),
      recall: est(`r:${proxy}`, recallOf(fired), (r) => r.label.verdict === "yes")
    };
  }
  const definitions = definitionVariants(plan).map((d) => {
    const positive = (item) => accepted(item).some(d.keep);
    return {
      name: d.name,
      description: d.description,
      ...d.reported_only && { reported_only: true },
      precision: est(`dp:${d.name}`, precisionOf(positive), (r) => positive(r.item)),
      recall: est(`dr:${d.name}`, recallOf(positive), (r) => r.label.verdict === "yes")
    };
  });
  let chosen = null;
  for (const d of definitions) {
    if (d.reported_only) continue;
    if (d.precision.estimate === null || d.precision.estimate < plan.definition_precision_floor) continue;
    if (!chosen || (d.recall.estimate ?? 0) > (chosen.recall.estimate ?? 0)) chosen = d;
  }
  const repoNames = seededOrder([...new Set(items.map((i) => i.repo))], (repo) => sha2564(seed, "pseudonym", repo));
  const anyProxy = (item) => item.proxies.length > 0;
  const repos = repoNames.map((repo, i) => {
    const subset = rows.filter((r) => r.item.repo === repo);
    return {
      repo,
      pseudonym: `R${i + 1}`,
      sampled: items.filter((it) => it.repo === repo).length,
      precision: est(`rp:${repo}`, precisionOf(anyProxy), (r) => anyProxy(r.item), subset),
      recall: est(`rr:${repo}`, recallOf(anyProxy), (r) => r.label.verdict === "yes", subset)
    };
  });
  const rejected = items.filter((i) => i.stratum === "rejected");
  const rejYes = rejected.filter((i) => sheetA.get(i.item_id)?.verdict === "yes").length;
  const rejDecided = rejected.filter((i) => decided2(i.item_id)).length;
  const by_code = {};
  for (const item of rejected) {
    const label2 = sheetA.get(item.item_id);
    if (label2?.verdict !== "no") continue;
    const human = label2.exclusion_code ?? "(none)";
    for (const auto of new Set(item.candidates.map((c) => c.exclusion_code ?? "(accepted)"))) {
      by_code[auto] ??= {};
      by_code[auto][human] = (by_code[auto][human] ?? 0) + 1;
    }
  }
  const linkage_error = {};
  for (const proxy of ADMITTED_PROXIES) {
    const nos = items.filter((i) => i.proxies.includes(proxy) && sheetA.get(i.item_id)?.verdict === "no");
    const linkage = nos.filter((i) => sheetA.get(i.item_id)?.exclusion_code === "linkage_error").length;
    linkage_error[proxy] = { no: nos.length, linkage_error: linkage, rate: nos.length ? round43(linkage / nos.length) : null };
  }
  const raw = {};
  const weighted = {};
  let yesWeight = 0;
  for (const item of items) {
    const label2 = sheetA.get(item.item_id);
    if (label2?.verdict === "yes") raw[label2.cause_code] = (raw[label2.cause_code] ?? 0) + 1;
  }
  for (const r of rows) {
    if (r.label.verdict !== "yes") continue;
    weighted[r.label.cause_code] = (weighted[r.label.cause_code] ?? 0) + r.weight;
    yesWeight += r.weight;
  }
  const weighted_share = Object.fromEntries(Object.entries(weighted).map(([k, v]) => [k, round43(v / yesWeight)]));
  const agreement = agreementBetween(items, sheetA, sheetB, plan.kappa_floor);
  return {
    sampler_version: CALIBRATION_SAMPLER_VERSION,
    plan,
    items: items.length,
    labelled: sheetA.size,
    unlabelled: items.length - sheetA.size,
    unclear: [...sheetA.values()].filter((l) => l.verdict === "unclear").length,
    unrepresented_population: unrepresented,
    strata,
    proxies,
    definitions,
    chosen_definition: chosen?.name ?? null,
    repos,
    rejections: { wrongly_rejected: { yes: rejYes, decided: rejDecided, rate: rejDecided ? round43(rejYes / rejDecided) : null, ci95: wilsonInterval(rejYes, rejDecided) }, by_code },
    linkage_error,
    causes: { raw, weighted_share },
    agreement
  };
}
function scoreCalibrationRun(input) {
  const { plan, items, cells, sheets, seed, resamples } = input;
  const model = scoreCalibration({ plan, items, cells, sheetA: sheets.a, sheetB: sheets.b, seed, resamples });
  const audited = items.filter((i) => i.audit);
  const human = scoreCalibration({ plan, items: audited, cells, sheetA: sheets.h, sheetB: sheets.a, seed, resamples });
  const kappa = human.agreement.corrective.kappa;
  const models_stand_in = kappa !== null && kappa >= plan.kappa_floor;
  const primary = models_stand_in ? model : human;
  const pick_rule = models_stand_in && plan.pick_needs_human_precision ? "primary_and_human" : "primary";
  let chosen_definition = primary.chosen_definition;
  if (pick_rule === "primary_and_human") {
    const floor = plan.definition_precision_floor;
    const clears = (r, name) => {
      const p = r.definitions.find((d) => d.name === name).precision.estimate;
      return p !== null && p >= floor;
    };
    let best = null;
    for (const d of model.definitions) {
      if (d.reported_only) continue;
      if (!clears(model, d.name) || !clears(human, d.name)) continue;
      if (!best || (d.recall.estimate ?? 0) > (best.recall.estimate ?? 0)) best = d;
    }
    chosen_definition = best?.name ?? null;
  }
  const gateDefinition = chosen_definition ?? "cr-0.1.0";
  return {
    plan,
    model,
    human,
    human_vs_b: agreementBetween(audited, sheets.h, sheets.b, plan.kappa_floor),
    models_stand_in,
    primary: models_stand_in ? "model" : "human",
    chosen_definition,
    pick_rule,
    gate_label_precision: { definition: gateDefinition, precision: human.definitions.find((d) => d.name === gateDefinition).precision }
  };
}
var pct = (x) => x === null || x === void 0 ? "\u2014" : `${(x * 100).toFixed(1)}%`;
var estCell = (e) => e.estimate === null ? "\u2014" : `${pct(e.estimate)} (${pct(e.ci95?.low)}\u2013${pct(e.ci95?.high)})`;
var kappaCell = (k) => k === null ? "\u2014" : k.toFixed(2);
function renderAgreement(lines, title, agreement, floor) {
  lines.push("", `### ${title} (floor \u03BA \u2265 ${floor})`, "");
  for (const [field, k] of Object.entries(agreement)) {
    lines.push(`**${field}:** \u03BA = ${kappaCell(k.kappa)} over ${k.pairs} pairs`, "", "| Code | Used | \u03BA | Verdict |", "| --- | --- | --- | --- |");
    for (const [code, c] of Object.entries(k.per_code)) lines.push(`| ${code} | ${c.used} | ${kappaCell(c.kappa)} | ${c.verdict} |`);
    lines.push("");
  }
}
function renderEstimates(lines, r) {
  lines.push("", `${r.items} items \xB7 ${r.labelled} labelled \xB7 ${r.unclear} unclear \xB7 ${r.repos.length} repos`);
  if (r.unrepresented_population) lines.push("", `${r.unrepresented_population} population PRs sit in cells with no decided item and are not covered by these estimates.`);
  lines.push("", "### Definitions", "", "| Definition | Precision | Recall |", "| --- | --- | --- |");
  for (const d of r.definitions) lines.push(`| ${d.name}: ${d.description} | ${estCell(d.precision)} | ${estCell(d.recall)} |`);
  lines.push("", `Pick under the plan (highest recall with precision \u2265 ${pct(r.plan.definition_precision_floor)}): **${r.chosen_definition ?? "none qualifies"}**`);
  lines.push("", "### Proxies", "", "| Proxy | Precision | n | Recall |", "| --- | --- | --- | --- |");
  for (const [proxy, e] of Object.entries(r.proxies)) lines.push(`| ${proxy} | ${estCell(e.precision)} | ${e.precision.n} | ${estCell(e.recall)} |`);
  lines.push("", "### Strata (unweighted)", "", "| Stratum | Sampled | Yes | No | Unclear | Yes rate (Wilson 95%) |", "| --- | --- | --- | --- | --- | --- |");
  for (const st of r.strata) lines.push(`| ${st.stratum} | ${st.sampled} | ${st.yes} | ${st.no} | ${st.unclear} | ${pct(st.yes_rate)} (${pct(st.yes_rate_ci95?.low)}\u2013${pct(st.yes_rate_ci95?.high)}) |`);
  lines.push("", "### Repos (pseudonymized)", "", "| Repo | Sampled | Precision (any proxy) | Recall |", "| --- | --- | --- | --- |");
  for (const repo of r.repos) lines.push(`| ${repo.pseudonym} | ${repo.sampled} | ${estCell(repo.precision)} | ${estCell(repo.recall)} |`);
  const w = r.rejections.wrongly_rejected;
  lines.push("", "### Rejections", "", `Wrongly rejected (judged corrective): ${w.yes} of ${w.decided} (${pct(w.rate)}, Wilson ${pct(w.ci95?.low)}\u2013${pct(w.ci95?.high)}).`);
  const labelCodes = [...new Set(Object.values(r.rejections.by_code).flatMap((m) => Object.keys(m)))].sort();
  if (labelCodes.length) {
    lines.push("", `| Automatic code \\ labelled code | ${labelCodes.join(" | ")} |`, `| --- |${labelCodes.map(() => " --- |").join("")}`);
    for (const [auto, m] of Object.entries(r.rejections.by_code).sort()) lines.push(`| ${auto} | ${labelCodes.map((h) => m[h] ?? 0).join(" | ")} |`);
  }
  lines.push("", "| Proxy | Labelled no | linkage_error | Rate |", "| --- | --- | --- | --- |");
  for (const [proxy, l] of Object.entries(r.linkage_error)) lines.push(`| ${proxy} | ${l.no} | ${l.linkage_error} | ${pct(l.rate)} |`);
  lines.push("", "### Causes (items labelled yes)", "", "| Cause | Count | Weighted share |", "| --- | --- | --- |");
  for (const code of CAUSE_CODES) if (r.causes.raw[code]) lines.push(`| ${code} | ${r.causes.raw[code]} | ${pct(r.causes.weighted_share[code])} |`);
}
function renderCalibrationMarkdown(run, auditCheck) {
  const { plan, model, human } = run;
  const lines = [];
  const complete = model.unlabelled === 0 && human.unlabelled === 0;
  lines.push(`# HOK-3269 calibration results${complete ? "" : " (INCOMPLETE)"}`, "");
  if (auditCheck && !auditCheck.passed) lines.push(`**Audit rejected:** the person got ${auditCheck.correct} of ${auditCheck.items} known-answer items right (needs ${auditCheck.min_correct}). Every result below that uses the person's labels is void until another auditor relabels the subset.`, "");
  lines.push(`Horizon ${plan.horizon_days} days \xB7 plan ${plan.plan_version} \xB7 sampler ${CALIBRATION_SAMPLER_VERSION} \xB7 labellers: A ${plan.labellers.a}, B ${plan.labellers.b}, H a person (audit subset)`);
  lines.push("", "Estimates are reweighted by cell (repo \xD7 stratum) population; 95% intervals are a stratified bootstrap. `unclear` labels are left out of rates.");
  const k = human.agreement.corrective.kappa;
  lines.push("", "## Verdict", "");
  if (auditCheck) lines.push(`- Audit check: the person got ${auditCheck.correct} of ${auditCheck.items} hidden known-answer items right (needs ${auditCheck.min_correct}); audit ${auditCheck.passed ? "accepted" : "**rejected**"}.`);
  lines.push(`- Person vs model A on the verdict: \u03BA = ${kappaCell(k)} over ${human.agreement.corrective.pairs} items (floor ${plan.kappa_floor}). Model labels ${run.models_stand_in ? "**stand in** for the full sample" : "**do not** stand in; estimates come from the human audit alone"}.`);
  const pickFrom = run.pick_rule === "primary_and_human" ? `precision \u2265 ${pct(plan.definition_precision_floor)} on the model labels and on the person's` : `from the ${run.primary} labels`;
  lines.push(`- cr-0.2.0 pick (${pickFrom}): **${run.chosen_definition ?? "none qualifies"}**`);
  lines.push(`- HOK-3028 \xA76 label precision (${run.gate_label_precision.definition} against the person's labels): ${estCell(run.gate_label_precision.precision)}; the diagnostic's bar is 80%.`);
  lines.push("", `## Full sample, model A labels${run.primary === "model" ? " (primary)" : ""}`);
  renderEstimates(lines, model);
  lines.push("", `## Human audit${run.primary === "human" ? " (primary)" : ""}`);
  renderEstimates(lines, human);
  lines.push("", "## Agreement");
  renderAgreement(lines, "Person vs model A (audit subset)", human.agreement, plan.kappa_floor);
  renderAgreement(lines, "Person vs model B (audit subset)", run.human_vs_b, plan.kappa_floor);
  renderAgreement(lines, "Model A vs model B", model.agreement, plan.kappa_floor);
  return `${lines.join("\n").trimEnd()}
`;
}

// src/corpus/calibration-evidence.ts
var EVIDENCE_DIFF_MAX_CHARS = 6e4;
var EVIDENCE_RELATED_MAX = 15;
var EVIDENCE_RELATED_MAX_FILES = 50;
function git(runGit3, args) {
  const result2 = runGit3(args);
  if (result2.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${result2.stderr.trim().split("\n").pop()}`);
  return result2.stdout;
}
function cap(diff) {
  return diff.length > EVIDENCE_DIFF_MAX_CHARS ? { diff: `${diff.slice(0, EVIDENCE_DIFF_MAX_CHARS)}
[diff truncated at ${EVIDENCE_DIFF_MAX_CHARS} characters]`, diff_truncated: true } : { diff, diff_truncated: false };
}
function change(runGit3, url, from, to, pr2) {
  const files = git(runGit3, ["diff", "--name-only", "--no-renames", from, to]).split("\n").filter(Boolean);
  return {
    url,
    title: pr2?.title ?? null,
    body: pr2?.body ?? null,
    merged_at: pr2?.merged_at ?? null,
    files,
    ...cap(git(runGit3, ["diff", "--no-color", "--no-ext-diff", "--stat", "--patch", from, to]))
  };
}
function buildItemEvidence(item, context, runGit3) {
  const pr2 = context.prs.get(item.pr_url);
  if (!pr2) throw new Error(`${item.item_id}: original not in the enumeration cache`);
  const original = change(runGit3, pr2.pr_url, pr2.base_sha, pr2.merge_sha, pr2);
  const fixUrls = [...new Set(item.candidates.map((c) => c.fix_url))].sort();
  const fixes = fixUrls.map((url) => {
    const fixPr = context.prs.get(url);
    if (fixPr) return change(runGit3, url, fixPr.base_sha, fixPr.merge_sha, fixPr);
    const sha2 = url.match(/\/commit\/([0-9a-f]{40})$/)?.[1];
    if (!sha2) throw new Error(`${item.item_id}: fix ${url} is neither an enumerated PR nor a commit`);
    return change(runGit3, url, `${sha2}^`, sha2, void 0);
  });
  const searched = original.files.slice(0, EVIDENCE_RELATED_MAX_FILES);
  const since = new Date(pr2.merged_at);
  const until = new Date(since.getTime() + context.horizonDays * 864e5);
  const related = [];
  if (searched.length) {
    const log = git(runGit3, ["log", "--first-parent", "--format=%H %cI", `--since=${since.toISOString()}`, `--until=${until.toISOString()}`, context.branch, "--", ...searched]);
    const seen = /* @__PURE__ */ new Set([pr2.pr_url, ...fixUrls]);
    const later2 = log.split("\n").filter(Boolean).map((line) => context.bySha.get(line.split(" ")[0])).filter((r) => !!r && r.merged_at > pr2.merged_at).sort((a, b) => a.merged_at.localeCompare(b.merged_at));
    for (const r of later2) {
      if (seen.has(r.pr_url) || related.length >= EVIDENCE_RELATED_MAX) continue;
      seen.add(r.pr_url);
      related.push({ url: r.pr_url, title: r.title, merged_at: r.merged_at });
    }
  }
  return { item_id: item.item_id, original, fixes, related, related_files_dropped: original.files.length - searched.length };
}

// src/corpus/calibration-gold.ts
import { createHash as createHash10 } from "node:crypto";
var GOLD_PROCEDURE = "hok-3269-gold";
var GOLD_KINDS = ["revert_defect", "repair_ref", "missed_fix", "revert_non_defect", "planned_followup", "linkage_trap", "negative"];
var GOLD_PASS_SHARE = { screening: 0.75, hidden: 0.8 };
var PR_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/;
function parseGoldSet(raw) {
  const set = raw;
  if (set?.procedure !== GOLD_PROCEDURE) throw new Error("not a hok-3269-gold file");
  if (typeof set.gold_version !== "string" || !Array.isArray(set.items) || !set.items.length) throw new Error("gold set needs gold_version and items");
  const ids = /* @__PURE__ */ new Set();
  for (const item of set.items) {
    const where = item?.item_id ?? "(no id)";
    if (!/^[0-9a-f]{12}$/.test(item.item_id ?? "")) throw new Error(`${where}: item_id must be 12 lowercase hex characters`);
    if (ids.has(item.item_id)) throw new Error(`${where}: duplicate item_id`);
    ids.add(item.item_id);
    if (item.use !== "screening" && item.use !== "hidden") throw new Error(`${where}: use must be screening or hidden`);
    if (!GOLD_KINDS.includes(item.kind)) throw new Error(`${where}: unknown kind ${String(item.kind)}`);
    if (!PR_URL.test(item.pr_url)) throw new Error(`${where}: pr_url is not a PR URL`);
    if (![...item.candidate_fixes, ...item.related_prs].every((u) => PR_URL.test(u))) throw new Error(`${where}: candidate_fixes and related_prs must be PR URLs`);
    const { corrective, exclusion_code } = item.expected ?? {};
    if (corrective !== "yes" && corrective !== "no") throw new Error(`${where}: expected.corrective must be yes or no`);
    if (corrective === "yes" && exclusion_code) throw new Error(`${where}: a yes takes no exclusion code`);
    if (corrective === "no" && item.candidate_fixes.length && !HUMAN_EXCLUSION_CODES.includes(exclusion_code)) throw new Error(`${where}: a no with candidate fixes needs a human exclusion code`);
  }
  return set;
}
var renderRows = (rows) => `${[SHEET_COLUMNS, ...rows].map((r) => r.map(csvCell).join(",")).join("\n")}
`;
var blankRow = (g) => SHEET_COLUMNS.map((c) => c === "item_id" ? g.item_id : c === "pr_url" ? g.pr_url : c === "candidate_fixes" ? g.candidate_fixes.join(" ") : c === "related_prs" ? g.related_prs.join(" ") : "");
function renderGoldSheet(items) {
  return renderRows(items.map(blankRow));
}
function sheetBody(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header || header.join(",") !== SHEET_COLUMNS.join(",")) throw new Error(`sheet header must be ${SHEET_COLUMNS.join(",")}`);
  return rows;
}
function insertGoldRows(sheet, hidden, seed) {
  const rows = sheetBody(sheet);
  const labelCols = ["corrective", "cause_code", "exclusion_code", "notes"].map((c) => SHEET_COLUMNS.indexOf(c));
  if (rows.some((r) => labelCols.some((i) => (r[i] ?? "").trim()))) throw new Error("the audit sheet already has labels; gold rows go in before labelling");
  const ids = new Set(rows.map((r) => r[0]));
  const urls = new Set(rows.map((r) => r[1]));
  for (const g of hidden) {
    if (ids.has(g.item_id)) throw new Error(`${g.item_id}: already in the sheet`);
    if (urls.has(g.pr_url)) throw new Error(`${g.item_id}: its PR is a sample item`);
  }
  for (const g of hidden) {
    const at3 = Number.parseInt(createHash10("sha256").update(`${seed}\0gold\0${g.item_id}`).digest("hex").slice(0, 8), 16) % (rows.length + 1);
    rows.splice(at3, 0, blankRow(g));
  }
  return renderRows(rows);
}
function splitGoldRows(sheet, goldIds) {
  const rows = sheetBody(sheet);
  return { rest: renderRows(rows.filter((r) => !goldIds.has(r[0].trim()))), gold: renderRows(rows.filter((r) => goldIds.has(r[0].trim()))) };
}
function scoreGold(sheet, items, passShare) {
  const rows = sheetBody(sheet);
  const col = (name) => SHEET_COLUMNS.indexOf(name);
  const byId = new Map(rows.map((r) => [r[col("item_id")].trim(), r]));
  const result2 = { items: items.length, correct: 0, unlabelled: 0, min_correct: Math.ceil(passShare * items.length), passed: false, exclusion: { matched: 0, of: 0 }, missed_fix_cited: { cited: 0, of: 0 }, per_item: [] };
  for (const g of items) {
    const r = byId.get(g.item_id);
    const get = (name) => (r?.[col(name)] ?? "").trim();
    const got = get("corrective").toLowerCase();
    if (!CALIBRATION_VERDICTS.includes(got)) result2.unlabelled++;
    const correct = got === g.expected.corrective;
    if (correct) result2.correct++;
    if (correct && got === "no" && g.candidate_fixes.length) {
      result2.exclusion.of++;
      if (get("exclusion_code").toLowerCase() === g.expected.exclusion_code) result2.exclusion.matched++;
    }
    if (correct && g.kind === "missed_fix") {
      result2.missed_fix_cited.of++;
      if (g.expected.fix_url && get("notes").includes(g.expected.fix_url)) result2.missed_fix_cited.cited++;
    }
    result2.per_item.push({ item_id: g.item_id, kind: g.kind, expected: g.expected.corrective, got: got || "(blank)", correct, notes: get("notes") });
  }
  result2.passed = result2.correct >= result2.min_correct;
  return result2;
}

// src/corpus/pr-refs.ts
var SQUASH = /\(#(\d+)\)\s*$/;
var MERGE_PR = /^merge pull request #(\d+)\b/i;
var BORS_AUTO = /^(?:auto merge|rollup merge) of #(\d+)\b/i;
var BORS_BATCH = /^merge((?:\s+#\d+)+)\s*$/i;
function extractCorpusPrNumbers(subject, body, repo) {
  const found = [];
  const add2 = (value) => {
    const n = Number(value);
    if (Number.isInteger(n) && n > 0 && !found.includes(n)) found.push(n);
  };
  const trimmed = subject.trim();
  const batch = trimmed.match(BORS_BATCH);
  if (batch) {
    for (const match of batch[1].matchAll(/#(\d+)/g)) add2(match[1]);
  } else {
    add2((trimmed.match(MERGE_PR) ?? trimmed.match(BORS_AUTO) ?? trimmed.match(SQUASH))?.[1]);
  }
  const trailer = new RegExp(`^Pull Request resolved:\\s*https://github\\.com/${escapeRegExp3(repo)}/pull/(\\d+)\\s*$`, "im");
  add2(body.match(trailer)?.[1]);
  return found;
}
function escapeRegExp3(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// src/corpus/enumerate.ts
var UNMAPPED_AUDIT_SAMPLE = 50;
var PR_FIELDS = `number url mergedAt baseRefName headRefOid title body
  mergeCommit{ oid } author{ login __typename }
  labels(first:30){ nodes{ name } }
  closingIssuesReferences(first:10){ nodes{ number } }
  commits{ totalCount }`;
var SEARCH_QUERY = `query($q:String!,$after:String){
  search(type:ISSUE, query:$q, first:50, after:$after){
    issueCount pageInfo{ endCursor hasNextPage }
    nodes{ ... on PullRequest { ${PR_FIELDS} } }
  }
}`;
var COUNT_QUERY = `query($q:String!){ search(type:ISSUE, query:$q, first:1){ issueCount } }`;
var SEARCH_CAP = 1e3;
var DAY_MS5 = 864e5;
var SECOND_MS = 1e3;
var EMPTY_TREE_SHA3 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
var isoDay = (ms2) => new Date(ms2).toISOString().slice(0, 10);
var isoSecond = (ms2) => new Date(ms2).toISOString().replace(".000Z", "Z");
function enumerateCorpusRepo(target2, deps) {
  const commits = readFirstParent(target2, deps.runGit);
  const rollups = readRollupMembers(target2, deps.runGit, commits);
  const apiPrs = fetchMergedPrs(target2, deps);
  const byNumber = new Map(apiPrs.map((pr2) => [pr2.number, pr2]));
  const byMergeSha = /* @__PURE__ */ new Map();
  for (const pr2 of apiPrs) {
    if (!pr2.mergeCommit) continue;
    const list = byMergeSha.get(pr2.mergeCommit.oid) ?? [];
    list.push(pr2);
    byMergeSha.set(pr2.mergeCommit.oid, list);
  }
  const named = [...commits.flatMap((c) => c.prNumbers), ...[...rollups.values()].flat().map((m) => m.prNumber)];
  const missing = [...new Set(named)].filter((n) => !byNumber.has(n));
  for (const pr2 of fetchPrsByNumber(target2.repo, missing, deps)) byNumber.set(pr2.number, pr2);
  const records = [];
  const mapped = /* @__PURE__ */ new Set();
  const used = /* @__PURE__ */ new Set();
  let batchedCommits = 0;
  let relandedCommits = 0;
  let rollupPrs = 0;
  let rollupUnresolved = 0;
  const recordByNumber = /* @__PURE__ */ new Map();
  const toRecord = (pr2, landing, fields) => ({
    repo: target2.repo,
    pr_number: pr2.number,
    pr_url: pr2.url,
    merged_at: pr2.mergedAt ?? new Date(landing.epoch * 1e3).toISOString(),
    base_ref: pr2.baseRefName,
    head_sha: pr2.headRefOid,
    ...fields,
    landed_sha: landing.sha,
    relanded_merge_shas: [],
    author_login: pr2.author?.login ?? null,
    author_type: pr2.author?.__typename ?? null,
    labels: pr2.labels.nodes.map((label2) => label2.name),
    closing_issues: pr2.closingIssuesReferences.nodes.map((issue) => issue.number),
    title: pr2.title,
    body: pr2.body ?? ""
  });
  for (let i = 0; i < commits.length; i++) {
    const commit = commits[i];
    const viaSha = byMergeSha.get(commit.sha) ?? [];
    const viaRef = commit.prNumbers.map((n) => byNumber.get(n)).filter((pr2) => !!pr2);
    const candidates = [...new Map([...viaSha, ...viaRef].map((pr2) => [pr2.number, pr2])).values()];
    const rollupMembers = rollups.get(commit.sha);
    if (rollupMembers) {
      mapped.add(commit.sha);
      for (const pr2 of candidates) used.add(pr2.number);
      rollupPrs++;
      for (const member of rollupMembers) {
        const pr2 = byNumber.get(member.prNumber);
        if (!pr2 || used.has(pr2.number)) {
          rollupUnresolved++;
          continue;
        }
        used.add(pr2.number);
        const record = toRecord(pr2, commit, { merge_sha: member.sha, base_sha: member.parentSha, member_commits: 1, landed_by: "rollup", batched: false });
        records.push(record);
        recordByNumber.set(pr2.number, record);
      }
      continue;
    }
    const prs = candidates.filter((pr2) => !used.has(pr2.number));
    if (prs.length === 0) {
      const relanded = candidates.filter((pr2) => recordByNumber.has(pr2.number));
      if (relanded.length) {
        mapped.add(commit.sha);
        relandedCommits++;
        for (const pr2 of relanded) recordByNumber.get(pr2.number).relanded_merge_shas.push(commit.sha);
      }
      continue;
    }
    mapped.add(commit.sha);
    const batched = prs.length > 1;
    if (batched) batchedCommits++;
    for (const pr2 of prs) {
      used.add(pr2.number);
      let first = i;
      const isMergeCommit = commit.parents.length > 1;
      if (!batched && !isMergeCommit && viaSha.includes(pr2) && pr2.commits.totalCount > 1) {
        for (let k = 1; k < pr2.commits.totalCount && first - 1 >= 0 && !mapped.has(commits[first - 1].sha) && commits[first - 1].prNumbers.length === 0; k++) {
          first--;
          mapped.add(commits[first].sha);
        }
      }
      const members = i - first + 1;
      const record = toRecord(pr2, commit, {
        merge_sha: commit.sha,
        base_sha: commits[first].parents[0] ?? EMPTY_TREE_SHA3,
        member_commits: members,
        landed_by: !viaSha.includes(pr2) ? "number_ref" : isMergeCommit ? "merge_commit" : members > 1 ? "rebase" : "squash",
        batched
      });
      records.push(record);
      recordByNumber.set(pr2.number, record);
    }
  }
  const defaultNames = new Set(target2.defaultBranchNames);
  const unmapped = commits.filter((c) => !mapped.has(c.sha));
  const audit = auditUnmapped(unmapped.filter((c) => !c.isRevert), deps.pullsForCommit, unmapped.length);
  const stats = {
    repo: target2.repo,
    branch: target2.branch,
    window: { from: target2.from.toISOString(), until: target2.until.toISOString() },
    first_parent_commits: commits.length,
    mapped_commits: mapped.size,
    mapped_share: commits.length ? Number((mapped.size / commits.length).toFixed(4)) : null,
    unmapped_audited: audit.checked,
    unmapped_audited_with_pr: audit.withPr,
    pr_recall_est: audit.estimate(mapped.size, commits.length).recall,
    direct_push_share_est: audit.estimate(mapped.size, commits.length).directPush,
    prs: records.length,
    batched_commits: batchedCommits,
    relanded_commits: relandedCommits,
    unmapped_reverts: unmapped.filter((c) => c.isRevert).length,
    rebase_prs: records.filter((r) => r.landed_by === "rebase").length,
    number_ref_prs: records.filter((r) => r.landed_by === "number_ref").length,
    rollup_prs: rollupPrs,
    rollup_member_prs: records.filter((r) => r.landed_by === "rollup").length,
    rollup_members_unresolved: rollupUnresolved,
    api_prs_not_on_branch: apiPrs.filter((pr2) => !used.has(pr2.number)).length,
    api_prs_not_on_branch_default_base: apiPrs.filter((pr2) => !used.has(pr2.number) && pr2.baseRefName !== null && defaultNames.has(pr2.baseRefName)).length,
    unmapped_sample: unmapped.slice(0, 20).map((c) => c.sha)
  };
  records.sort((a, b) => a.merged_at.localeCompare(b.merged_at) || a.pr_number - b.pr_number);
  return { records, stats };
}
function auditUnmapped(unmapped, pullsForCommit, unmappedTotal) {
  const step = Math.max(1, unmapped.length / UNMAPPED_AUDIT_SAMPLE);
  const sample = pullsForCommit ? Array.from({ length: Math.min(UNMAPPED_AUDIT_SAMPLE, unmapped.length) }, (_, i) => unmapped[Math.floor(i * step)]) : [];
  const withPr = sample.filter((c) => pullsForCommit(c.sha).length > 0).length;
  const round = (value) => Number(value.toFixed(4));
  return {
    checked: sample.length,
    withPr,
    estimate(mappedCount, total) {
      if (total === 0) return { recall: null, directPush: null };
      if (unmapped.length === 0) return { recall: 1, directPush: round(unmappedTotal / total) };
      if (sample.length === 0) return { recall: null, directPush: null };
      const missed = unmapped.length * withPr / sample.length;
      return { recall: round(mappedCount / (mappedCount + missed)), directPush: round((unmappedTotal - missed) / total) };
    }
  };
}
function readFirstParent(target2, runGit3) {
  const commits = [];
  const seen = /* @__PURE__ */ new Set();
  const start = target2.from.getTime();
  const end = target2.until.getTime();
  for (let lo = start; lo < end; lo += 30 * DAY_MS5) {
    const hi = Math.min(lo + 30 * DAY_MS5, end);
    const result2 = runGit3([
      "log",
      "--first-parent",
      "--reverse",
      `--since=${new Date(lo).toISOString()}`,
      `--until=${new Date(hi).toISOString()}`,
      "--pretty=format:%H%x1f%P%x1f%ct%x1f%s%x1f%b%x1e",
      target2.branch
    ]);
    if (result2.exitCode !== 0) throw new Error(`corpus: cannot read first-parent history of ${target2.branch}: ${result2.stderr.trim()}`);
    for (const entry2 of result2.stdout.split("")) {
      const [sha2 = "", parents = "", epochText = "", subject = "", body = ""] = entry2.replace(/^\n/, "").split("");
      if (!/^[0-9a-f]{40}$/.test(sha2) || seen.has(sha2)) continue;
      const epoch = Number.parseInt(epochText, 10);
      if (!Number.isFinite(epoch) || epoch * 1e3 < lo || epoch * 1e3 >= hi) continue;
      seen.add(sha2);
      commits.push({ sha: sha2, parents: parents.trim().split(/\s+/).filter(Boolean), epoch, prNumbers: extractCorpusPrNumbers(subject, body, target2.repo), isRevert: /^revert\b/i.test(subject.trim()) });
    }
  }
  return commits;
}
var ROLLUP_MERGE = /^Rollup merge of #(\d+)\b/;
function readRollupMembers(target2, runGit3, commits) {
  const out = /* @__PURE__ */ new Map();
  if (!commits.some((c) => c.parents.length > 1)) return out;
  const result2 = runGit3([
    "log",
    "--grep=^Rollup merge of #",
    `--since=${new Date(target2.from.getTime() - 30 * DAY_MS5).toISOString()}`,
    `--until=${target2.until.toISOString()}`,
    "--pretty=format:%H%x1f%P%x1f%s%x1e",
    target2.branch
  ]);
  if (result2.exitCode !== 0) throw new Error(`corpus: cannot read rollup merges on ${target2.branch}: ${result2.stderr.trim()}`);
  const bySha = /* @__PURE__ */ new Map();
  for (const entry2 of result2.stdout.split("")) {
    const [sha2 = "", parents = "", subject = ""] = entry2.replace(/^\n/, "").split("");
    const prNumber = Number(subject.trim().match(ROLLUP_MERGE)?.[1]);
    const parentSha = parents.trim().split(/\s+/)[0];
    if (/^[0-9a-f]{40}$/.test(sha2) && parentSha && Number.isInteger(prNumber)) bySha.set(sha2, { sha: sha2, parentSha, prNumber });
  }
  for (const commit of commits) {
    const chain = [];
    for (let member = bySha.get(commit.parents[1] ?? ""); member; member = bySha.get(member.parentSha)) chain.push(member);
    if (chain.length) out.set(commit.sha, chain.reverse());
  }
  return out;
}
function fetchMergedPrs(target2, deps) {
  const out = /* @__PURE__ */ new Map();
  const firstDay = Math.floor(target2.from.getTime() / DAY_MS5) * DAY_MS5;
  const lastDay = Math.floor((target2.until.getTime() - 1) / DAY_MS5) * DAY_MS5;
  const pending = [{ lo: firstDay, hi: lastDay, step: DAY_MS5 }];
  while (pending.length) {
    const { lo, hi, step } = pending.shift();
    const format = step === DAY_MS5 ? isoDay : isoSecond;
    const range = `${format(lo)}..${format(hi)}`;
    const q = `repo:${target2.repo} is:pr is:merged merged:${range}`;
    const cacheKey = `merged:${range}`;
    const cached = deps.cache?.get(cacheKey);
    if (cached) {
      for (const pr2 of cached) out.set(pr2.number, pr2);
      continue;
    }
    const count = deps.graphql(COUNT_QUERY, { q }).search.issueCount;
    if (count > SEARCH_CAP) {
      if (hi <= lo && step === SECOND_MS) throw new Error(`corpus: more than ${SEARCH_CAP} PRs merged at ${isoSecond(lo)}; cannot slice further`);
      const nextStep = hi <= lo ? SECOND_MS : step;
      const last = hi <= lo ? hi + DAY_MS5 - SECOND_MS : hi;
      const mid = lo + Math.floor((last - lo) / nextStep / 2) * nextStep;
      pending.unshift({ lo, hi: mid, step: nextStep }, { lo: mid + nextStep, hi: last, step: nextStep });
      continue;
    }
    const slice = [];
    for (let after = null; ; ) {
      const page = deps.graphql(SEARCH_QUERY, { q, after }).search;
      slice.push(...page.nodes.filter((node) => typeof node.number === "number"));
      if (!page.pageInfo.hasNextPage) break;
      after = page.pageInfo.endCursor;
    }
    deps.cache?.set(cacheKey, slice);
    deps.onDiagnostic?.(`info: ${target2.repo} ${range}: ${slice.length} merged PRs`);
    for (const pr2 of slice) out.set(pr2.number, pr2);
  }
  return [...out.values()];
}
function fetchPrsByNumber(repo, numbers, deps) {
  const [owner, name] = repo.split("/");
  const out = [];
  for (let i = 0; i < numbers.length; i += 50) {
    const batch = numbers.slice(i, i + 50);
    const cacheKey = `by-number:${batch.join(",")}`;
    let prs = deps.cache?.get(cacheKey);
    if (!prs) {
      const fields = batch.map((n) => `pr${n}: pullRequest(number:${n}){ ${PR_FIELDS} }`).join("\n");
      const data = deps.graphql(`query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ ${fields} } }`, { owner, name });
      prs = Object.values(data.repository).filter((pr2) => pr2 !== null);
      deps.cache?.set(cacheKey, prs);
    }
    out.push(...prs);
  }
  return out;
}

// src/corpus/label.ts
var CROSS_REFERENCE_BATCH = 50;
var crossReferenceCacheKey = (batch) => `xref2:${batch.join(",")}`;
function toMergedPrRef(record) {
  return {
    prNumber: record.pr_number,
    prUrl: record.pr_url,
    mergeSha: record.merge_sha,
    parentSha: record.base_sha,
    // Absent in records enumerated before rollup expansion; those all landed on first-parent.
    ...record.landed_sha && record.landed_sha !== record.merge_sha ? { landedSha: record.landed_sha } : {},
    headSha: record.head_sha ?? record.merge_sha,
    mergedAtEpoch: Math.floor(Date.parse(record.merged_at) / 1e3),
    // Redispatch detection reads tracker keys from the subject; the PR title is the subject's source.
    subject: record.title
  };
}
var MENTIONS_PROBE = { owner: "facebook", name: "react", pr: 13968 };
function assertMentionsVisible(graphql) {
  const { owner, name, pr: pr2 } = MENTIONS_PROBE;
  const data = graphql(
    `query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ probe: pullRequest(number:${pr2}){ timelineItems(itemTypes:[CROSS_REFERENCED_EVENT], first:1){ nodes{ __typename } } } } }`,
    { owner, name }
  );
  if (!data.repository?.probe?.timelineItems.nodes.length) {
    throw new Error(`the GitHub token cannot see PR mentions: ${owner}/${name}#${pr2} came back with none. Use a classic token with no scopes`);
  }
}
function prefetchCrossReferences(repo, prNumbers, graphql, cache, options = {}) {
  const [owner, name] = repo.split("/");
  const out = /* @__PURE__ */ new Map();
  let mentionsVisible = !options.probeMentions;
  for (let i = 0; i < prNumbers.length; i += CROSS_REFERENCE_BATCH) {
    const batch = prNumbers.slice(i, i + CROSS_REFERENCE_BATCH);
    const key = crossReferenceCacheKey(batch);
    let rows = cache?.get(key);
    if (!rows) {
      const fields = batch.map((n) => `pr${n}: pullRequest(number:${n}){ timelineItems(itemTypes:[CROSS_REFERENCED_EVENT], first:100){ nodes{ ... on CrossReferencedEvent { createdAt source{ ... on Issue { url author{ login __typename } } ... on PullRequest { url baseRefName author{ login __typename } } } } } } }`).join("\n");
      const data = graphql(`query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ ${fields} } }`, { owner, name });
      rows = batch.map((n) => {
        const nodes = data.repository[`pr${n}`]?.timelineItems.nodes ?? [];
        const refs = nodes.filter((node) => node.createdAt).map((node) => ({
          createdAtEpoch: Math.floor(Date.parse(node.createdAt) / 1e3),
          url: node.source?.url ?? "",
          sourceAuthorLogin: node.source?.author?.login ?? null,
          sourceAuthorType: node.source?.author?.__typename ?? null,
          sourceBaseRef: node.source?.baseRefName ?? null
        })).filter((ref3) => Number.isFinite(ref3.createdAtEpoch));
        return [n, refs];
      });
      if (!mentionsVisible) {
        if (!rows.some(([, refs]) => refs.length)) assertMentionsVisible(graphql);
        mentionsVisible = true;
      }
      cache?.set(key, rows);
    }
    for (const [n, refs] of rows) out.set(n, refs);
  }
  return out;
}
function prefetchedGithubClient(crossReferences) {
  return {
    getPrMetadata: () => null,
    listCrossReferences: (prNumber) => crossReferences.get(prNumber) ?? []
  };
}
function labelCorpusRepo(input, deps) {
  const target2 = { owner: input.owner, repo: input.repo, integrationBranch: input.branch, integrationMode: "direct", repoDir: input.repoDir };
  const labellerDeps = { runGit: deps.runGit, github: deps.github, now: deps.now, onDiagnostic: deps.onDiagnostic };
  const all = input.records.map(toMergedPrRef);
  const horizonTerminalIndex = buildHorizonTerminalIndex(labellerDeps, input.branch) ?? void 0;
  const rows = [];
  const failed = [];
  let prepared = false;
  for (const [i, pr2] of all.entries()) {
    if (i > 0 && i % 500 === 0) deps.onDiagnostic?.(`info: ${input.owner}/${input.repo}: labelled ${i}/${all.length} PRs`);
    const select = deps.reuseLabel;
    const reused = select ? input.horizons.map((horizon3) => select(
      pr2,
      horizon3,
      horizonTerminalIndex ? lookupHorizonTerminal(horizonTerminalIndex, pr2.mergedAtEpoch + horizon3 * 86400) : null,
      all
    )) : [];
    const needed = select ? input.horizons.filter((_, j) => reused[j] === void 0) : input.horizons;
    if (needed.length === 0) {
      for (const row of reused) if (row) rows.push(row);
      continue;
    }
    if (!prepared) {
      deps.beforeCompute?.();
      prepared = true;
    }
    try {
      const computed = labelMergedPr(target2, labellerDeps, pr2, { horizons: needed, allMergedPrs: all, horizonTerminalIndex });
      let next = 0;
      rows.push(...select ? reused.map((row) => row ?? computed[next++]) : computed);
    } catch (error) {
      for (const row of reused) if (row) rows.push(row);
      failed.push(pr2.prNumber);
      deps.onDiagnostic?.(`error: failed to label ${pr2.prUrl}: ${String(error).slice(0, 200)}`);
    }
  }
  return { rows, failed };
}

// src/corpus/label-archive.ts
import { createHash as createHash11 } from "node:crypto";
import {
  closeSync as closeSync3,
  existsSync as existsSync8,
  openSync as openSync3,
  readFileSync as readFileSync9,
  readSync as readSync2
} from "node:fs";
import { join as join12 } from "node:path";
var sha2565 = (input) => createHash11("sha256").update(input).digest("hex");
function archiveFileHash(path4) {
  const hash2 = createHash11("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const fd = openSync3(path4, "r");
  try {
    for (; ; ) {
      const size = readSync2(fd, buffer, 0, buffer.length, null);
      if (!size) break;
      hash2.update(buffer.subarray(0, size));
    }
    return hash2.digest("hex");
  } finally {
    closeSync3(fd);
  }
}
function matchesPR(record, other) {
  return record.repo === other.repo && record.pr_url === other.pr_url && record.pr_number === other.pr_number && record.base_sha === other.base_sha && record.merge_sha === other.merge_sha && (record.head_sha ?? record.merge_sha) === (other.head_sha ?? other.merge_sha) && (record.landed_sha ?? record.merge_sha) === (other.landed_sha ?? other.merge_sha) && Date.parse(record.merged_at) === Date.parse(other.merged_at);
}
function materialized(row) {
  const out = row.outcome;
  return row.label_provenance === "harvested" && row.owner_correction === void 0 && Array.isArray(row.line_ranges) && typeof out?.survived === "boolean" && typeof out.reverted === "boolean" && typeof out.followup === "boolean" && typeof out.survival_ratio === "number" && Number.isFinite(out.survival_ratio) && out.survival_ratio >= 0 && out.survival_ratio <= 1 && Array.isArray(out.reason_codes) && out.reason_codes.length > 0 && out.report_outcome === deriveReportOutcome(out);
}
function planLabelReuse(target2, asOf, current, refs, archive, unavailable3 = "archive_missing") {
  const stats = {
    reused: 0,
    archive_computed_at_min: null,
    archive_computed_at_max: null,
    recompute: {}
  };
  const reject = (reason) => {
    stats.recompute[reason] = (stats.recompute[reason] ?? 0) + 1;
    return void 0;
  };
  const fresh = new Map(current.map((row) => [row.pr_url, row]));
  const old = new Map(archive?.records.map((row) => [row.pr_url, row]));
  const prior = new Map(
    archive?.records.map((row) => [row.pr_number, toMergedPrRef(row)])
  );
  const cohort = [...prior.values()];
  const candidates = /* @__PURE__ */ new Map();
  const key = (url, horizon3) => `${url}|${horizon3}`;
  for (const row of archive?.labels ?? []) {
    if (!row || !fresh.has(row.prUrl) || !HORIZONS.includes(row.horizon_days))
      continue;
    const k = key(row.prUrl, row.horizon_days);
    candidates.set(k, candidates.has(k) ? void 0 : row);
  }
  const reusedLabel = (pr2, horizon3, terminal, all) => {
    if (!archive) return reject(unavailable3);
    const original = old.get(pr2.prUrl);
    const currentRecord = fresh.get(pr2.prUrl);
    if (!original || !currentRecord || !matchesPR(original, currentRecord))
      return reject("pr_changed");
    const row = candidates.get(key(pr2.prUrl, horizon3));
    if (!row?.envelope) return reject("label_missing");
    const envelope = row.envelope;
    if (row.schema_version !== ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION || envelope.schema_version !== row.schema_version || envelope.labeller_version !== SURVIVAL_LABELLER_VERSION || envelope.normalization_version !== SURVIVAL_NORMALIZATION_VERSION || envelope.integration_mode !== "direct" || envelope.integration_branch !== target2.integrationBranch || envelope.merge_sha !== pr2.mergeSha || envelope.pr_head_sha !== pr2.headSha)
      return reject("versions_changed");
    const cutoff = pr2.mergedAtEpoch + horizon3 * 86400;
    const computed = Date.parse(envelope.computed_at);
    if (!Number.isFinite(computed) || cutoff * 1e3 > Math.min(asOf.getTime(), computed))
      return reject("immature");
    if (!materialized(row)) return reject("label_unresolved");
    if (terminal === null || envelope.horizon_terminal_sha !== terminal)
      return reject("terminal_changed");
    const oldRefs = archive.refs.get(pr2.prNumber);
    const newRefs = refs.get(pr2.prNumber);
    const hasFollowup = (items) => items.some(
      (ref3) => ref3.createdAtEpoch > pr2.mergedAtEpoch && ref3.createdAtEpoch <= cutoff && isFollowupReference(ref3, target2)
    );
    const archivedFollowup = row.outcome.reason_codes.includes("linked_issue_or_pr");
    if (!oldRefs || !newRefs || hasFollowup(oldRefs) !== archivedFollowup || hasFollowup(newRefs) !== archivedFollowup) {
      return reject("followup_changed_or_missing");
    }
    const archivedRedispatch = row.outcome.reason_codes.includes("task_redispatch");
    if (hasTaskRedispatch(prior.get(pr2.prNumber), cohort, cutoff) !== archivedRedispatch || hasTaskRedispatch(pr2, all, cutoff) !== archivedRedispatch)
      return reject("redispatch_changed");
    stats.reused++;
    const time = new Date(computed).toISOString();
    if (stats.archive_computed_at_min === null || time < stats.archive_computed_at_min)
      stats.archive_computed_at_min = time;
    if (stats.archive_computed_at_max === null || time > stats.archive_computed_at_max)
      stats.archive_computed_at_max = time;
    return row;
  };
  return { select: reusedLabel, stats };
}
function validReferences(items) {
  return Array.isArray(items) && items.every((ref3) => {
    if (typeof ref3 !== "object" || ref3 === null) return false;
    const item = ref3;
    return Number.isFinite(item.createdAtEpoch) && typeof item.url === "string" && [
      item.sourceAuthorLogin,
      item.sourceAuthorType,
      item.sourceBaseRef
    ].every((field) => field === null || typeof field === "string");
  });
}
function readLabelArchive(dir, repo, branch, current, readLabels) {
  const enumPath = join12(dir, "enumeration.json");
  const prsPath = join12(dir, "prs.jsonl");
  const labelPath = join12(dir, "s2.jsonl.gz");
  const summaryPath = join12(dir, "s2.summary.json");
  if (![enumPath, prsPath, labelPath, summaryPath].every(existsSync8))
    return void 0;
  const enumeration = JSON.parse(readFileSync9(enumPath, "utf8"));
  const summary = JSON.parse(readFileSync9(summaryPath, "utf8"));
  if (enumeration.repo !== repo || enumeration.branch !== branch || summary.repo !== repo || summary.prs !== enumeration.prs || !Number.isSafeInteger(summary.rows) || summary.rows < 0 || summary.rows > summary.prs * HORIZONS.length) {
    throw new Error(
      "Archive does not describe a complete S2 run on this branch"
    );
  }
  const bytes = readFileSync9(prsPath);
  const prsSha = sha2565(bytes);
  const labelSha = archiveFileHash(labelPath);
  if (summary.prs_sha256 !== void 0 && prsSha !== summary.prs_sha256 || summary.s2_sha256 !== void 0 && labelSha !== summary.s2_sha256)
    throw new Error("Archive file checksum changed");
  const records = bytes.toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (records.length !== enumeration.prs || new Set(records.map((r) => r.pr_number)).size !== records.length || records.some((r) => r.repo !== repo))
    throw new Error("Archive PR enumeration changed");
  const wanted = new Set(current.map((r) => r.pr_number));
  const refs = /* @__PURE__ */ new Map();
  const refsHash = createHash11("sha256");
  for (let i = 0; i < records.length; i += CROSS_REFERENCE_BATCH) {
    const batch = records.slice(i, i + CROSS_REFERENCE_BATCH).map((r) => r.pr_number);
    if (!batch.some((number) => wanted.has(number))) continue;
    const cacheKey = crossReferenceCacheKey(batch);
    const path4 = join12(dir, "graphql", sha2565(cacheKey).slice(0, 32) + ".json");
    if (!existsSync8(path4)) continue;
    const raw = readFileSync9(path4);
    const rows = JSON.parse(raw.toString("utf8"));
    if (!Array.isArray(rows) || rows.length !== batch.length || rows.some(
      (entry2, k) => !Array.isArray(entry2) || entry2[0] !== batch[k] || !validReferences(entry2[1])
    ))
      continue;
    refsHash.update(cacheKey).update(raw);
    for (const [number, list] of rows)
      if (wanted.has(number) && validReferences(list)) refs.set(number, list);
  }
  const urls = new Set(current.map((r) => r.pr_url));
  const labels = [];
  let count = 0;
  for (const row of readLabels(labelPath)) {
    count++;
    if (row && urls.has(row.prUrl)) labels.push(row);
  }
  if (count !== summary.rows) throw new Error("Archive S2 row count changed");
  return {
    archive: { records, labels, refs },
    source: {
      prs_sha256: prsSha,
      s2_sha256: labelSha,
      cross_references_sha256: refsHash.digest("hex")
    }
  };
}

// src/corpus/fix-archive.ts
import { createHash as createHash12, randomBytes as randomBytes2 } from "node:crypto";
import { existsSync as existsSync9, readFileSync as readFileSync10, renameSync as renameSync4, writeFileSync as writeFileSync6 } from "node:fs";
import { join as join13 } from "node:path";
var VERSION = "corpus-fix-evidence/1.0.0";
var digest = (bytes) => createHash12("sha256").update(bytes).digest("hex");
var boundary = (index, time) => lookupHorizonTerminal(index, Math.ceil(time / 1e3) - 1);
function readJSON(path4) {
  return JSON.parse(readFileSync10(path4, "utf8"));
}
function atomicWrite(path4, data) {
  const pending = `${path4}.${randomBytes2(6).toString("hex")}.partial`;
  writeFileSync6(pending, data, { mode: 384 });
  renameSync4(pending, path4);
}
function readCovered(input, current, source, legacyAllowed) {
  const file = join13(source.dir, "fix-prs.jsonl");
  const receiptPath = join13(source.dir, "fix-prs.manifest.json");
  if (!existsSync9(file)) return "missing_archive";
  const bytes = readFileSync10(file);
  const hash2 = digest(bytes);
  const names = [...new Set(input.defaultBranchNames)].sort();
  let from;
  let until;
  let count;
  let beforeUntil;
  let legacy;
  if (existsSync9(receiptPath)) {
    const receipt = readJSON(receiptPath);
    if (receipt.schema_version !== VERSION || receipt.repo !== input.repo || receipt.sha256 !== hash2)
      return "invalid_archive";
    if (receipt.branch !== input.branch || JSON.stringify(receipt.default_branch_names) !== JSON.stringify(names))
      return "incompatible_branch";
    from = Date.parse(receipt.from);
    until = Date.parse(receipt.until);
    count = receipt.records;
    beforeUntil = receipt.before_until;
    if (!beforeUntil || beforeUntil !== boundary(current, until) || receipt.before_from !== boundary(current, from))
      return "incompatible_history";
  } else {
    if (!legacyAllowed) return "missing_archive";
    const enumeration = readJSON(join13(source.dir, "enumeration.json"));
    const summary = readJSON(join13(source.dir, "corrective.summary.json"));
    if (enumeration.repo !== input.repo || summary.repo !== input.repo || summary.originals !== enumeration.prs || summary.failed_pairs !== 0 || summary.szz?.failed !== 0)
      return "invalid_archive";
    if (enumeration.branch !== input.branch || names.length !== 1)
      return "incompatible_branch";
    from = Date.parse(enumeration.window.until);
    until = Date.parse(summary.as_of);
    count = summary.later_prs;
    legacy = buildHorizonTerminalIndex({ runGit: source.runGit }, input.branch) ?? void 0;
    if (!legacy) return "incompatible_history";
    beforeUntil = null;
  }
  if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until || !Number.isSafeInteger(count) || count < 0)
    return "invalid_archive";
  const rows = bytes.toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (rows.length !== count || new Set(rows.map((r) => r.pr_number)).size !== rows.length)
    return "invalid_archive";
  if (rows.some((r) => {
    const time = Date.parse(r.merged_at);
    return r.repo !== input.repo || !Number.isFinite(time) || time < from || time >= until || !Number.isSafeInteger(r.pr_number) || r.pr_number < 1 || typeof r.title !== "string" || typeof r.body !== "string" || !Array.isArray(r.labels) || !Array.isArray(r.closing_issues) || !/^[0-9a-f]{40}$/.test(r.merge_sha) || !/^[0-9a-f]{40}$/.test(r.base_sha);
  }))
    return "invalid_archive";
  if (legacy) {
    const lastObserved = rows.reduce(
      (latest, row) => Math.max(latest, Date.parse(row.merged_at)),
      -Infinity
    );
    const dayMs = 864e5;
    until = Math.min(until, Math.floor(lastObserved / dayMs) * dayMs);
    if (until <= from) return "uncovered_window";
    beforeUntil = boundary(legacy, until);
  }
  const start = Math.max(from, input.from.getTime());
  const end = Math.min(until, input.until.getTime());
  if (start >= end) return "uncovered_window";
  if (legacy) {
    const tip = boundary(legacy, end);
    if (!tip || tip !== boundary(current, end) || boundary(legacy, start) !== boundary(current, start))
      return "incompatible_history";
  }
  const selected = rows.filter((r) => {
    const time = Date.parse(r.merged_at);
    return time >= start && time < end;
  });
  const landings = new Set(current.shas);
  if (selected.some((r) => !landings.has(r.landed_sha ?? r.merge_sha)))
    return "incompatible_history";
  return {
    from: start,
    until: end,
    records: selected,
    source_sha256: hash2,
    source_capture_until: new Date(until).toISOString(),
    source_history_sha: beforeUntil
  };
}
function resolveFixEvidence(input) {
  const empty = {
    records: [],
    reuse: { reused: 0, enumerated: 0, rejections: [], enumerated_windows: [] }
  };
  if (input.from >= input.until) return empty;
  const index = buildHorizonTerminalIndex(
    { runGit: input.runGit },
    input.branch
  );
  const rejections = [];
  let covered;
  if (index) {
    const local = { dir: input.destination, runGit: input.runGit };
    for (const source2 of [local, input.archive]) {
      if (!source2) continue;
      let result2;
      try {
        result2 = readCovered(input, index, source2, source2 !== local);
      } catch {
        result2 = "invalid_archive";
      }
      if (typeof result2 === "string") rejections.push(result2);
      else if (!covered || result2.until - result2.from > covered.until - covered.from)
        covered = result2;
      if (covered?.from === input.from.getTime() && covered.until === input.until.getTime())
        break;
    }
  } else rejections.push("incompatible_history");
  const windows = covered ? [
    [input.from.getTime(), covered.from],
    [covered.until, input.until.getTime()]
  ] : [[input.from.getTime(), input.until.getTime()]];
  const enumeratedWindows = windows.filter(([a, b]) => a < b).map(([a, b]) => ({ from: new Date(a), until: new Date(b) }));
  const computed = enumeratedWindows.flatMap(
    ({ from, until }) => input.enumerate(from, until)
  );
  const records = [...covered?.records ?? [], ...computed].sort(
    (a, b) => a.merged_at.localeCompare(b.merged_at) || a.pr_number - b.pr_number
  );
  if (new Set(records.map((r) => r.pr_number)).size !== records.length)
    throw new Error("Fix evidence has duplicate PRs across capture windows");
  const bytes = Buffer.from(
    records.map((row) => JSON.stringify(row) + "\n").join("")
  );
  const receipt = {
    schema_version: VERSION,
    repo: input.repo,
    branch: input.branch,
    default_branch_names: [...new Set(input.defaultBranchNames)].sort(),
    from: input.from.toISOString(),
    until: input.until.toISOString(),
    before_from: index ? boundary(index, input.from.getTime()) : null,
    before_until: index ? boundary(index, input.until.getTime()) : null,
    records: records.length,
    sha256: digest(bytes)
  };
  atomicWrite(join13(input.destination, "fix-prs.jsonl"), bytes);
  atomicWrite(
    join13(input.destination, "fix-prs.manifest.json"),
    JSON.stringify(receipt, null, 2) + "\n"
  );
  const source = covered && {
    from: covered.from,
    until: covered.until,
    source_sha256: covered.source_sha256,
    source_capture_until: covered.source_capture_until,
    source_history_sha: covered.source_history_sha
  };
  return {
    records,
    reuse: {
      reused: covered?.records.length ?? 0,
      enumerated: computed.length,
      ...source ? { source } : {},
      rejections,
      enumerated_windows: enumeratedWindows.map(({ from, until }) => ({
        from: from.toISOString(),
        until: until.toISOString()
      }))
    }
  };
}

// src/corpus/manifest.ts
var RUNNABLE_STATUSES = ["kept", "pending_exception", "unmeasured"];
var REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
var DAY = /^\d{4}-\d{2}-\d{2}$/;
function parseCohortManifest(input) {
  const fail2 = (message) => {
    throw new Error(`cohort manifest: ${message}`);
  };
  if (!input || typeof input !== "object") fail2("must be an object");
  const m = input;
  if (typeof m.manifest_version !== "string") fail2("manifest_version is required");
  if (!m.window || !DAY.test(m.window.merged_from ?? "") || !DAY.test(m.window.merged_until ?? "")) fail2("window.merged_from/merged_until must be YYYY-MM-DD");
  if (Date.parse(m.window.merged_from) >= Date.parse(m.window.merged_until)) fail2("window must be non-empty");
  for (const key of ["repos", "alternates"]) {
    if (!Array.isArray(m[key])) fail2(`${key} must be an array`);
    for (const entry2 of m[key]) {
      if (!REPO.test(entry2?.repo ?? "")) fail2(`invalid repo ${JSON.stringify(entry2?.repo)}`);
      if (typeof entry2.status !== "string") fail2(`${entry2.repo}: status is required`);
    }
  }
  return m;
}
function runnableRepos(manifest, only) {
  const all = [...manifest.repos, ...manifest.alternates];
  if (only) {
    const entry2 = all.find((r) => r.repo === only);
    if (!entry2) throw new Error(`cohort manifest: ${only} is not declared; add it to the manifest first`);
    return [entry2];
  }
  return all.filter((r) => RUNNABLE_STATUSES.includes(r.status));
}
function oneRepoManifest(repo, window) {
  const day = (date2, add2 = 0) => new Date(Date.UTC(date2.getUTCFullYear(), date2.getUTCMonth(), date2.getUTCDate() + add2)).toISOString().slice(0, 10);
  return parseCohortManifest({
    manifest_version: "one-repo/1.0.0",
    window: { merged_from: day(window.from), merged_until: day(window.until, 1) },
    repos: [{ repo, status: "kept" }],
    alternates: []
  });
}

// src/corpus/report.ts
var CORPUS_REPORT_VERSION = "1.0.0";
var DEGENERATE_RATE = 5e-3;
var CHURN_RATE = 0.25;
var FLAG_HORIZON = 30;
var SZZ_SENSITIVITY_MIN_LINES = 3;
var HIGH_PRECISION = ["revert", "repair_reference"];
var ratio2 = (k, n) => n ? round44(k / n) : null;
function round44(value) {
  return Math.round((value + Number.EPSILON) * 1e4) / 1e4;
}
var bump = (map, key, by = 1) => {
  map[key] = (map[key] ?? 0) + by;
};
var sortKeys = (map) => Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
function blamedLines(candidate) {
  return candidate.evidence.filter((e) => e.kind === "blamed_lines").reduce((sum, e) => sum + (e.count ?? 0), 0);
}
function summarizeCorpusRepo(input) {
  const horizons = /* @__PURE__ */ new Map();
  const at3 = (h) => {
    let s = horizons.get(h);
    if (!s) {
      s = {
        horizon_days: h,
        prs: 0,
        s2_outcomes: {},
        corrective: { true: 0, false: 0, null: 0 },
        corrective_rate: null,
        corrective_rate_ci95: null,
        proxy_contribution: Object.fromEntries(ADMITTED_PROXIES.map((p) => [p, { rows: 0, sole: 0 }])),
        corrective_rate_high_precision: null,
        corrective_rate_szz_min_lines: null,
        candidates: { total: 0, rejected: 0, rejection_rate: null },
        rejections_by_reason: {},
        rejections_by_proxy: {},
        linkage_error: { rejected: 0, rate: null }
      };
      horizons.set(h, s);
    }
    return s;
  };
  for (const h of HORIZONS) at3(h);
  for (const row of input.s2Rows) {
    const s = at3(row.horizon_days);
    s.prs++;
    bump(s.s2_outcomes, row.outcome.report_outcome ?? "missing");
  }
  const accepted2 = /* @__PURE__ */ new Map();
  const revertReasons = {};
  for (const c of input.candidates) {
    if (c.status === "accepted") accepted2.set(c.candidate_id, c);
    if (c.status === "accepted" && c.proxy === "revert") {
      const reason = c.evidence.find((e) => e.kind === "revert_reason")?.ref;
      if (reason) bump(revertReasons, reason);
    }
    for (const s of horizons.values()) {
      if (c.lag_seconds > s.horizon_days * 86400) continue;
      const rejected = c.status === "rejected";
      s.candidates.total++;
      const byProxy = s.rejections_by_proxy[c.proxy] ??= { total: 0, rejected: 0, rejection_rate: null };
      byProxy.total++;
      if (!rejected) continue;
      s.candidates.rejected++;
      byProxy.rejected++;
      bump(s.rejections_by_reason, c.exclusion_code ?? "unknown");
      if (c.exclusion_code === "linkage_error") s.linkage_error.rejected++;
    }
  }
  const highPrecision = /* @__PURE__ */ new Map();
  const szzMin = /* @__PURE__ */ new Map();
  for (const row of input.correctiveRows) {
    const s = at3(row.horizon_days);
    if (row.corrective === null) {
      s.corrective.null++;
      continue;
    }
    if (!row.corrective) {
      s.corrective.false++;
      continue;
    }
    s.corrective.true++;
    const proxies = row.reason_codes.filter((c) => ADMITTED_PROXIES.includes(c));
    for (const p of proxies) {
      const cell3 = s.proxy_contribution[p];
      cell3.rows++;
      if (proxies.length === 1) cell3.sole++;
    }
    if (proxies.some((p) => HIGH_PRECISION.includes(p))) highPrecision.set(row.horizon_days, (highPrecision.get(row.horizon_days) ?? 0) + 1);
    const pairs = row.repair_pair_ids.map((id2) => accepted2.get(id2)).filter((c) => c !== void 0);
    const kept = pairs.length === 0 || pairs.some((c) => c.proxy !== "szz" || blamedLines(c) >= SZZ_SENSITIVITY_MIN_LINES);
    if (kept) szzMin.set(row.horizon_days, (szzMin.get(row.horizon_days) ?? 0) + 1);
  }
  for (const s of horizons.values()) {
    const n = s.corrective.true + s.corrective.false;
    s.corrective_rate = ratio2(s.corrective.true, n);
    s.corrective_rate_ci95 = wilsonInterval(s.corrective.true, n);
    s.corrective_rate_high_precision = ratio2(highPrecision.get(s.horizon_days) ?? 0, n);
    s.corrective_rate_szz_min_lines = ratio2(szzMin.get(s.horizon_days) ?? 0, n);
    s.candidates.rejection_rate = ratio2(s.candidates.rejected, s.candidates.total);
    s.linkage_error.rate = ratio2(s.linkage_error.rejected, s.candidates.total);
    for (const cell3 of Object.values(s.rejections_by_proxy)) cell3.rejection_rate = ratio2(cell3.rejected, cell3.total);
    s.s2_outcomes = sortKeys(s.s2_outcomes);
    s.rejections_by_reason = sortKeys(s.rejections_by_reason);
    s.rejections_by_proxy = sortKeys(s.rejections_by_proxy);
  }
  return {
    repo: input.repo,
    tier: input.tier ?? null,
    merge_convention: input.mergeConvention ?? null,
    horizons: [...horizons.values()].sort((a, b) => a.horizon_days - b.horizon_days),
    revert_reasons: sortKeys(revertReasons)
  };
}
var pct2 = (r) => r === null ? "n/a" : `${(r * 100).toFixed(1)}%`;
var rateAt = (repo, field = "corrective_rate") => repo.horizons.find((h) => h.horizon_days === FLAG_HORIZON)?.[field] ?? null;
function sanityFlags(repos, notes = []) {
  const flags = [];
  for (const repo of repos) {
    const rate = rateAt(repo);
    if (rate === null) continue;
    if (rate < DEGENERATE_RATE) flags.push({ code: "degenerate_rate", repos: [repo.repo], merge_convention: repo.merge_convention, detail: `${pct2(rate)} at ${FLAG_HORIZON}d is below ${pct2(DEGENERATE_RATE)}`, resolution: null });
    if (rate > CHURN_RATE) flags.push({ code: "churn_rate", repos: [repo.repo], merge_convention: repo.merge_convention, detail: `${pct2(rate)} at ${FLAG_HORIZON}d is above ${pct2(CHURN_RATE)}`, resolution: null });
  }
  for (const flag of flags) {
    const note = notes.find((n) => n.code === flag.code && n.repo === flag.repos[0]);
    if (note) flag.resolution = { action: note.action, note: note.note };
  }
  return flags;
}
function conventionSpread(repos) {
  const groups = /* @__PURE__ */ new Map();
  for (const repo of repos) if (repo.merge_convention && rateAt(repo) !== null) groups.set(repo.merge_convention, [...groups.get(repo.merge_convention) ?? [], repo]);
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([convention, members]) => {
    const sorted = [...members].sort((a, b) => rateAt(a) - rateAt(b) || a.repo.localeCompare(b.repo));
    const hp = members.map((m) => rateAt(m, "corrective_rate_high_precision") ?? 0);
    return {
      merge_convention: convention,
      repos: members.length,
      low: { repo: sorted[0].repo, rate: rateAt(sorted[0]) },
      high: { repo: sorted.at(-1).repo, rate: rateAt(sorted.at(-1)) },
      high_precision: { low: Math.min(...hp), high: Math.max(...hp) }
    };
  });
}
var ci = (i) => i ? `${(i.low * 100).toFixed(1)}\u2013${(i.high * 100).toFixed(1)}` : "n/a";
function renderCorpusReportMarkdown(report) {
  const lines = [
    `# Corpus sanity report`,
    "",
    `Run \`${report.run_id}\`, as-of ${report.as_of}. Corrective rate = true / (true + false), 95% Wilson CI. Proxy columns count corrective rows each proxy supports (rows can have several). "P1+P2" is the rate from reverts and repair references alone; "SZZ\u2265${SZZ_SENSITIVITY_MIN_LINES}" requires SZZ links to blame at least ${SZZ_SENSITIVITY_MIN_LINES} lines. Rejected = share of candidates (lag \u2264 horizon) the labeller rejected.`,
    "",
    "| Repo | Convention | H | PRs | S2 survived | Corrective | 95% CI | P1+P2 | SZZ\u22653 | revert | repair_ref | szz | regr_issue | Rejected | linkage_error |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"
  ];
  for (const repo of report.repos) {
    for (const h of repo.horizons) {
      const labelled = h.prs - (h.s2_outcomes.missing ?? 0);
      const c = h.proxy_contribution;
      lines.push(
        `| ${repo.repo} | ${repo.merge_convention ?? ""} | ${h.horizon_days} | ${h.prs} | ${pct2(ratio2(h.s2_outcomes.survived ?? 0, labelled))} | ${pct2(h.corrective_rate)} | ${ci(h.corrective_rate_ci95)} | ${pct2(h.corrective_rate_high_precision)} | ${pct2(h.corrective_rate_szz_min_lines)} | ${c.revert?.rows ?? 0} | ${c.repair_reference?.rows ?? 0} | ${c.szz?.rows ?? 0} | ${c.regression_issue?.rows ?? 0} | ${pct2(h.candidates.rejection_rate)} | ${h.linkage_error.rejected} |`
      );
    }
  }
  lines.push("", "## Sanity flags", "");
  if (!report.flags.length) lines.push("None.");
  for (const flag of report.flags) {
    lines.push(`- **${flag.code}** (${flag.repos.join(", ")}): ${flag.detail}.`);
    lines.push(flag.resolution ? `  - ${flag.resolution.action}: ${flag.resolution.note}` : "  - **unresolved**");
  }
  if (report.spread?.length) {
    lines.push("", `## Spread by merge convention (${FLAG_HORIZON}d, informational)`, "", "| Convention | Repos | Lowest | Highest | P1+P2 range |", "|---|---|---|---|---|");
    for (const g of report.spread) lines.push(`| ${g.merge_convention} | ${g.repos} | ${pct2(g.low.rate)} (${g.low.repo}) | ${pct2(g.high.rate)} (${g.high.repo}) | ${pct2(g.high_precision.low)}\u2013${pct2(g.high_precision.high)} |`);
  }
  if (report.conventionFindings?.length) {
    lines.push("", "## Merge-convention findings", "");
    for (const f of report.conventionFindings) lines.push(`- **${f.merge_convention}**${f.repos.length ? ` (${f.repos.join(", ")})` : ""}: ${f.finding}`);
  }
  return `${lines.join("\n")}
`;
}

// src/corpus/cli.ts
var OPTIONS = {
  manifest: { type: "string" },
  "cache-dir": { type: "string" },
  repo: { type: "string" },
  "as-of": { type: "string" },
  out: { type: "string" },
  notes: { type: "string" },
  plan: { type: "string" },
  "exclude-slice": { type: "string" },
  "exclude-sample": { type: "string", multiple: true },
  seed: { type: "string" },
  sample: { type: "string" },
  gold: { type: "string" },
  sheet: { type: "string" },
  definition: { type: "string" },
  step: { type: "string" },
  "ci-capture-from": { type: "string" },
  "archive-cache-dir": { type: "string" }
};
var CORPUS_COMMANDS = [
  "corpus-enumerate",
  "corpus-backfill",
  "corpus-label",
  "corpus-corrective",
  "corpus-corrective-derive",
  "corpus-report",
  "corpus-calibration-sample",
  "corpus-calibration-evidence",
  "corpus-calibration-score",
  "corpus-calibration-gold",
  "corpus-calibration-screen",
  "corpus-calibration-topup",
  "corpus-feature-audit",
  "corpus-features",
  "corpus-feature-replay",
  "corpus-repo-report"
];
var RETRYABLE = /HTTP 50[234]|secondary rate limit|abuse|timed? ?out|ETIMEDOUT|ECONNRESET|was submitted too quickly|Something went wrong while executing your query|connection reset by peer|unexpected EOF|error connecting to|could not resolve host|unexpected end of JSON input/i;
var RATE_LIMITED = /rate limit (?:already )?exceeded|RATE_LIMITED/i;
var CI_CAPTURE_BUDGET_MS = 3e5;
var CI_REQUEST_TIMEOUT_MS = 2e4;
function secondsUntilReset() {
  const result2 = execArgvCommand("gh", ["api", "rate_limit", "--jq", "[.resources.graphql, .resources.core] | map(select(.remaining < 50) | .reset) | max // 0"], { encoding: "utf8" });
  const reset = Number(result2.stdout.trim());
  if (result2.exitCode !== 0 || !Number.isFinite(reset) || reset === 0) return 60;
  return Math.max(30, reset - Math.floor(Date.now() / 1e3) + 5);
}
var blockingSleep = (ms2) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms2);
};
var LABEL_GIT_MAX_BUFFER = 256 * 1024 * 1024;
function createGhGraphql(sleep, log, ciDeadline, run = execArgvCommand) {
  return (query, variables) => {
    const args = ["api", "graphql", "-f", `query=${query}`];
    for (const [key, value] of Object.entries(variables)) {
      if (value === null) continue;
      args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
    }
    for (let attempt2 = 0; ; attempt2++) {
      const remaining = ciDeadline === void 0 ? Infinity : Math.floor(ciDeadline - performance.now());
      if (remaining <= 0) throw new CiCaptureDeferred("time_budget_exhausted");
      const result2 = run("gh", args, {
        encoding: "utf8",
        maxBuffer: GIT_OUTPUT_MAX_BUFFER,
        ...ciDeadline === void 0 ? {} : { timeout: Math.min(remaining, CI_REQUEST_TIMEOUT_MS), killSignal: "SIGKILL" }
      });
      const parsed = parseGraphqlResponse(result2.stdout);
      if (parsed?.data && (parsed.errors ?? []).every((error) => error.type === "NOT_FOUND" || isRefusedEdit(error))) return parsed.data;
      const stderr = result2.stderr || result2.stdout;
      if (ciDeadline !== void 0) {
        const detail = `${stderr}
${parsed?.errors?.map((error) => `${error.type ?? ""} ${error.message}`).join("\n") ?? ""}`;
        if (RATE_LIMITED.test(detail) || /HTTP 429/i.test(detail)) throw new CiCaptureDeferred("rate_limited");
        if (/Resource not accessible by (integration|personal access token)/i.test(detail)) throw new CiCaptureDeferred("no_permission");
        if (result2.timedOut || RETRYABLE.test(detail)) {
          if (performance.now() >= ciDeadline) throw new CiCaptureDeferred("time_budget_exhausted");
          if (attempt2 >= 2) throw new CiCaptureDeferred("retry_exhausted");
          const wait = 1e3 * 2 ** attempt2;
          if (performance.now() + wait >= ciDeadline) throw new CiCaptureDeferred("time_budget_exhausted");
          log(`warn: GitHub CI request failed temporarily; retrying in ${wait / 1e3}s`);
          sleep(wait);
          continue;
        }
        if (result2.exitCode === 0 && !parsed?.errors?.length) throw new CiCaptureDeferred("incomplete_response");
        throw new Error(`GitHub CI request failed: ${stderr.split("\n")[0]?.slice(0, 200)}`);
      }
      if (result2.exitCode === 0 && parsed?.errors?.length) throw new Error(`GitHub GraphQL error: ${parsed.errors[0].message}`);
      if (RATE_LIMITED.test(stderr) && attempt2 < 48) {
        const wait = secondsUntilReset();
        log(`warn: GitHub rate limit reached; waiting ${wait}s for the window to reset`);
        sleep(wait * 1e3);
        continue;
      }
      if (RETRYABLE.test(stderr) && attempt2 < 6) {
        const wait = 2e3 * 2 ** attempt2;
        log(`warn: GitHub ${stderr.split("\n")[0]?.slice(0, 80)}; retrying in ${wait / 1e3}s`);
        sleep(wait);
        continue;
      }
      throw new Error(`GitHub request failed: ${stderr.split("\n")[0]?.slice(0, 200)}`);
    }
  };
}
var isRefusedEdit = (error) => error.type === "FORBIDDEN" && error.path?.includes("userContentEdits") === true;
function parseGraphqlResponse(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}
function createGhPullsForCommit(repo, sleep, log) {
  return (sha2) => {
    for (let attempt2 = 0; ; attempt2++) {
      const result2 = execArgvCommand("gh", ["api", `repos/${repo}/commits/${sha2}/pulls`, "--jq", "[.[] | .number]"], { encoding: "utf8" });
      if (result2.exitCode === 0) return JSON.parse(result2.stdout || "[]");
      if (RATE_LIMITED.test(result2.stderr) && attempt2 < 48) {
        const wait = secondsUntilReset();
        log(`warn: GitHub rate limit reached; waiting ${wait}s for the window to reset`);
        sleep(wait * 1e3);
        continue;
      }
      if (RETRYABLE.test(result2.stderr) && attempt2 < 6) {
        log(`warn: GitHub ${result2.stderr.split("\n")[0]?.slice(0, 80)}; retrying`);
        sleep(2e3 * 2 ** attempt2);
        continue;
      }
      throw new Error(`GitHub request failed: ${result2.stderr.split("\n")[0]?.slice(0, 200)}`);
    }
  };
}
var GZIP_MEMBER_BYTES = 32 * 1024 * 1024;
function writeJsonl(path4, rows, options = {}) {
  const fd = openSync4(path4, "w");
  let bytes = 0;
  let writtenBytes = 0;
  let largestRowBytes = 0;
  let pending = [];
  let pendingBytes = 0;
  const flush = () => {
    if (pendingBytes === 0) return;
    const chunk = gzipSync2(Buffer.concat(pending));
    writeSync2(fd, chunk);
    writtenBytes += chunk.length;
    pending = [];
    pendingBytes = 0;
  };
  try {
    for (const row of rows) {
      const line = Buffer.from(`${JSON.stringify(row)}
`);
      bytes += line.length;
      largestRowBytes = Math.max(largestRowBytes, line.length);
      if (!options.gzip) {
        writeSync2(fd, line);
        writtenBytes += line.length;
        continue;
      }
      pending.push(line);
      pendingBytes += line.length;
      if (pendingBytes >= (options.memberBytes ?? GZIP_MEMBER_BYTES)) flush();
    }
    flush();
  } finally {
    closeSync4(fd);
  }
  return { bytes, writtenBytes, largestRowBytes };
}
function fileCache(dir) {
  mkdirSync6(dir, { recursive: true });
  const path4 = (key) => join14(dir, `${createHash13("sha256").update(key).digest("hex").slice(0, 32)}.json`);
  return {
    get: (key) => existsSync10(path4(key)) ? JSON.parse(readFileSync11(path4(key), "utf8")) : void 0,
    set: (key, value) => writeFileSync7(path4(key), JSON.stringify(value))
  };
}
function syncClone(repo, dir, defaultBranch) {
  const runGit3 = (args) => execArgvCommand("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: GIT_OUTPUT_MAX_BUFFER });
  const url = `https://github.com/${repo}.git`;
  for (let attempt2 = 1; !existsSync10(join14(dir, "HEAD")); attempt2++) {
    const cloned = execArgvCommand("git", ["clone", "--bare", "--filter=blob:none", "--no-tags", url, dir], { encoding: "utf8" });
    if (cloned.exitCode === 0) break;
    rmSync3(dir, { recursive: true, force: true });
    if (attempt2 >= 3) throw new Error(`git clone failed: ${cloned.stderr.trim().split("\n").pop()}`);
  }
  const fetched = runGit3(["fetch", "--no-tags", "--filter=blob:none", "origin", `+refs/heads/${defaultBranch}:refs/heads/${defaultBranch}`]);
  if (fetched.exitCode !== 0) throw new Error(`git fetch failed: ${fetched.stderr.trim().split("\n").pop()}`);
  return runGit3;
}
function runCorpusCli(command, argv, io) {
  if (!CORPUS_COMMANDS.includes(command)) {
    io.writeStderr(`error: unknown corpus command ${command}; expected one of ${CORPUS_COMMANDS.join(", ")}
`);
    return { exitCode: 2 };
  }
  if (command === "corpus-feature-audit") return runFeatureAudit(argv, io);
  if (command === "corpus-repo-report") return runCorpusRepoReportCli(argv, io, SCAN_VERSION);
  let values;
  let entries;
  let manifestBytes;
  let window;
  try {
    ({ values } = parseArgs4({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: false }));
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  if (values["archive-cache-dir"] !== void 0 && command !== "corpus-label" && command !== "corpus-corrective") {
    io.writeStderr("error: --archive-cache-dir applies to corpus-label and corpus-corrective\n");
    return { exitCode: 2 };
  }
  if (command === "corpus-calibration-score") {
    if (!values.sample) {
      io.writeStderr("error: corpus-calibration-score needs --sample <dir>\n");
      return { exitCode: 2 };
    }
    return runCalibrationScore(resolve6(io.cwd, values.sample), io);
  }
  if (command === "corpus-calibration-gold") {
    if (!values.sample || !values.gold) {
      io.writeStderr("error: corpus-calibration-gold needs --sample <dir> and --gold <gold.json>\n");
      return { exitCode: 2 };
    }
    return runCalibrationGold(resolve6(io.cwd, values.sample), resolve6(io.cwd, values.gold), io);
  }
  if (command === "corpus-calibration-topup") {
    if (!values.sample || !values.plan || !values.gold) {
      io.writeStderr("error: corpus-calibration-topup needs --sample <dir>, --plan <plan.json> and --gold <gold.json>\n");
      return { exitCode: 2 };
    }
    return runCalibrationTopup(resolve6(io.cwd, values.sample), resolve6(io.cwd, values.plan), resolve6(io.cwd, values.gold), io);
  }
  if (command === "corpus-calibration-screen") {
    if (!values.gold || !!values.out === !!values.sheet) {
      io.writeStderr("error: corpus-calibration-screen needs --gold <gold.json> and either --out <blank sheet> or --sheet <filled sheet>\n");
      return { exitCode: 2 };
    }
    return runCalibrationScreen(resolve6(io.cwd, values.gold), values.out ? resolve6(io.cwd, values.out) : void 0, values.sheet ? resolve6(io.cwd, values.sheet) : void 0, io);
  }
  try {
    if (!values.manifest || !values["cache-dir"]) throw new Error("--manifest and --cache-dir are required");
    manifestBytes = readFileSync11(resolve6(io.cwd, values.manifest));
    const manifest = parseCohortManifest(JSON.parse(manifestBytes.toString("utf8")));
    entries = runnableRepos(manifest, values.repo);
    window = { from: /* @__PURE__ */ new Date(`${manifest.window.merged_from}T00:00:00Z`), until: /* @__PURE__ */ new Date(`${manifest.window.merged_until}T00:00:00Z`) };
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  const log = (line) => io.writeStderr(`${line}
`);
  if (command === "corpus-corrective-derive") {
    const definition = values.definition;
    if (!definition || !CORRECTIVE_REWORK_DEFINITIONS[definition]) {
      io.writeStderr(`error: corpus-corrective-derive needs --definition <one of ${Object.keys(CORRECTIVE_REWORK_DEFINITIONS).join(", ")}>
`);
      return { exitCode: 2 };
    }
    if (definition === CORRECTIVE_REWORK_DEFINITION_VERSION) {
      io.writeStderr(`error: ${definition} is the default definition; corpus-corrective already writes it to corrective.jsonl.gz
`);
      return { exitCode: 2 };
    }
    return runCorrectiveDerive(entries, resolve6(io.cwd, values["cache-dir"]), definition, io, log);
  }
  if (command === "corpus-calibration-sample") {
    if (!values.plan || !values["exclude-slice"] || !values.out) {
      io.writeStderr("error: corpus-calibration-sample needs --plan <json>, --exclude-slice <slice manifest> and --out <private dir>\n");
      return { exitCode: 2 };
    }
    if (values.seed !== void 0 && !/^[0-9a-f]{64}$/.test(values.seed)) {
      io.writeStderr("error: --seed must be 64 lowercase hex characters\n");
      return { exitCode: 2 };
    }
    return runCalibrationSample(entries, manifestBytes, resolve6(io.cwd, values["cache-dir"]), resolve6(io.cwd, values.plan), resolve6(io.cwd, values["exclude-slice"]), resolve6(io.cwd, values.out), values.seed, io, log, (values["exclude-sample"] ?? []).map((p) => resolve6(io.cwd, p)));
  }
  if (command === "corpus-calibration-evidence") {
    if (!values.sample) {
      io.writeStderr("error: corpus-calibration-evidence needs --sample <dir>\n");
      return { exitCode: 2 };
    }
    return runCalibrationEvidence(resolve6(io.cwd, values["cache-dir"]), resolve6(io.cwd, values.sample), io, log);
  }
  if (command === "corpus-report") {
    const asOf = values["as-of"] ? new Date(values["as-of"]) : null;
    if (!asOf || !Number.isFinite(asOf.getTime()) || !values.out) {
      io.writeStderr("error: corpus-report needs --as-of <iso> and --out <dir>\n");
      return { exitCode: 2 };
    }
    let notes = { notes: [], convention_findings: [] };
    try {
      if (values.notes) {
        const parsed = JSON.parse(readFileSync11(resolve6(io.cwd, values.notes), "utf8"));
        notes = { notes: parsed.notes ?? [], convention_findings: parsed.convention_findings ?? [] };
      }
    } catch (error) {
      io.writeStderr(`error: --notes: ${error.message}
`);
      return { exitCode: 2 };
    }
    return runReport(entries, resolve6(io.cwd, values["cache-dir"]), asOf, manifestBytes, notes, resolve6(io.cwd, values.out), io, log);
  }
  if (command === "corpus-feature-replay") {
    if (!values["exclude-slice"] || !values.out) {
      io.writeStderr("error: corpus-feature-replay needs --exclude-slice <slice manifest> and --out <private dir>\n");
      return { exitCode: 2 };
    }
    if (values.seed !== void 0 && !/^[0-9a-f]{64}$/.test(values.seed)) {
      io.writeStderr("error: --seed must be 64 lowercase hex characters\n");
      return { exitCode: 2 };
    }
    return runFeatureReplay({
      entries,
      cacheRoot: resolve6(io.cwd, values["cache-dir"]),
      slicePath: resolve6(io.cwd, values["exclude-slice"]),
      outDir: resolve6(io.cwd, values.out),
      ...values.seed ? { seed: values.seed } : {},
      cuts: 6,
      perCut: 8,
      io,
      log
    });
  }
  const graphql = createGhGraphql(io.sleep ?? blockingSleep, log);
  const cacheRoot = resolve6(io.cwd, values["cache-dir"]);
  if (command === "corpus-features") {
    const step = values.step;
    if (!step || !FEATURE_STEPS.includes(step)) {
      io.writeStderr(`error: corpus-features needs --step ${FEATURE_STEPS.join("|")}
`);
      return { exitCode: 2 };
    }
    if (step === "manifest" && !values.out) {
      io.writeStderr("error: corpus-features --step manifest needs --out <file>\n");
      return { exitCode: 2 };
    }
    const ciCaptureFrom = values["ci-capture-from"];
    if (ciCaptureFrom !== void 0 && !Number.isFinite(Date.parse(ciCaptureFrom))) {
      io.writeStderr("error: --ci-capture-from must be an ISO-8601 timestamp\n");
      return { exitCode: 2 };
    }
    return runCorpusFeatures({
      step,
      entries,
      cacheRoot,
      // Records sort as ISO strings, so the bound is normalized to the same form.
      ...ciCaptureFrom !== void 0 ? { ciCaptureFrom: new Date(ciCaptureFrom).toISOString().replace(".000Z", "Z") } : {},
      cohortSha256: createHash13("sha256").update(manifestBytes).digest("hex"),
      ...values.out ? { out: resolve6(io.cwd, values.out) } : {},
      graphql: step === "ci" ? createGhGraphql(io.sleep ?? blockingSleep, log, performance.now() + CI_CAPTURE_BUDGET_MS) : graphql,
      writeRows: (path4, rows) => {
        writeJsonl(path4, rows, { gzip: true });
      },
      io,
      log
    });
  }
  if (command === "corpus-backfill") {
    let failures2 = 0;
    for (const entry2 of entries) {
      try {
        const gitDir = join14(cacheRoot, entry2.repo.replace("/", "__"), "repo.git");
        if (!existsSync10(gitDir)) throw new Error("not enumerated yet; run corpus-enumerate first");
        backfillBlobs(entry2.repo, (args) => execArgvCommand("git", ["-C", gitDir, ...args], { encoding: "utf8", maxBuffer: GIT_OUTPUT_MAX_BUFFER }), log);
        io.writeStdout(`${JSON.stringify({ repo: entry2.repo, backfilled: true })}
`);
      } catch (error) {
        failures2++;
        io.writeStdout(`${JSON.stringify({ repo: entry2.repo, error: error.message })}
`);
        log(`error: ${entry2.repo}: ${error.message}`);
      }
    }
    return { exitCode: failures2 ? 3 : 0 };
  }
  if (command === "corpus-label" || command === "corpus-corrective") {
    if (values["archive-cache-dir"] && !values["as-of"]) {
      io.writeStderr("error: --archive-cache-dir requires an explicit --as-of cutoff\n");
      return { exitCode: 2 };
    }
    const asOf = values["as-of"] ? new Date(values["as-of"]) : /* @__PURE__ */ new Date();
    if (!Number.isFinite(asOf.getTime())) {
      io.writeStderr("error: --as-of must be an ISO-8601 timestamp\n");
      return { exitCode: 2 };
    }
    const archiveRoot = values["archive-cache-dir"] ? resolve6(io.cwd, values["archive-cache-dir"]) : void 0;
    if (archiveRoot && (!existsSync10(archiveRoot) || existsSync10(cacheRoot) && realpathSync(archiveRoot) === realpathSync(cacheRoot))) {
      io.writeStderr("error: --archive-cache-dir must be an existing archive separate from --cache-dir\n");
      return { exitCode: 2 };
    }
    const receipt = {
      root: archiveRoot,
      cohortSha: createHash13("sha256").update(manifestBytes).digest("hex"),
      entries: []
    };
    const result2 = command === "corpus-corrective" ? runCorrective(entries, cacheRoot, window, asOf, graphql, io, log, receipt) : runLabel(entries, cacheRoot, asOf, graphql, io, log, receipt);
    if (values.out) {
      writeFileSync7(resolve6(io.cwd, values.out), JSON.stringify({
        schema_version: "corpus-archive-run/1.0.0",
        operation: command,
        cohort_sha256: receipt.cohortSha,
        as_of: asOf.toISOString(),
        complete: result2.exitCode === 0,
        repos: receipt.entries
      }, null, 2) + "\n");
    }
    return result2;
  }
  let failures = 0;
  for (const entry2 of entries) {
    const [owner, name] = entry2.repo.split("/");
    const repoDir = join14(cacheRoot, `${owner}__${name}`);
    try {
      mkdirSync6(repoDir, { recursive: true });
      const meta = graphql("query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ defaultBranchRef{ name } } }", { owner, name });
      const branch = meta.repository.defaultBranchRef?.name;
      if (!branch) throw new Error("repository has no default branch");
      log(`info: ${entry2.repo}: syncing clone of ${branch}`);
      const runGit3 = syncClone(entry2.repo, join14(repoDir, "repo.git"), branch);
      const { records, stats } = enumerateCorpusRepo(
        { repo: entry2.repo, branch, defaultBranchNames: [branch, ...entry2.default_branch_aliases ?? []], ...window },
        { runGit: runGit3, graphql, cache: fileCache(join14(repoDir, "graphql")), onDiagnostic: log, pullsForCommit: createGhPullsForCommit(entry2.repo, io.sleep ?? blockingSleep, log) }
      );
      writeJsonl(join14(repoDir, "prs.jsonl"), records);
      writeFileSync7(join14(repoDir, "enumeration.json"), `${JSON.stringify(stats, null, 2)}
`);
      io.writeStdout(`${JSON.stringify(stats)}
`);
      log(`info: ${entry2.repo}: ${stats.prs} PRs, mapped_share ${stats.mapped_share}, pr_recall_est ${stats.pr_recall_est}, direct_push_share_est ${stats.direct_push_share_est}`);
    } catch (error) {
      failures++;
      io.writeStdout(`${JSON.stringify({ repo: entry2.repo, error: error.message })}
`);
      log(`error: ${entry2.repo}: ${error.message}`);
    }
  }
  return { exitCode: failures ? 3 : 0 };
}
function backfillBlobs(repo, runGit3, log) {
  log(`info: ${repo}: backfilling blobs`);
  const backfill = runGit3(["backfill"]);
  if (backfill.exitCode !== 0) throw new Error(`git backfill failed: ${backfill.stderr.trim().split("\n").pop()}`);
}
function archiveRepoDir(archiveRoot, repoDir, slug) {
  if (!archiveRoot) return void 0;
  const dir = join14(archiveRoot, slug);
  if (!existsSync10(dir)) return void 0;
  if (realpathSync(dir) === realpathSync(repoDir)) throw new Error("Archive repository aliases the current corpus directory");
  return dir;
}
function runLabel(entries, cacheRoot, asOf, graphql, io, log, receipt) {
  let failures = 0;
  for (const entry2 of entries) {
    const [owner, name] = entry2.repo.split("/");
    const repoDir = join14(cacheRoot, `${owner}__${name}`);
    const started = Date.now();
    try {
      const statsPath = join14(repoDir, "enumeration.json");
      if (!existsSync10(statsPath)) throw new Error("not enumerated yet; run corpus-enumerate first");
      const { branch } = JSON.parse(readFileSync11(statsPath, "utf8"));
      const records = readFileSync11(join14(repoDir, "prs.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const gitDir = join14(repoDir, "repo.git");
      const runGit3 = (args) => execArgvCommand("git", ["-C", gitDir, ...args], { encoding: "utf8", maxBuffer: GIT_OUTPUT_MAX_BUFFER });
      log(`info: ${entry2.repo}: prefetching cross-references for ${records.length} PRs`);
      const crossReferences = prefetchCrossReferences(entry2.repo, records.map((r) => r.pr_number), graphql, fileCache(join14(repoDir, "graphql")), { probeMentions: true });
      const archiveDir = archiveRepoDir(receipt.root, repoDir, `${owner}__${name}`);
      let source;
      let unavailable3 = "archive_missing";
      if (archiveDir) {
        try {
          source = readLabelArchive(archiveDir, entry2.repo, branch, records, readGzipJsonlMembers);
        } catch {
          unavailable3 = "archive_invalid";
          log(`warn: ${entry2.repo}: S2 archive could not be verified; recomputing labels`);
        }
      }
      const reuse = planLabelReuse({ owner, repo: name, integrationBranch: branch }, asOf, records, crossReferences, source?.archive, unavailable3);
      log(`info: ${entry2.repo}: labelling`);
      const { rows, failed } = labelCorpusRepo(
        { owner, repo: name, branch, repoDir: gitDir, records, horizons: HORIZONS },
        {
          runGit: runGit3,
          github: prefetchedGithubClient(crossReferences),
          now: () => asOf,
          onDiagnostic: log,
          beforeCompute: () => backfillBlobs(entry2.repo, runGit3, log),
          reuseLabel: reuse.select
        }
      );
      const written = writeJsonl(join14(repoDir, "s2.jsonl.gz"), rows, { gzip: true });
      const summary = {
        labeller_version: SURVIVAL_LABELLER_VERSION,
        normalization_version: SURVIVAL_NORMALIZATION_VERSION,
        prs_sha256: archiveFileHash(join14(repoDir, "prs.jsonl")),
        s2_sha256: archiveFileHash(join14(repoDir, "s2.jsonl.gz")),
        reuse: { ...reuse.stats, recomputed: rows.length - reuse.stats.reused, source: source?.source ?? null },
        repo: entry2.repo,
        as_of: asOf.toISOString(),
        prs: records.length,
        rows: rows.length,
        failed_prs: failed.length,
        failed_sample: failed.slice(0, 20),
        s2_bytes: written.bytes,
        s2_gzip_bytes: written.writtenBytes,
        largest_row_bytes: written.largestRowBytes,
        wall_clock_seconds: Math.round((Date.now() - started) / 1e3),
        base_rates: summarizeLabels(entry2.repo, rows)
      };
      writeFileSync7(join14(repoDir, "s2.summary.json"), `${JSON.stringify(summary, null, 2)}
`);
      receipt.entries.push(summary);
      io.writeStdout(`${JSON.stringify(summary)}
`);
      if (failed.length) failures++;
    } catch (error) {
      failures++;
      receipt.entries.push({ repo: entry2.repo, error: "label_failed" });
      io.writeStdout(`${JSON.stringify({ repo: entry2.repo, error: error.message })}
`);
      log(`error: ${entry2.repo}: ${error.message}`);
    }
  }
  return { exitCode: failures ? 3 : 0 };
}
function readJsonl2(path4) {
  return readFileSync11(path4, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}
function* readGzipJsonlMembers(path4) {
  const raw = readFileSync11(path4);
  for (let offset = 0; offset < raw.length; ) {
    if (raw[offset] !== 31 || raw[offset + 1] !== 139 || raw[offset + 3] !== 0) throw new Error(`${path4}: unexpected gzip member header at byte ${offset}`);
    const { buffer, engine } = inflateRawSync(raw.subarray(offset + 10), { info: true });
    offset += 10 + engine.bytesWritten + 8;
    for (const line of buffer.toString("utf8").split("\n")) if (line) yield JSON.parse(line);
  }
}
function runCorrective(entries, cacheRoot, window, asOf, graphql, io, log, receipt) {
  let failures = 0;
  for (const entry2 of entries) {
    const [owner, name] = entry2.repo.split("/");
    const repoDir = join14(cacheRoot, `${owner}__${name}`);
    const started = Date.now();
    try {
      const s2Path = join14(repoDir, "s2.jsonl.gz");
      if (!existsSync10(s2Path)) throw new Error("not labelled yet; run corpus-label first");
      if (receipt.root) {
        const summary2 = JSON.parse(readFileSync11(join14(repoDir, "s2.summary.json"), "utf8"));
        if (Date.parse(summary2.as_of) !== asOf.getTime()) {
          throw new Error("S2 cutoff differs from --as-of; rerun corpus-label with the same cutoff");
        }
      }
      const { branch } = JSON.parse(readFileSync11(join14(repoDir, "enumeration.json"), "utf8"));
      const originals = readJsonl2(join14(repoDir, "prs.jsonl"));
      const gitDir = join14(repoDir, "repo.git");
      const runGit3 = (args) => execArgvCommand("git", ["-C", gitDir, ...args], { encoding: "utf8", maxBuffer: LABEL_GIT_MAX_BUFFER });
      const cache = fileCache(join14(repoDir, "graphql"));
      const archiveDir = archiveRepoDir(receipt.root, repoDir, `${owner}__${name}`);
      const defaultBranchNames = [branch, ...entry2.default_branch_aliases ?? []];
      const { records: laterPrs, reuse: fixReuse } = resolveFixEvidence({
        repo: entry2.repo,
        branch,
        defaultBranchNames,
        from: window.until,
        until: asOf,
        destination: repoDir,
        runGit: runGit3,
        ...archiveDir ? { archive: { dir: archiveDir, runGit: (args) => execArgvCommand("git", ["-C", join14(archiveDir, "repo.git"), ...args], { encoding: "utf8", maxBuffer: LABEL_GIT_MAX_BUFFER }) } } : {},
        enumerate: (from, until) => {
          log(`info: ${entry2.repo}: enumerating fix sources ${from.toISOString()}..${until.toISOString()}`);
          return enumerateCorpusRepo({ repo: entry2.repo, branch, defaultBranchNames, from, until }, { runGit: runGit3, graphql, cache, onDiagnostic: log }).records;
        }
      });
      log(`info: ${entry2.repo}: loading cross-references and S2 rows`);
      const crossReferences = prefetchCrossReferences(entry2.repo, originals.map((r) => r.pr_number), graphql, cache, { probeMentions: true });
      const closing = [...originals, ...laterPrs].flatMap((pr2) => pr2.closing_issues);
      log(`info: ${entry2.repo}: fetching labels for ${new Set(closing).size} closed issues`);
      const issues = prefetchIssueMeta(entry2.repo, closing, graphql, cache);
      const s2Rows = readGzipJsonlMembers(s2Path);
      const result2 = correctiveCorpusRepo(
        { repo: entry2.repo, branch, originals, laterPrs, from: window.from, asOf, crossReferences, issues, szz: true, s2Rows },
        { runGit: runGit3, now: () => /* @__PURE__ */ new Date(), onDiagnostic: log }
      );
      writeJsonl(join14(repoDir, "candidates.jsonl.gz"), result2.candidates, { gzip: true });
      writeJsonl(join14(repoDir, "repair_pairs.jsonl.gz"), result2.repairPairs, { gzip: true });
      writeJsonl(join14(repoDir, "corrective.jsonl.gz"), result2.corrective, { gzip: true });
      const summary = {
        repo: entry2.repo,
        as_of: asOf.toISOString(),
        later_prs: laterPrs.length,
        fix_reuse: fixReuse,
        ...summarizeCorrective(result2, originals.length),
        wall_clock_seconds: Math.round((Date.now() - started) / 1e3)
      };
      writeFileSync7(join14(repoDir, "corrective.summary.json"), `${JSON.stringify(summary, null, 2)}
`);
      receipt.entries.push(summary);
      io.writeStdout(`${JSON.stringify(summary)}
`);
      if (result2.failedPairs.length || result2.szz.failed) failures++;
    } catch (error) {
      failures++;
      receipt.entries.push({ repo: entry2.repo, error: "corrective_failed" });
      io.writeStdout(`${JSON.stringify({ repo: entry2.repo, error: error.message })}
`);
      log(`error: ${entry2.repo}: ${error.message}`);
    }
  }
  return { exitCode: failures ? 3 : 0 };
}
function runCorrectiveDerive(entries, cacheRoot, definition, io, log) {
  let failures = 0;
  for (const entry2 of entries) {
    const [owner, name] = entry2.repo.split("/");
    const repoDir = join14(cacheRoot, `${owner}__${name}`);
    try {
      for (const file of ["s2.jsonl.gz", "repair_pairs.jsonl.gz", "corrective.jsonl.gz"]) {
        if (!existsSync10(join14(repoDir, file))) throw new Error(`missing ${file}; run corpus-label and corpus-corrective first`);
      }
      const first = readGzipJsonlMembers(join14(repoDir, "corrective.jsonl.gz")).next();
      if (first.done) throw new Error("corrective.jsonl.gz is empty");
      const { labeller_version, integration_branch, as_of } = first.value.envelope;
      const envelope = { definition_version: definition, labeller_version, integration_branch, as_of, computed_at: (/* @__PURE__ */ new Date()).toISOString().replace(/\.\d{3}Z$/, "Z") };
      const pairs = [...readGzipJsonlMembers(join14(repoDir, "repair_pairs.jsonl.gz"))];
      const rows = deriveCorrectiveRows(readGzipJsonlMembers(join14(repoDir, "s2.jsonl.gz")), pairs, envelope);
      const written = writeJsonl(join14(repoDir, `corrective.${definition}.jsonl.gz`), rows, { gzip: true });
      const byHorizon = {};
      for (const row of rows) {
        const h = byHorizon[String(row.horizon_days)] ??= { rows: 0, true: 0, false: 0, null: 0, true_share: null };
        h.rows++;
        h[row.corrective === null ? "null" : row.corrective ? "true" : "false"]++;
      }
      for (const h of Object.values(byHorizon)) h.true_share = h.true + h.false ? Math.round(h.true / (h.true + h.false) * 1e4) / 1e4 : null;
      const summary = {
        repo: entry2.repo,
        definition_version: definition,
        derived_from: "repair_pairs.jsonl.gz",
        as_of: envelope.as_of,
        repair_pairs: pairs.length,
        corrective_by_horizon: byHorizon,
        file: `corrective.${definition}.jsonl.gz`,
        sha256: createHash13("sha256").update(readFileSync11(join14(repoDir, `corrective.${definition}.jsonl.gz`))).digest("hex"),
        bytes: written.writtenBytes
      };
      writeFileSync7(join14(repoDir, `corrective.${definition}.summary.json`), `${JSON.stringify(summary, null, 2)}
`);
      io.writeStdout(`${JSON.stringify(summary)}
`);
    } catch (error) {
      failures++;
      io.writeStdout(`${JSON.stringify({ repo: entry2.repo, error: error.message })}
`);
      log(`error: ${entry2.repo}: ${error.message}`);
    }
  }
  return { exitCode: failures ? 3 : 0 };
}
var REPORT_INPUTS = ["s2.jsonl.gz", "candidates.jsonl.gz", "repair_pairs.jsonl.gz", "corrective.jsonl.gz"];
function runReport(entries, cacheRoot, asOf, manifestBytes, notes, outDir, io, log) {
  const sha2567 = (bytes) => createHash13("sha256").update(bytes).digest("hex");
  const repos = [];
  const inputs = [];
  const versions = { s2: /* @__PURE__ */ new Set(), corrective: /* @__PURE__ */ new Set() };
  const day = asOf.toISOString().slice(0, 10);
  let failures = 0;
  for (const entry2 of entries) {
    const [owner, name] = entry2.repo.split("/");
    const repoDir = join14(cacheRoot, `${owner}__${name}`);
    try {
      for (const file of REPORT_INPUTS) if (!existsSync10(join14(repoDir, file))) throw new Error(`missing ${file}; run corpus-label and corpus-corrective first`);
      const counted2 = (file, onRow) => {
        const path4 = join14(repoDir, file);
        const bytes = readFileSync11(path4);
        const record = { repo: entry2.repo, file, sha256: sha2567(bytes), bytes: bytes.length, rows: 0 };
        inputs.push(record);
        return (function* () {
          for (const row of readGzipJsonlMembers(path4)) {
            record.rows++;
            onRow(row);
            yield row;
          }
        })();
      };
      const checkAsOf = (value, file) => {
        if (value.slice(0, 10) !== day) throw new Error(`${file} is labelled as of ${value}, not ${day}`);
      };
      const s2Rows = counted2("s2.jsonl.gz", (r) => versions.s2.add(`schema ${r.schema_version}, labeller ${r.envelope.labeller_version}`));
      const candidates = counted2("candidates.jsonl.gz", (r) => checkAsOf(r.envelope.as_of, "candidates.jsonl.gz"));
      const correctiveRows = counted2("corrective.jsonl.gz", (r) => {
        checkAsOf(r.envelope.as_of, "corrective.jsonl.gz");
        versions.corrective.add(`schema ${r.schema_version}, definition ${r.envelope.definition_version}, labeller ${r.envelope.labeller_version}`);
      });
      const pairs = counted2("repair_pairs.jsonl.gz", () => {
      })[Symbol.iterator]();
      while (!pairs.next().done) ;
      const summary = summarizeCorpusRepo({ repo: entry2.repo, tier: entry2.tier ?? null, mergeConvention: entry2.observed_merge_convention ?? null, s2Rows, candidates, correctiveRows });
      repos.push(summary);
      log(`info: ${entry2.repo}: summarized`);
    } catch (error) {
      failures++;
      log(`error: ${entry2.repo}: ${error.message}`);
    }
  }
  if (failures) return { exitCode: 3 };
  const flags = sanityFlags(repos, notes.notes);
  const findings = notes.convention_findings;
  const spread = conventionSpread(repos);
  const manifest = {
    report_version: CORPUS_REPORT_VERSION,
    as_of: asOf.toISOString(),
    cohort_manifest_sha256: sha2567(manifestBytes),
    label_versions: { s2: [...versions.s2].sort(), corrective: [...versions.corrective].sort() },
    inputs
  };
  const run_id = sha2567(Buffer.from(JSON.stringify(manifest))).slice(0, 16);
  mkdirSync6(outDir, { recursive: true });
  writeFileSync7(join14(outDir, "run-manifest.json"), `${JSON.stringify({ run_id, ...manifest, flags: flags.map(({ code, repos: r, merge_convention, resolution }) => ({ code, repos: r, merge_convention, resolution })), convention_findings: findings }, null, 2)}
`);
  writeFileSync7(join14(outDir, "corpus-report.json"), `${JSON.stringify({ run_id, as_of: manifest.as_of, report_version: CORPUS_REPORT_VERSION, repos, flags, convention_spread: spread, convention_findings: findings }, null, 2)}
`);
  writeFileSync7(join14(outDir, "corpus-report.md"), renderCorpusReportMarkdown({ run_id, as_of: day, repos, flags, spread, conventionFindings: findings }));
  const unresolved = flags.filter((f) => !f.resolution).length;
  io.writeStdout(`${JSON.stringify({ run_id, repos: repos.length, flags: flags.length, unresolved })}
`);
  return { exitCode: unresolved ? 1 : 0 };
}
function runCalibrationSample(entries, manifestBytes, cacheRoot, planPath, slicePath, outDir, seedArg, io, log, excludeSamplePaths = []) {
  const sha2567 = (bytes2) => createHash13("sha256").update(bytes2).digest("hex");
  const excludedUrls = /* @__PURE__ */ new Set();
  const excludedSamples = [];
  let plan;
  let planBytes;
  let sliceBytes;
  let sliceRepos;
  try {
    planBytes = readFileSync11(planPath);
    plan = parseCalibrationPlan(JSON.parse(planBytes.toString("utf8")));
    sliceBytes = readFileSync11(slicePath);
    const slice = JSON.parse(sliceBytes.toString("utf8"));
    if (!Array.isArray(slice.repos) || !slice.repos.length || !slice.repos.every((r) => typeof r === "string")) throw new Error("--exclude-slice has no repos list");
    sliceRepos = new Set(slice.repos);
    if (insideGitWorkTree(outDir)) throw new Error("--out must be outside any git work tree; the sample and its labels stay private");
    if (existsSync10(outDir) && readdirSync2(outDir).length) throw new Error(`${outDir} is not empty; refusing to overwrite a drawn sample`);
    for (const path4 of excludeSamplePaths) {
      const bytes2 = readFileSync11(path4);
      const prior = JSON.parse(bytes2.toString("utf8"));
      if (!Array.isArray(prior.items) || !prior.items.length) throw new Error(`--exclude-sample ${path4} has no items`);
      for (const item of prior.items) excludedUrls.add(item.pr_url);
      excludedSamples.push({ sample_sha256: sha2567(bytes2), items: prior.items.length });
    }
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  const development = entries.filter((e) => !sliceRepos.has(e.repo));
  const seed = seedArg ?? randomBytes3(32).toString("hex");
  const units = [];
  const inputs = [];
  let failures = 0;
  for (const entry2 of development) {
    const [owner, name] = entry2.repo.split("/");
    const repoDir = join14(cacheRoot, `${owner}__${name}`);
    try {
      const files = ["candidates.jsonl.gz", "corrective.jsonl.gz"];
      for (const file2 of files) {
        const path4 = join14(repoDir, file2);
        if (!existsSync10(path4)) throw new Error(`missing ${file2}; run corpus-corrective first`);
        inputs.push({ repo: entry2.repo, file: file2, sha256: sha2567(readFileSync11(path4)) });
      }
      units.push(
        ...classifyCalibrationRepo({
          repo: entry2.repo,
          horizonDays: plan.horizon_days,
          szzStrongMinLines: plan.szz_strong_min_lines,
          candidates: readGzipJsonlMembers(join14(repoDir, files[0])),
          correctiveRows: readGzipJsonlMembers(join14(repoDir, files[1]))
        })
      );
    } catch (error) {
      failures++;
      log(`error: ${entry2.repo}: ${error.message}`);
    }
  }
  if (failures) return { exitCode: 3 };
  const sample = drawCalibrationSample(excludedUrls.size ? units.filter((u) => !excludedUrls.has(u.pr_url)) : units, plan, seed);
  const repos = new Set(sample.items.map((i) => i.repo)).size;
  if (repos < plan.min_repos) {
    io.writeStderr(`error: the sample spans ${repos} repos; the plan needs at least ${plan.min_repos}
`);
    return { exitCode: 3 };
  }
  const file = {
    procedure: "hok-3269-calibration-sample",
    sampler_version: CALIBRATION_SAMPLER_VERSION,
    plan,
    plan_sha256: sha2567(planBytes),
    cohort_manifest_sha256: sha2567(manifestBytes),
    excluded_slice_sha256: sha2567(sliceBytes),
    seed,
    inputs,
    cells: sample.cells,
    items: sample.items,
    drawn_at: (/* @__PURE__ */ new Date()).toISOString(),
    ...excludedSamples.length && { excluded_samples: excludedSamples }
  };
  mkdirSync6(outDir, { recursive: true, mode: 448 });
  const bytes = Buffer.from(`${JSON.stringify(file, null, 2)}
`, "utf8");
  writeFileSync7(join14(outDir, "sample.json"), bytes, { mode: 384, flag: "wx" });
  const strata = Object.fromEntries(CALIBRATION_STRATA.map((s) => [s, sample.items.filter((i) => i.stratum === s).length]));
  io.writeStdout(
    `${JSON.stringify({ sample_sha256: sha2567(bytes), items: sample.items.length, double: sample.items.filter((i) => i.double).length, audit: sample.items.filter((i) => i.audit).length, repos, strata, shortfalls: sample.shortfalls })}
`
  );
  return { exitCode: 0 };
}
function runCalibrationScore(sampleDir, io) {
  let sample;
  let sheets;
  let topupBack = false;
  try {
    sample = JSON.parse(readFileSync11(join14(sampleDir, "sample.json"), "utf8"));
    if (sample.procedure !== "hok-3269-calibration-sample") throw new Error(`${sampleDir}/sample.json is not a calibration sample`);
    sheets = {
      a: readFileSync11(join14(sampleDir, "sheet-a.csv"), "utf8"),
      b: readFileSync11(join14(sampleDir, "sheet-b.csv"), "utf8"),
      h: readFileSync11(join14(sampleDir, "sheet-h.csv"), "utf8")
    };
    const topup = join14(sampleDir, TOPUP_SHEET);
    topupBack = existsSync10(topup);
    if (topupBack) sheets.h = appendSheetRows(sheets.h, readFileSync11(topup, "utf8"));
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  let auditCheck;
  const goldPath = join14(sampleDir, "gold.json");
  if (existsSync10(goldPath)) {
    try {
      const pending = new Set(topupBack ? [] : (sample.audit_topups ?? []).flatMap((t) => t.gold_item_ids));
      const hidden = parseGoldSet(JSON.parse(readFileSync11(goldPath, "utf8"))).items.filter((g) => g.use === "hidden" && !pending.has(g.item_id));
      const split = splitGoldRows(sheets.h, new Set(hidden.map((g) => g.item_id)));
      auditCheck = scoreGold(split.gold, hidden, GOLD_PASS_SHARE.hidden);
      sheets.h = split.rest;
    } catch (error) {
      io.writeStderr(`error: gold.json: ${error.message}
`);
      return { exitCode: 2 };
    }
  }
  const subset = (keep) => new Map(sample.items.filter(keep).map((i) => [i.item_id, i]));
  const a = parseLabelSheet(sheets.a, subset(() => true));
  const b = parseLabelSheet(sheets.b, subset((i) => i.double));
  const h = parseLabelSheet(sheets.h, subset((i) => i.audit));
  const errors = [...a.errors.map((e) => `sheet-a: ${e}`), ...b.errors.map((e) => `sheet-b: ${e}`), ...h.errors.map((e) => `sheet-h: ${e}`)];
  if (errors.length) {
    io.writeStderr(`${errors.map((e) => `error: ${e}`).join("\n")}
`);
    return { exitCode: 2 };
  }
  const run = scoreCalibrationRun({ plan: sample.plan, items: sample.items, cells: sample.cells, sheets: { a: a.labels, b: b.labels, h: h.labels }, seed: sample.seed });
  writeFileSync7(join14(sampleDir, "calibration-results.json"), `${JSON.stringify({ sample_plan_sha256: sample.plan_sha256, ...run, ...auditCheck && { audit_check: auditCheck } }, null, 2)}
`, { mode: 384 });
  writeFileSync7(join14(sampleDir, "calibration-table.md"), renderCalibrationMarkdown(run, auditCheck), { mode: 384 });
  io.writeStdout(
    `${JSON.stringify({ items: run.model.items, model_unlabelled: run.model.unlabelled, audit_unlabelled: run.human.unlabelled, models_stand_in: run.models_stand_in, chosen_definition: run.chosen_definition, ...auditCheck && { audit_check: { correct: auditCheck.correct, items: auditCheck.items, passed: auditCheck.passed } }, table: join14(sampleDir, "calibration-table.md") })}
`
  );
  return { exitCode: 0 };
}
function runCalibrationGold(sampleDir, goldPath, io) {
  try {
    const sample = JSON.parse(readFileSync11(join14(sampleDir, "sample.json"), "utf8"));
    if (sample.procedure !== "hok-3269-calibration-sample") throw new Error(`${sampleDir}/sample.json is not a calibration sample`);
    const goldBytes = readFileSync11(goldPath);
    const hidden = parseGoldSet(JSON.parse(goldBytes.toString("utf8"))).items.filter((g) => g.use === "hidden");
    if (!hidden.length) throw new Error("the gold set has no hidden items");
    const sampleIds = new Set(sample.items.map((i) => i.item_id));
    const clash = hidden.find((g) => sampleIds.has(g.item_id));
    if (clash) throw new Error(`${clash.item_id}: collides with a sample item ID`);
    const sheetPath = join14(sampleDir, "sheet-h.csv");
    const sheet = insertGoldRows(readFileSync11(sheetPath, "utf8"), hidden, sample.seed);
    writeFileSync7(join14(sampleDir, "gold.json"), goldBytes, { mode: 384, flag: "wx" });
    writeFileSync7(sheetPath, sheet, { mode: 384 });
    io.writeStdout(`${JSON.stringify({ hidden: hidden.length, sheet_rows: parseCsv(sheet).length - 1, gold_sha256: createHash13("sha256").update(goldBytes).digest("hex") })}
`);
    return { exitCode: 0 };
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
}
var TOPUP_SHEET = "sheet-h-topup.csv";
function appendSheetRows(sheet, extra) {
  const header = parseCsv(sheet)[0]?.join(",");
  const extraRows = parseCsv(extra);
  if (extraRows[0]?.join(",") !== header) throw new Error(`${TOPUP_SHEET} does not have the sheet-h header`);
  const body = extra.replace(/^\uFEFF?[^\r\n]*\r?\n/, "");
  return `${sheet.replace(/\s*$/, "\n")}${body}`;
}
var TOPUP_PLAN_FIELDS = /* @__PURE__ */ new Set(["plan_version", "human_audit_share_by_stratum", "pick_needs_human_precision"]);
function runCalibrationTopup(sampleDir, planPath, goldPath, io) {
  try {
    const sha2567 = (bytes2) => createHash13("sha256").update(bytes2).digest("hex");
    const samplePath = join14(sampleDir, "sample.json");
    const sample = JSON.parse(readFileSync11(samplePath, "utf8"));
    if (sample.procedure !== "hok-3269-calibration-sample") throw new Error(`${sampleDir}/sample.json is not a calibration sample`);
    const planBytes = readFileSync11(planPath);
    const plan = parseCalibrationPlan(JSON.parse(planBytes.toString("utf8")));
    if (plan.plan_version === sample.plan.plan_version) throw new Error(`the sample is already on plan ${plan.plan_version}`);
    const fields = /* @__PURE__ */ new Set([...Object.keys(plan), ...Object.keys(sample.plan)]);
    for (const field of fields) {
      if (TOPUP_PLAN_FIELDS.has(field)) continue;
      if (JSON.stringify(plan[field]) !== JSON.stringify(sample.plan[field])) {
        throw new Error(`plan.${field} differs from the plan the sample was drawn under; a top-up may change only ${[...TOPUP_PLAN_FIELDS].join(", ")}`);
      }
    }
    const items = extendAudit(sample.items, plan, sample.seed);
    const added = items.filter((i, n) => i.audit && !sample.items[n].audit);
    if (!added.length) throw new Error("the new plan audits no item that was not already audited");
    const goldBytes = readFileSync11(goldPath);
    const gold = parseGoldSet(JSON.parse(goldBytes.toString("utf8")));
    const priorGoldPath = join14(sampleDir, "gold.json");
    const prior = existsSync10(priorGoldPath) ? parseGoldSet(JSON.parse(readFileSync11(priorGoldPath, "utf8"))) : void 0;
    const priorIds = new Set(prior?.items.map((g) => g.item_id) ?? []);
    for (const g of prior?.items ?? []) {
      const same = gold.items.find((x) => x.item_id === g.item_id);
      if (!same || JSON.stringify(same) !== JSON.stringify(g)) throw new Error(`${g.item_id}: the new gold set must keep every prior gold item unchanged`);
    }
    if (prior && gold.gold_version === prior.gold_version) throw new Error(`the gold set is already at ${gold.gold_version}`);
    const hidden = gold.items.filter((g) => g.use === "hidden" && !priorIds.has(g.item_id));
    if (!hidden.length) throw new Error("the gold set has no new hidden items for the top-up");
    const sampleIds = new Set(sample.items.map((i) => i.item_id));
    const sampleUrls = new Set(sample.items.map((i) => i.pr_url));
    const clash = hidden.find((g) => sampleIds.has(g.item_id) || sampleUrls.has(g.pr_url));
    if (clash) throw new Error(`${clash.item_id}: collides with a sample item`);
    const evidence3 = readJsonl2(join14(sampleDir, "evidence.jsonl"));
    const related = new Map([...evidence3].map((e) => [e.item_id, e.related.map((r) => r.url)]));
    const sheet = insertGoldRows(renderLabelSheet(added, related), hidden, sample.seed);
    const tag = (v) => v.replace(/[^0-9A-Za-z.]/g, "_");
    const blankPath = join14(sampleDir, "sheet-h-topup.blank.csv");
    writeFileSync7(blankPath, sheet, { mode: 384, flag: "wx" });
    writeFileSync7(join14(sampleDir, `sample.plan-${tag(sample.plan.plan_version)}.json`), readFileSync11(samplePath), { mode: 384, flag: "wx" });
    if (prior) writeFileSync7(join14(sampleDir, `gold.${tag(prior.gold_version)}.json`), readFileSync11(priorGoldPath), { mode: 384, flag: "wx" });
    const next = {
      ...sample,
      plan,
      plan_sha256: sha2567(planBytes),
      items,
      audit_topups: [...sample.audit_topups ?? [], { plan_version: plan.plan_version, from_plan_version: sample.plan.plan_version, added: added.length, gold_item_ids: hidden.map((g) => g.item_id), at: (/* @__PURE__ */ new Date()).toISOString() }]
    };
    const bytes = Buffer.from(`${JSON.stringify(next, null, 2)}
`, "utf8");
    writeFileSync7(samplePath, bytes, { mode: 384 });
    writeFileSync7(priorGoldPath, goldBytes, { mode: 384 });
    const strata = Object.fromEntries(CALIBRATION_STRATA.map((s) => [s, added.filter((i) => i.stratum === s).length]).filter(([, n]) => n > 0));
    io.writeStdout(
      `${JSON.stringify({ added: added.length, added_by_stratum: strata, hidden: hidden.length, sheet_rows: added.length + hidden.length, sheet: blankPath, sample_sha256: sha2567(bytes), gold_sha256: sha2567(goldBytes) })}
`
    );
    return { exitCode: 0 };
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
}
function runCalibrationScreen(goldPath, out, sheetPath, io) {
  try {
    const screening = parseGoldSet(JSON.parse(readFileSync11(goldPath, "utf8"))).items.filter((g) => g.use === "screening");
    if (!screening.length) throw new Error("the gold set has no screening items");
    if (out) {
      writeFileSync7(out, renderGoldSheet(screening), { flag: "wx" });
      io.writeStdout(`${JSON.stringify({ screening: screening.length, sheet: out })}
`);
    } else {
      io.writeStdout(`${JSON.stringify(scoreGold(readFileSync11(sheetPath, "utf8"), screening, GOLD_PASS_SHARE.screening), null, 2)}
`);
    }
    return { exitCode: 0 };
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
}
function runCalibrationEvidence(cacheRoot, sampleDir, io, log) {
  let sample;
  try {
    sample = JSON.parse(readFileSync11(join14(sampleDir, "sample.json"), "utf8"));
    if (sample.procedure !== "hok-3269-calibration-sample") throw new Error(`${sampleDir}/sample.json is not a calibration sample`);
    for (const file of ["evidence.jsonl", "sheet-h.csv"]) if (existsSync10(join14(sampleDir, file))) throw new Error(`${file} exists; refusing to overwrite`);
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  const evidence3 = [];
  let failures = 0;
  for (const repo of [...new Set(sample.items.map((i) => i.repo))].sort()) {
    const repoDir = join14(cacheRoot, repo.replace("/", "__"));
    try {
      const { branch } = JSON.parse(readFileSync11(join14(repoDir, "enumeration.json"), "utf8"));
      const records = [...readJsonl2(join14(repoDir, "prs.jsonl")), ...existsSync10(join14(repoDir, "fix-prs.jsonl")) ? readJsonl2(join14(repoDir, "fix-prs.jsonl")) : []];
      const prs = new Map(records.map((r) => [r.pr_url, r]));
      const bySha = /* @__PURE__ */ new Map();
      for (const r of records) for (const sha2 of [r.merge_sha, r.landed_sha, ...r.relanded_merge_shas ?? []]) if (!bySha.has(sha2)) bySha.set(sha2, r);
      const gitDir = join14(repoDir, "repo.git");
      const runGit3 = (args) => execArgvCommand("git", ["-C", gitDir, ...args], { encoding: "utf8", maxBuffer: GIT_OUTPUT_MAX_BUFFER });
      for (const item of sample.items.filter((i) => i.repo === repo)) evidence3.push(buildItemEvidence(item, { branch, horizonDays: sample.plan.horizon_days, prs, bySha }, runGit3));
    } catch (error) {
      failures++;
      log(`error: evidence failed for one repo: ${error.message}`);
    }
  }
  if (failures) return { exitCode: 3 };
  const order = new Map(sample.items.map((i, n) => [i.item_id, n]));
  evidence3.sort((x, y) => order.get(x.item_id) - order.get(y.item_id));
  writeJsonl(join14(sampleDir, "evidence.jsonl"), evidence3);
  chmodSync(join14(sampleDir, "evidence.jsonl"), 384);
  const related = new Map(evidence3.map((e) => [e.item_id, e.related.map((r) => r.url)]));
  writeFileSync7(join14(sampleDir, "sheet-h.csv"), renderLabelSheet(sample.items.filter((i) => i.audit), related), { mode: 384, flag: "wx" });
  const truncated = evidence3.reduce((n, e) => n + Number(e.original.diff_truncated) + e.fixes.filter((f) => f.diff_truncated).length, 0);
  io.writeStdout(`${JSON.stringify({ items: evidence3.length, audit: sample.items.filter((i) => i.audit).length, diffs_truncated: truncated, with_related: evidence3.filter((e) => e.related.length).length })}
`);
  return { exitCode: 0 };
}

// src/example-reports/cli.ts
import { execFileSync as execFileSync4, spawnSync as spawnSync3 } from "node:child_process";
import { createHash as createHash18 } from "node:crypto";
import { existsSync as existsSync14, readFileSync as readFileSync15, writeFileSync as writeFileSync10 } from "node:fs";
import { dirname as dirname4, join as join18, resolve as resolve8 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { parseArgs as parseArgs6 } from "node:util";

// src/example-reports/batch.ts
import { existsSync as existsSync12, mkdirSync as mkdirSync8, readFileSync as readFileSync13, writeFileSync as writeFileSync9 } from "node:fs";
import { join as join16 } from "node:path";

// src/example-reports/review.ts
import { isDeepStrictEqual } from "node:util";

// src/scored-report/run.ts
import { createHash as createHash15 } from "node:crypto";
import {
  existsSync as existsSync11,
  readdirSync as readdirSync3,
  mkdirSync as mkdirSync7,
  readFileSync as readFileSync12,
  writeFileSync as writeFileSync8
} from "node:fs";
import { join as join15 } from "node:path";

// src/repo-identity.ts
import { createHash as createHash14 } from "node:crypto";
var repoKey = (repo) => repo.trim().toLowerCase();
function hashRepo(salt, repo) {
  return createHash14("sha256").update(salt).update("\0").update(repoKey(repo)).digest("hex");
}
var isRepoDatabaseId = (id2) => typeof id2 === "number" && Number.isSafeInteger(id2) && id2 > 0;
function hashRepoId(salt, databaseId) {
  if (!isRepoDatabaseId(databaseId))
    throw new TypeError("hashRepoId: not a repository ID");
  return createHash14("sha256").update(salt).update("\0").update(`github-repo-id:${databaseId}`).digest("hex");
}

// src/scored-report/run.ts
var SCORED_REPORT_VERSION = "0.1.0";
var SCORED_REPORT_STEPS = [
  "plan",
  "enumerate",
  "backfill",
  "ci",
  "evidence",
  "timeline",
  "extract",
  "score",
  "report"
];
var SCORED_REPORT_TARGET = "cr-0.2.0";
var SCORED_REPORT_HORIZON_DAYS = 30;
var SCORED_REPORT_DEFAULTS = Object.freeze({
  lookbackDays: 365,
  maxPrs: 2e3,
  /** What `hokusai-scan report-scored` uses: the window ends one horizon before the clock. */
  minAgeDays: SCORED_REPORT_HORIZON_DAYS
});
var DAY_MS6 = 864e5;
var REPO2 = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
var ScoredReportRefusal = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "ScoredReportRefusal";
  }
  code;
};
var scoredReportPaths = (outDir, repo) => {
  const corpus = join15(outDir, "corpus");
  return {
    state: join15(outDir, "scored-report-state.json"),
    manifest: join15(outDir, "manifest.json"),
    corpus,
    repoDir: join15(corpus, repo.replace("/", "__")),
    scoreCache: join15(outDir, "score-cache"),
    scores: join15(outDir, "scores.json"),
    report: join15(outDir, "report.json"),
    /** One file per step, `<step>.log`: the step's whole stderr, every run appended. */
    logs: join15(outDir, "logs")
  };
};
function scoredReportWindow(asOf, plan) {
  const asOfSeconds = Math.floor(Date.parse(asOf) / 1e3);
  const second = (s) => new Date(s * 1e3).toISOString().replace(".000Z", "Z");
  return {
    from: second(asOfSeconds - plan.lookback_days * 86400),
    until: second(asOfSeconds - (plan.min_age_days ?? 0) * 86400 + 1)
  };
}
function chooseLookback(maxDays, maxPrs, count, minDays = 1) {
  const whole = count(maxDays);
  if (whole <= maxPrs) return { days: maxDays, prs: whole };
  let low = minDays;
  let lowCount = count(minDays);
  let high = maxDays;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    const n = count(mid);
    if (n <= maxPrs) {
      low = mid;
      lowCount = n;
    } else high = mid;
  }
  return { days: low, prs: lowCount };
}
function checkConsentRecord(repo, bytes) {
  let record;
  try {
    record = JSON.parse(bytes);
  } catch {
    throw new ScoredReportRefusal(
      "consent_invalid",
      "the consent record is not valid JSON"
    );
  }
  const r = record;
  if (!record || typeof record !== "object" || ["who", "repo", "when", "disclosure_version"].some(
    (key) => typeof r[key] !== "string" || !r[key].trim()
  ))
    throw new ScoredReportRefusal(
      "consent_invalid",
      "the consent record needs who, repo, when and disclosure_version"
    );
  if (repoKey(r.repo) !== repoKey(repo))
    throw new ScoredReportRefusal(
      "consent_invalid",
      "the consent record is for another repository"
    );
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(r.when) || !Number.isFinite(Date.parse(r.when)))
    throw new ScoredReportRefusal(
      "consent_invalid",
      "the consent record needs an ISO 8601 time with an offset"
    );
}
function scoredReportScanArgs(input) {
  return [
    // The corpus steps follow the default branch, so the scan runs in direct mode over the same merges.
    "report",
    input.repo,
    "--integration-mode",
    "direct",
    "--as-of",
    input.asOf,
    "--lookback-days",
    String(input.lookbackDays),
    // The scan otherwise clamps a longer window to 730 days and reports on part of the scores.
    "--max-lookback-days",
    String(Math.max(730, input.lookbackDays)),
    ...input.minAgeDays ? ["--min-age-days", String(input.minAgeDays)] : [],
    "--max-prs",
    String(input.maxPrs),
    "--report-v2",
    "--retrospective-scores",
    input.scores,
    "--retrospective-scores-sha256",
    input.scoresSha256,
    "--retrospective-target",
    input.target ?? SCORED_REPORT_TARGET,
    "--retrospective-horizon",
    String(input.horizonDays ?? SCORED_REPORT_HORIZON_DAYS),
    ...input.exclusionArgs,
    "--out",
    input.out,
    ...input.stateDir ? ["--state-dir", input.stateDir] : ["--no-state"],
    "--wait-on-rate-limit"
  ];
}
var sha256File = (path4) => createHash15("sha256").update(readFileSync12(path4)).digest("hex");
var isFineTunedModel = (model) => model.endsWith(".json");
function runScoredReport(opts, deps) {
  const repo = opts.repo;
  if (!REPO2.test(repo))
    throw new ScoredReportRefusal(
      "invalid_repo",
      "expected a GitHub owner/name"
    );
  const asOfMs = Date.parse(opts.asOf);
  const lookbackDays = opts.lookbackDays ?? SCORED_REPORT_DEFAULTS.lookbackDays;
  const maxPrs = opts.maxPrs ?? SCORED_REPORT_DEFAULTS.maxPrs;
  const minAgeDays = opts.minAgeDays ?? 0;
  if (!Number.isFinite(asOfMs))
    throw new ScoredReportRefusal(
      "invalid_option",
      "as-of must be an ISO 8601 time"
    );
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1 || !Number.isInteger(maxPrs) || maxPrs < 1 || !Number.isInteger(minAgeDays) || minAgeDays < 0 || minAgeDays >= lookbackDays)
    throw new ScoredReportRefusal(
      "invalid_option",
      "lookback days and max PRs must be positive whole numbers, and the minimum age a whole number of days shorter than the lookback"
    );
  if (!Number.isFinite(opts.capUsd) || opts.capUsd < 0)
    throw new ScoredReportRefusal(
      "invalid_option",
      "the spending cap must be a non-negative number of dollars"
    );
  const asOf = new Date(asOfMs).toISOString();
  if (opts.exclusion.size === 0)
    throw new ScoredReportRefusal(
      "membership_unverifiable",
      "no training exclusion list was supplied, so the repository cannot be shown to be unseen"
    );
  const inTraining = () => new ScoredReportRefusal(
    "in_training_or_holdout",
    `${repo} is in the training or held-out data and cannot be reported as unseen`
  );
  if (opts.exclusion.has(repo)) throw inTraining();
  const fineTuned = isFineTunedModel(opts.model);
  if (fineTuned) {
    if (!deps.trainedOn)
      throw new ScoredReportRefusal(
        "membership_unverifiable",
        "the fine-tuned model's training list cannot be checked, so the repository cannot be shown to be unseen"
      );
    let trained;
    try {
      trained = deps.trainedOn(repo, opts.model);
    } catch (error) {
      throw new ScoredReportRefusal(
        "membership_unverifiable",
        `the fine-tuned model's training list cannot be checked: ${error.message}`
      );
    }
    if (trained) throw inTraining();
  }
  mkdirSync7(opts.outDir, { recursive: true });
  if (deps.insideGitWorkTree(opts.outDir))
    throw new ScoredReportRefusal(
      "out_inside_git",
      "--out holds PR text and must be outside any git work tree"
    );
  const paths = scoredReportPaths(opts.outDir, repo);
  const requested = {
    lookback_days: lookbackDays,
    min_age_days: minAgeDays,
    max_prs: maxPrs,
    target: SCORED_REPORT_TARGET,
    horizon_days: SCORED_REPORT_HORIZON_DAYS
  };
  const state2 = existsSync11(paths.state) ? JSON.parse(readFileSync12(paths.state, "utf8")) : {
    version: SCORED_REPORT_VERSION,
    repo,
    as_of: asOf,
    requested,
    plan: null,
    steps: {},
    scoring: null,
    totals: { wall_ms: 0, cost_usd: 0 }
  };
  if (repoKey(state2.repo) !== repoKey(repo) || state2.as_of !== asOf || // A state file written before the window could end early has no minimum age: 0.
  JSON.stringify(
    { ...state2.requested, min_age_days: state2.requested.min_age_days ?? 0 },
    Object.keys(requested).sort()
  ) !== JSON.stringify(requested, Object.keys(requested).sort()))
    throw new ScoredReportRefusal(
      "state_mismatch",
      `${paths.state} belongs to ${state2.repo} as of ${state2.as_of} with other settings; use a new --out`
    );
  const save = () => {
    state2.totals = {
      wall_ms: Object.values(state2.steps).reduce(
        (sum, step) => sum + step.wall_ms,
        0
      ),
      cost_usd: state2.scoring?.spent_usd ?? 0
    };
    writeFileSync8(paths.state, `${JSON.stringify(state2, null, 2)}
`);
  };
  const stamp = () => new Date(deps.now()).toISOString();
  const finished = (step, output) => !opts.force && state2.steps[step]?.status === "done" && existsSync11(output);
  if (!state2.plan || !finished("plan", paths.manifest)) {
    const started = deps.now();
    const visibility = deps.visibility(repo);
    if (visibility === "private") {
      if (!fineTuned)
        throw new ScoredReportRefusal(
          "private_needs_fine_tuned",
          `${repo} is private: only the fine-tuned model may score it, under a consent record (HOK-3722)`
        );
      if (!opts.consent)
        throw new ScoredReportRefusal(
          "consent_required",
          `${repo} is private: scoring sends PR text to a model provider and needs the owner's consent record (--consent)`
        );
      let bytes;
      try {
        bytes = readFileSync12(opts.consent, "utf8");
      } catch {
        throw new ScoredReportRefusal(
          "consent_invalid",
          "the consent record cannot be read"
        );
      }
      checkConsentRecord(repo, bytes);
    }
    const until = new Date(asOfMs - minAgeDays * DAY_MS6);
    const chosen = state2.plan ? { days: state2.plan.lookback_days, prs: state2.plan.merged_prs_in_window } : chooseLookback(
      lookbackDays,
      maxPrs,
      (days) => deps.countMergedPrs(repo, new Date(asOfMs - days * DAY_MS6), until),
      minAgeDays + 1
    );
    if (chosen.days < lookbackDays)
      deps.log(
        `window shortened to start ${chosen.days} days back: from ${lookbackDays} days back it holds more than ${maxPrs} merged PRs`
      );
    const manifest = oneRepoManifest(repo, {
      from: new Date(asOfMs - chosen.days * DAY_MS6),
      until
    });
    writeFileSync8(paths.manifest, `${JSON.stringify(manifest, null, 2)}
`);
    state2.plan = {
      visibility,
      lookback_days: chosen.days,
      min_age_days: minAgeDays,
      merged_prs_in_window: chosen.prs,
      collect_from: `${manifest.window.merged_from}T00:00:00Z`,
      collect_until: `${manifest.window.merged_until}T00:00:00Z`
    };
    state2.steps.plan = {
      status: "done",
      wall_ms: deps.now() - started,
      at: stamp()
    };
    save();
  }
  const plan = state2.plan;
  const scorerWindow = scoredReportWindow(state2.as_of, plan);
  if (plan.visibility === "private" && !opts.consent)
    throw new ScoredReportRefusal(
      "consent_required",
      `${repo} is private: scoring needs the owner's consent record (--consent)`
    );
  if (plan.visibility === "private" && !fineTuned)
    throw new ScoredReportRefusal(
      "private_needs_fine_tuned",
      `${repo} is private: only the fine-tuned model may score it (HOK-3722)`
    );
  const modelSha256 = existsSync11(opts.model) ? sha256File(opts.model) : null;
  if (modelSha256 && state2.scoring?.model_file_sha256 && state2.scoring.model_file_sha256 !== modelSha256)
    throw new ScoredReportRefusal(
      "state_mismatch",
      `${paths.state} was scored with another model file; use a new --out`
    );
  const corpusArgs = [
    "--manifest",
    paths.manifest,
    "--cache-dir",
    paths.corpus,
    "--repo",
    repo
  ];
  const features = (step) => [
    "corpus-features",
    ...corpusArgs,
    "--step",
    step,
    "--ci-capture-from",
    plan.collect_from
  ];
  const collect = [
    [
      "enumerate",
      ["corpus-enumerate", ...corpusArgs],
      join15(paths.repoDir, "enumeration.json")
    ],
    [
      "backfill",
      ["corpus-backfill", ...corpusArgs],
      join15(paths.repoDir, "repo.git")
    ],
    ["ci", features("ci"), paths.repoDir],
    ["evidence", features("evidence"), join15(paths.repoDir, "feature-evidence")],
    ["timeline", features("timeline"), join15(paths.repoDir, "feature-evidence")],
    ["extract", features("extract"), join15(paths.repoDir, "features.jsonl.gz")]
  ];
  const run = (step, output, exec, partialOn = null) => {
    deps.log(`${step} ${repo}`);
    const started = deps.now();
    const result2 = exec(join15(paths.logs, `${step}.log`));
    const status = result2.exitCode === 0 && existsSync11(output) ? "done" : result2.exitCode === partialOn ? "partial" : "failed";
    state2.steps[step] = {
      status,
      wall_ms: (state2.steps[step]?.status === "partial" ? state2.steps[step].wall_ms : 0) + (deps.now() - started),
      exit_code: result2.exitCode,
      at: stamp(),
      ...status === "done" ? {} : { detail: result2.stderrTail.slice(-400) }
    };
    save();
    return status;
  };
  for (const [step, args, output] of collect) {
    if (finished(step, output)) continue;
    if (run(step, output, (log) => deps.runCli(args, log)) !== "done")
      return { exitCode: 1, state: state2 };
    for (const later2 of SCORED_REPORT_STEPS.slice(
      SCORED_REPORT_STEPS.indexOf(step) + 1
    ))
      delete state2.steps[later2];
    save();
  }
  if (!finished("score", paths.scores)) {
    const readHeader = () => {
      if (!existsSync11(paths.scores)) return null;
      const file = JSON.parse(readFileSync12(paths.scores, "utf8"));
      return { header: file.header, rows: file.rows.length };
    };
    const hasCache = existsSync11(paths.scoreCache) && readdirSync3(paths.scoreCache).length > 0;
    for (; ; ) {
      const before = readHeader();
      const passCap = before ? Math.max(0, opts.capUsd - (before.header.spend?.window_usd ?? 0)) : hasCache ? 0 : opts.capUsd;
      const status = run(
        "score",
        paths.scores,
        (log) => deps.runScorer(
          [
            "--repo",
            repo,
            "--visibility",
            plan.visibility,
            ...opts.consent ? ["--consent", opts.consent] : [],
            "--corpus",
            paths.corpus,
            "--model",
            opts.model,
            "--from",
            scorerWindow.from,
            "--until",
            scorerWindow.until,
            "--cache-dir",
            paths.scoreCache,
            "--cap-usd",
            String(passCap),
            "--out",
            paths.scores
          ],
          log
        ),
        2
      );
      const after = status === "failed" ? null : readHeader();
      if (after) {
        const paid = after.header.spend?.window_usd ?? 0;
        const spend = after.header.spend ?? {};
        state2.scoring = {
          scores_sha256: sha256File(paths.scores),
          rows: after.rows,
          spent_usd: paid,
          window_usd: paid,
          model_file_sha256: after.header.model_file_sha256 ?? null,
          model_version: after.header.model?.model_version ?? null,
          base_model: after.header.model?.base_model ?? null,
          usd_per_pr: spend.usd_per_pr ?? (after.rows > 0 ? paid / after.rows : null),
          pricing: spend.pricing ?? null,
          disclosure_version: after.header.consent?.disclosure_version ?? null
        };
        save();
        if (paid > opts.capUsd + 1e-9) {
          deps.log(
            `scoring has cost $${paid.toFixed(2)}, over the $${opts.capUsd} cap; nothing more is requested`
          );
          return { exitCode: 2, state: state2 };
        }
      }
      if (status === "done") break;
      if (status === "failed" || !after) return { exitCode: 1, state: state2 };
      const left = opts.capUsd - (after.header.spend?.window_usd ?? 0);
      const progressed = !before || (after.header.unresolved_readings ?? 0) < (before.header.unresolved_readings ?? Infinity);
      const reservation = after.header.spend?.reservation_usd_per_row ?? 0;
      if (!progressed || reservation <= 0 || left < reservation) {
        deps.log(
          `scoring stopped at the $${opts.capUsd} cap with ${after.header.unresolved_readings ?? "?"} readings left; a higher --cap-usd with the same --out resumes it`
        );
        return { exitCode: 2, state: state2 };
      }
    }
    delete state2.steps.report;
    save();
  }
  if (opts.report === false) return { exitCode: 0, state: state2 };
  if (!finished("report", paths.report)) {
    const args = scoredReportScanArgs({
      repo,
      asOf,
      lookbackDays: plan.lookback_days,
      minAgeDays: plan.min_age_days ?? 0,
      maxPrs,
      scores: paths.scores,
      scoresSha256: sha256File(paths.scores),
      exclusionArgs: opts.exclusionArgs,
      out: paths.report,
      // A scan of 2,000 PRs takes minutes of GitHub calls: a failed one resumes.
      stateDir: join15(opts.outDir, "scan-state")
    });
    if (run("report", paths.report, (log) => deps.runCli(args, log)) !== "done")
      return { exitCode: 1, state: state2 };
  }
  return { exitCode: 0, state: state2 };
}

// src/retrospective/precomputed.ts
import { createHash as createHash17 } from "node:crypto";

// src/retrospective/scorer.ts
import { createHash as createHash16 } from "node:crypto";
var HEAD_ARTIFACT_SCHEMA = "hokusai-head-artifact/fixture-1";
var SPLIT_MANIFEST_SCHEMA = "hokusai-split-manifest/fixture-1";
var [CONTRACT_ID, CONTRACT_VERSION] = REWORK_RISK_FEATURE_MANIFEST_VERSION.split("/");
var SCORER_FEATURE_CONTRACT = Object.freeze({
  id: CONTRACT_ID,
  version: CONTRACT_VERSION
});
var SCORER_PREPROCESSING = Object.freeze({
  id: "numeric-impute",
  version: "1.0.0"
});
var SUPPORTED_KINDS = ["integer", "number", "boolean"];
var PORTABLE_CALIBRATION_REF = "portable";
var REPO_CALIBRATION_REF = "repo";
var HEAD_REF = "head-1";
var DEPENDENCY_BOT_COLUMN = "segment.author.dependency_bot";
var SCORER_LOAD_CHECKS = {
  artifact_missing: "no_artifact",
  digest_mismatch: "artifact_unverified",
  artifact_malformed: "artifact_unverified",
  runtime_unsupported: "artifact_unverified",
  feature_contract_mismatch: "artifact_unverified",
  preprocessing_mismatch: "artifact_unverified",
  score_direction_mismatch: "artifact_unverified",
  model_invalid: "artifact_unverified",
  target_mismatch: "target_not_supported",
  horizon_mismatch: "target_not_supported",
  training_provenance_invalid: "provenance_invalid",
  threshold_provenance_invalid: "provenance_invalid",
  split_manifest_missing: "provenance_invalid",
  split_manifest_digest_mismatch: "provenance_invalid",
  split_manifest_malformed: "provenance_invalid",
  split_manifest_inconsistent: "provenance_invalid",
  repo_identity_missing: "provenance_invalid",
  split_unsupported: "provenance_invalid",
  // Precomputed scores (HOK-3552, `precomputed.ts`).
  scores_incomplete: "artifact_unverified",
  scores_flag_mismatch: "artifact_unverified",
  scores_repo_mismatch: "provenance_invalid",
  scores_after_merge: "provenance_invalid",
  repo_in_training_or_holdout: "provenance_invalid",
  membership_unverifiable: "provenance_invalid"
};
var isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var hasExactly = (value, keys) => isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
var FIXTURE_LINEAR_RUNTIME = Object.freeze({
  artifact_format: "fixture-linear",
  data_origins: ["fixture"],
  compile(model, width) {
    if (!hasExactly(model, ["intercept", "weights"])) return null;
    const { intercept, weights } = model;
    if (typeof intercept !== "number" || !Number.isFinite(intercept))
      return null;
    if (!Array.isArray(weights) || weights.length !== width) return null;
    const w = [];
    for (const weight of weights) {
      if (typeof weight !== "number" || !Number.isFinite(weight)) return null;
      w.push(weight);
    }
    return (vector) => {
      let z = intercept;
      for (let i = 0; i < w.length; i++) z += w[i] * vector[i];
      return 1 / (1 + Math.exp(-z));
    };
  }
});
var ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
var SEMVER = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
var SHA2562 = /^[0-9a-f]{64}$/;
var TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
var SPLITS = ["leave_repo_out", "time_split"];
var MAX_INPUTS = 64;
var matches = (pattern, value) => typeof value === "string" && pattern.test(value);
var isTimestamp = (value) => matches(TIMESTAMP, value) && Number.isFinite(Date.parse(value));
var sha2566 = (bytes) => createHash16("sha256").update(bytes).digest("hex");
var later = (a, b) => Date.parse(a) >= Date.parse(b) ? a : b;
function parseJson(bytes) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return void 0;
  }
}
var versioned = (value) => hasExactly(value, ["id", "version"]) && typeof value.id === "string" && typeof value.version === "string" ? { id: value.id, version: value.version } : null;
function parseEnvelope(value) {
  if (!hasExactly(value, [
    "artifact_schema",
    "data_origin",
    "head_id",
    "head_version",
    "artifact_format",
    "feature_contract",
    "inputs",
    "preprocessing",
    "target",
    "horizon_days",
    "score_direction",
    "cohort",
    "training",
    "calibration",
    "trained_at",
    "model"
  ]))
    return null;
  const featureContract = versioned(value.feature_contract);
  const preprocessing = versioned(value.preprocessing);
  const cohort = value.cohort;
  if (value.artifact_schema !== HEAD_ARTIFACT_SCHEMA || value.data_origin !== "fixture" && value.data_origin !== "scan" || !matches(ID, value.head_id) || !matches(SEMVER, value.head_version) || !matches(ID, value.artifact_format) || !featureContract || !preprocessing || typeof value.target !== "string" || typeof value.horizon_days !== "number" || typeof value.score_direction !== "string" || !hasExactly(cohort, ["dependency_bots"]) || cohort.dependency_bots !== "excluded" && cohort.dependency_bots !== "included" || !Array.isArray(value.inputs) || value.inputs.length === 0 || value.inputs.length > MAX_INPUTS)
    return null;
  const inputs = [];
  for (const input of value.inputs) {
    if (!hasExactly(input, ["name", "kind", "impute"]) || typeof input.name !== "string" || typeof input.kind !== "string" || !(input.impute === null || typeof input.impute === "number" && Number.isFinite(input.impute)))
      return null;
    inputs.push({ name: input.name, kind: input.kind, impute: input.impute });
  }
  return {
    data_origin: value.data_origin,
    head_id: value.head_id,
    head_version: value.head_version,
    artifact_format: value.artifact_format,
    feature_contract: featureContract,
    inputs,
    preprocessing,
    target: value.target,
    horizon_days: value.horizon_days,
    score_direction: value.score_direction,
    dependency_bots: cohort.dependency_bots,
    training: value.training,
    calibration: value.calibration,
    trained_at: value.trained_at,
    model: value.model
  };
}
var DAY_MS7 = 864e5;
var cutoffsMature = (rows, labels, trainedAt, horizonDays) => Date.parse(rows) + horizonDays * DAY_MS7 <= Date.parse(labels) && Date.parse(labels) <= Date.parse(trainedAt);
function parseTraining(value, trainedAt, horizonDays) {
  if (!hasExactly(value, [
    "corpus_id",
    "dataset_version",
    "repo_count",
    "supported_splits",
    "split_manifest_sha256",
    "rows_merged_before",
    "labels_observed_by"
  ]) || !matches(ID, value.corpus_id) || !matches(SEMVER, value.dataset_version) || typeof value.repo_count !== "number" || !Number.isInteger(value.repo_count) || value.repo_count < 1 || !Array.isArray(value.supported_splits) || !value.supported_splits.every(
    (split) => SPLITS.includes(split)
  ) || !matches(SHA2562, value.split_manifest_sha256) || !isTimestamp(value.rows_merged_before) || !isTimestamp(value.labels_observed_by) || !isTimestamp(trainedAt) || !cutoffsMature(
    value.rows_merged_before,
    value.labels_observed_by,
    trainedAt,
    horizonDays
  ))
    return null;
  return {
    corpus_id: value.corpus_id,
    dataset_version: value.dataset_version,
    repo_count: value.repo_count,
    supported_splits: value.supported_splits,
    split_manifest_sha256: value.split_manifest_sha256,
    rows_merged_before: value.rows_merged_before,
    labels_observed_by: value.labels_observed_by,
    trained_at: trainedAt
  };
}
function parseCalibration(value, training, horizonDays) {
  if (!hasExactly(value, ["kind", "version", "threshold", "fit"]) || value.kind !== "portable" || !matches(SEMVER, value.version))
    return null;
  const { threshold, fit } = value;
  if (!hasExactly(threshold, ["value", "comparison"]) || threshold.comparison !== "gte" || typeof threshold.value !== "number" || !(threshold.value >= 0 && threshold.value <= 1))
    return null;
  if (!hasExactly(fit, [
    "split_manifest_sha256",
    "rows_merged_before",
    "labels_observed_by"
  ]) || fit.split_manifest_sha256 !== training.split_manifest_sha256 || !isTimestamp(fit.rows_merged_before) || !isTimestamp(fit.labels_observed_by) || !cutoffsMature(
    fit.rows_merged_before,
    fit.labels_observed_by,
    training.trained_at,
    horizonDays
  ))
    return null;
  return {
    version: value.version,
    threshold: threshold.value,
    rows_merged_before: fit.rows_merged_before,
    labels_observed_by: fit.labels_observed_by
  };
}
var SPLIT_SETS = ["training", "tuning", "calibration"];
function readSplitManifest(bytes, training) {
  const value = parseJson(bytes);
  if (!hasExactly(value, [
    "split_manifest_schema",
    "corpus_id",
    "dataset_version",
    "repo_hash_salt",
    "repos",
    "rows_merged_before",
    "labels_observed_by"
  ]) || value.split_manifest_schema !== SPLIT_MANIFEST_SCHEMA || typeof value.repo_hash_salt !== "string" || value.repo_hash_salt.length === 0 || !hasExactly(value.repos, SPLIT_SETS) || !isTimestamp(value.rows_merged_before) || !isTimestamp(value.labels_observed_by))
    return "split_manifest_malformed";
  const members = /* @__PURE__ */ new Set();
  for (const set of SPLIT_SETS) {
    const hashes = value.repos[set];
    if (!Array.isArray(hashes)) return "split_manifest_malformed";
    for (const hash2 of hashes) {
      if (!matches(SHA2562, hash2)) return "split_manifest_malformed";
      members.add(hash2);
    }
  }
  if (value.corpus_id !== training.corpus_id || value.dataset_version !== training.dataset_version || members.size !== training.repo_count || Date.parse(value.rows_merged_before) !== Date.parse(training.rows_merged_before) || Date.parse(value.labels_observed_by) !== Date.parse(training.labels_observed_by))
    return "split_manifest_inconsistent";
  return { salt: value.repo_hash_salt, members };
}
var MANIFEST_ENTRIES = new Map(
  REWORK_RISK_FEATURE_MANIFEST.entries.map((entry2) => [entry2.name, entry2])
);
function inputsMatchContract(env) {
  if (env.feature_contract.id !== SCORER_FEATURE_CONTRACT.id || env.feature_contract.version !== SCORER_FEATURE_CONTRACT.version)
    return false;
  const names = new Set(env.inputs.map((input) => input.name));
  return names.size === env.inputs.length && env.inputs.every((input) => {
    const entry2 = MANIFEST_ENTRIES.get(input.name);
    return entry2 !== void 0 && !entry2.segment && entry2.kind === input.kind;
  });
}
var unavailable2 = (checks) => {
  const failed = [...new Set(checks)];
  return {
    status: "unavailable",
    reasons: [...new Set(failed.map((check) => SCORER_LOAD_CHECKS[check]))],
    failed_checks: failed
  };
};
function deepFreeze(value) {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
function loadRetrospectiveScorer(input) {
  if (input.artifact === null) return unavailable2(["artifact_missing"]);
  if (!matches(SHA2562, input.expected.artifact_sha256) || sha2566(input.artifact) !== input.expected.artifact_sha256)
    return unavailable2(["digest_mismatch"]);
  const env = parseEnvelope(parseJson(input.artifact));
  if (!env) return unavailable2(["artifact_malformed"]);
  const failed = [];
  const runtime = (input.runtimes ?? [FIXTURE_LINEAR_RUNTIME]).find(
    (candidate) => candidate.artifact_format === env.artifact_format
  );
  if (!runtime || !runtime.data_origins.includes(env.data_origin))
    failed.push("runtime_unsupported");
  if (!inputsMatchContract(env)) failed.push("feature_contract_mismatch");
  if (env.preprocessing.id !== SCORER_PREPROCESSING.id || env.preprocessing.version !== SCORER_PREPROCESSING.version || env.inputs.some(
    (item) => !SUPPORTED_KINDS.includes(item.kind)
  ))
    failed.push("preprocessing_mismatch");
  if (env.score_direction !== "higher_is_riskier")
    failed.push("score_direction_mismatch");
  const scoreVector = runtime?.compile(env.model, env.inputs.length) ?? null;
  if (runtime && !scoreVector) failed.push("model_invalid");
  if (env.target !== input.expected.target || !RETROSPECTIVE_TARGETS.includes(env.target))
    failed.push("target_mismatch");
  if (env.horizon_days !== input.expected.horizon_days || ![14, 30, 60].includes(env.horizon_days))
    failed.push("horizon_mismatch");
  const training = parseTraining(
    env.training,
    env.trained_at,
    env.horizon_days
  );
  if (!training) failed.push("training_provenance_invalid");
  const calibration2 = training ? parseCalibration(env.calibration, training, env.horizon_days) : null;
  if (training && !calibration2) failed.push("threshold_provenance_invalid");
  let split = null;
  const repoId = input.repo?.database_id;
  if (!isRepoDatabaseId(repoId)) failed.push("repo_identity_missing");
  if (input.splitManifest === null) failed.push("split_manifest_missing");
  else if (training) {
    if (sha2566(input.splitManifest) !== training.split_manifest_sha256)
      failed.push("split_manifest_digest_mismatch");
    else {
      const manifest = readSplitManifest(input.splitManifest, training);
      if (typeof manifest === "string") failed.push(manifest);
      else if (isRepoDatabaseId(repoId)) {
        const member = manifest.members.has(hashRepoId(manifest.salt, repoId));
        split = member ? "time_split" : "leave_repo_out";
        if (!training.supported_splits.includes(split))
          failed.push("split_unsupported");
      }
    }
  }
  if (failed.length || !runtime || !scoreVector || !training || !calibration2 || !split)
    return unavailable2(failed);
  const head2 = deepFreeze({
    head_ref: HEAD_REF,
    head_id: env.head_id,
    head_version: env.head_version,
    artifact_sha256: input.expected.artifact_sha256,
    artifact_format: env.artifact_format,
    feature_contract: { ...env.feature_contract },
    target: env.target,
    horizon_days: env.horizon_days,
    score_direction: "higher_is_riskier",
    reader: null,
    training: {
      corpus_id: training.corpus_id,
      dataset_version: training.dataset_version,
      dataset_sha256: null,
      repo_count: training.repo_count,
      repo_membership: split === "time_split" ? "included" : "excluded",
      split,
      split_manifest_sha256: training.split_manifest_sha256,
      // The cutoffs cover everything the head saw: its training rows and the rows its threshold was fitted on.
      rows_merged_before: later(
        training.rows_merged_before,
        calibration2.rows_merged_before
      ),
      labels_observed_by: later(
        training.labels_observed_by,
        calibration2.labels_observed_by
      )
    },
    trained_at: training.trained_at
  });
  const threshold = Object.freeze({
    value: calibration2.threshold,
    comparison: "gte"
  });
  const calibrations = deepFreeze([
    {
      calibration_ref: PORTABLE_CALIBRATION_REF,
      head_ref: HEAD_REF,
      kind: "portable",
      version: calibration2.version,
      status: "available",
      unavailable_reasons: [],
      threshold,
      fit: null
    },
    // N is undefined until HOK-2824, so the repo-calibrated variant is never produced here.
    {
      calibration_ref: REPO_CALIBRATION_REF,
      head_ref: HEAD_REF,
      kind: "repo_calibrated",
      version: null,
      status: "unavailable",
      unavailable_reasons: ["local_calibration_undefined"],
      threshold: null,
      fit: null
    }
  ]);
  const inputs = env.inputs;
  const excludeBots = env.dependency_bots === "excluded";
  const none = (status, reason) => ({
    calibration_ref: PORTABLE_CALIBRATION_REF,
    status,
    reason,
    score: null,
    flagged: null
  });
  function predict(pr2, row) {
    if (!isTimestamp(pr2.merged_at))
      return none("not_scored", "unsupported_input");
    if (split === "time_split" && mergedAtOrBeforeCutoff(pr2.merged_at, head2.training.labels_observed_by))
      return none("excluded", "merged_before_split");
    if (!row) return none("not_scored", "missing_merge_time_inputs");
    if (excludeBots) {
      const bot = row.values[DEPENDENCY_BOT_COLUMN] ?? null;
      if (bot === true) return none("excluded", "dependency_bot");
      if (bot === null) return none("not_scored", "missing_merge_time_inputs");
      if (bot !== false) return none("not_scored", "unsupported_input");
    }
    const vector = [];
    let missing = false;
    for (const item of inputs) {
      const value = row.values[item.name] ?? null;
      if (value === null) {
        if (item.impute === null) missing = true;
        vector.push(item.impute ?? 0);
      } else if (item.kind === "boolean") {
        if (typeof value !== "boolean")
          return none("not_scored", "unsupported_input");
        vector.push(value ? 1 : 0);
      } else {
        if (typeof value !== "number" || !Number.isFinite(value) || item.kind === "integer" && !Number.isInteger(value))
          return none("not_scored", "unsupported_input");
        vector.push(value);
      }
    }
    if (missing) return none("not_scored", "missing_merge_time_inputs");
    const score = Math.round(scoreVector(vector) * 1e12) / 1e12;
    if (!(score >= 0 && score <= 1))
      return none("not_scored", "unsupported_input");
    return {
      calibration_ref: PORTABLE_CALIBRATION_REF,
      status: "scored",
      reason: null,
      score,
      flagged: isFlaggedAtThreshold(score, threshold)
    };
  }
  const key = (pr2) => `${pr2.pr_number}:${pr2.merge_sha}`;
  return Object.freeze({
    status: "ok",
    data_origin: env.data_origin,
    head: head2,
    calibrations,
    score(prs, evidence3) {
      const rows = /* @__PURE__ */ new Map();
      for (const row of evidence3)
        rows.set(key(row), rows.has(key(row)) ? void 0 : row);
      const seen = /* @__PURE__ */ new Set();
      return {
        status: "ok",
        data_origin: env.data_origin,
        head: head2,
        calibrations: [...calibrations],
        prs: prs.map((pr2) => {
          if (seen.has(key(pr2)))
            throw new TypeError("Retrospective scoring: duplicate PR");
          seen.add(key(pr2));
          return {
            pr_number: pr2.pr_number,
            merge_sha: pr2.merge_sha,
            predictions: [predict(pr2, rows.get(key(pr2)))]
          };
        })
      };
    }
  });
}

// src/retrospective/precomputed.ts
var PRECOMPUTED_SCORES_SCHEMA = "rework_risk_scores/1.1.0";
var FINE_TUNED_SCORES_SCHEMA = "rework_risk_scores/1.2.0";
var PRECOMPUTED_ARTIFACT_FORMAT = "rework-risk-model-joblib";
var FINE_TUNED_ARTIFACT_FORMAT = "rework-risk-tinker-manifest";
var FINE_TUNED_INPUT_CONTRACT = "jev-state/0.1.0";
var CORPUS_ID = "rework-risk-development";
var FINE_TUNED_CORPUS_ID = "rework-risk-agent-corpus";
var HEAD_REF2 = "head-1";
var DAY_MS8 = 864e5;
var ScoreAfterMergeError = class extends Error {
  constructor(prNumber) {
    super(`The score for PR #${prNumber} was built for a time after it merged`);
    this.prNumber = prNumber;
    this.name = "ScoreAfterMergeError";
  }
  prNumber;
  failedChecks = ["scores_after_merge"];
};
var SHA1 = /^[0-9a-f]{40}$/;
var SHA2563 = /^[0-9a-f]{64}$/;
var SEMVER2 = /^\d+\.\d+\.\d+$/;
var DATE = /^\d{4}-\d{2}-\d{2}$/;
var MODEL_ID = /^[a-z0-9][a-z0-9._:/@-]{0,119}$/;
var isObject2 = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var probability = (value) => typeof value === "number" && value >= 0 && value <= 1;
var timestamp2 = (value) => {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString().replace(".000Z", "Z") : null;
};
function parseRows(value, threshold, failed) {
  const rows = /* @__PURE__ */ new Map();
  if (!Array.isArray(value)) {
    failed.add("artifact_malformed");
    return rows;
  }
  for (const row of value) {
    const asOf = isObject2(row) ? Date.parse(String(row.as_of)) : NaN;
    if (!isObject2(row) || !Number.isInteger(row.pr_number) || row.pr_number < 1 || rows.has(row.pr_number) || typeof row.merge_sha !== "string" || !SHA1.test(row.merge_sha) || !Number.isFinite(asOf) || !probability(row.probability) || typeof row.flagged !== "boolean" || typeof row.model_answer_obtained !== "boolean") {
      failed.add("artifact_malformed");
      continue;
    }
    if (threshold !== null && row.flagged !== isFlaggedAtThreshold(row.probability, { value: threshold }))
      failed.add("scores_flag_mismatch");
    rows.set(row.pr_number, {
      merge_sha: row.merge_sha,
      as_of: asOf,
      probability: row.probability,
      model_answer_obtained: row.model_answer_obtained
    });
  }
  return rows;
}
function loadPrecomputedScores(input) {
  const failed = /* @__PURE__ */ new Set();
  const unavailable3 = () => {
    const checks = Object.keys(SCORER_LOAD_CHECKS).filter((check) => failed.has(check));
    return {
      status: "unavailable",
      reasons: [...new Set(checks.map((check) => SCORER_LOAD_CHECKS[check]))],
      failed_checks: checks
    };
  };
  if (!input.scores) {
    failed.add("artifact_missing");
    return unavailable3();
  }
  if (createHash17("sha256").update(input.scores).digest("hex") !== input.expected.scores_sha256) {
    failed.add("digest_mismatch");
    return unavailable3();
  }
  let parsed;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(input.scores)
    );
  } catch {
    parsed = null;
  }
  const header = isObject2(parsed) && isObject2(parsed.header) ? parsed.header : null;
  const model = header && isObject2(header.model) ? header.model : null;
  const target2 = model && isObject2(model.target) ? model.target : null;
  const reader = model && isObject2(model.reader) ? model.reader : null;
  const thresholdFit = model && isObject2(model.threshold) ? model.threshold : null;
  const fineTuned = isObject2(header) && header.schema_version === FINE_TUNED_SCORES_SCHEMA;
  if (!isObject2(parsed) || !header || !model || !target2 || // 0.2.0 must name its reader. The fine-tuned model must say it has none.
  (fineTuned ? model.reader !== null || model.kind !== "fine_tuned" : !reader) || !thresholdFit) {
    failed.add("artifact_malformed");
    return unavailable3();
  }
  if (header.schema_version !== PRECOMPUTED_SCORES_SCHEMA && header.schema_version !== FINE_TUNED_SCORES_SCHEMA)
    failed.add("runtime_unsupported");
  if (header.complete !== true || header.unresolved_readings !== 0)
    failed.add("scores_incomplete");
  if (typeof header.repo !== "string" || repoKey(header.repo) !== repoKey(input.repo))
    failed.add("scores_repo_mismatch");
  const contract = fineTuned ? FINE_TUNED_INPUT_CONTRACT : REWORK_RISK_FEATURE_MANIFEST_VERSION;
  if ((fineTuned ? model.input_contract : model.feature_manifest_version) !== contract)
    failed.add("feature_contract_mismatch");
  const [headId, headVersion, ...extra] = String(model.model_version).split(
    "/"
  );
  const threshold = probability(thresholdFit.probability) ? thresholdFit.probability : null;
  if (!headId || !headVersion || extra.length || !SEMVER2.test(headVersion) || !SHA2563.test(String(header.model_file_sha256)) || // A fitted 0.2.0 file pins its recipe. The fine-tuned manifest pins its samplers itself.
  !fineTuned && !SHA2563.test(String(model.recipe_sha256)))
    failed.add("artifact_malformed");
  if (threshold === null) failed.add("threshold_provenance_invalid");
  const horizon3 = target2.horizon_days;
  if (target2.definition_version !== input.expected.target || !RETROSPECTIVE_TARGETS.includes(String(target2.definition_version)))
    failed.add("target_mismatch");
  if (horizon3 !== input.expected.horizon_days || ![14, 30, 60].includes(horizon3))
    failed.add("horizon_mismatch");
  const rowsMergedBefore = timestamp2(model.training_rows_merged_before);
  const labelsObservedBy = timestamp2(target2.label_as_of);
  const trainedAt = timestamp2(model.training_dataset_created_at);
  const repoCount = header.training_repository_count;
  if (!rowsMergedBefore || !labelsObservedBy || !trainedAt || !SHA2563.test(String(model.training_rows_sha256)) || !Number.isInteger(repoCount) || repoCount < 1 || typeof horizon3 !== "number" || Date.parse(rowsMergedBefore) + horizon3 * DAY_MS8 > Date.parse(labelsObservedBy) || Date.parse(labelsObservedBy) > Date.parse(trainedAt) || reader && (typeof reader.model !== "string" || !MODEL_ID.test(reader.model) || typeof reader.knowledge_cutoff !== "string" || !DATE.test(reader.knowledge_cutoff)))
    failed.add("training_provenance_invalid");
  if (header.split !== "leave-repo-out") failed.add("split_unsupported");
  if (!input.membership || input.membership.size === 0)
    failed.add("membership_unverifiable");
  else if (input.membership.has(input.repo))
    failed.add("repo_in_training_or_holdout");
  if (fineTuned) {
    const overlap = isObject2(header.training_overlap) ? header.training_overlap : null;
    if (!overlap || overlap.checked !== true || overlap.in_training !== false)
      failed.add("repo_in_training_or_holdout");
  }
  const rows = parseRows(parsed.rows, threshold, failed);
  if (failed.size) return unavailable3();
  const head2 = Object.freeze({
    head_ref: HEAD_REF2,
    head_id: headId,
    head_version: headVersion,
    artifact_sha256: header.model_file_sha256,
    artifact_format: fineTuned ? FINE_TUNED_ARTIFACT_FORMAT : PRECOMPUTED_ARTIFACT_FORMAT,
    feature_contract: Object.freeze({
      id: contract.split("/")[0],
      version: contract.split("/")[1]
    }),
    target: target2.definition_version,
    horizon_days: horizon3,
    score_direction: "higher_is_riskier",
    reader: reader ? Object.freeze({
      model: reader.model,
      knowledge_cutoff: reader.knowledge_cutoff
    }) : null,
    training: Object.freeze({
      corpus_id: fineTuned ? FINE_TUNED_CORPUS_ID : CORPUS_ID,
      dataset_version: null,
      dataset_sha256: model.training_rows_sha256,
      repo_count: repoCount,
      repo_membership: "excluded",
      split: "leave_repo_out",
      // The training-repo list is inside the model file, which `artifact_sha256` covers.
      split_manifest_sha256: null,
      rows_merged_before: rowsMergedBefore,
      labels_observed_by: labelsObservedBy
    }),
    // Fits are deterministic given the dataset, so the dataset's assembly time dates the head.
    trained_at: trainedAt
  });
  const fixed = Object.freeze({
    value: threshold,
    comparison: "gte"
  });
  const calibrations = Object.freeze([
    Object.freeze({
      calibration_ref: PORTABLE_CALIBRATION_REF,
      head_ref: HEAD_REF2,
      kind: "portable",
      version: headVersion,
      status: "available",
      unavailable_reasons: [],
      threshold: fixed,
      fit: null
    }),
    // Repo calibration waits on HOK-2824; it is typed as unavailable, never invented.
    Object.freeze({
      calibration_ref: REPO_CALIBRATION_REF,
      head_ref: HEAD_REF2,
      kind: "repo_calibrated",
      version: null,
      status: "unavailable",
      unavailable_reasons: ["local_calibration_undefined"],
      threshold: null,
      fit: null
    })
  ]);
  const predict = (pr2) => {
    const none = (reason) => ({
      calibration_ref: PORTABLE_CALIBRATION_REF,
      status: "not_scored",
      reason,
      score: null,
      flagged: null
    });
    const row = rows.get(pr2.pr_number);
    if (!row || row.merge_sha !== pr2.merge_sha)
      return none("missing_merge_time_inputs");
    const mergedAt = Date.parse(pr2.merged_at);
    if (!Number.isFinite(mergedAt)) return none("unsupported_input");
    if (row.as_of > mergedAt) throw new ScoreAfterMergeError(pr2.pr_number);
    if (!row.model_answer_obtained) return none("missing_merge_time_inputs");
    return {
      calibration_ref: PORTABLE_CALIBRATION_REF,
      status: "scored",
      reason: null,
      score: row.probability,
      flagged: isFlaggedAtThreshold(row.probability, fixed)
    };
  };
  const account2 = (prs, window) => {
    const reportedKeys = new Set(
      prs.map((pr2) => `${pr2.pr_number}:${pr2.merge_sha}`)
    );
    const landed = new Set(prs.map((pr2) => pr2.merge_sha));
    const from = window ? Date.parse(window.merged_from) : NaN;
    const to = window ? Date.parse(window.merged_to) : NaN;
    const periods = head2.reader ? ["all", "after_reader_cutoff"] : ["all"];
    return {
      head_ref: HEAD_REF2,
      calibration_ref: PORTABLE_CALIBRATION_REF,
      periods: periods.map((period) => {
        let scored = 0;
        let reported = 0;
        const missing = [];
        const flagged = [];
        for (const [prNumber, row] of rows) {
          if (period === "after_reader_cutoff" && !mergedAfterReaderCutoff(
            new Date(row.as_of).toISOString(),
            head2.reader.knowledge_cutoff
          ))
            continue;
          scored++;
          if (reportedKeys.has(`${prNumber}:${row.merge_sha}`)) {
            reported++;
            continue;
          }
          const reason = landed.has(row.merge_sha) ? "shared_landing_commit" : Number.isFinite(from) && row.as_of < from || Number.isFinite(to) && row.as_of > to ? "outside_report_window" : "not_in_report";
          missing.push(reason);
          if (row.model_answer_obtained && isFlaggedAtThreshold(row.probability, fixed))
            flagged.push(reason);
        }
        const tally2 = (seen) => SCORED_NOT_REPORTED_REASONS.flatMap((reason) => {
          const count = seen.filter((item) => item === reason).length;
          return count ? [{ reason, count }] : [];
        });
        return {
          period,
          scored,
          reported,
          not_reported: tally2(missing),
          not_reported_flagged: tally2(flagged)
        };
      })
    };
  };
  return Object.freeze({
    status: "ok",
    data_origin: "scan",
    head: head2,
    calibrations,
    score(prs, _evidence, window) {
      const seen = /* @__PURE__ */ new Set();
      return {
        scored_not_reported: account2(prs, window),
        status: "ok",
        data_origin: "scan",
        head: head2,
        calibrations: [...calibrations],
        prs: prs.map((pr2) => {
          const key = `${pr2.pr_number}:${pr2.merge_sha}`;
          if (seen.has(key))
            throw new TypeError("Retrospective scoring: duplicate PR");
          seen.add(key);
          return {
            pr_number: pr2.pr_number,
            merge_sha: pr2.merge_sha,
            predictions: [predict(pr2)]
          };
        })
      };
    }
  });
}

// src/example-reports/review.ts
var EXAMPLE_REVIEW_VERSION = "0.3.0";
var APPROVED_PHRASES = [/possible defect revert(?: \(lower confidence\))?/gi];
var HARD_COPY_RULES = [
  {
    rule: "gate_pass_claim",
    pattern: /\b(?:pass(?:ed|es|ing)?|clear(?:ed|s|ing)?|met|meets)\b[^.!?]{0,40}\b(?:pre[- ]?registered (?:evaluation )?gate|benchmark gate|the gate)\b|\b(?:pre[- ]?registered (?:evaluation )?gate|benchmark gate|the gate)\b[^.!?]{0,30}\b(?:pass(?:ed|es)?|clear(?:ed|s)?|was met)\b/gi
  },
  {
    rule: "outcome_training_ranking_claim",
    pattern: /\b(?:outcome (?:data|training)|train(?:ed|ing) on (?:real )?outcomes|learn(?:ed|ing|s)? from (?:real )?outcomes)\b[^.!?]{0,85}\b(?:rank(?:s|ed|ing)?|lift|outperform\w*|beat\w*|edge|lead|sharper)\b|\b(?:rank(?:s|ed|ing)?|lift|outperform\w*|beat\w*|edge|lead|sharper)\b[^.!?]{0,85}\b(?:outcome training|train(?:ed|ing) on (?:real )?outcomes|learn(?:ed|ing|s)? from (?:real )?outcomes)\b/gi
  },
  {
    // §5.1: never say judge, grade, evaluate or review about what the model does.
    rule: "model_action_verb",
    pattern: /\b(?:hokusai|rework risk|the model|our model|the score|this score|the prediction)\b[^.!?\n]{0,40}?\b(?:judg(?:e|es|ed|ing|ment)|grad(?:e|es|ed|ing)|evaluat(?:e|es|ed|ing|ion)|review(?:s|ed|ing)?)\b/gi
  },
  // §2: "Arbiter" is the internal codename only.
  { rule: "outcome_data_boost_claim", pattern: /\b(?:real |observed )?outcomes?\s+(?:(?:data|labels)\s+)?(?:improv\w*|boost\w*|lift\w*|driv\w*|drove|power\w*)[^.!?]{0,35}\b(?:rank\w*|precision|capture|performance|lead|edge)\b/gi },
  { rule: "internal_name", pattern: /\barbiter\b/gi },
  // §3: never expose raw label names.
  { rule: "raw_label_name", pattern: /\b(?:substantially_rewritten|substantially rewritten|followup|follow-up label|survival|survived)\b/gi },
  // §5.6 and the cr-0.2.0 decision: the claim is "reverted or repaired", not a defect.
  { rule: "defect_claim", pattern: /\b(?:corrective|caused by a bug|defect(?:s|ive)?|buggy)\b/gi },
  // §5.4 and §5.9: advisory only; never a gate, never blocks or merges.
  {
    rule: "gate_or_block",
    pattern: /\b(?:block(?:s|ed|ing)?|gat(?:e|es|ed|ing))\s+(?:the\s+|your\s+)?(?:merges?|prs?|pull requests?|deploys?)\b|\bmerge gate\b|\bgatekeep\w*|\bauto-?merg\w*/gi
  },
  // §7.4.
  { rule: "merged_without_review", pattern: /\bmerged without review\b/gi },
  // §5.11 and the report contract: illustrative content never reaches a live report.
  { rule: "illustrative_content", pattern: /\b(?:illustrative|lorem ipsum|placeholder|sample data|example data|fixture|hokusai-fixtures)\b/gi }
];
var SOFT_COPY_RULES = [
  { rule: "judgement_word", pattern: /\b(?:judg\w*|grad(?:e|es|ed|ing)|evaluat\w*|verdict)\b/gi }
];
function findAll(text, rules2) {
  const out = [];
  for (const { rule, pattern } of rules2) for (const m of text.matchAll(pattern)) out.push({ rule, match: m[0] });
  return out;
}
function checkCopy(text) {
  let t = text;
  for (const p of APPROVED_PHRASES) t = t.replace(p, " ");
  const hard = findAll(t, HARD_COPY_RULES);
  if (/\blearns? from outcomes\b/i.test(t) && !/\bacross organi[sz]ations\b|\bowned by\b/i.test(t))
    hard.push({ rule: "learns_from_outcomes_alone", match: "learns from outcomes" });
  return { hard, soft: findAll(t, SOFT_COPY_RULES) };
}
function htmlToText(html) {
  return html.replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, " ").trim();
}
function thresholdForms(t) {
  const pct3 = t * 100;
  const forms = /* @__PURE__ */ new Set([`${Math.round(pct3)}%`, `${Math.round(pct3 * 10) / 10}%`, `${pct3.toFixed(1)}%`, String(t), t.toFixed(2)]);
  return [...forms];
}
function withoutVolatile(r) {
  const copy = structuredClone(r);
  copy.scan.scanned_at = "";
  return copy;
}
function firstDifference(a, b, path4 = "$") {
  if (isDeepStrictEqual(a, b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = /* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      const d = firstDifference(a[k], b[k], Array.isArray(a) ? `${path4}[${k}]` : `${path4}.${k}`);
      if (d) return d;
    }
  }
  return path4;
}
function isExampleReportV2(value) {
  return typeof value === "object" && value !== null && "schema_version" in value && value.schema_version === ARBITER_REPORT_V2_SCHEMA_VERSION;
}
function reviewExampleReport(input) {
  if (isExampleReportV2(input.report)) return reviewV2(input);
  const checks = [];
  const borderline = [];
  const add2 = (code, passed, detail) => checks.push(detail === void 0 ? { code, passed } : { code, passed, detail });
  const finish = () => {
    const passed = checks.every((c) => c.passed);
    return { review_version: EXAMPLE_REVIEW_VERSION, repo: input.expectedRepo, passed, borderline: passed && borderline.length > 0, checks, borderline_reasons: borderline };
  };
  const valid = validateArbiterReportV1(input.report);
  if (!valid.ok) {
    add2("schema_valid", false, valid.errors.slice(0, 5).map((e) => `${e.path}: ${e.code}`).join("; "));
    return finish();
  }
  add2("schema_valid", true);
  const r = valid.value;
  const repo = `${r.repo.owner}/${r.repo.name}`;
  add2("real_data", r.data_origin === "scan" && repoKey(r.repo.owner) !== "hokusai-fixtures", r.data_origin === "scan" ? void 0 : `data_origin ${r.data_origin}`);
  add2("repo_matches_candidate", repoKey(repo) === repoKey(input.expectedRepo), repoKey(repo) === repoKey(input.expectedRepo) ? void 0 : `payload is ${repo}`);
  const found = r.coverage.prs_enumerated;
  add2("prs_found", found >= DEFAULT_REPORT_POLICY.min_cell_n, found >= DEFAULT_REPORT_POLICY.min_cell_n ? void 0 : `scan found ${found} PRs (< ${DEFAULT_REPORT_POLICY.min_cell_n}); do the repo's commit subjects carry PR numbers?`);
  const inCorpus = input.exclusion.has(repo);
  const claimsTraining = r.model_provenance?.repo_in_training_set === true;
  add2("not_training_repo", !inCorpus && !claimsTraining, inCorpus ? "in_training_or_holdout" : claimsTraining ? "model_provenance.repo_in_training_set is true" : void 0);
  const retro = r.retrospective;
  add2("retrospective_present", !!retro && !retro.suppressed, !retro ? "no retrospective section" : retro.suppressed ? `suppressed: ${retro.suppression_reasons.join(", ")}` : void 0);
  const prov = r.model_provenance;
  const scored = r.prs.filter((pr2) => pr2.prediction);
  if (!prov) add2("out_of_sample_provenance", false, "model_provenance missing");
  else if (prov.split === "time_split") {
    const split = Date.parse(prov.split_date);
    const early = scored.filter((pr2) => Date.parse(pr2.merged_at) <= split);
    add2("out_of_sample_provenance", early.length === 0, early.length ? `${early.length} scored PRs merged on or before split_date ${prov.split_date}` : void 0);
  } else add2("out_of_sample_provenance", !prov.repo_in_training_set, prov.repo_in_training_set ? "leave_repo_out but repo_in_training_set" : void 0);
  if (!retro) add2("threshold_consistent", false, "no retrospective section");
  else {
    const wrong = scored.filter((pr2) => pr2.prediction.flagged !== pr2.prediction.score >= retro.threshold).length;
    const flagged = scored.filter((pr2) => pr2.prediction.flagged).length;
    const share = scored.length ? flagged / scored.length : null;
    const fs4 = retro.flagged_share;
    const shareOff = !fs4.suppressed && (fs4.n !== scored.length || share === null || Math.abs((fs4.value ?? -1) - share) > 1e-4);
    add2(
      "threshold_consistent",
      wrong === 0 && !shareOff,
      wrong ? `${wrong} PRs flagged inconsistently with threshold ${retro.threshold}` : shareOff ? `flagged_share ${fs4.value} over ${fs4.n} does not match ${flagged}/${scored.length} scored PRs` : void 0
    );
  }
  add2("policy_is_default", isDeepStrictEqual(r.policy, DEFAULT_REPORT_POLICY), isDeepStrictEqual(r.policy, DEFAULT_REPORT_POLICY) ? void 0 : `policy ${r.policy.policy_version} differs from the default floors`);
  try {
    const again = applyReportSuppression(r, DEFAULT_REPORT_POLICY);
    const diff = firstDifference(again, r);
    add2("suppression_consistent", diff === null, diff ? `re-applying suppression changes ${diff}` : void 0);
  } catch (error) {
    add2("suppression_consistent", false, error.message.slice(0, 200));
  }
  if (input.rescan === void 0) add2("rescan_reproduces", false, "no re-scan supplied");
  else {
    const again = validateArbiterReportV1(input.rescan);
    if (!again.ok) add2("rescan_reproduces", false, "re-scan payload is invalid");
    else {
      const diff = firstDifference(withoutVolatile(again.value), withoutVolatile(r));
      add2("rescan_reproduces", diff === null, diff ? `re-scan differs at ${diff}` : void 0);
    }
  }
  if (input.pageText === void 0) {
    add2("threshold_shown", false, "no rendered page supplied");
    add2("copy_vocabulary", false, "no rendered page supplied");
  } else {
    const text = input.pageText;
    if (!retro) add2("threshold_shown", false, "no retrospective section");
    else {
      const forms = thresholdForms(retro.threshold);
      const shown = forms.some((f) => text.includes(f));
      add2("threshold_shown", shown, shown ? void 0 : `page shows none of ${forms.join(", ")}`);
    }
    const copy = checkCopy(text);
    add2("copy_vocabulary", copy.hard.length === 0, copy.hard.length ? copy.hard.slice(0, 5).map((f) => `${f.rule}: "${f.match}"`).join("; ") : void 0);
    for (const f of copy.soft) borderline.push(`copy ${f.rule}: "${f.match}"`);
  }
  const v = input.expectedVersions ?? {};
  const mismatches = [];
  if (!r.scan.scanner.version) mismatches.push("scanner version missing");
  if (!r.scan.contracts.labeller_version) mismatches.push("labeller version missing");
  if (prov && !prov.head_version) mismatches.push("head version missing");
  if (v.scanner && v.scanner !== r.scan.scanner.version) mismatches.push(`scanner ${r.scan.scanner.version} \u2260 ${v.scanner}`);
  if (v.labeller_version && v.labeller_version !== r.scan.contracts.labeller_version) mismatches.push(`labeller ${r.scan.contracts.labeller_version} \u2260 ${v.labeller_version}`);
  if (v.head_version && v.head_version !== prov?.head_version) mismatches.push(`head ${prov?.head_version ?? "none"} \u2260 ${v.head_version}`);
  add2("versions_recorded", mismatches.length === 0, mismatches.length ? mismatches.join("; ") : void 0);
  const p = r.policy;
  if (retro && !retro.suppressed && retro.n_reworked < 1.5 * p.min_reworked_for_retrospective)
    borderline.push(`n_reworked ${retro.n_reworked} is under 1.5\xD7 the floor ${p.min_reworked_for_retrospective}`);
  if (retro) {
    for (const [name, cell3] of Object.entries({ precision: retro.precision, recall: retro.recall, flagged_share: retro.flagged_share }))
      if (!cell3.suppressed && cell3.n < 2 * p.min_cell_n) borderline.push(`retrospective ${name} n ${cell3.n} is under 2\xD7 the cell floor ${p.min_cell_n}`);
  }
  const agentRate = r.coverage.attribution.agent.rate;
  if (agentRate >= p.min_agent_coverage && agentRate < p.min_agent_coverage + 0.1)
    borderline.push(`agent attribution coverage ${agentRate} is within 0.1 of the floor ${p.min_agent_coverage}`);
  return finish();
}
function reviewV2(input) {
  const checks = [];
  const borderline = [];
  const add2 = (code, passed, detail) => {
    checks.push(passed || detail === void 0 ? { code, passed } : { code, passed, detail });
  };
  const finish = () => {
    const passed = checks.every((check) => check.passed);
    return { review_version: EXAMPLE_REVIEW_VERSION, repo: input.expectedRepo, passed, borderline: passed && borderline.length > 0, checks, borderline_reasons: borderline };
  };
  const valid = validateArbiterReportV2(input.report);
  add2("schema_valid", valid.ok, valid.ok ? void 0 : valid.errors.slice(0, 5).map((e) => `${e.path}: ${e.code}`).join("; "));
  if (!valid.ok) return finish();
  const report = valid.value;
  const retro = report.retrospective;
  const policy2 = DEFAULT_REPORT_POLICY;
  const repo = `${report.repo.owner}/${report.repo.name}`;
  const heads = new Map(retro.heads.map((head2) => [head2.head_ref, head2]));
  const calibrations = retro.calibrations.filter((calibration2) => calibration2.status === "available");
  const shown = retro.results.filter((r) => r.segment === "all" && r.period === "all" && r.status === "shown");
  add2("real_data", report.data_origin === "scan" && repoKey(report.repo.owner) !== "hokusai-fixtures", "requires a real scan");
  add2("repo_matches_candidate", repoKey(repo) === repoKey(input.expectedRepo), `payload is ${repo}`);
  add2("prs_found", report.coverage.prs_enumerated >= policy2.min_cell_n, `scan found ${report.coverage.prs_enumerated} PRs`);
  add2("retrospective_present", shown.length > 0, "no all-PR retrospective result clears the outcome floor");
  add2("not_training_repo", !input.exclusion.hasHeldOutRepo(repo) && retro.heads.every((head2) => {
    const { training } = head2;
    return training.split === "time_split" && (!input.exclusion.hasCorpusRepo(repo) || input.exclusion.hasHoldoutList) || training.repo_membership === "excluded" && !input.exclusion.hasCorpusRepo(repo);
  }), "repository is held out or lacks a required time split");
  add2("out_of_sample_provenance", retro.heads.length > 0 && retro.heads.every((head2) => head2.training.dataset_version !== null || head2.training.dataset_sha256 !== null), "missing fitted-model or dataset provenance");
  add2("threshold_consistent", calibrations.length > 0, "no available calibration");
  const periodsComplete = calibrations.every((calibration2) => {
    const head2 = heads.get(calibration2.head_ref);
    const required = head2?.reader ? ["all", "after_reader_cutoff"] : ["all"];
    return required.every((period) => retro.results.some((r) => r.calibration_ref === calibration2.calibration_ref && r.period === period && r.segment === "all"));
  });
  const { min_local_calibration_labels, ...basePolicy } = report.policy;
  void min_local_calibration_labels;
  add2("policy_is_default", isDeepStrictEqual(basePolicy, policy2), `policy ${report.policy.policy_version} differs from the default floors`);
  const inconsistent = retro.results.find((result2) => {
    const calibration2 = calibrations.find((c) => c.calibration_ref === result2.calibration_ref);
    const head2 = calibration2 && heads.get(calibration2.head_ref);
    if (!head2) return true;
    const { target: target2, horizon_days, calibration_ref, segment, period } = result2;
    return !isDeepStrictEqual(result2, buildRetrospectiveResult(report.prs, { target: target2, horizon_days, calibration_ref, segment, period }, policy2, head2.reader?.knowledge_cutoff ?? null));
  });
  add2("suppression_consistent", periodsComplete && !inconsistent, !periodsComplete ? "an available calibration is missing an all-PR result or cutoff period" : inconsistent && `result differs from policy: ${inconsistent.calibration_ref}/${inconsistent.segment}/${inconsistent.period}`);
  const again = validateArbiterReportV2(input.rescan);
  const diff = again.ok ? firstDifference(withoutVolatile(again.value), withoutVolatile(report)) : "missing or invalid re-scan";
  add2("rescan_reproduces", diff === null, `re-scan differs: ${diff}`);
  let consentProblem = input.repoVisibility === "public" ? null : "repository visibility or owner consent is missing";
  if (input.repoVisibility === "private" && input.consentRecord) {
    try {
      checkConsentRecord(repo, input.consentRecord);
      consentProblem = null;
    } catch (error) {
      consentProblem = error.message;
    }
  }
  if (consentProblem === null && input.repoVisibility === "private" && retro.heads.some((head2) => head2.artifact_format !== FINE_TUNED_ARTIFACT_FORMAT))
    consentProblem = "a private repository may be scored only with the fine-tuned model";
  add2("repository_consent", consentProblem === null, consentProblem ?? void 0);
  const page = input.pageText ?? "";
  const displayedThresholds = [...page.matchAll(/\bflag threshold\s+(?:score\s*(?:≥|>=)\s*)?(\d+(?:\.\d+)?%?)(?![\d.%])/gi)].map((match) => match[1]);
  const thresholdShown = calibrations.length > 0 && calibrations.every(({ threshold }) => {
    if (threshold === null) return false;
    const formatted = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 }).format(threshold.value);
    return displayedThresholds.some((value) => value === formatted || value === String(threshold.value));
  });
  add2("threshold_shown", thresholdShown, "the rendered report must label each score threshold");
  add2("reader_shown", retro.heads.length > 0 && retro.heads.every((head2) => page.includes(head2.head_version) && (head2.reader === null || page.includes(head2.reader.model))), "the rendered report must name the model version and any frontier reader");
  const cutoffBlocks = page.split(/PRs merged after the reader['’]s cutoff/i).slice(1);
  const cutoffResults = retro.results.filter((r) => r.period === "after_reader_cutoff" && r.segment === "all");
  const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
  const readerless = retro.heads.every((head2) => head2.reader === null);
  const cutoffShown = readerless ? cutoffResults.length === 0 : cutoffResults.length > 0 && cutoffResults.every((result2) => {
    const calibration2 = calibrations.find((c) => c.calibration_ref === result2.calibration_ref);
    const date2 = calibration2 && heads.get(calibration2.head_ref)?.reader?.knowledge_cutoff;
    if (!date2) return false;
    const i = cutoffBlocks.findIndex((text) => {
      const nearby = text.slice(0, 350);
      if (!nearby.slice(0, 45).includes(date2) && !nearby.slice(0, 45).includes(dateFormat.format(new Date(date2)))) return false;
      const suppressed = /^.{0,55}too few events after the cutoff/i.test(nearby);
      return result2.status === "suppressed" ? suppressed : !suppressed && /reverted or explicitly repaired within 30 days/i.test(nearby);
    });
    if (i < 0) return false;
    cutoffBlocks.splice(i, 1);
    return true;
  });
  add2("reader_cutoff_shown", cutoffShown, "show each post-cutoff result or its insufficient-outcomes state");
  const splitShown = retro.heads.every(({ training }) => training.split === "leave_repo_out" ? /leave[- ]repo[- ]out/i.test(page) : /time split/i.test(page) && (page.includes(training.labels_observed_by.slice(0, 10)) || page.includes(dateFormat.format(new Date(training.labels_observed_by)))));
  const discloseConsent = input.repoVisibility !== "private" || /owner['’]s consent/i.test(page);
  const copy = checkCopy(page);
  add2(
    "copy_vocabulary",
    !!page && splitShown && discloseConsent && copy.hard.length === 0,
    !page ? "no rendered page supplied" : !splitShown ? "out-of-sample split is missing from the page" : !discloseConsent ? "the private report must disclose owner consent" : copy.hard.slice(0, 5).map((f) => f.rule).join(", ")
  );
  for (const finding of copy.soft) borderline.push(`copy ${finding.rule}: "${finding.match}"`);
  const v = input.expectedVersions;
  add2(
    "versions_recorded",
    (!v?.scanner || v.scanner === report.scan.scanner.version) && (!v?.labeller_version || v.labeller_version === report.scan.contracts.labeller_version) && (!v?.head_version || retro.heads.every((head2) => head2.head_version === v.head_version)),
    "payload versions differ from the batch pins"
  );
  for (const result2 of shown) {
    if (result2.counts.positive < 1.5 * policy2.min_reworked_for_retrospective)
      borderline.push(`${result2.calibration_ref}: ${result2.counts.positive} outcomes near the retrospective floor`);
    for (const [name, cell3] of Object.entries({ precision: result2.precision, recall: result2.recall, flag_rate: result2.flag_rate, base_rate: result2.base_rate }))
      if (!cell3.suppressed && cell3.n < 2 * policy2.min_cell_n)
        borderline.push(`${result2.calibration_ref}: ${name} denominator near the cell floor`);
  }
  const agentRate = report.coverage.attribution.agent.rate;
  if (agentRate >= policy2.min_agent_coverage && agentRate < policy2.min_agent_coverage + 0.1)
    borderline.push(`agent attribution coverage ${agentRate} near the floor`);
  return finish();
}

// src/example-reports/batch.ts
var EXAMPLE_BATCH_VERSION = "0.2.0";
var repoSlug = (repo) => repo.replace("/", "__");
function runExampleBatch(opts, deps) {
  mkdirSync8(opts.outDir, { recursive: true });
  const statePath = join16(opts.outDir, "batch-state.json");
  const runPath = join16(opts.outDir, "run.json");
  const state2 = existsSync12(statePath) ? JSON.parse(readFileSync13(statePath, "utf8")) : { batch_version: EXAMPLE_BATCH_VERSION, batch: opts.batch, as_of: opts.asOf, repos: {} };
  if (state2.batch !== opts.batch || state2.as_of !== opts.asOf) {
    throw new Error(`${statePath} belongs to batch ${state2.batch} as of ${state2.as_of}; use a new --out for ${opts.batch} as of ${opts.asOf}`);
  }
  const save = () => writeFileSync9(statePath, `${JSON.stringify(state2, null, 2)}
`);
  save();
  writeFileSync9(runPath, `${JSON.stringify({ batch_version: EXAMPLE_BATCH_VERSION, batch: opts.batch, as_of: opts.asOf, ...opts.runInfo }, null, 2)}
`);
  const roles = new Set(opts.roles ?? ["primary"]);
  const eligible = new Map(opts.probe.results.map((r) => [r.repo.toLowerCase(), r.eligible]));
  const targets = opts.manifest.candidates.filter((c) => c.batch === opts.batch && roles.has(c.role) && (!opts.only || repoKey(c.repo) === repoKey(opts.only)));
  const stamp = () => new Date(deps.now()).toISOString();
  for (const candidate of targets) {
    const repo = candidate.repo;
    const rs = state2.repos[repo] ??= { repo, role: candidate.role, steps: {} };
    if (eligible.get(repo.toLowerCase()) !== true || opts.exclusion.has(repo)) {
      deps.log(`skip ${repo}: not eligible in the probe`);
      save();
      continue;
    }
    const dir = join16(opts.outDir, repoSlug(repo));
    mkdirSync8(dir, { recursive: true });
    const paths = { scan: join16(dir, "report.json"), rescan: join16(dir, "rescan.json"), review: join16(dir, "review.json") };
    let scored;
    if (deps.runScore) {
      waitForRateLimit(deps, opts.minRateRemaining ?? 500);
      deps.log(`score ${repo}`);
      const outcome2 = deps.runScore(repo, opts.asOf, join16(dir, "scored"), opts.force === true);
      const previous = rs.steps.score?.scores_sha256;
      const sha2 = outcome2.scored?.scoresSha256;
      rs.steps.score = { status: outcome2.status, wall_ms: outcome2.wallMs, cost_usd: outcome2.costUsd, ...sha2 ? { scores_sha256: sha2 } : {}, at: stamp(), ...outcome2.detail ? { detail: outcome2.detail.slice(-400) } : {} };
      if (sha2 !== void 0 && previous !== sha2) {
        delete rs.steps.scan;
        delete rs.steps.rescan;
      }
      scored = outcome2.status === "done" ? outcome2.scored : void 0;
      save();
      if (!scored) {
        deps.log(`skip scans for ${repo}: scoring is ${outcome2.status}`);
        rs.totals = totalsOf(rs);
        save();
        continue;
      }
    } else {
      rs.steps.score = { status: "unavailable", detail: "no model configured: pass --model, --pipeline-dir and --cap-usd", at: stamp() };
    }
    for (const step of opts.rescan === false ? ["scan"] : ["scan", "rescan"]) {
      if (!opts.force && rs.steps[step]?.status === "done" && existsSync12(paths[step])) continue;
      waitForRateLimit(deps, opts.minRateRemaining ?? 500);
      deps.log(`${step} ${repo}`);
      const started = deps.now();
      const result2 = deps.runScan(repo, opts.asOf, paths[step], scored, { stateDir: join16(dir, `${step}-state`), logPath: join16(dir, "logs", `${step}.log`) });
      const ok = result2.exitCode === 0 && existsSync12(paths[step]);
      rs.steps[step] = { status: ok ? "done" : "failed", wall_ms: deps.now() - started, exit_code: result2.exitCode, at: stamp(), ...ok ? {} : { detail: result2.stderrTail.slice(-400) } };
      save();
      if (!ok) break;
    }
    const pagePath = join16(dir, "report.html");
    const pageText = existsSync12(pagePath) ? htmlToText(readFileSync13(pagePath, "utf8")) : void 0;
    rs.steps.render = pageText === void 0 ? { status: "unavailable", detail: "no staged report.html saved", at: stamp() } : { status: "done", at: stamp() };
    if (rs.steps.scan?.status === "done") {
      const started = deps.now();
      const read = (p) => existsSync12(p) ? JSON.parse(readFileSync13(p, "utf8")) : void 0;
      const review = reviewExampleReport({
        report: read(paths.scan),
        rescan: read(paths.rescan),
        expectedRepo: repo,
        exclusion: opts.exclusion,
        expectedVersions: { scanner: opts.versions.scanner },
        ...pageText !== void 0 ? { pageText } : {},
        ...scored?.repoVisibility ? { repoVisibility: scored.repoVisibility } : {}
      });
      writeFileSync9(paths.review, `${JSON.stringify(review, null, 2)}
`);
      rs.steps.review = { status: "done", wall_ms: deps.now() - started, at: stamp() };
      rs.review = { passed: review.passed, borderline: review.borderline, borderline_reasons: review.borderline_reasons, failed: review.checks.filter((c) => !c.passed).map((c) => c.code) };
    }
    rs.totals = totalsOf(rs);
    save();
  }
  return state2;
}
var totalsOf = (rs) => ({
  wall_ms: Object.values(rs.steps).reduce((sum, step) => sum + (step.wall_ms ?? 0), 0),
  cost_usd: rs.steps.score?.cost_usd ?? 0
});
function waitForRateLimit(deps, minRemaining) {
  const limit = deps.rateLimit();
  if (!limit || limit.remaining >= minRemaining) return;
  const waitMs = Math.max(0, limit.resetAt - deps.now()) + 5e3;
  deps.log(`rate limit: ${limit.remaining} left, waiting ${Math.ceil(waitMs / 1e3)}s for the reset`);
  deps.sleep(waitMs);
}

// src/scored-report/cli.ts
import { execFileSync as execFileSync3, spawnSync as spawnSync2 } from "node:child_process";
import { appendFileSync, existsSync as existsSync13, mkdirSync as mkdirSync9, readFileSync as readFileSync14 } from "node:fs";
import { dirname as dirname3, join as join17, resolve as resolve7 } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs as parseArgs5 } from "node:util";

// src/example-reports/select.ts
var REPO3 = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
function parseExampleManifest(value, minReworked) {
  const m = value;
  const fail2 = (why) => {
    throw new Error(`example manifest: ${why}`);
  };
  if (!m || typeof m !== "object") fail2("not an object");
  if (typeof m.manifest_version !== "string") fail2("manifest_version missing");
  if (!Array.isArray(m.exclude_corpus_manifests) || m.exclude_corpus_manifests.length === 0)
    fail2("exclude_corpus_manifests must list at least one corpus manifest");
  if (!Number.isInteger(m.window_days) || m.window_days < 90) fail2("window_days must be an integer \u2265 90");
  if (!Number.isInteger(m.horizon_days) || m.horizon_days < 1) fail2("horizon_days must be a positive integer");
  const t = m.thresholds;
  if (!t || typeof t !== "object") fail2("thresholds missing");
  for (const key of ["min_merged_prs_per_year", "min_revert_prs_per_year"])
    if (!Number.isFinite(t[key]) || t[key] < 0) fail2(`thresholds.${key} must be a number \u2265 0`);
  for (const key of ["min_base_is_default_share", "min_pr_mapped_commit_share", "min_agent_share"])
    if (!Number.isFinite(t[key]) || t[key] < 0 || t[key] > 1) fail2(`thresholds.${key} must be in [0, 1]`);
  if (t.min_pr_number_in_subject_share !== void 0 && (!Number.isFinite(t.min_pr_number_in_subject_share) || t.min_pr_number_in_subject_share < 0 || t.min_pr_number_in_subject_share > 1))
    fail2("thresholds.min_pr_number_in_subject_share must be in [0, 1]");
  if (t.min_revert_prs_per_year < minReworked)
    fail2(`thresholds.min_revert_prs_per_year ${t.min_revert_prs_per_year} is below the report's retrospective floor ${minReworked}`);
  if (!Array.isArray(t.supported_conventions) || t.supported_conventions.length === 0) fail2("thresholds.supported_conventions missing");
  if (!Array.isArray(m.candidates) || m.candidates.length === 0) fail2("candidates missing");
  const seen = /* @__PURE__ */ new Set();
  for (const c of m.candidates) {
    if (typeof c?.repo !== "string" || !REPO3.test(c.repo)) fail2(`bad candidate repo ${JSON.stringify(c?.repo)}`);
    if (seen.has(repoKey(c.repo))) fail2(`duplicate candidate ${c.repo}`);
    seen.add(repoKey(c.repo));
    if (typeof c.batch !== "string" || !c.batch) fail2(`candidate ${c.repo} has no batch`);
    if (!["primary", "swap", "dry_run"].includes(c.role)) fail2(`candidate ${c.repo} has bad role ${JSON.stringify(c.role)}`);
  }
  return m;
}
var TrainingExclusion = class {
  repos = /* @__PURE__ */ new Set();
  hashes = /* @__PURE__ */ new Set();
  salt = null;
  addCorpusManifest(manifest) {
    for (const entry2 of [...manifest.repos ?? [], ...manifest.alternates ?? []]) this.repos.add(repoKey(entry2.repo));
    return this;
  }
  /** A private list: `{ salt, sha256: [...] }` built with `hashRepo`. */
  addHashedList(list) {
    if (typeof list?.salt !== "string" || !list.salt || !Array.isArray(list.sha256)) throw new Error("hashed exclusion list needs salt and sha256[]");
    if (this.salt !== null && this.salt !== list.salt) throw new Error("hashed exclusion lists must share one salt");
    this.salt = list.salt;
    for (const h of list.sha256) this.hashes.add(String(h).toLowerCase());
    return this;
  }
  get size() {
    return this.repos.size + this.hashes.size;
  }
  has(repo) {
    return this.hasCorpusRepo(repo) || this.hasHeldOutRepo(repo);
  }
  hasCorpusRepo(repo) {
    return this.repos.has(repoKey(repo));
  }
  get hasHoldoutList() {
    return this.hashes.size > 0;
  }
  hasHeldOutRepo(repo) {
    return this.salt !== null && this.hashes.has(hashRepo(this.salt, repo));
  }
};

// src/scored-report/cli.ts
var SCORED_REPORT_COMMANDS = ["report-scored"];
var STEP_TIMEOUT_MS = 6 * 60 * 60 * 1e3;
var REPORT_SCAN_MS_PER_PR = 3e4;
function appendStepLog(logPath, r) {
  mkdirSync9(dirname3(logPath), { recursive: true });
  appendFileSync(
    logPath,
    `--- ${(/* @__PURE__ */ new Date()).toISOString()} exit ${r.error ? "none" : r.status ?? "none"}
${r.stderr ?? ""}${r.error ? `did not finish: ${r.error.message}
` : ""}`
  );
}
function stepTimeoutMs(args) {
  if (args[0] !== "report") return STEP_TIMEOUT_MS;
  const maxPrs = Number(args[args.indexOf("--max-prs") + 1]);
  return args.includes("--max-prs") && Number.isInteger(maxPrs) && maxPrs > 0 ? Math.max(STEP_TIMEOUT_MS, maxPrs * REPORT_SCAN_MS_PER_PR) : STEP_TIMEOUT_MS;
}
var OPTIONS2 = {
  out: { type: "string" },
  model: { type: "string" },
  "pipeline-dir": { type: "string" },
  python: { type: "string" },
  "cap-usd": { type: "string" },
  consent: { type: "string" },
  "as-of": { type: "string" },
  "lookback-days": { type: "string" },
  "min-age-days": { type: "string" },
  "max-prs": { type: "string" },
  "exclude-corpus-manifest": { type: "string", multiple: true },
  "exclude-hashes": { type: "string" },
  force: { type: "boolean" },
  "no-report": { type: "boolean" }
};
function loadExclusionLists(manifests, hashes) {
  const exclusion = new TrainingExclusion();
  const args = [];
  const issues = [];
  for (const path4 of manifests) {
    const manifest = JSON.parse(readFileSync14(path4, "utf8"));
    exclusion.addCorpusManifest(manifest);
    if (typeof manifest.issue === "string") issues.push(manifest.issue);
    args.push("--exclude-corpus-manifest", path4);
  }
  if (hashes) {
    exclusion.addHashedList(
      JSON.parse(readFileSync14(hashes, "utf8"))
    );
    args.push("--exclude-hashes", hashes);
  }
  return { exclusion, args, issues };
}
var FINE_TUNED_EXCLUSION_ISSUE = "HOK-3627";
var tail = (text) => (text ?? "").split("\n").slice(-6).join("\n");
function defaultScoredReportDeps(input) {
  const cliPath = fileURLToPath(new URL("../cli.js", import.meta.url));
  const env = { ...input.env };
  if (!env.GITHUB_TOKEN) {
    try {
      env.GITHUB_TOKEN = execFileSync3("gh", ["auth", "token"], {
        encoding: "utf8"
      }).trim();
    } catch {
    }
  }
  const venv = join17(input.pipelineDir, "venv", "bin", "python");
  const python = input.python ?? (existsSync13(venv) ? venv : "python3");
  const spawn = (command, args, cwd, timeout = STEP_TIMEOUT_MS, logPath) => {
    const r = spawnSync2(command, [...args], {
      env,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      timeout,
      ...cwd ? { cwd } : {}
    });
    if (logPath) appendStepLog(logPath, r);
    if (r.error)
      return { exitCode: 1, stderrTail: `did not finish: ${r.error.message}` };
    return { exitCode: r.status ?? 1, stderrTail: tail(r.stderr) };
  };
  const gh = (args) => execFileSync3("gh", args, {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
  return {
    visibility: (repo) => gh(["api", `repos/${repo}`, "--jq", ".private"]) === "true" ? "private" : "public",
    countMergedPrs: (repo, from, until) => {
      const range = `${from.toISOString().slice(0, 19)}Z..${until.toISOString().slice(0, 19)}Z`;
      return Number(
        gh([
          "api",
          "graphql",
          "-f",
          "query=query($q:String!){search(query:$q,type:ISSUE,first:1){issueCount}}",
          "-f",
          `q=repo:${repo} is:pr is:merged merged:${range}`,
          "--jq",
          ".data.search.issueCount"
        ])
      );
    },
    runCli: (args, logPath) => spawn(
      process.execPath,
      [cliPath, ...args],
      void 0,
      stepTimeoutMs(args),
      logPath
    ),
    trainedOn: (repo, model) => {
      const r = spawnSync2(
        python,
        [
          join17(input.pipelineDir, "scripts", "arbiter", "rework_risk.py"),
          "overlap",
          "--model",
          model,
          "--repo",
          repo
        ],
        { env, encoding: "utf8", cwd: input.pipelineDir, timeout: 12e4 }
      );
      if (r.status !== 0)
        throw new Error(
          r.error?.message ?? tail(r.stderr) ?? "overlap check failed"
        );
      const result2 = JSON.parse(r.stdout);
      if (result2.repos !== 1)
        throw new Error("overlap check answered for another repository");
      return result2.trained_on > 0;
    },
    runScorer: (args, logPath) => spawn(
      python,
      [
        join17(input.pipelineDir, "scripts", "arbiter", "rework_risk.py"),
        "score",
        ...args
      ],
      input.pipelineDir,
      STEP_TIMEOUT_MS,
      logPath
    ),
    insideGitWorkTree: (dir) => spawnSync2("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], {
      encoding: "utf8"
    }).stdout?.trim() === "true",
    now: () => Date.now(),
    log: input.log
  };
}
function runScoredReportCli(command, argv, io) {
  const fail2 = (message) => {
    io.writeStderr(`error: ${message}
`);
    return { exitCode: 2 };
  };
  if (!SCORED_REPORT_COMMANDS.includes(command))
    return fail2(`unknown command ${command}`);
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs5({
      args: [...argv],
      options: OPTIONS2,
      strict: true,
      allowPositionals: true
    }));
  } catch (error) {
    return fail2(error.message);
  }
  const path4 = (key) => typeof values[key] === "string" ? resolve7(io.cwd, values[key]) : void 0;
  const repo = positionals[0];
  const outDir = path4("out");
  const model = path4("model");
  const pipelineDir = path4("pipeline-dir");
  if (positionals.length !== 1 || !repo || !outDir || !model || !pipelineDir || typeof values["cap-usd"] !== "string")
    return fail2(
      "report-scored needs <owner/name>, --out <dir>, --model <file>, --pipeline-dir <dir> and --cap-usd <dollars>"
    );
  if (!existsSync13(model))
    return fail2(
      "--model must point to the fine-tuned model's manifest or a fitted 0.2.0 file"
    );
  if (!existsSync13(join17(pipelineDir, "scripts", "arbiter", "rework_risk.py")))
    return fail2(
      "--pipeline-dir must be a hokusai-data-pipeline checkout with scripts/arbiter/rework_risk.py"
    );
  const whole = (key) => values[key] === void 0 ? void 0 : Number(values[key]);
  let lists;
  try {
    lists = loadExclusionLists(
      (values["exclude-corpus-manifest"] ?? []).map(
        (p) => resolve7(io.cwd, p)
      ),
      path4("exclude-hashes")
    );
  } catch (error) {
    return fail2(`unreadable exclusion list: ${error.message}`);
  }
  if (isFineTunedModel(model) && !lists.issues.includes(FINE_TUNED_EXCLUSION_ISSUE))
    return fail2(
      "membership_unverifiable: the fine-tuned model needs --exclude-corpus-manifest fixtures/arbiter/corpus/hok-3627-candidate-roster.json, which holds every repo it trained on or is held out for"
    );
  const consent = path4("consent");
  const lookbackDays = whole("lookback-days");
  const maxPrs = whole("max-prs");
  const minAgeDays = whole("min-age-days") ?? SCORED_REPORT_DEFAULTS.minAgeDays;
  try {
    const { exitCode, state: state2 } = runScoredReport(
      {
        repo,
        outDir,
        model,
        capUsd: Number(values["cap-usd"]),
        asOf: typeof values["as-of"] === "string" ? values["as-of"] : (/* @__PURE__ */ new Date()).toISOString(),
        exclusion: lists.exclusion,
        exclusionArgs: lists.args,
        ...lookbackDays !== void 0 ? { lookbackDays } : {},
        ...maxPrs !== void 0 ? { maxPrs } : {},
        minAgeDays,
        ...consent ? { consent } : {},
        force: values.force === true,
        report: values["no-report"] !== true
      },
      defaultScoredReportDeps({
        env: io.env,
        pipelineDir,
        ...typeof values.python === "string" ? { python: values.python } : {},
        log: (line) => io.writeStderr(`${line}
`)
      })
    );
    const failed = Object.entries(state2.steps).find(
      ([, step]) => step.status === "failed"
    );
    if (failed)
      io.writeStderr(
        `error: step ${failed[0]} failed${failed[1].detail ? `:
${failed[1].detail}` : ""}
full output: ${join17(scoredReportPaths(outDir, repo).logs, `${failed[0]}.log`)}
`
      );
    io.writeStdout(
      `${JSON.stringify({ repo: state2.repo, as_of: state2.as_of, lookback_days: state2.plan?.lookback_days ?? null, min_age_days: state2.plan?.min_age_days ?? 0, steps: Object.fromEntries(Object.entries(state2.steps).map(([name, step]) => [name, step.status])), scoring: state2.scoring, totals: state2.totals, report: exitCode === 0 && values["no-report"] !== true ? scoredReportPaths(outDir, repo).report : null })}
`
    );
    return { exitCode: exitCode === 0 ? 0 : exitCode === 2 ? 4 : 3 };
  } catch (error) {
    if (error instanceof ScoredReportRefusal)
      return fail2(`${error.code}: ${error.message}`);
    return fail2(error.message);
  }
}

// src/example-reports/cli.ts
var EXAMPLE_COMMANDS = ["example-review", "example-batch"];
var OPTIONS3 = {
  report: { type: "string" },
  rescan: { type: "string" },
  page: { type: "string" },
  consent: { type: "string" },
  "exclude-hashes": { type: "string" },
  repo: { type: "string" },
  manifest: { type: "string" },
  probe: { type: "string" },
  batch: { type: "string" },
  out: { type: "string" },
  "as-of": { type: "string" },
  roles: { type: "string" },
  force: { type: "boolean" },
  "no-rescan": { type: "boolean" },
  model: { type: "string" },
  "pipeline-dir": { type: "string" },
  "cap-usd": { type: "string" },
  python: { type: "string" },
  "lookback-days": { type: "string" },
  "min-age-days": { type: "string" },
  "max-prs": { type: "string" },
  "cap-usd-for": { type: "string", multiple: true }
};
var sha256File2 = (p) => createHash18("sha256").update(readFileSync15(p)).digest("hex");
var readJson = (p) => JSON.parse(readFileSync15(p, "utf8"));
var FINE_TUNED_EXCLUDE_CORPUS_MANIFEST = "fixtures/arbiter/corpus/hok-3627-candidate-roster.json";
var scoredByFineTuned = (report) => isExampleReportV2(report) && report.retrospective.heads.some((head2) => head2.artifact_format === FINE_TUNED_ARTIFACT_FORMAT);
function loadExclusion(manifest, manifestPath, fineTuned = false) {
  const ex = new TrainingExclusion();
  const rels = [...manifest.exclude_corpus_manifests, ...fineTuned && !manifest.exclude_corpus_manifests.includes(FINE_TUNED_EXCLUDE_CORPUS_MANIFEST) ? [FINE_TUNED_EXCLUDE_CORPUS_MANIFEST] : []];
  let root = dirname4(manifestPath);
  for (let i = 0; i < 6 && !rels.every((rel) => existsSync14(resolve8(root, rel))); i++) root = dirname4(root);
  const paths = rels.map((rel) => resolve8(root, rel));
  for (const path4 of paths) ex.addCorpusManifest(readJson(path4));
  return { exclusion: ex, paths };
}
function runExampleCli(command, argv, io) {
  if (!EXAMPLE_COMMANDS.includes(command)) {
    io.writeStderr(`error: unknown command ${command}; expected one of ${EXAMPLE_COMMANDS.join(", ")}
`);
    return { exitCode: 2 };
  }
  let values;
  let manifest;
  let manifestPath;
  try {
    ({ values } = parseArgs6({ args: [...argv], options: OPTIONS3, strict: true, allowPositionals: false }));
    if (typeof values.manifest !== "string") throw new Error(`${command} needs --manifest <example manifest>`);
    manifestPath = resolve8(io.cwd, values.manifest);
    manifest = parseExampleManifest(readJson(manifestPath), DEFAULT_REPORT_POLICY.min_reworked_for_retrospective);
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
  const path4 = (k) => typeof values[k] === "string" ? resolve8(io.cwd, values[k]) : void 0;
  const holdout = path4("exclude-hashes");
  const exclusionFor = (fineTuned) => {
    const loaded = loadExclusion(manifest, manifestPath, fineTuned);
    if (holdout) loaded.exclusion.addHashedList(readJson(holdout));
    return loaded;
  };
  if (command === "example-review") {
    const reportPath = path4("report");
    if (!reportPath || typeof values.repo !== "string") {
      io.writeStderr("error: example-review needs --report <json> and --repo <owner/name>\n");
      return { exitCode: 2 };
    }
    const rescanPath = path4("rescan");
    const pagePath = path4("page");
    const report = readJson(reportPath);
    const { exclusion: exclusion2 } = exclusionFor(scoredByFineTuned(report));
    const repoVisibility = isExampleReportV2(report) ? githubRepoVisibility(values.repo, io.env) : void 0;
    const consentPath = path4("consent");
    const result2 = reviewExampleReport({
      report,
      ...repoVisibility ? { repoVisibility } : {},
      ...consentPath ? { consentRecord: readFileSync15(consentPath, "utf8") } : {},
      expectedRepo: values.repo,
      exclusion: exclusion2,
      ...rescanPath ? { rescan: readJson(rescanPath) } : {},
      ...pagePath ? { pageText: htmlToText(readFileSync15(pagePath, "utf8")) } : {},
      expectedVersions: { scanner: SCAN_VERSION }
    });
    const out = `${JSON.stringify(result2, null, 2)}
`;
    const outPath = path4("out");
    if (outPath) writeFileSync10(outPath, out);
    else io.writeStdout(out);
    for (const c of result2.checks) io.writeStderr(`${c.passed ? "pass" : "FAIL"} ${c.code}${c.detail ? `: ${c.detail}` : ""}
`);
    io.writeStderr(`${result2.passed ? result2.borderline ? "PASSED (borderline: needs review)" : "PASSED" : "FAILED"}
`);
    return { exitCode: result2.passed ? 0 : 1 };
  }
  const probePath = path4("probe");
  const outDir = path4("out");
  if (!probePath || !outDir || typeof values.batch !== "string") {
    io.writeStderr("error: example-batch needs --probe <probe.json>, --batch <name> and --out <dir>\n");
    return { exitCode: 2 };
  }
  const probe = readJson(probePath);
  const asOf = typeof values["as-of"] === "string" ? new Date(values["as-of"]).toISOString() : probe.as_of;
  const cliPath = fileURLToPath2(new URL("../cli.js", import.meta.url));
  const modelPath = path4("model");
  const pipelineDir = path4("pipeline-dir");
  const scoringGiven = [modelPath, pipelineDir, values["cap-usd"]].filter((v) => v !== void 0).length;
  if (scoringGiven !== 0 && scoringGiven !== 3) {
    io.writeStderr("error: scoring needs --model, --pipeline-dir and --cap-usd together\n");
    return { exitCode: 2 };
  }
  const scoring = modelPath && pipelineDir ? { model: modelPath, pipelineDir, capUsd: Number(values["cap-usd"]) } : null;
  const { exclusion, paths: exclusionPaths } = exclusionFor(!!scoring && isFineTunedModel(scoring.model));
  const capFor = /* @__PURE__ */ new Map();
  for (const spec of values["cap-usd-for"] ?? []) {
    const match = /^([^=\s]+\/[^=\s]+)=(\d+(?:\.\d+)?)$/.exec(spec);
    if (!scoring || !match) {
      io.writeStderr(`error: --cap-usd-for takes owner/name=dollars and needs scoring options; got ${spec}
`);
      return { exitCode: 2 };
    }
    capFor.set(match[1].toLowerCase(), Number(match[2]));
  }
  const capOf = (repo) => capFor.get(repo.toLowerCase()) ?? scoring.capUsd;
  if (scoring && (!existsSync14(scoring.model) || !existsSync14(join18(scoring.pipelineDir, "scripts", "arbiter", "rework_risk.py")) || !Number.isFinite(scoring.capUsd) || scoring.capUsd < 0)) {
    io.writeStderr("error: --model must be the fitted model file, --pipeline-dir a hokusai-data-pipeline checkout, and --cap-usd a number of dollars\n");
    return { exitCode: 2 };
  }
  const whole = (key, fallback) => typeof values[key] === "string" ? Number(values[key]) : fallback;
  const lookbackDays = whole("lookback-days", SCORED_REPORT_DEFAULTS.lookbackDays);
  const maxPrs = whole("max-prs", SCORED_REPORT_DEFAULTS.maxPrs);
  const minAgeDays = whole("min-age-days", SCORED_REPORT_HORIZON_DAYS);
  if (!Number.isInteger(minAgeDays) || minAgeDays < 0 || minAgeDays >= lookbackDays) {
    io.writeStderr("error: --min-age-days must be a whole number of days, shorter than --lookback-days\n");
    return { exitCode: 2 };
  }
  const exclusionArgs = exclusionPaths.flatMap((p) => ["--exclude-corpus-manifest", p]);
  if (holdout) exclusionArgs.push("--exclude-hashes", holdout);
  const env = { ...io.env };
  if (!env.GITHUB_TOKEN) {
    try {
      env.GITHUB_TOKEN = execFileSync4("gh", ["auth", "token"], { encoding: "utf8" }).trim();
    } catch {
    }
  }
  const state2 = runExampleBatch(
    {
      manifest,
      probe,
      batch: values.batch,
      roles: typeof values.roles === "string" ? values.roles.split(",") : ["primary"],
      outDir,
      asOf,
      exclusion,
      versions: { scanner: SCAN_VERSION },
      runInfo: {
        scanner: { package: "@hokusai/scan", version: SCAN_VERSION },
        labeller_version: SCAN_CONTRACT.labellerVersion,
        normalization_version: SCAN_CONTRACT.normalizationVersion,
        report_policy: DEFAULT_REPORT_POLICY.policy_version,
        model: scoring ? {
          version: isFineTunedModel(scoring.model) ? String(readJson(scoring.model).model_version) : "rework-risk/0.2.0",
          file_sha256: sha256File2(scoring.model)
        } : null,
        label_definition: scoring ? SCORED_REPORT_TARGET : null,
        ...scoring ? { scoring: { cap_usd_per_repo: scoring.capUsd, ...capFor.size ? { cap_usd_for: Object.fromEntries(capFor) } : {}, lookback_days: lookbackDays, min_age_days: minAgeDays, max_prs: maxPrs } } : {},
        manifest_sha256: sha256File2(manifestPath),
        probe_sha256: sha256File2(probePath)
      },
      force: values.force === true,
      rescan: values["no-rescan"] !== true,
      ...typeof values.repo === "string" ? { only: values.repo } : {}
    },
    {
      // Example repos merge PRs into the default branch (the probe's base_is_default bar), so the scan runs in direct mode.
      // One large scan can spend most of an hour's REST budget, so scans wait out rate limits rather than lose their work.
      // A scored scan is the `report-scored` report step: same window, a checkpoint to resume from, and a limit that grows with the window.
      runScan: (repo, at3, outPath, scored, files) => {
        const args = scored ? scoredReportScanArgs({ repo, asOf: at3, lookbackDays: scored.lookbackDays, minAgeDays: scored.minAgeDays, maxPrs, scores: scored.scores, scoresSha256: scored.scoresSha256, exclusionArgs, out: outPath, ...files ? { stateDir: files.stateDir } : {} }) : ["report", repo, "--integration-mode", "direct", "--as-of", at3, "--out", outPath, "--no-state", "--wait-on-rate-limit"];
        const r = spawnSync3(process.execPath, [cliPath, ...args], { env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: stepTimeoutMs(args) });
        if (files) appendStepLog(files.logPath, r);
        if (r.error) return { exitCode: 1, stderrTail: `scan did not finish: ${r.error.message}` };
        return { exitCode: r.status ?? 1, stderrTail: (r.stderr ?? "").split("\n").slice(-5).join("\n") };
      },
      ...scoring ? {
        runScore: (repo, at3, dir, force) => {
          try {
            const { exitCode, state: scoredState } = runScoredReport(
              { repo, outDir: dir, asOf: at3, capUsd: capOf(repo), model: scoring.model, exclusion, exclusionArgs, lookbackDays, minAgeDays, maxPrs, report: false, force },
              defaultScoredReportDeps({ env, pipelineDir: scoring.pipelineDir, ...typeof values.python === "string" ? { python: values.python } : {}, log: (line) => io.writeStderr(`  ${line}
`) })
            );
            const failed = Object.entries(scoredState.steps).find(([, step]) => step.status !== "done");
            const base = { wallMs: scoredState.totals.wall_ms, costUsd: scoredState.totals.cost_usd };
            if (exitCode !== 0 || !scoredState.scoring || !scoredState.plan) return { ...base, status: exitCode === 2 ? "partial" : "failed", detail: failed ? `${failed[0]}: ${failed[1].detail ?? failed[1].status}` : "scoring did not finish" };
            return { ...base, status: "done", scored: { scores: scoredReportPaths(dir, repo).scores, scoresSha256: scoredState.scoring.scores_sha256, lookbackDays: scoredState.plan.lookback_days, minAgeDays: scoredState.plan.min_age_days ?? 0, repoVisibility: scoredState.plan.visibility } };
          } catch (error) {
            return { status: "failed", wallMs: 0, costUsd: 0, detail: error instanceof ScoredReportRefusal ? `${error.code}: ${error.message}` : error.message };
          }
        }
      } : {},
      rateLimit: () => {
        try {
          const raw = execFileSync4("gh", ["api", "rate_limit"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
          const r = JSON.parse(raw).resources;
          const tight = [r.core, r.graphql].sort((a, b) => a.remaining - b.remaining)[0];
          return { remaining: tight.remaining, resetAt: tight.reset * 1e3 };
        } catch {
          return null;
        }
      },
      sleep: (ms2) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms2),
      now: () => Date.now(),
      log: (line) => io.writeStderr(`${line}
`)
    }
  );
  const rows = Object.values(state2.repos).map((r) => {
    const t = (s) => s?.wall_ms === void 0 ? "\u2013" : `${Math.round(s.wall_ms / 1e3)}s`;
    const cost = r.steps.score?.cost_usd === void 0 ? "" : ` $${r.steps.score.cost_usd.toFixed(2)}`;
    return `| ${r.repo} | ${r.steps.scan?.status ?? "\u2013"} ${t(r.steps.scan)} | ${r.steps.rescan?.status ?? "\u2013"} ${t(r.steps.rescan)} | ${r.steps.score?.status ?? "\u2013"} ${t(r.steps.score)}${cost} | ${r.review ? r.review.passed ? r.review.borderline ? "pass (borderline)" : "pass" : `fail: ${r.review.failed.join(", ")}` : "\u2013"} |`;
  });
  io.writeStdout(["| repo | scan | rescan | score | review |", "|---|---|---|---|---|", ...rows].join("\n") + "\n");
  return { exitCode: 0 };
}
function githubRepoVisibility(repo, env) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split("/").some((part) => part === "." || part === ".."))
    throw new Error("expected a GitHub owner/name");
  const visibility = execFileSync4("gh", ["api", `repos/${repo}`, "--jq", ".visibility"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 3e4
  }).trim();
  if (visibility === "public") return "public";
  if (visibility === "private" || visibility === "internal") return "private";
  throw new Error(`GitHub visibility could not be verified for ${repo}`);
}

// src/example-reports/publish.ts
import { createHash as createHash19 } from "node:crypto";
import { readFileSync as readFileSync16, writeFileSync as writeFileSync11 } from "node:fs";
import { join as join19, resolve as resolve9 } from "node:path";
import { isDeepStrictEqual as isDeepStrictEqual2, parseArgs as parseArgs7 } from "node:util";
var DAY_MS9 = 24 * 60 * 60 * 1e3;
var SHA2564 = /^[a-f0-9]{64}$/;
var hash = (bytes) => createHash19("sha256").update(bytes).digest("hex");
var repoPattern = /^[\w.-]+\/[\w.-]+$/;
var validRepo = (repo) => repoPattern.test(repo) && repo.split("/").every((part) => part !== "." && part !== "..");
function parseOptOuts(value) {
  if (!Array.isArray(value))
    throw new Error(
      "the opt-out file must be a JSON array of GitHub owner/name strings"
    );
  return value.map((repo) => {
    if (typeof repo !== "string" || !validRepo(repo))
      throw new Error("invalid repository in opt-out list");
    return repo;
  });
}
function parseApprovals(value) {
  if (!Array.isArray(value))
    throw new Error("the approvals file must contain a JSON array");
  const seen = /* @__PURE__ */ new Set();
  return value.map((entry2) => {
    const a = entry2;
    if (!a || typeof a.repo !== "string" || !validRepo(a.repo) || typeof a.report_sha256 !== "string" || !SHA2564.test(a.report_sha256) || typeof a.page_sha256 !== "string" || !SHA2564.test(a.page_sha256) || typeof a.approved_by !== "string" || !a.approved_by.trim())
      throw new Error(
        "each approval needs repo, report_sha256, page_sha256 and approved_by"
      );
    if (seen.has(repoKey(a.repo)))
      throw new Error(`duplicate approval for ${a.repo}`);
    seen.add(repoKey(a.repo));
    return a;
  });
}
function refreshDue(asOf, clock, horizonDays) {
  const scanTime = Date.parse(asOf);
  return Number.isFinite(scanTime) && clock - scanTime >= horizonDays * DAY_MS9;
}
async function publishExamples(options, site) {
  const optedOut = new Set(options.optOuts.map(repoKey));
  const approvals = new Map(
    options.approvals.map((approval) => [repoKey(approval.repo), approval])
  );
  const outcomes = [];
  for (const repo of new Map(
    options.optOuts.map((repo2) => [repoKey(repo2), repo2])
  ).values()) {
    try {
      if (options.apply) await site.setVisibility(repo, "PRIVATE");
      outcomes.push({
        repo,
        status: options.apply ? "withdrawn" : "would_withdraw"
      });
    } catch (error) {
      outcomes.push({
        repo,
        status: "failed",
        detail: error.message
      });
    }
  }
  for (const repo of options.repos) {
    if (optedOut.has(repoKey(repo))) continue;
    try {
      if (!validRepo(repo))
        throw new Error("invalid repository in batch state");
      if (options.exclusion.has(repo))
        throw new Error(
          "example repository is in the training or held-out inventory"
        );
      const dir = join19(options.batchDir, repoSlug(repo));
      const read = (file) => readFileSync16(join19(dir, file), "utf8");
      const reportBytes = read("report.json");
      const report = JSON.parse(reportBytes);
      const valid = validateArbiterReportV2(report);
      if (!valid.ok)
        throw new Error("publication requires a valid scored v2 payload");
      const rescan = JSON.parse(read("rescan.json"));
      if (!site.repoIsPublic(repo))
        throw new Error(
          "example publication requires a public GitHub repository"
        );
      let page;
      if (options.capturePreviews) {
        const staged2 = await site.stagedReport(repo);
        if (!isDeepStrictEqual2(report, staged2.report))
          throw new Error("hosted payload differs from the batch report");
        page = staged2.page;
        writeFileSync11(join19(dir, "report.html"), page, { mode: 384 });
      } else page = read("report.html");
      const digest2 = {
        report_sha256: hash(reportBytes),
        page_sha256: hash(page)
      };
      const due = refreshDue(
        valid.value.scan.as_of,
        options.asOf,
        options.horizonDays
      );
      const review = (rendered) => reviewExampleReport({
        report,
        rescan,
        expectedRepo: repo,
        exclusion: options.exclusion,
        repoVisibility: "public",
        pageText: htmlToText(rendered)
      });
      const checked = review(page);
      if (!checked.passed)
        throw new Error(
          checked.checks.filter((check) => !check.passed).map((check) => check.code).join(", ")
        );
      const approval = approvals.get(repoKey(repo));
      const approved = approval?.report_sha256 === digest2.report_sha256 && approval?.page_sha256 === digest2.page_sha256;
      if (!options.apply) {
        outcomes.push({
          repo,
          status: approved ? "ready" : "needs_sign_off",
          ...digest2,
          refresh_due: due
        });
        continue;
      }
      if (!approved)
        throw new Error(
          "owner sign-off for the exact report and page is required"
        );
      const staged = await site.stagedReport(repo);
      if (!isDeepStrictEqual2(report, staged.report))
        throw new Error("hosted payload differs from the approved report");
      if (!review(staged.page).passed)
        throw new Error("hosted report page failed review");
      if (htmlToText(staged.page) !== htmlToText(page))
        throw new Error("hosted page text differs from the approved page");
      await site.setVisibility(repo, "PUBLIC");
      outcomes.push({ repo, status: "published", ...digest2, refresh_due: due });
    } catch (error) {
      outcomes.push({
        repo,
        status: "failed",
        detail: error.message
      });
    }
  }
  return outcomes;
}
function hostedPublicationSite(origin, cookie, csrf, fetcher = fetch) {
  const site = new URL(origin);
  if (site.protocol !== "https:" || site.username || site.password || site.pathname !== "/" || site.search || site.hash)
    throw new Error("--site must be an HTTPS origin");
  const repoPath = (repo) => {
    if (!validRepo(repo)) throw new Error("invalid repository");
    return repo.split("/").map(encodeURIComponent).join("/");
  };
  async function request(path4, options) {
    const response = await fetcher(new URL(path4, site), {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(3e4),
      headers: {
        ...options?.headers,
        Cookie: cookie,
        "Cache-Control": "no-cache"
      }
    });
    if (!response.ok)
      throw new Error(`hosted report returned HTTP ${response.status}`);
    return response;
  }
  return {
    async stagedReport(repo) {
      const path4 = repoPath(repo);
      const payload = await request(`/api/arbiter/reports/${path4}?preview=1`);
      const page = await request(`/r/${path4}?preview=1`);
      return { report: await payload.json(), page: await page.text() };
    },
    async setVisibility(repo, visibility) {
      const response = await request(
        `/api/arbiter/reports/${repoPath(repo)}/visibility`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify({ visibility })
        }
      );
      const body = await response.json();
      if (body.visibility !== visibility)
        throw new Error("site did not confirm the requested visibility");
    }
  };
}
async function runExamplePublishCli(argv, io) {
  try {
    const { values } = parseArgs7({
      args: [...argv],
      options: {
        manifest: { type: "string" },
        out: { type: "string" },
        site: { type: "string" },
        approvals: { type: "string" },
        "opt-outs": { type: "string" },
        "exclude-hashes": { type: "string" },
        "as-of": { type: "string" },
        apply: { type: "boolean" },
        "withdraw-only": { type: "boolean" },
        "refresh-plan": { type: "boolean" },
        "capture-previews": { type: "boolean" }
      }
    });
    const read = (path4) => JSON.parse(readFileSync16(resolve9(io.cwd, path4), "utf8"));
    if (!values.manifest || !values["opt-outs"] || !values.out && !values["withdraw-only"])
      throw new Error(
        "example-publish needs --manifest and --opt-outs, plus --out or --withdraw-only"
      );
    const manifestPath = resolve9(io.cwd, values.manifest);
    const manifest = parseExampleManifest(
      read(manifestPath),
      DEFAULT_REPORT_POLICY.min_reworked_for_retrospective
    );
    const { exclusion } = loadExclusion(manifest, manifestPath, true);
    if (values["exclude-hashes"])
      exclusion.addHashedList(
        read(values["exclude-hashes"])
      );
    const batchDir = resolve9(io.cwd, values.out ?? ".");
    const allowed = new Set(
      manifest.candidates.map(({ repo }) => repoKey(repo))
    );
    const batch = values["withdraw-only"] ? null : read(join19(batchDir, "batch-state.json"));
    const repos = batch ? Object.keys(batch.repos) : [];
    if (repos.some((repo) => !validRepo(repo) || !allowed.has(repoKey(repo))))
      throw new Error(
        "batch state contains a repository outside the example manifest"
      );
    const optOuts = parseOptOuts(read(values["opt-outs"]));
    if (optOuts.some((repo) => !allowed.has(repoKey(repo))))
      throw new Error(
        "opt-out list contains a repository outside the example manifest"
      );
    const asOf = values["as-of"] ? Date.parse(values["as-of"]) : Date.now();
    if (!Number.isFinite(asOf)) throw new Error("invalid --as-of");
    if (values["refresh-plan"]) {
      if (values.apply || values["withdraw-only"] || values["capture-previews"])
        throw new Error("--refresh-plan only lists due repositories");
      const excluded = new Set(optOuts.map(repoKey));
      const due = repos.filter((repo) => {
        if (excluded.has(repoKey(repo))) return false;
        const report = validateArbiterReportV2(
          read(join19(batchDir, repoSlug(repo), "report.json"))
        );
        if (!report.ok) throw new Error(`invalid refresh baseline for ${repo}`);
        return refreshDue(report.value.scan.as_of, asOf, manifest.horizon_days);
      });
      io.writeStdout(`${JSON.stringify(due, null, 2)}
`);
      return { exitCode: 0 };
    }
    const cookie = io.env.HOKUSAI_REPORT_SESSION_COOKIE;
    const csrf = io.env.HOKUSAI_REPORT_CSRF_TOKEN;
    if (values["capture-previews"] && (values.apply || values["withdraw-only"] || !values.site || !cookie))
      throw new Error(
        "--capture-previews is a dry run and needs --site and an authenticated session"
      );
    if (values.apply && (!values.site || !cookie || !csrf || !values.approvals && !values["withdraw-only"]))
      throw new Error(
        "--apply needs --site, an authenticated session and CSRF token, and --approvals unless withdrawing only"
      );
    const approvals = values.approvals ? parseApprovals(read(values.approvals)) : [];
    const outcomes = await publishExamples(
      {
        batchDir,
        exclusion,
        repos,
        optOuts,
        approvals,
        asOf,
        horizonDays: manifest.horizon_days,
        apply: values.apply === true,
        capturePreviews: values["capture-previews"] === true
      },
      {
        ...hostedPublicationSite(
          values.site ?? "https://hokus.ai",
          cookie ?? "",
          csrf ?? ""
        ),
        repoIsPublic: (repo) => githubRepoVisibility(repo, io.env) === "public"
      }
    );
    io.writeStdout(`${JSON.stringify(outcomes, null, 2)}
`);
    return {
      exitCode: outcomes.some((outcome2) => outcome2.status === "failed") ? 1 : 0
    };
  } catch (error) {
    io.writeStderr(`error: ${error.message}
`);
    return { exitCode: 2 };
  }
}

// src/orchestrate/github.ts
function createOfflineScanGitHubClient() {
  return {
    offline: true,
    async getRepo() {
      await Promise.resolve();
      return { defaultBranch: "", private: false };
    },
    async getPullRequest() {
      await Promise.resolve();
      return null;
    },
    async listPullCommits() {
      await Promise.resolve();
      return [];
    },
    async getCheckConclusion() {
      await Promise.resolve();
      return null;
    }
  };
}

// src/orchestrate/merge-evidence.ts
import { mkdtempSync as mkdtempSync2, rmSync as rmSync4 } from "node:fs";
import { tmpdir as tmpdir2 } from "node:os";
import { join as join20 } from "node:path";
import { spawnSync as spawnSync4 } from "node:child_process";
var TEXT_DESCRIPTOR_FIELDS = 3;
var DAY_MS10 = 864e5;
var corpusUntil = (to) => new Date(Math.floor(to.getTime() / DAY_MS10) * DAY_MS10 + DAY_MS10);
function unavailableMergeEvidence(prs) {
  return {
    rows: prs.map((pr2) => ({ ...pr2, agent_at_merge: "unknown", text_descriptor: { task_type: null, complexity: null, description_length_bucket: null }, values: Object.fromEntries(REWORK_RISK_FEATURE_MANIFEST.entries.map((entry2) => [entry2.name, null])) })),
    missing: { git: 0, github_history: 0, ci: 0, agent: 0, instrumentation: 0, landing_unavailable: prs.length * (REWORK_RISK_FEATURE_MANIFEST.entries.length + TEXT_DESCRIPTOR_FIELDS) }
  };
}
function landingCommits(runGit3, record) {
  const parents = runGit3(["rev-list", "--parents", "-n", "1", record.merge_sha]);
  if (parents.exitCode !== 0) return null;
  const parts = parents.stdout.trim().split(/\s+/);
  const mergeCommit = parts.length === 3;
  const head2 = mergeCommit ? parts[2] : record.merge_sha;
  if (!head2 || !/^[0-9a-f]{40}$/.test(head2)) return null;
  const list = runGit3(["log", ...record.landed_by === "rebase" ? ["--first-parent"] : [], "--format=%H%x00%an%x00%ae%x00%B%x00", `${record.base_sha}..${head2}`]);
  if (list.exitCode !== 0) return null;
  const fields = list.stdout.split("\0");
  const commits = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const oid = fields[i].trim();
    if (!/^[0-9a-f]{40}$/.test(oid)) return null;
    commits.push({ oid, author_name: fields[i + 1] || null, author_email: fields[i + 2] || null, author_login: null, message: fields[i + 3] });
  }
  return { commits, oids: new Set(commits.map((commit) => commit.oid)), ciHead: mergeCommit ? head2 : null, mergeCommit };
}
function rebaseMatches(repoDir, evidence3, commits) {
  if (!evidence3 || evidence3.commits.length === 0) return null;
  const patchIds = (oids) => {
    const ids = [];
    for (const oid of oids) {
      if (!/^[0-9a-f]{40}$/i.test(oid)) return null;
      const diff = spawnSync4("git", ["--no-lazy-fetch", "-C", repoDir, "show", "--format=", "--no-ext-diff", "--no-renames", "--binary", oid], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
      if (diff.status !== 0) return null;
      const patch = spawnSync4("git", ["patch-id", "--stable"], { input: diff.stdout, encoding: "utf8" });
      const id2 = patch.stdout?.trim().split(/\s+/)[0];
      if (patch.status !== 0 || !id2 || !/^[0-9a-f]{40}$/.test(id2)) return null;
      ids.push(id2);
    }
    return ids.sort();
  };
  const source = patchIds(evidence3.commits.map((commit) => commit.oid));
  const landed = patchIds(commits.map((commit) => commit.oid));
  if (!source || !landed) return null;
  return source.length === landed.length && source.every((id2, index) => id2 === landed[index]);
}
function discoverMergeAssociations(input) {
  const { target: target2, runGit: runGit3, graphql, from, to } = input;
  return enumerateCorpusRepo({ repo: `${target2.owner}/${target2.repo}`, branch: target2.integrationBranch, defaultBranchNames: [target2.integrationBranch], from, until: corpusUntil(to) }, { runGit: runGit3, graphql }).records.map((record) => ({ mergeSha: record.merge_sha, prNumber: record.pr_number }));
}
function collectMergeEvidence(input) {
  const { target: target2, runGit: runGit3, graphql } = input;
  const tip = runGit3(["rev-parse", "--verify", `${target2.integrationBranch}^{commit}`]);
  const sha2 = tip.stdout.trim();
  if (tip.exitCode !== 0 || !/^[0-9a-f]{40}$/.test(sha2)) throw new Error("Historical evidence: integration history unavailable");
  const repo = `${target2.owner}/${target2.repo}`;
  const prNumbers = new Set(input.prs.map((pr2) => pr2.pr_number));
  const records = enumerateCorpusRepo({ repo, branch: sha2, defaultBranchNames: [target2.integrationBranch], from: input.from, until: corpusUntil(input.to) }, { runGit: runGit3, graphql }).records.filter((record) => prNumbers.has(record.pr_number));
  const temp = mkdtempSync2(join20(tmpdir2(), "hokusai-evidence-"));
  try {
    const index = buildHistoryIndex(target2.repoDir, sha2, join20(temp, "index"), new Set(records.map((record) => record.merge_sha)));
    const missing = { git: 0, github_history: 0, ci: 0, agent: 0, instrumentation: 0, landing_unavailable: 0 };
    const rows = records.map((record) => {
      const evidence3 = input.capture ? input.capture(record.pr_number) : capturePrEvidence(repo, record.pr_number, graphql);
      const landed = landingCommits(runGit3, record);
      const mismatch = record.landed_by === "rebase" && landed !== null && rebaseMatches(target2.repoDir, evidence3, landed.commits) === false;
      const pinned = mismatch ? null : landed;
      const useLanded = pinned && !record.batched && record.landed_by !== "squash";
      const safeEvidence = evidence3 && useLanded ? { ...evidence3, commits: pinned.commits } : evidence3;
      const commitOids = !pinned || !evidence3 ? void 0 : useLanded ? pinned.oids : new Set(evidence3.commits.map((commit) => commit.oid));
      let ci2 = null;
      const ciHead = evidence3?.commits.at(-1)?.oid ?? pinned?.ciHead;
      if (pinned && ciHead && /^[0-9a-f]{40}$/i.test(ciHead)) {
        try {
          ci2 = input.captureCi ? input.captureCi(record.pr_number, ciHead) : captureCommitCi(repo, record.pr_number, ciHead, graphql);
        } catch {
        }
      }
      const authorEmails2 = evidence3 && pinned && record.author_login ? [...new Set(evidence3.commits.filter((commit) => commit.author_login === record.author_login && commit.author_email).map((commit) => commit.author_email))] : [];
      const git2 = pinned ? gitColumns({ index, gitDir: target2.repoDir, record, authorEmails: authorEmails2.length ? authorEmails2 : null }) : {};
      if (!authorEmails2.length) {
        git2["feature.author.repo_commits_prior"] = null;
        git2["feature.author.touched_file_commits_prior"] = null;
      }
      const extracted = extractPrFeatures({
        record,
        evidence: safeEvidence,
        ci: ci2,
        git: git2,
        historicalOnly: true,
        ...commitOids ? { mergedHeadCommitOids: commitOids } : {},
        landingMessage: record.batched ? null : index.landingMessages.get(record.merge_sha) ?? null
      });
      const values = { ...extracted.features, "segment.agent.exact_model": null };
      if (record.author_login === null || record.author_type === null) values["segment.agent.marked_by_account"] = null;
      if (record.author_login === null) values["segment.author.dependency_bot"] = null;
      if (evidence3?.head_ref == null) values["segment.agent.marked_by_branch"] = null;
      if (!pinned) {
        values["feature.shape.member_commits"] = null;
        values["feature.shape.diff_uncertain"] = mismatch ? true : null;
      }
      const title = evidence3 ? titleAt(evidence3, record.merged_at, true) : null;
      const body = evidence3 ? bodyAt(evidence3, record.merged_at, true) : null;
      const text = title !== null && body !== null ? `${title}

${body}` : void 0;
      const descriptor3 = text === void 0 ? {} : deriveTaskDescriptor({ taskText: text });
      const text_descriptor = { task_type: descriptor3.task_type ?? null, complexity: descriptor3.complexity ?? null, description_length_bucket: bucketDescription(text) };
      missing.github_history += Object.values(text_descriptor).filter((value) => value === null).length;
      const identityKnown = evidence3 !== null && record.author_login !== null && record.author_type !== null && evidence3.head_ref !== null;
      if (!identityKnown && values["feature.agent.marker_present"] === false) {
        values["feature.agent.marker_present"] = null;
        values["feature.agent.tool_family"] = null;
      }
      const marker = values["feature.agent.marker_present"];
      const agent_at_merge = marker === true ? "agent" : marker === false && identityKnown ? "not_agent_signal" : "unknown";
      for (const entry2 of REWORK_RISK_FEATURE_MANIFEST.entries) {
        if (values[entry2.name] !== null) continue;
        const reason = entry2.name.startsWith("segment.ci.") ? "ci" : entry2.name.startsWith("segment.provenance.") ? "instrumentation" : entry2.name.startsWith("feature.agent.") || entry2.name.startsWith("segment.agent.") ? "agent" : mismatch && entry2.as_of_source.startsWith("git_") ? "landing_unavailable" : entry2.as_of_source.startsWith("git_") ? "git" : "github_history";
        missing[reason]++;
      }
      return { pr_number: record.pr_number, merge_sha: record.merge_sha, agent_at_merge, text_descriptor, values };
    });
    const seen = new Set(rows.map((row) => row.pr_number));
    for (const pr2 of input.prs) if (!seen.has(pr2.pr_number)) {
      missing.landing_unavailable += REWORK_RISK_FEATURE_MANIFEST.entries.length + TEXT_DESCRIPTOR_FIELDS;
      rows.push({ ...pr2, agent_at_merge: "unknown", text_descriptor: { task_type: null, complexity: null, description_length_bucket: null }, values: Object.fromEntries(REWORK_RISK_FEATURE_MANIFEST.entries.map((entry2) => [entry2.name, null])) });
    }
    rows.sort((a, b) => a.pr_number - b.pr_number);
    return { rows, missing };
  } finally {
    rmSync4(temp, { recursive: true, force: true });
  }
}

// src/orchestrate/corrective-labels.ts
function collectCorrectiveLabels(input) {
  const { target: target2, runGit: runGit3, graphql } = input;
  const repo = `${target2.owner}/${target2.repo}`;
  const {
    schema_version: _schema,
    definition_version: _definition,
    ...envelope
  } = correctiveEnvelope(input.branchName, input.to, input.to);
  void _schema;
  void _definition;
  const records = enumerateCorpusRepo(
    {
      repo,
      branch: target2.integrationBranch,
      defaultBranchNames: [input.branchName],
      from: input.from,
      until: corpusUntil(input.to)
    },
    { runGit: runGit3, graphql }
  ).records;
  const wanted = new Set(
    input.prs.map((pr2) => `${pr2.pr_number}:${pr2.merge_sha}`)
  );
  const keyOf2 = (record) => `${record.pr_number}:${record.merge_sha}`;
  const originals = records.filter((record) => wanted.has(keyOf2(record)));
  const laterPrs = records.filter((record) => !wanted.has(keyOf2(record)));
  const crossReferences = prefetchCrossReferences(
    repo,
    originals.map((record) => record.pr_number),
    graphql
  );
  const issues = prefetchIssueMeta(
    repo,
    records.flatMap((record) => record.closing_issues),
    graphql
  );
  const result2 = correctiveCorpusRepo(
    {
      repo,
      branch: target2.integrationBranch,
      originals,
      laterPrs,
      from: input.from,
      asOf: input.to,
      crossReferences,
      issues,
      szz: input.szz,
      s2Rows: []
    },
    // The scan's pinned clock, so a re-scan gives the same envelope.
    {
      runGit: runGit3,
      now: () => input.to,
      ...input.onDiagnostic ? { onDiagnostic: input.onDiagnostic } : {}
    }
  );
  const covered = new Map(
    originals.map((record) => [keyOf2(record), record.pr_url])
  );
  const failed = new Set(result2.failedPairs);
  const unmeasured = new Set(
    result2.candidates.filter((candidate) => failed.has(candidate.candidate_id)).map((candidate) => candidate.original.pr_url)
  );
  for (const [key, url] of covered)
    if (unmeasured.has(url)) covered.delete(key);
  if (result2.szz.failed > 0) covered.clear();
  return { repairPairs: result2.repairPairs, covered, envelope };
}

// src/orchestrate/outcomes.ts
var DAY_MS11 = 864e5;
function collectOutcomes(input) {
  const { target: target2, runGit: runGit3, asOf } = input;
  const landedAt = /* @__PURE__ */ new Map();
  for (const { merge_sha } of input.prs) {
    const shown = runGit3(["show", "-s", "--format=%ct", merge_sha]);
    const at3 = Number(shown.stdout.trim()) * 1e3;
    if (shown.exitCode === 0 && at3 > 0) landedAt.set(merge_sha, at3);
  }
  const mature = input.prs.filter((pr2) => {
    const at3 = landedAt.get(pr2.merge_sha);
    return at3 !== void 0 && at3 + input.horizonDays * DAY_MS11 <= asOf.getTime();
  });
  const labels = mature.length ? collectCorrectiveLabels({
    target: target2,
    branchName: target2.integrationBranch,
    runGit: runGit3,
    graphql: input.graphql,
    from: new Date(Math.min(...mature.map((pr2) => landedAt.get(pr2.merge_sha))) - DAY_MS11),
    to: asOf,
    prs: mature,
    szz: admittedProxiesFor(input.definition).includes("szz"),
    ...input.onDiagnostic ? { onDiagnostic: input.onDiagnostic } : {}
  }) : null;
  return input.prs.map((pr2) => {
    const answer = (status, reworked2 = null, reasons2 = []) => ({
      repo: `${target2.owner}/${target2.repo}`,
      branch: target2.integrationBranch,
      pr_number: pr2.pr_number,
      merge_sha: pr2.merge_sha,
      status,
      reworked: reworked2,
      reasons: reasons2,
      definition: input.definition,
      horizon_days: input.horizonDays,
      labeller_version: CORRECTIVE_LABELLER_VERSION,
      as_of: asOf.toISOString()
    });
    if (landedAt.has(pr2.merge_sha) && !mature.includes(pr2)) return answer("immature");
    const prUrl = labels?.covered.get(`${pr2.pr_number}:${pr2.merge_sha}`);
    if (!labels || !prUrl) return answer("not_covered");
    const row = deriveCorrectiveLabel({
      prUrl,
      horizon_days: input.horizonDays,
      // Coverage stands in for the S2 label here, and only the verdict leaves this function.
      base_label_hash: "",
      base_label_present: true,
      repair_pairs: labels.repairPairs,
      envelope: { ...labels.envelope, definition_version: input.definition }
    });
    return answer("known", row.corrective, row.corrective ? row.reason_codes : []);
  });
}

// src/orchestrate/integration-branch.ts
var IntegrationBranchError = class extends Error {
  exitCode = 2;
  constructor(message) {
    super(message);
    this.name = "IntegrationBranchError";
  }
};
var MAIN_GUIDANCE = "integration branch resolves to main and no promotion branch was detected. Pass --integration-branch <ref>, or --integration-mode direct if PRs merge straight into main (S2 v1.1.0).";
var PR_MERGE = /^Merge pull request #(\d+) from [^/]+\/(.+)$/i;
var SQUASH2 = /\(#(\d+)\)\s*$/;
function resolveIntegrationBranch(evidence3) {
  const explicit = evidence3.explicitBranch?.trim();
  const explicitMode = evidence3.explicitMode ?? null;
  if (explicit) {
    if (explicit.toLowerCase() === "main" && explicitMode !== "direct") throw new IntegrationBranchError(MAIN_GUIDANCE);
    return { branch: explicit, mode: explicitMode ?? "promotion", detected: false, summary: "explicit integration branch" };
  }
  if (!evidence3.defaultBranch) throw new IntegrationBranchError("Repository default branch is missing.");
  if (evidence3.defaultBranch.toLowerCase() !== "main") return { branch: evidence3.defaultBranch, mode: explicitMode ?? "direct", detected: false, summary: "repository default branch" };
  if (explicitMode === "direct") return { branch: evidence3.defaultBranch, mode: "direct", detected: false, summary: "default branch, direct merge (explicit)" };
  const counts = /* @__PURE__ */ new Map();
  let promotions = 0;
  for (const subject of evidence3.recentFirstParentSubjects.slice(0, 200)) {
    let number = null;
    let ref3 = null;
    const merge = subject.match(PR_MERGE);
    const squash = subject.match(SQUASH2);
    if (merge) {
      number = Number(merge[1]);
      ref3 = merge[2];
    } else if (squash) {
      number = Number(squash[1]);
      ref3 = evidence3.headRefLookup(number);
    }
    if (!number || !ref3 || !ref3.includes("/")) continue;
    promotions++;
    counts.set(ref3, (counts.get(ref3) ?? 0) + 1);
  }
  const winner = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (winner && promotions > 0 && winner[1] / promotions >= 0.6 && evidence3.remoteBranchExists(winner[0])) {
    return { branch: winner[0], mode: "promotion", detected: true, summary: `detected ${winner[0]} in ${winner[1]}/${promotions} promotion merges` };
  }
  throw new IntegrationBranchError(MAIN_GUIDANCE);
}

// src/orchestrate/scan-report.ts
import * as fs3 from "node:fs";
import * as os from "node:os";
import * as path3 from "node:path";

// src/orchestrate/enumerate.ts
var EMPTY_TREE_SHA4 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
function enumerateWindow(options) {
  const { runGit: runGit3, branch, from, to, cursor = null, maxPrs = Number.MAX_SAFE_INTEGER } = options;
  const cutoff = Math.floor(from.getTime() / 1e3);
  const end = Math.floor(to.getTime() / 1e3);
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from.getTime() > to.getTime() || cutoff > end) throw new RangeError("Invalid merge window");
  let reset = false;
  let bootstrap2 = cursor === null;
  if (cursor !== null && !isAncestor(runGit3, cursor, branch)) {
    reset = true;
    bootstrap2 = true;
  }
  const fmt = "%H%x09%P%x09%ct%x09%s";
  const args = bootstrap2 ? ["log", "--first-parent", "--reverse", `--pretty=format:${fmt}`, ...cutoff > 0 ? [`--since=${from.toISOString()}`] : [], branch] : ["log", "--first-parent", "--reverse", `--pretty=format:${fmt}`, `${cursor}..${branch}`];
  const result2 = runGit3(args);
  if (result2.exitCode !== 0) throw new Error("Unable to enumerate integration branch history");
  const merges = [];
  for (const line of result2.stdout.split("\n")) {
    if (!line.trim()) continue;
    const [sha2, parentsText = "", epochText = "", ...subjectParts] = line.split("	");
    if (!sha2 || !/^[0-9a-f]{40}$/.test(sha2)) continue;
    const epoch = Number.parseInt(epochText, 10);
    if (!Number.isFinite(epoch) || epoch < cutoff || epoch > end) continue;
    const parents = parentsText.trim().split(/\s+/).filter(Boolean);
    const parentSha = parents[0] ?? EMPTY_TREE_SHA4;
    const subject = subjectParts.join("	");
    merges.push({ mergeSha: sha2, parentSha, mergedAtEpoch: epoch, prNumber: extractPrNumber(subject), headSha: parents[1] ?? sha2 });
  }
  const cap2 = Math.max(0, Math.floor(maxPrs));
  return { merges: cap2 < merges.length ? merges.slice(-cap2) : merges, cursorReset: reset };
}

// src/orchestrate/state.ts
import * as fs2 from "node:fs";
import * as path2 from "node:path";
import { createHash as createHash20 } from "node:crypto";
function scanConfigHash(config) {
  return createHash20("sha256").update(stableJson(config)).digest("hex");
}
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value;
    return `{${Object.keys(o).sort().map((key) => `${JSON.stringify(key)}:${stableJson(o[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function atomicWrite2(file, contents) {
  fs2.mkdirSync(path2.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    fs2.writeFileSync(temp, contents, { mode: 384 });
    fs2.renameSync(temp, file);
  } catch (error) {
    try {
      fs2.unlinkSync(temp);
    } catch {
    }
    throw error;
  }
}
function validHeader(value) {
  if (!value || typeof value !== "object") return false;
  const h = value;
  return h.state_version === 1 && ["scanner_version", "labeller_version", "normalization_version", "integration_branch"].every((key) => typeof h[key] === "string") && typeof h.config_hash === "string" && /^[0-9a-f]{64}$/.test(h.config_hash) && (h.last_seen_merge_sha === null || typeof h.last_seen_merge_sha === "string" && /^[0-9a-f]{40}$/.test(h.last_seen_merge_sha));
}
function validRow(value) {
  if (!value || typeof value !== "object") return false;
  const row = value;
  return exactKeys(row, ["merge_sha", "merged_at_epoch", "pr_number", "merged_at", "attribution", "features", "labels_by_horizon"]) && typeof row.merge_sha === "string" && /^[0-9a-f]{40}$/.test(row.merge_sha) && Number.isInteger(row.merged_at_epoch) && row.merged_at_epoch >= 0 && Number.isInteger(row.pr_number) && row.pr_number > 0 && typeof row.merged_at === "string" && validAttribution(row.attribution) && validateCandidateFeaturesV1(row.features).ok && validLabelsByHorizon(row.labels_by_horizon);
}
function object(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function exactKeys(value, keys) {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}
function validMethods(value) {
  return Array.isArray(value) && value.every((method) => typeof method === "string" && REPORT_ATTRIBUTION_METHODS.includes(method));
}
function validDimension(value, status, ids, evidence3 = false) {
  if (!object(value)) return false;
  const keys = evidence3 ? ["id", "confidence", "methods", "evidence"] : ids ? ["id", "confidence", "methods"] : ["status", "confidence", "methods"];
  return exactKeys(value, keys) && (ids ? typeof value.id === "string" || value.id === null : status.includes(value.status)) && (typeof value.confidence === "number" || value.confidence === null) && validMethods(value.methods) && (!evidence3 || value.evidence === "first_party_executed" || value.evidence === "heuristic" || value.evidence === null);
}
function validAttribution(value) {
  if (!object(value) || !exactKeys(value, ["agent", "harness", "exact_model"])) return false;
  return validDimension(value.agent, ["agent", "not_agent_signal", "unknown"], false) && validDimension(value.harness, [], true) && validDimension(value.exact_model, [], true, true);
}
function validLabel(value) {
  if (!object(value) || !exactKeys(value, ["horizon_days", "label_provenance", "outcome", "label_hash"]) || !HORIZONS.includes(value.horizon_days) || value.label_provenance !== "harvested" && value.label_provenance !== "owner_corrected" || typeof value.label_hash !== "string" || !/^[0-9a-f]{64}$/.test(value.label_hash) || !object(value.outcome)) return false;
  const outcome2 = value.outcome;
  return exactKeys(outcome2, ["survived", "survival_ratio", "reverted", "undone_by", "followup", "report_outcome", "reason_codes"]) && (typeof outcome2.survived === "boolean" || outcome2.survived === null) && (typeof outcome2.survival_ratio === "number" || outcome2.survival_ratio === null) && (typeof outcome2.reverted === "boolean" || outcome2.reverted === null) && (outcome2.undone_by === "human" || outcome2.undone_by === "agent" || outcome2.undone_by === null) && (typeof outcome2.followup === "boolean" || outcome2.followup === null) && ["survived", "followup", "substantially_rewritten", "reverted", null].includes(outcome2.report_outcome) && Array.isArray(outcome2.reason_codes) && outcome2.reason_codes.every((code) => typeof code === "string" && REASON_CODES.includes(code));
}
function validLabelsByHorizon(value) {
  return object(value) && Object.entries(value).every(([horizon3, label2]) => /^(14|30|60)$/.test(horizon3) && validLabel(label2) && String(label2.horizon_days) === horizon3);
}
function readScanState(dir, versions, isAncestor2) {
  const statePath = path2.join(dir, "state.json");
  const rowsPath = path2.join(dir, "prs.jsonl");
  if (!fs2.existsSync(statePath)) return { header: null, rows: [], invalidated: false };
  try {
    const header = JSON.parse(fs2.readFileSync(statePath, "utf8"));
    if (!validHeader(header)) throw new Error("invalid state header");
    const configHash = scanConfigHash(versions.config);
    const same = header.scanner_version === versions.scannerVersion && header.labeller_version === versions.labellerVersion && header.normalization_version === versions.normalizationVersion && header.integration_branch === versions.integrationBranch && header.config_hash === configHash;
    const ancestor = header.last_seen_merge_sha === null || isAncestor2(header.last_seen_merge_sha);
    if (!same || !ancestor) return { header: null, rows: [], invalidated: true };
    const rows = [];
    if (fs2.existsSync(rowsPath)) for (const line of fs2.readFileSync(rowsPath, "utf8").split("\n").filter(Boolean)) {
      const row = JSON.parse(line);
      if (!validRow(row)) throw new Error("invalid cache row");
      rows.push(row);
    }
    return { header, rows, invalidated: false };
  } catch {
    return { header: null, rows: [], invalidated: true };
  }
}
function writeScanState(dir, versions, lastSeenMergeSha, rows) {
  if (lastSeenMergeSha !== null && !/^[0-9a-f]{40}$/.test(lastSeenMergeSha)) throw new TypeError("Invalid merge cursor");
  if (!rows.every(validRow)) throw new TypeError("Invalid derived scan cache row");
  const header = { state_version: 1, scanner_version: versions.scannerVersion, labeller_version: versions.labellerVersion, normalization_version: versions.normalizationVersion, config_hash: scanConfigHash(versions.config), integration_branch: versions.integrationBranch, last_seen_merge_sha: lastSeenMergeSha };
  atomicWrite2(path2.join(dir, "prs.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""));
  atomicWrite2(path2.join(dir, "state.json"), `${JSON.stringify(header, null, 2)}
`);
}
function openScanProgress(dir, versions, baseMergeSha) {
  const headerPath = path2.join(dir, "progress.json");
  const rowsPath = path2.join(dir, "progress.jsonl");
  const header = { progress_version: 1, scanner_version: versions.scannerVersion, labeller_version: versions.labellerVersion, normalization_version: versions.normalizationVersion, config_hash: scanConfigHash(versions.config), integration_branch: versions.integrationBranch, base_merge_sha: baseMergeSha };
  const rows = [];
  let usable = false;
  try {
    if (fs2.existsSync(headerPath) && stableJson(JSON.parse(fs2.readFileSync(headerPath, "utf8"))) === stableJson(header)) {
      const lines = fs2.existsSync(rowsPath) ? fs2.readFileSync(rowsPath, "utf8").split("\n") : [];
      const complete = lines.slice(0, -1).filter(Boolean);
      for (const line of complete) {
        const row = JSON.parse(line);
        if (!validRow(row)) throw new Error("invalid progress row");
        rows.push(row);
      }
      if (lines.at(-1)) fs2.writeFileSync(rowsPath, complete.map((line) => `${line}
`).join(""), { mode: 384 });
      usable = true;
    }
  } catch {
    rows.length = 0;
  }
  if (!usable) {
    fs2.rmSync(rowsPath, { force: true });
    atomicWrite2(headerPath, `${JSON.stringify(header, null, 2)}
`);
  }
  return {
    rows,
    append(row) {
      if (!validRow(row)) throw new TypeError("Invalid derived scan cache row");
      fs2.appendFileSync(rowsPath, `${JSON.stringify(row)}
`, { mode: 384 });
    },
    clear() {
      fs2.rmSync(headerPath, { force: true });
      fs2.rmSync(rowsPath, { force: true });
    }
  };
}

// src/orchestrate/batched-github.ts
var PULL_BATCH_SIZE = 25;
function chunked(numbers, size, load) {
  const unique2 = [...new Set(numbers)].sort((a, b) => a - b);
  const chunkOf = /* @__PURE__ */ new Map();
  for (let i = 0; i < unique2.length; i += size) {
    const chunk = unique2.slice(i, i + size);
    for (const number of chunk) chunkOf.set(number, chunk);
  }
  const loaded = /* @__PURE__ */ new Set();
  const values = /* @__PURE__ */ new Map();
  return (number) => {
    const chunk = chunkOf.get(number);
    if (chunk && !loaded.has(chunk)) {
      loaded.add(chunk);
      try {
        for (const [key, value] of load(chunk)) values.set(key, value);
      } catch {
      }
    }
    return values.get(number);
  };
}
var PULL_FIELDS = "number title body author{ login __typename } headRefName headRefOid mergedAt labels(first:100){ pageInfo{ hasNextPage } nodes{ name } } commits(first:100){ pageInfo{ hasNextPage } nodes{ commit{ message } } }";
function toScanPull(raw, number) {
  if (!raw || raw.number !== number || typeof raw.title !== "string" || raw.body !== null && typeof raw.body !== "string") return null;
  if (typeof raw.headRefName !== "string" || !raw.headRefName || typeof raw.headRefOid !== "string" || !raw.headRefOid || raw.mergedAt !== null && typeof raw.mergedAt !== "string") return null;
  if (!raw.author || typeof raw.author.login !== "string" || typeof raw.author.__typename !== "string") return null;
  if (!raw.labels || raw.labels.pageInfo?.hasNextPage !== false || !Array.isArray(raw.labels.nodes)) return null;
  const isBot2 = raw.author.__typename === "Bot";
  const pull = {
    number,
    title: raw.title,
    body: raw.body || null,
    authorLogin: isBot2 && !/\[bot\]$/i.test(raw.author.login) ? `${raw.author.login}[bot]` : raw.author.login,
    authorType: raw.author.__typename,
    headRef: raw.headRefName,
    headSha: raw.headRefOid,
    labels: raw.labels.nodes.flatMap((label2) => typeof label2?.name === "string" ? [label2.name] : []),
    mergedAt: raw.mergedAt
  };
  const complete = raw.commits?.pageInfo?.hasNextPage === false && Array.isArray(raw.commits.nodes) && raw.commits.nodes.every((node) => typeof node?.commit?.message === "string");
  const commits = complete ? raw.commits.nodes.flatMap((node) => node.commit.message ? [node.commit.message] : []) : null;
  return { pull, commits };
}
function batchedScanGitHubClient(live, repo, numbers) {
  const graphql = live.graphql;
  if (!graphql || live.offline) return live;
  const [owner, name] = repo.split("/");
  const lookup = chunked(numbers, PULL_BATCH_SIZE, (chunk) => {
    const fields = chunk.map((number) => `pr${number}: pullRequest(number:${number}){ ${PULL_FIELDS} }`).join("\n");
    const data = graphql(`query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ ${fields} } }`, { owner, name });
    const out = /* @__PURE__ */ new Map();
    for (const number of chunk) {
      const found = toScanPull(data?.repository?.[`pr${number}`], number);
      if (found) out.set(number, found);
    }
    return out;
  });
  return {
    ...live,
    async getPullRequest(number) {
      return lookup(number)?.pull ?? live.getPullRequest(number);
    },
    async listPullCommits(number) {
      return lookup(number)?.commits ?? live.listPullCommits(number);
    }
  };
}
function batchedLabellerGitHubClient(live, repo, numbers, graphql) {
  const lookup = chunked(numbers, CROSS_REFERENCE_BATCH, (chunk) => {
    const found = prefetchCrossReferences(repo, chunk, graphql);
    return new Map([...found].map(([number, refs]) => [number, refs.map((ref3) => ({ createdAtEpoch: ref3.createdAtEpoch, url: ref3.url, sourceAuthorLogin: ref3.sourceAuthorLogin ?? null, sourceAuthorType: ref3.sourceAuthorType ?? null }))]));
  });
  return { ...live, listCrossReferences: (prNumber) => lookup(prNumber) ?? live.listCrossReferences(prNumber) };
}
function batchedEvidenceCapture(repo, numbers, graphql) {
  const unique2 = [...new Set(numbers)].sort((a, b) => a - b);
  const evidence3 = chunked(unique2, EVIDENCE_BATCH_SIZE, (chunk) => capturePrEvidenceBatch(repo, chunk, graphql));
  const capture = (number) => {
    const found = evidence3(number);
    return found === void 0 ? capturePrEvidence(repo, number, graphql) : found;
  };
  const ci2 = /* @__PURE__ */ new Map();
  const asked = /* @__PURE__ */ new Set();
  return {
    capture,
    captureCi(number, sha2) {
      const key = `${number}:${sha2}`;
      if (!ci2.has(key) && !asked.has(number)) {
        const start = unique2.indexOf(number);
        const chunk = start < 0 ? [] : unique2.slice(start, start + EVIDENCE_BATCH_SIZE).filter((n) => n !== number && !asked.has(n));
        const items = [{ number, sha: sha2 }, ...chunk.flatMap((n) => {
          const head2 = capture(n)?.commits.at(-1)?.oid;
          return head2 ? [{ number: n, sha: head2 }] : [];
        })];
        for (const item of items) asked.add(item.number);
        for (const [k, value] of captureCommitCiBatch(repo, items, graphql)) ci2.set(k, value);
      }
      return ci2.has(key) ? ci2.get(key) : captureCommitCi(repo, number, sha2, graphql);
    }
  };
}

// src/orchestrate/scan-report.ts
var isScoresPin = (pin) => "scores" in pin;
var RetrospectiveUnavailableError = class extends Error {
  constructor(reasons2, failedChecks) {
    super(`The pinned retrospective artifact cannot be used: ${failedChecks.join(", ")}`);
    this.reasons = reasons2;
    this.failedChecks = failedChecks;
    this.name = "RetrospectiveUnavailableError";
  }
  reasons;
  failedChecks;
};
function retrospectiveStateConfig(head2, scoresSha256 = null) {
  return {
    results: "retrospective-results/2",
    ...scoresSha256 ? { scores_sha256: scoresSha256 } : {},
    artifact_sha256: head2.artifact_sha256,
    feature_contract: `${head2.feature_contract.id}/${head2.feature_contract.version}`,
    target: head2.target,
    horizon_days: head2.horizon_days,
    split: head2.training.split,
    split_manifest_sha256: head2.training.split_manifest_sha256,
    dataset_version: head2.training.dataset_version,
    dataset_sha256: head2.training.dataset_sha256,
    corrective_labeller: CORRECTIVE_LABELLER_VERSION
  };
}
var ScanStageFailureError = class extends Error {
  constructor() {
    super("STAGE_FAILURE_THRESHOLD");
    this.name = "ScanStageFailureError";
  }
};
async function runReportScan(target2, deps, options) {
  const now = deps.now();
  const maxLookback = options.maxLookbackDays ?? 730;
  const requested = options.lookbackDays ?? 180;
  const lookbackDays = Math.max(1, Math.min(requested, maxLookback));
  if (requested > maxLookback) deps.onDiagnostic?.(`warn: lookback clamped to ${maxLookback} days`);
  const maxPrs = options.maxPrs ?? 500;
  const from = new Date(now.getTime() - lookbackDays * 864e5);
  const windowTo = new Date(now.getTime() - Math.max(0, options.minAgeDays ?? 0) * 864e5);
  let scorer = null;
  const pin = options.retrospective?.pin ?? null;
  if (pin && isScoresPin(pin)) {
    const loaded = loadPrecomputedScores({
      scores: pin.scores,
      expected: { scores_sha256: pin.scores_sha256, target: pin.target, horizon_days: pin.horizon_days },
      repo: `${target2.owner}/${target2.repo}`,
      membership: pin.membership
    });
    if (loaded.status !== "ok") throw new RetrospectiveUnavailableError(loaded.reasons, loaded.failed_checks);
    if (!(options.horizons ?? [14, 30, 60]).includes(loaded.head.horizon_days)) throw new RetrospectiveUnavailableError(["target_not_supported"], ["horizon_mismatch"]);
    scorer = loaded;
  } else if (pin) {
    const repository = await deps.github.getRepo();
    const loaded = loadRetrospectiveScorer({
      artifact: pin.artifact,
      splitManifest: pin.splitManifest,
      expected: { artifact_sha256: pin.artifact_sha256, target: pin.target, horizon_days: pin.horizon_days },
      repo: { database_id: repository.databaseId ?? null }
    });
    if (loaded.status !== "ok") throw new RetrospectiveUnavailableError(loaded.reasons, loaded.failed_checks);
    if (!(options.horizons ?? [14, 30, 60]).includes(loaded.head.horizon_days)) throw new RetrospectiveUnavailableError(["target_not_supported"], ["horizon_mismatch"]);
    scorer = loaded;
  }
  let evidenceTarget = target2;
  const bySha = /* @__PURE__ */ new Map();
  const byPr = /* @__PURE__ */ new Map();
  const ambiguous = /* @__PURE__ */ new Set();
  if (deps.github.graphql) {
    try {
      const tip = deps.runGit(["rev-parse", "--verify", `${target2.integrationBranch}^{commit}`]);
      const sha2 = tip.stdout.trim();
      if (tip.exitCode !== 0 || !/^[0-9a-f]{40}$/.test(sha2)) throw new Error();
      evidenceTarget = { ...target2, integrationBranch: sha2 };
      for (const item of discoverMergeAssociations({ target: evidenceTarget, runGit: deps.runGit, graphql: deps.github.graphql, from, to: now })) {
        if (bySha.has(item.mergeSha) && bySha.get(item.mergeSha) !== item.prNumber) ambiguous.add(item.mergeSha);
        else bySha.set(item.mergeSha, item.prNumber);
        byPr.set(item.prNumber, item.mergeSha);
      }
    } catch (error) {
      if (error instanceof ScanUpstreamError) throw error;
      throw new Error("Unable to discover historical PR landings");
    }
  }
  const associate = (merge) => {
    const mapped = ambiguous.has(merge.mergeSha) ? void 0 : bySha.get(merge.mergeSha);
    if (mapped !== void 0) return { ...merge, prNumber: mapped };
    if (merge.prNumber !== null && byPr.has(merge.prNumber) && byPr.get(merge.prNumber) !== merge.mergeSha) return { ...merge, prNumber: null };
    return merge;
  };
  const stateVersions = { scannerVersion: options.scannerVersion, labellerVersion: SCAN_CONTRACT.labellerVersion, normalizationVersion: SCAN_CONTRACT.normalizationVersion, integrationBranch: target2.integrationBranch, config: { horizons: options.horizons ?? [14, 30, 60], attributionConfig: options.attributionConfig ?? {}, staticAnalysis: options.staticAnalysis ?? "off", features: ["candidate_features/v1", "historical-evidence/v1"], ...scorer ? { retrospective: retrospectiveStateConfig(scorer.head, pin && isScoresPin(pin) ? pin.scores_sha256 : null) } : {} } };
  const cached = options.stateDir ? readScanState(options.stateDir, stateVersions, (sha2) => isAncestor(deps.runGit, sha2, target2.integrationBranch)) : null;
  if (cached?.invalidated) deps.onDiagnostic?.("info: incremental cache invalidated; performing a full rescan");
  const enumerated = enumerateWindow({ runGit: deps.runGit, branch: evidenceTarget.integrationBranch, from, to: windowTo, cursor: cached?.header?.last_seen_merge_sha ?? null });
  let merges = enumerated.merges.map(associate);
  const numbered = merges.filter((merge) => merge.prNumber !== null);
  if (numbered.length > maxPrs) {
    merges = numbered.slice(-maxPrs);
    deps.onDiagnostic?.(`warn: capped report at newest ${maxPrs} PRs`);
  }
  const allLocal = enumerateWindow({ runGit: deps.runGit, branch: evidenceTarget.integrationBranch, from: /* @__PURE__ */ new Date(0), to: now }).merges.map(associate);
  const reportMergeShas = new Set(allLocal.filter((merge) => merge.prNumber !== null && merge.mergedAtEpoch >= Math.floor(from.getTime() / 1e3) && merge.mergedAtEpoch <= Math.floor(windowTo.getTime() / 1e3)).slice(-maxPrs).map((merge) => merge.mergeSha));
  merges = merges.filter((merge) => reportMergeShas.has(merge.mergeSha));
  const config = resolveAttributionConfig(options.attributionConfig);
  const reportRows = /* @__PURE__ */ new Map();
  for (const row of cached?.rows ?? []) if (reportMergeShas.has(row.merge_sha)) {
    reportRows.set(row.merge_sha, { pr_number: row.pr_number, merged_at: row.merged_at, attribution: row.attribution, features: row.features, labels: Object.values(row.labels_by_horizon), cost: null, prediction: null });
  }
  const cachedBySha = new Map((cached?.rows ?? []).map((row) => [row.merge_sha, row]));
  const progress = options.stateDir ? openScanProgress(options.stateDir, stateVersions, cached?.header?.last_seen_merge_sha ?? null) : null;
  const inProgress = /* @__PURE__ */ new Set();
  for (const row of progress?.rows ?? []) {
    inProgress.add(row.merge_sha);
    if (!cachedBySha.has(row.merge_sha)) cachedBySha.set(row.merge_sha, row);
  }
  if (inProgress.size) deps.onDiagnostic?.(`info: resuming an interrupted scan; ${inProgress.size} PRs already done`);
  const stateBySha = new Map((cached?.rows ?? []).map((row) => [row.merge_sha, row]));
  const horizons = options.horizons ?? [14, 30, 60];
  const label2 = deps.label ?? labelMergedPr;
  const labellerTarget = { owner: target2.owner, repo: target2.repo, repoDir: target2.repoDir, integrationBranch: target2.integrationBranch, integrationMode: target2.integrationMode };
  const refs = allLocal.flatMap((merge) => merge.prNumber === null ? [] : [{
    prNumber: merge.prNumber,
    prUrl: `https://github.com/${target2.owner}/${target2.repo}/pull/${merge.prNumber}`,
    mergeSha: merge.mergeSha,
    parentSha: merge.parentSha,
    headSha: merge.headSha,
    mergedAtEpoch: merge.mergedAtEpoch,
    subject: `#${merge.prNumber}`
  }]);
  const refBySha = new Map(refs.map((ref3) => [ref3.mergeSha, ref3]));
  const repoName = `${target2.owner}/${target2.repo}`;
  const batchGraphql = deps.github.offline ? void 0 : deps.github.graphql;
  const github = batchedScanGitHubClient(deps.github, repoName, merges.flatMap((merge) => merge.prNumber === null || cachedBySha.has(merge.mergeSha) ? [] : [merge.prNumber]));
  const labeller = batchGraphql ? { ...deps.labeller, github: batchedLabellerGitHubClient(deps.labeller.github, repoName, refs.map((ref3) => ref3.prNumber), batchGraphql) } : deps.labeller;
  let failedPrs = 0;
  const attemptedPrs = merges.filter((merge) => merge.prNumber !== null).length;
  for (const merge of merges) {
    if (merge.prNumber === null) {
      deps.onDiagnostic?.("info: skipped commit without a PR number");
      continue;
    }
    try {
      const previous = cachedBySha.get(merge.mergeSha);
      let prNumber = merge.prNumber;
      let mergedAt;
      let attribution;
      let features;
      if (previous) {
        prNumber = previous.pr_number;
        mergedAt = previous.merged_at;
        attribution = previous.attribution;
        features = previous.features;
      } else {
        const apiPr = await github.getPullRequest(merge.prNumber);
        if (!apiPr && !deps.github.offline) {
          deps.onDiagnostic?.(`warn: GitHub could not find PR #${merge.prNumber}; skipped`);
          continue;
        }
        const pr2 = apiPr ?? { number: merge.prNumber, title: "", body: null, authorLogin: null, authorType: null, headRef: "", headSha: merge.headSha, labels: [], mergedAt: new Date(merge.mergedAtEpoch * 1e3).toISOString() };
        const commits = deps.github.offline ? deps.runGit(["log", "--format=%B", `${merge.parentSha}..${merge.mergeSha}`]).stdout.split("\n\n").filter(Boolean) : await github.listPullCommits(pr2.number);
        mergedAt = pr2.mergedAt ?? new Date(merge.mergedAtEpoch * 1e3).toISOString();
        attribution = toReportAttribution(attributePullRequest({ ...pr2, mergedAt, commitMessages: commits }, config));
        if (deps.extract) {
          features = deps.extract({ ...merge, prNumber: merge.prNumber }, { taskText: `${pr2.title}

${pr2.body ?? ""}` });
        } else if (options.staticAnalysis === "off") {
          features = extractCandidateFeatures({
            checkoutDir: target2.repoDir,
            prNumber: pr2.number,
            baseRef: merge.parentSha,
            headRef: merge.mergeSha,
            offline: true,
            staticFeatures: NULL_STATIC_FEATURES,
            contract: { taskText: `${pr2.title}

${pr2.body ?? ""}` }
          });
        } else {
          const checkoutParent = fs3.mkdtempSync(path3.join(os.tmpdir(), "hokusai-scan-report-"));
          const checkoutDir = path3.join(checkoutParent, "checkout");
          try {
            const add2 = deps.runGit(["worktree", "add", "--detach", "--no-checkout", checkoutDir, merge.mergeSha]);
            if (add2.exitCode !== 0) throw new Error("Unable to prepare PR checkout");
            for (const args of [["-C", checkoutDir, "update-ref", "HEAD", merge.mergeSha], ["-C", checkoutDir, "checkout", "-f"]]) {
              if (deps.runGit(args).exitCode !== 0) throw new Error("Unable to check out PR merge");
            }
            features = extractCandidateFeatures({
              checkoutDir,
              prNumber: pr2.number,
              baseRef: merge.parentSha,
              offline: true,
              contract: { taskText: `${pr2.title}

${pr2.body ?? ""}` }
            });
          } finally {
            deps.runGit(["worktree", "remove", "--force", checkoutDir]);
            fs3.rmSync(checkoutParent, { recursive: true, force: true });
          }
        }
      }
      const ref3 = refBySha.get(merge.mergeSha);
      const labelCache = previous?.labels_by_horizon ?? {};
      const labelsByHorizon = /* @__PURE__ */ new Map();
      for (const horizon3 of horizons) {
        const old = labelCache[String(horizon3)];
        const matured = merge.mergedAtEpoch + horizon3 * 86400 <= Math.floor(now.getTime() / 1e3);
        if (old && matured && !old.outcome.reason_codes.includes("missing_horizon")) labelsByHorizon.set(horizon3, old);
      }
      if (horizons.some((horizon3) => !labelsByHorizon.has(horizon3))) {
        const fresh = label2(labellerTarget, labeller, ref3, { horizons, allMergedPrs: refs }).map(projectSurvivalLabel);
        for (const item of fresh) {
          const old = labelCache[String(item.horizon_days)];
          const matured = merge.mergedAtEpoch + item.horizon_days * 86400 <= Math.floor(now.getTime() / 1e3);
          labelsByHorizon.set(item.horizon_days, old && matured && !old.outcome.reason_codes.includes("missing_horizon") ? old : item);
        }
      }
      const labels = horizons.map((horizon3) => labelsByHorizon.get(horizon3)).filter((item) => !!item);
      const reportRow = { pr_number: prNumber, merged_at: mergedAt, attribution, features, labels, cost: null, prediction: null };
      reportRows.set(merge.mergeSha, reportRow);
      const stateRow = { merge_sha: merge.mergeSha, merged_at_epoch: merge.mergedAtEpoch, pr_number: prNumber, merged_at: mergedAt, attribution, features, labels_by_horizon: Object.fromEntries(labels.map((item) => [String(item.horizon_days), item])) };
      stateBySha.set(merge.mergeSha, stateRow);
      if (progress && !inProgress.has(merge.mergeSha)) {
        progress.append(stateRow);
        inProgress.add(merge.mergeSha);
      }
    } catch (error) {
      if (error instanceof ScanUpstreamError) throw error;
      failedPrs++;
      deps.onDiagnostic?.(`error: failed to process PR #${merge.prNumber}`);
    }
  }
  const processedShas = new Set(merges.map((merge) => merge.mergeSha));
  for (const previous of cached?.rows ?? []) {
    if (processedShas.has(previous.merge_sha) || !reportMergeShas.has(previous.merge_sha)) continue;
    const ref3 = refBySha.get(previous.merge_sha);
    if (!ref3) continue;
    const labelsByHorizon = /* @__PURE__ */ new Map();
    for (const horizon3 of horizons) {
      const old = previous.labels_by_horizon[String(horizon3)];
      const matured = previous.merged_at_epoch + horizon3 * 86400 <= Math.floor(now.getTime() / 1e3);
      if (old && matured && !old.outcome.reason_codes.includes("missing_horizon")) labelsByHorizon.set(horizon3, old);
    }
    if (horizons.some((horizon3) => !labelsByHorizon.has(horizon3))) {
      const fresh = label2(labellerTarget, labeller, ref3, { horizons, allMergedPrs: refs }).map(projectSurvivalLabel);
      for (const item of fresh) {
        const old = previous.labels_by_horizon[String(item.horizon_days)];
        const matured = previous.merged_at_epoch + item.horizon_days * 86400 <= Math.floor(now.getTime() / 1e3);
        labelsByHorizon.set(item.horizon_days, old && matured && !old.outcome.reason_codes.includes("missing_horizon") ? old : item);
      }
    }
    const labels = horizons.map((horizon3) => labelsByHorizon.get(horizon3)).filter((item) => !!item);
    const reportRow = { pr_number: previous.pr_number, merged_at: previous.merged_at, attribution: previous.attribution, features: previous.features, labels, cost: null, prediction: null };
    reportRows.set(previous.merge_sha, reportRow);
    stateBySha.set(previous.merge_sha, { ...previous, labels_by_horizon: Object.fromEntries(labels.map((item) => [String(item.horizon_days), item])) });
  }
  if (attemptedPrs > 0 && failedPrs / attemptedPrs > 0.1) throw new ScanStageFailureError();
  const rows = [...reportRows.values()];
  let evidence3 = unavailableMergeEvidence([]);
  if (rows.length || options.onMergeEvidence) {
    try {
      const prs = [...reportRows.entries()].map(([merge_sha, row]) => ({ merge_sha, pr_number: row.pr_number }));
      evidence3 = deps.github.graphql && prs.length ? collectMergeEvidence({ target: evidenceTarget, runGit: deps.runGit, graphql: deps.github.graphql, from, to: now, prs, ...deps.evidenceCapture ?? batchedEvidenceCapture(repoName, prs.map((pr2) => pr2.pr_number), deps.github.graphql) }) : unavailableMergeEvidence(prs);
      options.onMergeEvidence?.(evidence3);
    } catch (error) {
      if (error instanceof ScanUpstreamError) throw error;
      throw new Error("Unable to reconstruct historical evidence");
    }
  }
  if (options.retrospective) {
    const cohort = [...reportRows.entries()].map(([merge_sha, row]) => ({ pr_number: row.pr_number, merge_sha, merged_at: row.merged_at }));
    let scoring = { status: "unavailable", reasons: ["no_artifact"], failed_checks: ["artifact_missing"] };
    let labels = { s2Labels: [], repairPairs: [], envelope: { labeller_version: CORRECTIVE_LABELLER_VERSION, integration_branch: target2.integrationBranch, as_of: now.toISOString(), computed_at: now.toISOString() } };
    if (scorer) {
      const head2 = scorer.head;
      if (deps.github.graphql && cohort.length) {
        try {
          const detected = collectCorrectiveLabels({
            target: evidenceTarget,
            branchName: target2.integrationBranch,
            runGit: deps.runGit,
            graphql: deps.github.graphql,
            from,
            to: now,
            prs: cohort,
            szz: admittedProxiesFor(head2.target).includes("szz")
          });
          const s2Labels = [...reportRows.entries()].flatMap(([merge_sha, row]) => {
            const prUrl = detected.covered.get(`${row.pr_number}:${merge_sha}`);
            const label3 = row.labels.find((item) => item.horizon_days === head2.horizon_days);
            return prUrl && label3 ? [{ pr_number: row.pr_number, merge_sha, pr_url: prUrl, computed_at: null, label: label3 }] : [];
          });
          labels = { s2Labels, repairPairs: detected.repairPairs, envelope: detected.envelope };
        } catch (error) {
          if (error instanceof ScanUpstreamError) throw error;
          throw new Error("Unable to derive corrective-rework labels");
        }
      }
      try {
        scoring = scorer.score(cohort, evidence3.rows, { merged_from: from.toISOString(), merged_to: windowTo.toISOString() });
      } catch (error) {
        if (error instanceof ScoreAfterMergeError) throw new RetrospectiveUnavailableError(["provenance_invalid"], error.failedChecks);
        throw error;
      }
    }
    const build = buildRetrospective({
      scoring,
      prs: cohort,
      evidence: evidence3.rows,
      labels,
      policy: options.policy ?? DEFAULT_REPORT_POLICY,
      // A fixture artifact marks the whole report as fixture data.
      dataOrigin: scoring.status === "ok" ? scoring.data_origin : "scan",
      horizons
    });
    options.retrospective.onResult({ build, dataOrigin: scoring.status === "ok" ? scoring.data_origin : "scan" });
  }
  if (options.stateDir) {
    const lastSeen = allLocal.at(-1)?.mergeSha ?? null;
    const save = () => {
      writeScanState(options.stateDir, stateVersions, lastSeen, [...stateBySha.values()]);
      progress?.clear();
    };
    if (options.onStateSave) options.onStateSave(save);
    else save();
  }
  const dates = rows.map((pr2) => pr2.merged_at).sort();
  return buildReportDraft({
    owner: target2.owner,
    repo: target2.repo,
    integrationBranch: target2.integrationBranch,
    scannerVersion: options.scannerVersion,
    scannedAt: now.toISOString(),
    asOf: now.toISOString(),
    lookbackDays,
    mergedFrom: dates[0] ?? from.toISOString(),
    mergedTo: windowTo.toISOString(),
    horizons,
    prs: rows,
    ...options.policy ? { policy: options.policy } : {}
  });
}

// src/report/contribute.ts
var ContributionPayloadError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ContributionPayloadError";
  }
};
var forbidden = new Set(REPORT_FORBIDDEN_KEYS.map((key) => key.toLowerCase()));
function findForbidden(value, prefix = "") {
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = findForbidden(value[i], `${prefix}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  for (const [key, child] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (forbidden.has(lower) || lower.startsWith("raw") && lower.length > 3) return `${prefix}.${key}`;
    const found = findForbidden(child, `${prefix}.${key}`);
    if (found) return found;
  }
  return null;
}
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const object2 = value;
    return `{${Object.keys(object2).sort().map((key) => `${JSON.stringify(key)}:${canonical(object2[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function buildContributionPayload(report) {
  const checked = validateArbiterReportV1(report);
  if (!checked.ok) throw new ContributionPayloadError(`Invalid report: ${checked.errors.map((error) => `${error.path}: ${error.message}`).join("; ")}`);
  if (checked.value.data_origin !== "scan") throw new ContributionPayloadError("Only scan reports can be contributed");
  const path4 = findForbidden(checked.value);
  if (path4) throw new ContributionPayloadError(`Forbidden report field at ${path4}`);
  return { payload: checked.value, body: `${JSON.stringify(JSON.parse(canonical(checked.value)), null, 2)}
` };
}
async function submitReport(transport, payload, options) {
  if (!options.apiKey) throw new ContributionPayloadError("API key is required");
  let response;
  try {
    response = await transport(`${options.baseUrl.replace(/\/$/, "")}/api/v1/arbiter/reports`, { method: "POST", headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json", Accept: "application/json" }, body: payload.body });
  } catch {
    throw new ScanUpstreamError("Arbiter report submission failed");
  }
  const responseText = await response.text();
  if (response.status < 200 || response.status >= 300) throw new ScanUpstreamError(`Arbiter report submission failed (HTTP ${response.status})`);
  return { status: response.status, responseText };
}

// src/cli-core.ts
var EXIT_OK = 0;
var EXIT_INTERNAL = 1;
var EXIT_INVALID_INPUT = 2;
var EXIT_UPSTREAM = 3;
var USAGE = `usage: hokusai-scan <label|extract|scan|report|outcomes> [options]

label    --repo <path> --integration-branch <name> [--integration-mode promotion|direct]
         [--github-repo <owner/name>]
         [--pr-url <url>] [--horizons 14,30,60] [--max-prs <n>] [--as-of <iso>]
         [--no-links] [--offline] [--token-env <NAME>] [--out <path|->] [--debug]
extract  --repo <path> --pr <n> [--base-ref <ref>] [--config-path <path>]
         [--offline] [--token-env <NAME>] [--out <path|->] [--debug]
scan     --repo <path> --integration-branch <name> --pr <n> [common options]
report   [<github-url|owner/name>] [--repo <path>] [--integration-branch <name>]
         [--integration-mode promotion|direct]
         [--lookback-days <n>] [--min-age-days <n>] [--max-prs <n>] [--horizons 14,30,60]
         [--state-dir <path>] [--contribute [--dry-run]] [--wait-on-rate-limit]
         [--report-v2 [--retrospective-artifact <path> --retrospective-split-manifest <path>
                       --retrospective-artifact-sha256 <hex> --retrospective-target <cr-x.y.z>
                       --retrospective-horizon 14|30|60]]
                     | --report-v2 --retrospective-scores <path> --retrospective-scores-sha256 <hex>
                       --retrospective-target <cr-x.y.z> --retrospective-horizon 14|30|60
                       (--exclude-corpus-manifest <path>... | --exclude-hashes <file>)]
         (--report-v2 emits the proposed arbiter_report/v2 instead of v1; off by default.
          The --retrospective-* options pin a head artifact and must be given together.
          See docs/arbiter/retrospective-scan.md)
outcomes --repo <path> --github-repo <owner/name> --branch <name> --prs <json>
         --definition <cr-x.y.z> [--horizon 14|30|60] [--as-of <iso>]
         [--token-env <NAME>] [--wait-on-rate-limit] [--out <path|->]
         (for merged PRs you name, was each reverted or repaired within the horizon?
          --prs holds [{"pr_number": 1, "merge_sha": "<sha>"}]; one JSON line per PR; HOK-3720)

shadow-score     --data-dir <path> --integration-branch <name> [--repo <path>]
                 [--github-repo <owner/name>] [--threshold 0.5]
                 [--bootstrap-days 30] [--max-prs 200]
shadow-backfill  --data-dir <path> --integration-branch <name> [--repo <path>]
                 [--github-repo <owner/name>] [--horizon-days 30]
shadow-report    --data-dir <path> [--window-days 30] [--horizon-days 30]
                 (shadow commands always exit 0 and print SHADOW_* lines)

corpus-enumerate --manifest <cohort.json> --cache-dir <path> [--repo <owner/name>]
                 (HOK-3022 corpus; prs.jsonl in the cache holds raw titles/bodies and stays local)
corpus-backfill  --manifest <cohort.json> --cache-dir <path> [--repo <owner/name>]
corpus-label     --manifest <cohort.json> --cache-dir <path> [--repo <owner/name>] [--as-of <iso>]
                 [--archive-cache-dir <path>] [--out <run-manifest.json>]
                 (S2 v1.1.0 rows per enumerated PR \xD7 14/30/60 into <cache>/<repo>/s2.jsonl.gz)
corpus-corrective --manifest <cohort.json> --cache-dir <path> [--repo <owner/name>] [--as-of <iso>]
                 [--archive-cache-dir <path>] [--out <run-manifest.json>]
                 (corrective-rework candidates, repair pairs and rows per labelled repo; HOK-3267)
corpus-corrective-derive --manifest <cohort.json> --cache-dir <path> --definition <cr-x.y.z> [--repo <owner/name>]
                 (corrective rows under another definition, from existing repair pairs; HOK-3269)
corpus-report    --manifest <cohort.json> --cache-dir <path> --as-of <iso> --out <dir> [--notes <flag-notes.json>]
                 (per repo \xD7 horizon sanity report, flags and run manifest from persisted outputs; HOK-3268)
corpus-repo-report --cache-dir <path> --repo <owner/name> [--repo ...] --merged-from <date> --merged-until <date> --as-of <iso> --out <dir> [--reuse-features <dir>]
                 (descriptive arbiter_report/v2 per repo from a finished corpus run; no GitHub or model calls; HOK-3656)
corpus-calibration-sample --manifest <cohort.json> --cache-dir <path> --plan <plan.json> --exclude-slice <slice.json> [--exclude-sample <sample.json> ...] --out <private dir>
                 (stratified calibration sample, evaluation slice excluded; HOK-3269)
corpus-calibration-evidence --manifest <cohort.json> --cache-dir <path> --sample <private dir>
                 (per-item diffs, candidate fixes and related later PRs, plus the blank human-audit sheet; HOK-3269)
corpus-calibration-score --sample <private dir>
                 (precision, recall, kappa and cause distribution from the model and human-audit sheets; HOK-3269)
corpus-calibration-gold --sample <private dir> --gold <gold.json>
                 (mix hidden known-answer rows into the blank human-audit sheet; HOK-3269)
corpus-calibration-screen --gold <gold.json> (--out <blank sheet> | --sheet <filled sheet>)
                 (write or grade the auditor screening test; HOK-3269)
corpus-calibration-topup --sample <private dir> --plan <plan.json> --gold <gold.json>
                 (audit top-up under a later plan: re-derive audit flags, write the blank top-up sheet with new hidden rows; HOK-3269)
corpus-features  --manifest <cohort.json> --cache-dir <path> --step ci|evidence|timeline|extract|manifest [--repo <owner/name>] [--out <file>] [--ci-capture-from <iso>]
                 (merge-time feature rows per enumerated PR; raw evidence stays local; HOK-3023)
corpus-feature-replay --manifest <cohort.json> --cache-dir <path> --exclude-slice <slice.json> --out <private dir> [--seed <hex>]
                 (leakage replay on sampled development-repo PRs; stdout holds pooled counts only; HOK-3023)
corpus-feature-audit --columns <columns.json> [--allow-segments] | --print-manifest
                 (HOK-3023 leakage validator; exit 1 means leakage, 2 means bad input)

example-review   --report <json> --repo <owner/name> --manifest <example manifest> [--rescan <json>] [--page <html>] [--out <json>]
                 (automated honesty checks on one example report; exit 1 means it cannot be published; HOK-3515)
report-scored    <owner/name> --out <dir outside git> --model <fitted model> --pipeline-dir <hokusai-data-pipeline>
                 --cap-usd <dollars> (--exclude-corpus-manifest <path>... | --exclude-hashes <file>)
                 [--consent <json>] [--as-of <iso>] [--lookback-days 365] [--min-age-days 30] [--max-prs 2000] [--python <bin>] [--force] [--no-report]
                 (collects a repository outside the corpus, scores it with rework-risk/0.2.0 and writes arbiter_report/v2;
                  see docs/arbiter/scored-report.md)
example-publish  --manifest <example manifest> --opt-outs <json> [--out <batch dir> | --withdraw-only] [--approvals <json>] [--site <origin>] [--apply | --refresh-plan | --capture-previews]
example-batch    --manifest <example manifest> --probe <probe.json> --batch <name> --out <dir> [--as-of <iso>] [--roles primary,swap] [--repo <owner/name>] [--force] [--no-rescan]
                 [--model <fitted model> --pipeline-dir <hokusai-data-pipeline> --cap-usd <dollars per repo> [--cap-usd-for <owner/name>=<dollars>]...
                  [--lookback-days 365] [--min-age-days 30] [--max-prs 2000] [--python <bin>]]
                 (scan, re-scan and review every eligible repo of a batch; resumable; HOK-3515)
`;
var OPTION_SPEC = {
  "repo": { type: "string" },
  "integration-branch": { type: "string" },
  "integration-mode": { type: "string" },
  "github-repo": { type: "string" },
  "pr": { type: "string" },
  "pr-url": { type: "string" },
  "base-ref": { type: "string" },
  "config-path": { type: "string" },
  "horizons": { type: "string" },
  "max-prs": { type: "string" },
  "as-of": { type: "string" },
  "token-env": { type: "string" },
  "out": { type: "string" },
  "no-links": { type: "boolean" },
  "offline": { type: "boolean" },
  "debug": { type: "boolean" },
  "lookback-days": { type: "string" },
  "max-lookback-days": { type: "string" },
  "min-age-days": { type: "string" },
  "static-analysis": { type: "string" },
  "state-dir": { type: "string" },
  "no-state": { type: "boolean" },
  "wait-on-rate-limit": { type: "boolean" },
  "report-v2": { type: "boolean" },
  "retrospective-artifact": { type: "string" },
  "retrospective-split-manifest": { type: "string" },
  "retrospective-artifact-sha256": { type: "string" },
  "retrospective-target": { type: "string" },
  "retrospective-horizon": { type: "string" },
  "retrospective-scores": { type: "string" },
  "retrospective-scores-sha256": { type: "string" },
  "exclude-corpus-manifest": { type: "string", multiple: true },
  "exclude-hashes": { type: "string" },
  "attribution-config": { type: "string" },
  "branch": { type: "string" },
  "prs": { type: "string" },
  "definition": { type: "string" },
  "horizon": { type: "string" },
  "contribute": { type: "boolean" },
  "dry-run": { type: "boolean" },
  "api-key-env": { type: "string" },
  "help": { type: "boolean" }
};
function makeDiagnostics(context) {
  const redact2 = (text) => context.token ? text.split(context.token).join("***") : text;
  return {
    info: (message) => context.io.writeStderr(`info: ${redact2(message)}
`),
    warn: (message) => context.io.writeStderr(`warn: ${redact2(message)}
`),
    error: (message) => context.io.writeStderr(`error: ${redact2(message)}
`)
  };
}
function runScanCli(argv, io) {
  const context = { io, debug: false, token: void 0, summaryLines: [] };
  const diag = makeDiagnostics(context);
  try {
    const [command, ...rest] = argv;
    if (command === void 0 || command === "--help" || command === "help") {
      io.writeStderr(USAGE);
      return { exitCode: command === void 0 ? EXIT_INVALID_INPUT : EXIT_OK, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command.startsWith("shadow-")) {
      const result2 = runShadowCli(command, rest, {
        log: (line) => io.writeStdout(`${line}
`),
        cwd: process.cwd()
      });
      return { exitCode: result2.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command === "report-scored") {
      const result2 = runScoredReportCli(command, rest, { writeStdout: io.writeStdout, writeStderr: io.writeStderr, cwd: process.cwd(), env: io.env });
      return { exitCode: result2.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command.startsWith("example-")) {
      const result2 = runExampleCli(command, rest, { writeStdout: io.writeStdout, writeStderr: io.writeStderr, cwd: process.cwd(), env: io.env });
      return { exitCode: result2.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command.startsWith("corpus-")) {
      if (command === "corpus-repo-report") process.env.GIT_NO_LAZY_FETCH = "1";
      const result2 = runCorpusCli(command, rest, { writeStdout: io.writeStdout, writeStderr: io.writeStderr, cwd: process.cwd() });
      return { exitCode: result2.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command !== "label" && command !== "extract" && command !== "scan" && command !== "outcomes") {
      throw new ScanInputError(`unknown subcommand ${command}; expected label, extract, scan, or outcomes`);
    }
    let values;
    try {
      ({ values } = parseArgs8({ args: [...rest], options: OPTION_SPEC, strict: true, allowPositionals: false }));
    } catch (error) {
      throw new ScanInputError(error.message);
    }
    if (values.help === true) {
      io.writeStderr(USAGE);
      return { exitCode: EXIT_OK, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    context.debug = values.debug === true;
    const tokenEnvName = validateTokenEnvName(values["token-env"]);
    context.token = io.env[tokenEnvName];
    const repoDir = resolveRepoDir(values.repo);
    const offline = values.offline === true;
    const asOf = validateAsOf(values["as-of"]);
    const outSpec = values.out ?? "-";
    let output;
    let rowCount;
    if (command === "outcomes") {
      ({ output, rowCount } = runOutcomes(context, values, repoDir, asOf ?? /* @__PURE__ */ new Date()));
    } else if (command === "label") {
      ({ output, rowCount } = runLabel2(context, {
        repoDir,
        offline,
        asOf,
        integrationBranch: validateIntegrationBranch(values["integration-branch"], validateIntegrationMode(values["integration-mode"])),
        integrationMode: validateIntegrationMode(values["integration-mode"]),
        githubRepo: validateGithubRepo(values["github-repo"]),
        prUrl: validatePrUrl(values["pr-url"]),
        horizons: validateHorizons(values.horizons),
        maxPrs: validateMaxPrs(values["max-prs"]),
        includeLinkedReferences: values["no-links"] === true || offline ? false : void 0
      }));
    } else if (command === "extract") {
      ({ output, rowCount } = runExtract(context, {
        repoDir,
        offline,
        prNumber: validatePrNumber(values.pr),
        baseRef: values["base-ref"],
        configPath: values["config-path"]
      }));
    } else {
      ({ output, rowCount } = runCombinedScan(context, {
        repoDir,
        offline,
        asOf,
        integrationBranch: validateIntegrationBranch(values["integration-branch"], validateIntegrationMode(values["integration-mode"])),
        integrationMode: validateIntegrationMode(values["integration-mode"]),
        githubRepo: validateGithubRepo(values["github-repo"]),
        prNumber: validatePrNumber(values.pr),
        baseRef: values["base-ref"],
        configPath: values["config-path"],
        horizons: validateHorizons(values.horizons),
        maxPrs: validateMaxPrs(values["max-prs"]),
        includeLinkedReferences: values["no-links"] === true || offline ? false : void 0
      }));
    }
    let outputPath = null;
    if (outSpec === "-") {
      io.writeStdout(output);
    } else {
      outputPath = resolve10(outSpec);
      mkdirSync11(dirname6(outputPath), { recursive: true });
      writeFileSync13(outputPath, output);
    }
    context.summaryLines.unshift(`contract ${scanContractVersion()}`, `rows ${rowCount}`);
    return { exitCode: EXIT_OK, rowCount, outputPath, summaryLines: context.summaryLines };
  } catch (error) {
    if (error instanceof ScanInputError) {
      diag.error(error.message);
      return { exitCode: EXIT_INVALID_INPUT, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (error instanceof ScanUpstreamError) {
      diag.error(error.message);
      return { exitCode: EXIT_UPSTREAM, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    diag.error(`unexpected: ${error.message}`);
    if (context.debug && error.stack) {
      for (const line of error.stack.split("\n")) {
        diag.error(line);
      }
    }
    return { exitCode: EXIT_INTERNAL, rowCount: 0, outputPath: null, summaryLines: [] };
  }
}
var RETROSPECTIVE_PIN_OPTIONS = ["retrospective-artifact", "retrospective-split-manifest", "retrospective-artifact-sha256", "retrospective-target", "retrospective-horizon"];
var RETROSPECTIVE_SCORES_OPTIONS = ["retrospective-scores", "retrospective-scores-sha256", "retrospective-target", "retrospective-horizon"];
function parseRetrospectivePin(values, reportV2) {
  const scores = values["retrospective-scores"] !== void 0 || values["retrospective-scores-sha256"] !== void 0;
  const names = scores ? RETROSPECTIVE_SCORES_OPTIONS : RETROSPECTIVE_PIN_OPTIONS;
  const all = [.../* @__PURE__ */ new Set([...RETROSPECTIVE_PIN_OPTIONS, ...RETROSPECTIVE_SCORES_OPTIONS, "exclude-corpus-manifest", "exclude-hashes"])];
  const given = all.filter((name) => values[name] !== void 0);
  if (!given.length) return null;
  if (!reportV2) throw new ScanInputError("the --retrospective-* options require --report-v2");
  if (scores && (values["retrospective-artifact"] !== void 0 || values["retrospective-split-manifest"] !== void 0 || values["retrospective-artifact-sha256"] !== void 0))
    throw new ScanInputError("pin either an artifact (--retrospective-artifact) or a scores file (--retrospective-scores), not both");
  if (names.some((name) => values[name] === void 0)) throw new ScanInputError(`pinning ${scores ? "a scores file" : "an artifact"} needs all of: ${names.map((name) => `--${name}`).join(", ")}`);
  if (!scores && (values["exclude-corpus-manifest"] !== void 0 || values["exclude-hashes"] !== void 0)) throw new ScanInputError("--exclude-corpus-manifest and --exclude-hashes apply only to --retrospective-scores");
  const shaName = scores ? "retrospective-scores-sha256" : "retrospective-artifact-sha256";
  const sha2 = values[shaName];
  if (!/^[0-9a-f]{64}$/.test(sha2)) throw new ScanInputError(`--${shaName} must be 64 lowercase hex characters`);
  const horizon3 = Number(values["retrospective-horizon"]);
  if (![14, 30, 60].includes(horizon3)) throw new ScanInputError("--retrospective-horizon must be 14, 30 or 60");
  const read = (name, path4 = values[name]) => {
    try {
      return new Uint8Array(readFileSync18(resolve10(path4)));
    } catch {
      throw new ScanInputError(`--${name} must point to a readable file`);
    }
  };
  const target2 = values["retrospective-target"];
  if (!scores) return { artifact: read("retrospective-artifact"), splitManifest: read("retrospective-split-manifest"), artifact_sha256: sha2, target: target2, horizon_days: horizon3 };
  const membership = new TrainingExclusion();
  const json = (name, path4) => {
    try {
      return JSON.parse(Buffer.from(read(name, path4)).toString("utf8"));
    } catch (error) {
      if (error instanceof ScanInputError) throw error;
      throw new ScanInputError(`--${name} must point to valid JSON`);
    }
  };
  try {
    for (const path4 of values["exclude-corpus-manifest"] ?? []) membership.addCorpusManifest(json("exclude-corpus-manifest", path4));
    if (values["exclude-hashes"] !== void 0) membership.addHashedList(json("exclude-hashes", values["exclude-hashes"]));
  } catch (error) {
    if (error instanceof ScanInputError) throw error;
    throw new ScanInputError(`unreadable exclusion list: ${error.message}`);
  }
  if (membership.size === 0) throw new ScanInputError("--retrospective-scores needs --exclude-corpus-manifest or --exclude-hashes: without them the scan cannot show the repo is outside the training data");
  return { scores: read("retrospective-scores"), scores_sha256: sha2, target: target2, horizon_days: horizon3, membership };
}
async function runScanCliAsync(argv, io) {
  if (argv[0] === "example-publish") {
    const result2 = await runExamplePublishCli(argv.slice(1), { writeStdout: io.writeStdout, writeStderr: io.writeStderr, cwd: process.cwd(), env: io.env });
    return { exitCode: result2.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
  }
  if (argv[0] !== "report") return runScanCli(argv, io);
  return runReportCli(argv.slice(1), io);
}
async function runReportCli(argv, io) {
  const context = { io, debug: false, token: void 0, summaryLines: [] };
  const diag = makeDiagnostics(context);
  let temporaryRepo = null;
  try {
    let parsed;
    try {
      parsed = parseArgs8({ args: [...argv], options: OPTION_SPEC, strict: true, allowPositionals: true });
    } catch (error) {
      throw new ScanInputError(error.message);
    }
    const values = parsed.values;
    if (values.help === true) {
      io.writeStderr(USAGE);
      return { exitCode: EXIT_OK, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (parsed.positionals.length > 1) throw new ScanInputError("report accepts at most one repository URL or owner/name positional");
    const tokenName = validateTokenEnvName(values["token-env"]);
    context.token = io.env[tokenName];
    const explicitRepo = validateGithubRepo(values["github-repo"]);
    const targetFromPositional = parseGithubTarget(parsed.positionals[0]);
    if (explicitRepo && targetFromPositional && (explicitRepo.owner !== targetFromPositional.owner || explicitRepo.repo !== targetFromPositional.repo)) {
      throw new ScanInputError("positional repository and --github-repo must match");
    }
    const github = explicitRepo ?? targetFromPositional;
    const offline = values.offline === true;
    let repoDir;
    if (values.repo) repoDir = resolveRepoDir(values.repo);
    else if (!offline && targetFromPositional?.url) {
      temporaryRepo = mkdtempSync4(join23(tmpdir4(), "hokusai-report-"));
      const result2 = execArgvCommand("git", ["clone", "--no-tags", targetFromPositional.url, temporaryRepo], { env: context.token ? { ...process.env, GH_TOKEN: context.token } : process.env });
      if (result2.exitCode !== 0) throw new ScanUpstreamError("Unable to clone the public repository");
      repoDir = temporaryRepo;
    } else {
      throw new ScanInputError("report requires --repo <local checkout> or a public GitHub URL");
    }
    const resolvedGithub = requireGithubRepo(context, repoDir, github ?? void 0);
    const asOf = validateAsOf(values["as-of"]) ?? /* @__PURE__ */ new Date();
    const rateLimitWait = values["wait-on-rate-limit"] === true ? { maxWaitMs: 2 * 60 * 60 * 1e3, onWait: (ms2) => makeDiagnostics(context).warn(`GitHub rate limit reached; waiting ${Math.ceil(ms2 / 1e3)}s`) } : void 0;
    const scanGithub = offline ? createOfflineScanGitHubClient() : createDefaultScanGitHubClient({ ...resolvedGithub, repoDir, ...context.token ? { token: context.token } : {} }, { rateLimitWait });
    const reportDeps = buildLabellerWorld(context, { repoDir, offline, asOf, integrationBranch: "develop", githubRepo: resolvedGithub, rateLimitWait });
    if (offline) reportDeps.deps.github = createOfflineGitHubClient();
    const repoMetadata = offline ? { defaultBranch: values["integration-branch"] ?? "", private: false } : await scanGithub.getRepo();
    const explicitBranch = values["integration-branch"];
    const explicitMode = values["integration-mode"] === void 0 ? void 0 : validateIntegrationMode(values["integration-mode"]);
    let integrationBranch;
    let integrationMode;
    if (explicitBranch) {
      integrationMode = explicitMode ?? "promotion";
      integrationBranch = validateIntegrationBranch(explicitBranch, integrationMode);
    } else {
      const log = reportDeps.deps.runGit(["log", "--first-parent", "-200", "--pretty=format:%s", repoMetadata.defaultBranch]);
      if (log.exitCode !== 0) throw new ScanInputError("cannot read the repository default branch history");
      const resolved = resolveIntegrationBranch({
        defaultBranch: repoMetadata.defaultBranch,
        recentFirstParentSubjects: log.stdout.split("\n"),
        explicitMode: explicitMode ?? null,
        headRefLookup: (number) => {
          const result2 = execArgvCommand("gh", ["pr", "view", String(number), "--json", "headRefName"], { cwd: repoDir, ...context.token ? { env: { ...process.env, GH_TOKEN: context.token } } : {} });
          if (result2.exitCode !== 0) return null;
          try {
            return JSON.parse(result2.stdout).headRefName ?? null;
          } catch {
            return null;
          }
        },
        remoteBranchExists: (ref3) => execArgvCommand("git", ["-C", repoDir, "ls-remote", "--exit-code", "--heads", "origin", ref3]).exitCode === 0
      });
      integrationBranch = resolved.branch;
      integrationMode = resolved.mode;
    }
    if (temporaryRepo) {
      const fetched = execArgvCommand("git", ["-C", repoDir, "fetch", "--no-tags", "origin", integrationBranch], { env: context.token ? { ...process.env, GH_TOKEN: context.token } : process.env });
      if (fetched.exitCode !== 0) throw new ScanUpstreamError("Unable to fetch the integration branch");
      const checkout = execArgvCommand("git", ["-C", repoDir, "checkout", "-B", integrationBranch, "FETCH_HEAD"]);
      if (checkout.exitCode !== 0) throw new ScanInputError("unable to check out the integration branch");
    }
    const lookback = parsePositiveInteger(values["lookback-days"], 180, "--lookback-days", 3650);
    const maxLookback = parsePositiveInteger(values["max-lookback-days"], 730, "--max-lookback-days", 3650);
    const minAgeText = values["min-age-days"];
    const minAgeDays = minAgeText === void 0 ? 0 : Number(minAgeText);
    if (!Number.isInteger(minAgeDays) || minAgeDays < 0 || minAgeDays >= lookback) throw new ScanInputError("--min-age-days must be a whole number of days, shorter than the lookback");
    const maxPrs = parsePositiveInteger(values["max-prs"], 500, "--max-prs", 2e4);
    const horizons = validateHorizons(values.horizons);
    const staticAnalysis = values["static-analysis"] === void 0 ? "off" : values["static-analysis"];
    if (staticAnalysis !== "off" && staticAnalysis !== "committed") throw new ScanInputError("--static-analysis must be off or committed");
    let attributionConfig = {};
    const configPath = values["attribution-config"];
    if (configPath) {
      try {
        attributionConfig = JSON.parse(readFileSync18(resolve10(configPath), "utf8"));
      } catch {
        throw new ScanInputError("--attribution-config must point to valid JSON");
      }
    }
    try {
      resolveAttributionConfig(attributionConfig);
    } catch (error) {
      if (error instanceof AttributionConfigError) throw new ScanInputError(error.message);
      throw error;
    }
    const stateDir = values["state-dir"] ?? (values["no-state"] === true ? void 0 : join23(repoDir, ".git", "hokusai-scan", `${resolvedGithub.owner}__${resolvedGithub.repo}`));
    const reportV2 = values["report-v2"] === true;
    const pin = parseRetrospectivePin(values, reportV2);
    if (reportV2 && values.contribute === true) throw new ScanInputError("--contribute sends arbiter_report/v1 and cannot be combined with --report-v2");
    let retrospective;
    let saveState;
    const draft = await runReportScan({ ...resolvedGithub, repoDir, integrationBranch, integrationMode }, {
      runGit: reportDeps.deps.runGit,
      labeller: reportDeps.deps,
      github: scanGithub,
      now: () => asOf,
      onDiagnostic: (line) => io.writeStderr(`${line.startsWith("info:") || line.startsWith("warn:") || line.startsWith("error:") ? "" : "info: "}${line}
`)
    }, { lookbackDays: lookback, maxLookbackDays: maxLookback, minAgeDays, maxPrs, horizons, attributionConfig, staticAnalysis, scannerVersion: SCAN_VERSION, onStateSave: (save) => {
      saveState = save;
    }, ...stateDir ? { stateDir } : {}, ...reportV2 ? { retrospective: { pin, onResult: (result2) => {
      retrospective = result2;
    } } } : {} });
    const output = reportV2 && retrospective ? emitReportV2(draft, retrospective) : emitReport(draft);
    const outSpec = values.out ?? "-";
    const outputPath = outSpec === "-" ? null : resolve10(outSpec);
    if (values.contribute === true) {
      const built = buildContributionPayload(JSON.parse(output));
      if (values["dry-run"] === true) {
        if (outSpec === "-") io.writeStdout(built.body);
        else {
          mkdirSync11(dirname6(outputPath), { recursive: true });
          writeFileSync13(outputPath, built.body);
        }
      } else {
        const apiKeyName = validateTokenEnvName(values["api-key-env"] ?? "HOKUSAI_API_KEY");
        const apiKey = io.env[apiKeyName];
        if (!apiKey) throw new ScanInputError(`missing API key in environment variable ${apiKeyName}`);
        const transport = (input, init) => fetch(input, init);
        await submitReport(transport, built, { baseUrl: io.env.HOKUSAI_BASE_URL ?? "https://api.hokus.ai", apiKey });
        if (outSpec !== "-") {
          mkdirSync11(dirname6(outputPath), { recursive: true });
          writeFileSync13(outputPath, output);
        }
      }
    } else if (outSpec === "-") io.writeStdout(output);
    else {
      mkdirSync11(dirname6(outputPath), { recursive: true });
      writeFileSync13(outputPath, output);
    }
    try {
      saveState?.();
    } catch (error) {
      diag.warn(`could not save incremental state: ${error.message}`);
    }
    context.summaryLines.push(`report ${resolvedGithub.owner}/${resolvedGithub.repo}`, `PRs ${draft.prs.length}`, `lookback ${draft.scan.lookback_days} days`);
    return { exitCode: EXIT_OK, rowCount: draft.prs.length, outputPath, summaryLines: context.summaryLines };
  } catch (error) {
    if (error instanceof ScanInputError || error instanceof IntegrationBranchError || error instanceof RetrospectiveUnavailableError) {
      diag.error(error.message);
      return { exitCode: EXIT_INVALID_INPUT, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (error instanceof ScanUpstreamError) {
      diag.error(error.message);
      return { exitCode: EXIT_UPSTREAM, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    diag.error(`unexpected: ${error.message}`);
    return { exitCode: EXIT_INTERNAL, rowCount: 0, outputPath: null, summaryLines: [] };
  } finally {
    if (temporaryRepo) rmSync7(temporaryRepo, { recursive: true, force: true });
  }
}
function parsePositiveInteger(value, fallback, name, maximum) {
  if (value === void 0 || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) throw new ScanInputError(`${name} must be an integer from 1 to ${maximum}`);
  return parsed;
}
function parseGithubTarget(value) {
  if (!value) return null;
  const match = value.match(/^(?:https?:\/\/github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})(?:\.git)?\/?$/i);
  if (!match || match[2] === "." || match[2] === "..") throw new ScanInputError("repository must be a GitHub URL or owner/name");
  return { owner: match[1], repo: match[2], url: `https://github.com/${match[1]}/${match[2]}.git` };
}
function resolveRepoDir(raw) {
  const repoDir = resolve10(validateRepoDir(raw));
  if (!existsSync16(repoDir) || !statSync4(repoDir).isDirectory()) {
    throw new ScanInputError("--repo path does not exist");
  }
  const inside = execArgvCommand("git", ["-C", repoDir, "rev-parse", "--is-inside-work-tree"]);
  if (inside.exitCode !== 0 || inside.stdout.toString().trim() !== "true") {
    throw new ScanInputError("--repo is not a git working tree");
  }
  const shallow = execArgvCommand("git", ["-C", repoDir, "rev-parse", "--is-shallow-repository"]);
  if (shallow.stdout.toString().trim() === "true") {
    throw new ScanInputError("repository is a shallow clone; checkout with fetch-depth: 0");
  }
  return repoDir;
}
function detectGithubRepo2(repoDir) {
  const result2 = execArgvCommand("git", ["-C", repoDir, "remote", "get-url", "origin"]);
  if (result2.exitCode !== 0) return null;
  const match = result2.stdout.toString().trim().match(/[/:]([^/:]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}
function requireGithubRepo(context, repoDir, explicit) {
  if (explicit) return explicit;
  const detected = detectGithubRepo2(repoDir);
  if (!detected) {
    throw new ScanInputError("cannot detect owner/name from the origin remote; pass --github-repo");
  }
  makeDiagnostics(context).info(
    `github repo detected from origin remote: ${detected.owner}/${detected.repo}`
  );
  return detected;
}
function parseOutcomePrs(path4) {
  if (!path4) throw new ScanInputError("outcomes requires --prs <json file>");
  let rows;
  try {
    rows = JSON.parse(readFileSync18(resolve10(path4), "utf8"));
  } catch {
    throw new ScanInputError("--prs must point to valid JSON");
  }
  if (!Array.isArray(rows)) throw new ScanInputError("--prs must hold a JSON array");
  return rows.map((row) => {
    if (!Number.isInteger(row?.pr_number) || row.pr_number < 1 || !/^[0-9a-f]{40}$/.test(String(row.merge_sha))) {
      throw new ScanInputError("each --prs item needs a pr_number and a 40-character merge_sha");
    }
    return { pr_number: row.pr_number, merge_sha: row.merge_sha };
  });
}
function runOutcomes(context, values, repoDir, asOf) {
  if (values.offline === true) throw new ScanInputError("outcomes reads later PRs from GitHub and cannot run --offline");
  const definition = values.definition;
  if (!definition || !Object.hasOwn(CORRECTIVE_REWORK_DEFINITIONS, definition)) {
    throw new ScanInputError(`--definition must be one of ${Object.keys(CORRECTIVE_REWORK_DEFINITIONS).join(", ")}`);
  }
  const [horizonDays, ...others] = validateHorizons(values.horizon ?? "30");
  if (!horizonDays || others.length) throw new ScanInputError("--horizon takes one of 14, 30, 60");
  const githubRepo = validateGithubRepo(values["github-repo"]);
  if (!githubRepo) throw new ScanInputError("outcomes requires --github-repo <owner/name>");
  const prs = parseOutcomePrs(values.prs);
  const diag = makeDiagnostics(context);
  const rateLimitWait = values["wait-on-rate-limit"] === true ? { maxWaitMs: 2 * 60 * 60 * 1e3, onWait: (ms2) => diag.warn(`GitHub rate limit reached; waiting ${Math.ceil(ms2 / 1e3)}s`) } : void 0;
  const { target: target2, deps } = buildLabellerWorld(context, {
    repoDir,
    offline: false,
    asOf,
    githubRepo,
    integrationMode: "direct",
    rateLimitWait,
    integrationBranch: validateIntegrationBranch(values.branch, "direct")
  });
  const { graphql } = createDefaultScanGitHubClient({ ...githubRepo, repoDir, ...context.token ? { token: context.token } : {} }, { rateLimitWait });
  if (!graphql) throw new ScanUpstreamError("GitHub GraphQL is unavailable");
  const rows = collectOutcomes({
    target: target2,
    runGit: deps.runGit,
    graphql,
    prs,
    definition,
    horizonDays,
    asOf,
    onDiagnostic: (line) => diag.info(line.replace(/^(info|warn|error): /, ""))
  });
  return { output: rows.map((row) => `${JSON.stringify(row)}
`).join(""), rowCount: rows.length };
}
function buildLabellerWorld(context, params) {
  const diag = makeDiagnostics(context);
  const githubRepo = requireGithubRepo(context, params.repoDir, params.githubRepo);
  const target2 = {
    owner: githubRepo.owner,
    repo: githubRepo.repo,
    integrationBranch: params.integrationBranch,
    integrationMode: params.integrationMode ?? "promotion",
    repoDir: params.repoDir,
    ...context.token !== void 0 ? { token: context.token } : {}
  };
  const asOf = params.asOf;
  const deps = createDefaultDeps(target2, {
    strictUpstream: true,
    ...asOf ? { now: () => asOf } : {},
    rateLimitWait: params.rateLimitWait
  });
  if (params.offline) {
    deps.github = createOfflineGitHubClient();
  }
  deps.onDiagnostic = (message) => diag.warn(message);
  return { target: target2, deps };
}
function collectLabels(context, params, prFilter) {
  const diag = makeDiagnostics(context);
  const { target: target2, deps } = buildLabellerWorld(context, params);
  const allMergedPrs = enumerateMergedPrs(target2, deps, { maxCount: params.maxPrs });
  let prs;
  if (params.prUrl !== void 0) {
    const resolved = resolveMergedPr(target2, deps, params.prUrl, { searchLimit: params.maxPrs });
    if (isSkippedPr(resolved)) {
      if (resolved.reason === "unmerged_pr") {
        throw new ScanInputError(`${resolved.prUrl}: ${resolved.detail}`);
      }
      throw new ScanInputError(`${resolved.prUrl}: inaccessible history (${resolved.detail})`);
    }
    prs = [resolved];
  } else {
    prs = sortMergedPrsForEmission(allMergedPrs);
    if (prFilter) prs = prs.filter(prFilter);
  }
  const labels = [];
  for (const pr2 of prs) {
    try {
      labels.push(...labelMergedPr(target2, deps, pr2, {
        horizons: params.horizons,
        allMergedPrs,
        ...params.includeLinkedReferences === void 0 ? {} : { includeLinkedReferences: params.includeLinkedReferences }
      }));
    } catch (error) {
      if (error instanceof ScanUpstreamError) throw error;
      diag.error(`failed to label ${pr2.prUrl}: ${String(error)}`);
    }
  }
  const summary = summarizeLabels(`${target2.owner}/${target2.repo}`, labels);
  diag.info(`summary ${JSON.stringify(summary)}`);
  for (const [horizon3, bucket] of Object.entries(summary.horizons)) {
    context.summaryLines.push(
      `${horizon3}d: ${bucket.rows} rows, ${bucket.missing} missing, survival_rate ${bucket.survival_rate ?? "n/a"}`
    );
  }
  return labels;
}
function runLabel2(context, params) {
  const labels = collectLabels(context, params);
  return { output: serializeSurvivalLabels(labels), rowCount: labels.length };
}
function runExtract(context, params) {
  const diag = makeDiagnostics(context);
  const features = extractCandidateFeatures({
    checkoutDir: params.repoDir,
    prNumber: params.prNumber,
    baseRef: params.baseRef,
    offline: params.offline,
    configPath: params.configPath,
    onDiagnostic: (message) => diag.warn(message)
  });
  return { output: serializeCandidateFeatures(features), rowCount: 1 };
}
function runCombinedScan(context, params) {
  const labels = collectLabels(
    context,
    { ...params, prUrl: void 0 },
    (pr2) => pr2.prNumber === params.prNumber
  );
  if (labels.length === 0) {
    throw new ScanInputError(
      `PR #${params.prNumber} not found on ${params.integrationBranch} within --max-prs ${params.maxPrs}`
    );
  }
  const features = extractCandidateFeatures({
    checkoutDir: params.repoDir,
    prNumber: params.prNumber,
    baseRef: params.baseRef,
    offline: params.offline,
    configPath: params.configPath,
    onDiagnostic: (message) => makeDiagnostics(context).warn(message)
  });
  const combined = {
    scan_contract: SCAN_CONTRACT,
    candidate_features: features,
    survival_labels: labels
  };
  return { output: `${JSON.stringify(combined, null, 2)}
`, rowCount: labels.length };
}

// src/action-entry.ts
function writeGithubKeyValue(file, key, value) {
  if (!file) return;
  appendFileSync3(file, `${key}=${value}
`);
}
async function main() {
  const actionEnv = {
    input: (name) => readActionInput(process.env, name),
    runnerTemp: process.env.RUNNER_TEMP,
    workspace: process.env.GITHUB_WORKSPACE
  };
  if (isShadowMode(actionEnv.input("mode"))) {
    const { argv: argv2 } = buildShadowActionArgv(actionEnv);
    await runScanCliAsync(argv2, {
      writeStdout: (text) => process.stdout.write(text),
      writeStderr: (text) => process.stderr.write(text),
      env: { ...process.env }
    });
    return 0;
  }
  const { argv, outputPath } = buildActionArgv(actionEnv);
  const env = { ...process.env };
  const token = readActionInput(process.env, "token");
  if (token !== void 0) env.GITHUB_TOKEN = token;
  const result2 = await runScanCliAsync(argv, {
    writeStdout: (text) => process.stdout.write(text),
    writeStderr: (text) => process.stderr.write(text),
    env
  });
  if (result2.exitCode === 0) {
    writeGithubKeyValue(process.env.GITHUB_OUTPUT, "output-path", result2.outputPath ?? outputPath);
    writeGithubKeyValue(process.env.GITHUB_OUTPUT, "contract-version", scanContractVersion());
    writeGithubKeyValue(process.env.GITHUB_OUTPUT, "row-count", String(result2.rowCount));
    if (process.env.GITHUB_STEP_SUMMARY) {
      const summary = [
        "### hokusai-scan",
        "",
        ...result2.summaryLines.map((line) => `- ${line}`),
        ""
      ].join("\n");
      appendFileSync3(process.env.GITHUB_STEP_SUMMARY, `${summary}
`);
    }
  }
  return result2.exitCode;
}
process.exitCode = await main();
