import { isUpstreamImportTitle } from './disclosures.js';
import { extractMetadataBlock } from './metadata-block.js';

export const PUBLIC_AGENT_ATTRIBUTION_VERSION = '2.0.0';
export const PUBLIC_AGENTS = [
  'claude-code',
  'codex',
  'github-copilot',
  'devin',
  'cursor',
  'jules',
] as const;
export type PublicAgent = (typeof PUBLIC_AGENTS)[number];
/** The name given to a PR that carries marks from two or more tools. */
export const MULTIPLE_AGENTS = 'multiple';
/** Every name `agent` can take: tally over these, not `PUBLIC_AGENTS`. */
export const ATTRIBUTED_AGENTS = [...PUBLIC_AGENTS, MULTIPLE_AGENTS] as const;
export type AttributedAgent = (typeof ATTRIBUTED_AGENTS)[number];

type Signal =
  | 'bot_account'
  | 'branch_prefix'
  | 'pr_body_footer'
  | 'co_author_trailer'
  | 'commit_author'
  | 'commit_trailer'
  | 'landing_trailer'
  | 'owner_label'
  | 'coder_route'
  /** A co-author line shared by every product of a tool, so it names the tool only. */
  | 'general_co_author'
  /** A branch prefix that other uses of the tool share. */
  | 'general_branch'
  /** GitHub's Copilot Autofix co-author. */
  | 'autofix_co_author';
type Confidence = 'high' | 'medium';

interface AgentRule {
  id: PublicAgent;
  tool: string;
  account: RegExp;
  branch?: RegExp;
  identity?: RegExp;
  /** Service email shared by the tool's agent, editor and command-line use. */
  generalIdentity?: RegExp;
  /** Branch prefix shared by the tool's agent and its other uses. */
  generalBranch?: RegExp;
  session?: string;
}

// Keep named publication rules separate from the frozen training markers.
const rules: readonly AgentRule[] = [
  {
    id: 'claude-code',
    tool: 'Claude Code',
    account: /^(?:claude|claude-code)$/,
    branch: /^claude(?:-code)?\//i,
    identity: /^(?:claude|noreply)@anthropic\.com$/i,
    session: 'https://claude.ai/code/session',
  },
  {
    id: 'codex',
    tool: '(?:OpenAI )?Codex',
    account: /^(?:codex|chatgpt-codex-connector)$/,
    branch: /^codex\//i,
    identity:
      /^(?:codex@openai\.com|(?:\d+\+)?chatgpt-codex-connector\[bot\]@users\.noreply\.github\.com)$/i,
    session: 'https://chatgpt.com/codex/tasks/',
  },
  {
    id: 'github-copilot',
    tool: '(?:GitHub )?Copilot (?:coding|cloud) agent',
    account: /^(?:copilot|copilot-swe-agent)$/,
    branch: /^copilot\//i,
    identity:
      /^(?:\d+\+)?copilot-swe-agent\[bot\]@users\.noreply\.github\.com$/i,
    generalIdentity: /^(?:\d+\+)?copilot@users\.noreply\.github\.com$/i,
  },
  {
    id: 'devin',
    tool: 'Devin(?: AI)?',
    account: /^devin-ai-integration$/,
    branch: /^devin\//i,
    identity:
      /^(?:\d+\+)?devin-ai-integration\[bot\]@users\.noreply\.github\.com$/i,
    session: 'https://app.devin.ai/sessions/',
  },
  {
    id: 'cursor',
    tool: 'Cursor (?:Background |Cloud )Agent',
    account: /^(?:cursor|cursoragent)$/,
    generalIdentity:
      /^(?:(?:cursoragent|cursor|noreply)@cursor\.com|(?:\d+\+)?(?:cursor\[bot\]|cursoragent)@users\.noreply\.github\.com)$/i,
    generalBranch: /^cursor\//i,
    session: 'https://cursor.com/agents/',
  },
  {
    id: 'jules',
    tool: '(?:Google (?:Labs )?)?Jules',
    account: /^google-labs-jules$/,
    branch: /^jules-[0-9]{8,}(?:-|$)/i,
    identity:
      /^(?:\d+\+)?google-labs-jules\[bot\]@users\.noreply\.github\.com$/i,
  },
];

/** Copilot Autofix commits under GitHub's security bot, so only its name identifies it. */
const AUTOFIX_NAME = /^Copilot Autofix\b/i;
/**
 * The line VS Code's Git extension writes (`git.addAICoAuthor`). It is not
 * evidence of agent work: versions 1.117 and 1.118 (April to May 2026) added it
 * by default, including to commits that used no AI, and it also covers inline
 * completions. Copilot's own tools use the noreply address instead.
 * https://github.com/microsoft/vscode/pull/313931
 */
const EDITOR_DEFAULT_IDENTITY = /^copilot@github\.com$/i;

interface CommitEvidence {
  message: string;
  authorEmail?: string | null;
  authorLogin?: string | null;
}
export interface PublicAgentInput {
  authorLogin: string | null;
  authorType: string | null;
  headRef: string | null;
  headSha: string | null;
  title: string | null;
  body: string | null;
  commits: readonly CommitEvidence[];
  landingMessage?: string | null;
  labels: readonly string[];
  ownerLabels?: Readonly<Record<string, PublicAgent>>;
}

export interface PublicAgentAttribution {
  version: typeof PUBLIC_AGENT_ATTRIBUTION_VERSION;
  /** The tool, `multiple` when several left marks, or null. */
  agent: AttributedAgent | null;
  /** Every tool that left a mark, in `PUBLIC_AGENTS` order. */
  agents: PublicAgent[];
  model: string | null;
  signals: Signal[];
  modelSignals: (Signal | 'model_trailer')[];
  confidence: Confidence | null;
  unknownReason:
    | 'no_named_signal'
    | 'inherited_upstream'
    /** The only mark is one that an editor adds without agent use. */
    | 'unreliable_marker'
    | null;
}

const account = (login: string | null | undefined) =>
  (login ?? '').toLowerCase().replace(/\[bot\]$/, '');
const isBot = (login: string | null | undefined) =>
  /\[bot\]$/i.test(login ?? '');
const modelId = (value: unknown) =>
  typeof value === 'string' &&
  /^(?:(?:claude|gpt|gemini)-[a-z0-9]+(?:[.-][a-z0-9]+)*|o[134](?:-[a-z0-9]+)*)$/i.test(
    value,
  )
    ? value.toLowerCase()
    : null;

function modelFromCoAuthor(agent: PublicAgent, name: string) {
  if (agent === 'codex' && /^GPT[ -]\d/i.test(name))
    return name.replace(/ /g, '-');
  if (
    agent === 'claude-code' &&
    /^Claude (?:Opus|Sonnet|Haiku|Fable) \d/i.test(name)
  ) {
    return name.replace(/ \([^)]*\)$/, '').replace(/[ .]+/g, '-');
  }
  return null;
}

function visibleLines(text: string): string[] {
  let fence: { marker: string; width: number } | undefined;
  return text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split(/\r?\n/)
    .filter((line) => {
      if (/^\s*>/.test(line)) return false;
      const run = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (run) {
        const marker = run[1]![0]!;
        const width = run[1]!.length;
        if (!fence) fence = { marker, width };
        else if (
          fence.marker === marker &&
          width >= fence.width &&
          !run[2]!.trim()
        )
          fence = undefined;
        return false;
      }
      return !fence;
    });
}

function trailingEvidence(message: string): string[] {
  const lines = visibleLines(message).join('\n').trimEnd().split('\n');
  let breakAt = lines.length - 1;
  while (breakAt >= 0 && lines[breakAt]!.trim()) breakAt--;
  // Git trailers form a block following the subject or the final body paragraph.
  const tail = lines.slice(breakAt + 1);
  return breakAt >= 0 && tail.every((line) => /^\s*[\w-]+\s*:\s*\S/.test(line))
    ? tail
    : [];
}

const agentFooters = rules.map((rule) => ({
  rule,
  footer: new RegExp(
    String.raw`^\s*(?:[-*] )?(?:🤖[ \t]*)?(?:Generated|Created|Authored|Written|Built) (?:by|with|using) (?:\[${rule.tool}\]\(https:\/\/[^\s)]+\)|${rule.tool})(?: \(([\w.-]+)\))?[.!]?\s*$`,
    'i',
  ),
  trailer: new RegExp(
    String.raw`^(?:Assisted|Generated|Co-developed)-by:\s*(?:${rule.tool})(?: \(([\w.-]+)\))?[.!]?$`,
    'i',
  ),
}));

/** Derive public reporting identities from merge-time evidence. Raw text stays with the caller. */
export function attributePublicAgent(
  input: PublicAgentInput,
): PublicAgentAttribution {
  const matches = new Map<PublicAgent, Map<Signal, Confidence>>();
  const models = new Map<string, Set<Signal | 'model_trailer'>>();
  let autofix = false;
  let editorDefault = false;
  function rememberModel(value: unknown, signal: Signal | 'model_trailer') {
    const explicit = modelId(value);
    if (!explicit) return;
    const sources = models.get(explicit) ?? new Set();
    sources.add(signal);
    models.set(explicit, sources);
  }

  function remember(
    agent: PublicAgent,
    signal: Signal,
    confidence: Confidence,
    model?: unknown,
  ) {
    const signals = matches.get(agent) ?? new Map<Signal, Confidence>();
    signals.set(signal, confidence);
    matches.set(agent, signals);
    rememberModel(model, signal);
  }

  for (const rule of rules) {
    if (
      (isBot(input.authorLogin) || input.authorType?.toLowerCase() === 'bot') &&
      rule.account.test(account(input.authorLogin))
    ) {
      remember(rule.id, 'bot_account', 'high');
    }
    if (input.headRef && rule.branch?.test(input.headRef))
      remember(rule.id, 'branch_prefix', 'medium');
    if (input.headRef && rule.generalBranch?.test(input.headRef))
      remember(rule.id, 'general_branch', 'medium');
  }
  for (const label of input.labels) {
    const mapped = input.ownerLabels?.[label];
    if (mapped && PUBLIC_AGENTS.includes(mapped))
      remember(mapped, 'owner_label', 'medium');
  }

  const bodyLines = visibleLines(input.body ?? '');
  for (const { rule, footer } of agentFooters) {
    for (const line of bodyLines) {
      const match = footer.exec(line);
      // A session link must be on a standalone Markdown link line. Links in
      // examples, ordinary prose, and PRs merely discussing the tool are ignored.
      const link =
        /^\s*(?:[-*] )?\[[^\]]+\]\((https:\/\/[^\s)]+)\)[.!]?\s*$/.exec(
          line,
        )?.[1];
      if (match || (rule.session && link?.startsWith(rule.session))) {
        remember(rule.id, 'pr_body_footer', 'medium', match?.[1]);
      }
    }
  }

  function readCommit(commit: CommitEvidence, landing = false) {
    if (!landing) {
      for (const rule of rules) {
        if (
          rule.identity?.test(commit.authorEmail ?? '') ||
          rule.generalIdentity?.test(commit.authorEmail ?? '') ||
          (isBot(commit.authorLogin) &&
            rule.account.test(account(commit.authorLogin)))
        ) {
          remember(rule.id, 'commit_author', 'high');
        }
      }
    }
    // Squash merges and later edits leave these lines above the final trailer
    // block. The addresses belong to the tools, so any unquoted line counts.
    for (const line of visibleLines(commit.message)) {
      const coAuthor =
        /^\s*(?:[-*] )?Co-authored-by:\s*([^<]*)<([^>]+)>\s*$/i.exec(line);
      if (!coAuthor) continue;
      const name = coAuthor[1]!.trim();
      const email = coAuthor[2]!.trim();
      if (AUTOFIX_NAME.test(name)) autofix = true;
      else if (EDITOR_DEFAULT_IDENTITY.test(email)) editorDefault = true;
      else
        for (const rule of rules)
          if (rule.generalIdentity?.test(email))
            remember(rule.id, 'general_co_author', 'medium');
    }
    for (const line of trailingEvidence(commit.message)) {
      const coAuthor = /^\s*Co-authored-by:\s*([^<]+)<([^>]+)>\s*$/i.exec(line);
      for (const { rule, trailer } of agentFooters) {
        if (coAuthor && rule.identity?.test(coAuthor[2]!.trim())) {
          remember(
            rule.id,
            landing ? 'landing_trailer' : 'co_author_trailer',
            'high',
            modelFromCoAuthor(rule.id, coAuthor[1]!.trim()),
          );
        }
        const match = trailer.exec(line.trim());
        if (match)
          remember(
            rule.id,
            landing ? 'landing_trailer' : 'commit_trailer',
            'medium',
            match[1],
          );
      }
      const model = /^\s*Model:\s*(\S+)\s*$/i.exec(line);
      rememberModel(model?.[1], 'model_trailer');
    }
  }
  for (const commit of input.commits) readCommit(commit);
  if (input.landingMessage) readCommit({ message: input.landingMessage }, true);

  const route = extractMetadataBlock(input.body);
  const harness =
    typeof route?.harness === 'string' ? route.harness.toLowerCase() : null;
  if (
    input.headSha &&
    /^[a-f0-9]{40}$/i.test(input.headSha) &&
    typeof route?.headsha === 'string' &&
    route.headsha.toLowerCase() === input.headSha.toLowerCase() &&
    typeof route.executedroute === 'string' &&
    route.executedroute.toLowerCase() === 'coder'
  ) {
    const named = PUBLIC_AGENTS.find((agent) => agent === harness);
    const model = modelId(route.model);
    if (named) remember(named, 'coder_route', 'high', model);
  }

  // An accepted Autofix suggestion marks the PR, but does not make it the work
  // of a second agent when another tool is already named.
  if (autofix && (!matches.size || matches.has('github-copilot')))
    remember('github-copilot', 'autofix_co_author', 'medium');

  // Marks only add up: a second tool changes the name to `multiple` and never
  // removes the PR from the agent group.
  const inherited = isUpstreamImportTitle(input.title);
  const agents = inherited ? [] : PUBLIC_AGENTS.filter((id) => matches.has(id));
  const agent =
    agents.length > 1 ? MULTIPLE_AGENTS : agents.length ? agents[0]! : null;
  const signals = new Map<Signal, Confidence>();
  for (const id of agents)
    for (const [signal, confidence] of matches.get(id)!)
      if (signals.get(signal) !== 'high') signals.set(signal, confidence);
  const model =
    agents.length === 1 && models.size === 1 ? [...models.keys()][0]! : null;
  return {
    version: PUBLIC_AGENT_ATTRIBUTION_VERSION,
    agent,
    agents,
    model,
    signals: [...signals.keys()].sort(),
    modelSignals: model ? [...models.get(model)!].sort() : [],
    confidence: agent
      ? [...signals.values()].includes('high')
        ? 'high'
        : 'medium'
      : null,
    unknownReason: agent
      ? null
      : inherited
        ? 'inherited_upstream'
        : editorDefault
          ? 'unreliable_marker'
          : 'no_named_signal',
  };
}
