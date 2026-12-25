/**
 * DSH-Evo 核心数据结构与 Cordis 兼容上下文类型定义
 */

export type TrajectoryEventKind =
  | 'session/start'
  | 'prompt/system'
  | 'user/message'
  | 'user/interrupt'
  | 'assistant/reasoning'
  | 'assistant/message'
  | 'tool/before'
  | 'tool/after'
  | 'tool/blocked_by_vaccine'
  | 'skill/loaded'
  | 'git/diff_captured'
  | 'session/end';

/** 不可变追加轨迹事件（L1 Append-Only Trajectory） */
export interface TrajectoryEvent {
  readonly eventId: string;
  readonly sessionId: string;
  readonly parentEventId?: string;
  readonly forkFrom?: { sessionId: string; eventId: string };
  readonly timestamp: string;
  readonly seq: number;
  readonly kind: TrajectoryEventKind;
  /** 写入前已通过 L0 Secret Redaction 管道强制脱敏 */
  readonly redacted: true;
  readonly payload: Record<string, unknown>;
  readonly metrics?: {
    promptTokens?: number;
    completionTokens?: number;
    latencyMs?: number;
    modelId?: string;
  };
}

export interface AppendTrajectoryInput {
  sessionId: string;
  parentEventId?: string;
  forkFrom?: { sessionId: string; eventId: string };
  kind: TrajectoryEventKind;
  payload: Record<string, unknown>;
  metrics?: TrajectoryEvent['metrics'];
}

export interface TrajectoryQueryFilter {
  sessionId?: string;
  kinds?: TrajectoryEventKind[];
  since?: string;
  limit?: number;
}

/** 兼容 agentskills.io 的 SKILL.md 文档模型 */
export interface SkillDocument {
  id: string;
  name: string;
  version: string;
  summary: string;
  /** 面向 DeepSeek-V4.1-Flash 等弱模型的 SOP 约束模式，默认 strict_steps */
  sopMode: 'strict_steps' | 'guide';
  triggers: string[];
  tags: string[];
  status: 'candidate' | 'active' | 'canary' | 'archived';
  hitCount: number;
  successRate: number;
  avgStepSavings: number;
  decayScore: number;
  lineageTrajectoryIds: string[];
  lastUsedAt?: string;
  updatedAt: string;
  compileCandidate: boolean;
  compiledPluginId?: string;
  /** Markdown 正文（仅命中时按需加载） */
  body: string;
}

export type SkillSummary = Pick<SkillDocument, 'id' | 'name' | 'summary' | 'triggers'>;

export interface SkillMinimalPatch {
  sectionHeading?: string;
  findText: string;
  replaceText: string;
  rationale: string;
  sourceTrajectoryId: string;
}

export interface DistillCandidateSession {
  sessionId: string;
  taskTitle: string;
  toolSequence: Array<{ toolName: string; actionSummary: string }>;
  success: boolean;
  triggers?: string[];
  tags?: string[];
}

export interface MemoryFact {
  readonly id: string;
  readonly fact: string;
  readonly tags: string[];
  readonly sourceTrajectoryId: string;
  readonly redactedFields: number;
  readonly createdAt: string;
}

export interface EpisodicSearchResult {
  sessionId: string;
  snippet: string;
  score: number;
  scope?: string;
  createdAt: string;
}

export interface UserCorrectionEntry {
  readonly id: string;
  readonly correction: string;
  readonly sessionId: string;
  readonly gitDiffSummary?: string;
  readonly createdAt: string;
}

export interface UserProfile {
  version: string;
  updatedAt: string;
  preferences: Record<string, unknown>;
  corrections: UserCorrectionEntry[];
}

export interface ToolDescriptor {
  name: string;
  description?: string;
  tags?: string[];
  core?: boolean;
}

export interface FlashBoosterConfig {
  primaryModel: string;
  maxExposedTools: number;
  prefixCacheFreeze: boolean;
  toolOutputMaxLines: number;
  stuckRetryThreshold: number;
  dailyEvoTokenBudget: number;
}

export interface CacheFriendlyPromptInput {
  staticPrefix: string;
  sessionContext: string;
  dynamicTail: string;
}

export interface CacheFriendlyPromptOutput {
  messages: Array<{ role: 'system' | 'user'; content: string; cacheControl?: 'ephemeral' }>;
  cacheKeyHash: string;
}

export interface EvoRootConfig {
  evoRoot?: string;
}

/** 轻量 disposer 函数类型（兼容 Cordis Effect 语义） */
export type Disposer = () => void;

/**
 * 兼容官方 Cordis Context 的最小结构化接口：
 * - `ctx.on(event, listener)` 注册普通事件与 waterfall 中间件监听器
 * - `ctx.waterfall(event, ...args)` 在真实 Cordis 中用于**分发**事件（而非注册监听）
 */
export interface CordisLikeContext {
  on(event: string, listener: (...args: any[]) => unknown): Disposer;
  waterfall?(event: string, ...args: any[]): unknown;
  effect(callback: () => Disposer | void): Disposer;
  inject?(deps: string[], callback: (ctx: CordisLikeContext) => Disposer | void): Disposer | void;
  get?(key: string): unknown;
  set?(key: string, value: unknown): void;
  provide?(key: string, value: unknown): void;
  [key: string]: unknown;
}

/** 统一解析 ~/.dsh-evo 根目录路径 */
export function resolveEvoRoot(evoRoot?: string): string {
  const raw = evoRoot ?? '~/.dsh-evo';
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    const home = process.env.USERPROFILE ?? process.env.HOME ?? process.cwd();
    return raw === '~' ? home : home + raw.slice(1);
  }
  return raw;
}

/** 估算文本 Token 数量（保守计权：CJK 约 1.15 Token/字，ASCII 约 0.28 Token/字符） */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.ceil(cjk * 1.15 + other * 0.28);
}

// ============================================================================
// P2: 隐式遥测、失败疫苗、Skill-to-Code 编译、外部状态机与僵局微剂量借脑
// ============================================================================

export type TelemetrySignalKind =
  | 'user_interrupt'
  | 'user_reprompt'
  | 'tool_failure_cluster'
  | 'user_git_diff'
  | 'accepted_turn'
  | 'efficient_turn';

export interface TelemetryRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly signal: TelemetrySignalKind;
  readonly weight: number;
  readonly toolName?: string;
  readonly skillId?: string;
  readonly details: Record<string, unknown>;
  readonly createdAt: string;
}

export type FailureVaccineSeverity = 'warn' | 'block' | 'rewrite';

export interface FailureVaccineRule {
  id: string;
  version: string;
  enabled: boolean;
  toolName: string;
  matchPattern: {
    regex?: string;
    argPredicate?: Record<string, unknown>;
    cwdGlob?: string;
  };
  antiPatternReason: string;
  correctiveHint: string;
  severity: FailureVaccineSeverity;
  autoRewrite?: {
    findRegex: string;
    replaceWith: string;
  };
  sourceTrajectoryIds: string[];
  blockedCount: number;
  falsePositiveCount: number;
  createdAt: string;
  updatedAt: string;
}

export type VaccineInspectResult =
  | { action: 'allow' }
  | { action: 'warn'; ruleId: string; hint: string }
  | { action: 'block'; ruleId: string; reason: string; hint: string }
  | { action: 'rewrite'; ruleId: string; rewrittenArgs: unknown; hint: string };

export interface TaskState {
  sessionId: string;
  goal: string;
  currentStep: string;
  completedSteps: string[];
  verifyCmd?: string;
  remainingBudget: number;
  updatedAt: string;
}

export interface StepOutcome {
  toolName?: string;
  errorSignature?: string;
  stateProgressed: boolean;
  tokensUsed?: number;
}

export type TeacherAdvisor = (
  compressedDiagnostic: string
) => Promise<{ decision: string; tokensUsed?: number }> | { decision: string; tokensUsed?: number };

export interface StuckEscalationResult {
  stuck: boolean;
  reason?: string;
  escalateSummary?: string;
  teacherDecision?: string;
  suggestedTier: 'flash' | 'teacher';
  activeModel: string;
}

export interface CompiledPluginArtifact {
  pluginId: string;
  skillId: string;
  version: string;
  outputDir: string;
  manifestPath: string;
  sourceTsPath: string;
  entryMjsPath: string;
  testSpecPath: string;
  stepsCount: number;
  estimatedTokensSavedPct: number;
}

// ============================================================================
// P3: L0 内核锁死、Shadow Replay 回归评测、Canary 灰度熔断、夜间 Dreamer 巩固
// ============================================================================

export type EvolutionProposalLayer =
  | 'L1_skill'
  | 'L2_plugin'
  | 'L2_vaccine'
  | 'L3_policy'
  | 'L3_meta';

export type EvolutionProposalLifecycle =
  | 'draft'
  | 'replaying'
  | 'auditing'
  | 'awaiting_human'
  | 'canary'
  | 'promoted'
  | 'rolled_back'
  | 'rejected';

export interface ReplayCase {
  caseId: string;
  name: string;
  requiredTokens?: string[];
  forbiddenTokens?: string[];
  baselineSteps: number;
  baselineTokens: number;
}

export interface ReplayEvalOutput {
  passed: boolean;
  steps: number;
  tokens: number;
  regressionReason?: string;
}

export type ReplayEvaluator = (
  proposal: EvolutionProposal,
  replayCase: ReplayCase,
  candidateContent: string
) => Promise<ReplayEvalOutput> | ReplayEvalOutput;

export interface EvolutionProposal {
  proposalId: string;
  targetLayer: EvolutionProposalLayer;
  targetId: string;
  baseVersion?: string;
  candidateVersion: string;
  rationale: string;
  sourceTrajectoryIds: string[];
  sourceSignals: Array<
    'user_interrupt' | 'user_git_diff' | 'tool_failure_cluster' | 'skill_threshold' | 'dreaming_gc'
  >;
  artifact: {
    kind: 'unified_patch' | 'new_skill' | 'compiled_plugin' | 'vaccine_rule' | 'config_delta';
    contentRef: string;
    sha256: string;
    patch?: {
      findText: string;
      replaceText: string;
    };
    vaccinePayload?: Record<string, unknown>;
  };
  replayResult?: {
    replaySuiteId: string;
    caseCount: number;
    passRateBefore: number;
    passRateAfter: number;
    tokenDeltaPct: number;
    stepDeltaPct: number;
    regressions: string[];
    passedGate: boolean;
  };
  auditResult?: {
    authorModelId: string;
    reviewerModelId: string;
    verdict: 'approve' | 'reject' | 'needs_human';
    findings: string[];
    auditedAt: string;
  };
  lifecycle: EvolutionProposalLifecycle;
  canaryConfig?: {
    sampleRate: number;
    minSessions: number;
    maxInterruptRate: number;
    startedAt: string;
  };
  rollbackPointer?: {
    previousSnapshotId: string;
    previousVersion: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface CanarySessionOutcome {
  sessionId: string;
  interrupted: boolean;
  succeeded: boolean;
}

export interface DreamerConsolidationResult {
  skippedByBudget: boolean;
  mergedSkillIds: string[];
  archivedSkillIds: string[];
  newVaccineProposals: string[];
  compileCandidateIds: string[];
  reportPath: string;
  budgetRemaining: number;
}

export interface KernelIntegrityReport {
  valid: boolean;
  checkedFiles: string[];
  mismatchedFiles: string[];
}

// ============================================================================
// P4: 异构模型红队审计、元优化器（Meta-Optimizer）与 Evolution Lineage 看板
// ============================================================================

export interface CrossModelReviewInput {
  proposal: EvolutionProposal;
  authorModelId: string;
  reviewerModelId: string;
  candidateSummary: string;
}

export interface CrossModelReviewOutput {
  verdict: 'approve' | 'reject' | 'needs_human';
  findings: string[];
}

export type CrossModelReviewer = (
  input: CrossModelReviewInput
) => Promise<CrossModelReviewOutput> | CrossModelReviewOutput;

export interface MetaOptimizationMetrics {
  activeSkillCount: number;
  archivedSkillCount: number;
  avgSkillHits: number;
  vaccineFalsePositiveRate: number;
  teacherEscalations: number;
  compiledPluginCount: number;
}

export interface MetaConfig {
  version: string;
  minDistillMatches: number;
  vaccineClusterThreshold: number;
  maxExposedTools: number;
  stuckRetryThreshold: number;
  reflectorGuidance: string;
  updatedAt: string;
}

export type AutonomyLevel = 1 | 2 | 3;

export interface MagpieTierRoutingConfig {
  gatewayBaseUrl: string;
  apiKeyEnv?: string;
  dailyWorkerModel: string;
  compactionModel: string;
  auditorModel: string;
  escalationModel: string;
  timeoutMs: number;
}

export interface RoleAssignment {
  enabled: boolean;
  model: string;
}

export interface RoleRosterConfig {
  gatewayBaseUrl: string;
  apiKeyEnv?: string;
  timeoutMs: number;
  dailyWorker: RoleAssignment;
  auditor: RoleAssignment;
  escalation: RoleAssignment;
  updatedAt: string;
}

export interface ProjectMemorySummary {
  projectId: string;
  chars: number;
  limit: number;
  updatedAt: string;
}

export interface NotebookSnapshot {
  userMemory: string;
  userChars: number;
  userLimit: number;
  userUpdatedAt?: string;
  projects: ProjectMemorySummary[];
  activeProjectId?: string;
  projectMemory: string;
  projectChars: number;
  projectLimit: number;
  projectUpdatedAt?: string;
}

export interface LiveOutputSkippedByReason {
  nonCompactTool: number;
  downstreamValue: number;
  nonText: number;
  withinLimit: number;
}

export interface LiveActivityStats {
  liveTurns: number;
  liveToolCalls: number;
  liveErrors: number;
  liveOutputLinesTrimmed: number;
  liveOutputOverThresholdCount?: number;
  liveOutputSkippedByReason?: LiveOutputSkippedByReason;
  autoDistilledSkills: number;
  autoCandidateSkills?: number;
  lastActiveAt?: string;
}

export interface PromptCoachQuestion {
  id: string;
  question: string;
  options: string[];
}

export type ExecutionPlanStepStatus = 'pending' | 'in_progress' | 'done' | 'blocked';

export interface ExecutionPlanStep {
  id: string;
  title: string;
  action: string;
  targetFiles?: string[];
  verifyHint?: string;
  status: ExecutionPlanStepStatus;
}

export interface ExecutionPlanDocument {
  planId: string;
  goal: string;
  model: string;
  steps: ExecutionPlanStep[];
  verifyCommand?: string;
  replanTriggers: string[];
  createdAt: string;
  updatedAt: string;
}

export interface VerificationReport {
  passed: boolean;
  verdict: 'pass' | 'needs_fix' | 'skipped';
  summary: string;
  missingItems: string[];
  fixInstructions: string[];
}

export interface PromptCoachRequest {
  draft: string;
  mode: 'clarify' | 'rewrite' | 'plan' | 'review' | 'verify';
  model?: string;
  projectId?: string;
  errorContext?: string;
  resultSummary?: string;
  answers?: Array<{ question: string; answer: string }>;
}

export interface PromptCoachConfig {
  enabled: boolean;
  model: string;
  fallbackModel?: string;
  updatedAt: string;
}

export interface PromptCoachResult {
  mode: 'clarify' | 'rewrite' | 'plan' | 'review' | 'verify';
  model: string;
  enabled: boolean;
  refused?: boolean;
  skipToSelf?: boolean;
  refusedModel?: string;
  switchedFromModel?: string;
  notice?: string;
  questions: PromptCoachQuestion[];
  refinedPrompt: string;
  checklist: string[];
  plan?: ExecutionPlanDocument;
  verification?: VerificationReport;
  usedMemory: boolean;
  redactedFields: number;
  fallbackOffline: boolean;
  totalTokens?: number;
}

export interface DashboardOverview {
  generatedAt: string;
  autonomyLevel: AutonomyLevel;
  routing: MagpieTierRoutingConfig;
  roster: RoleRosterConfig;
  availableModels: string[];
  kernelIntegrity: KernelIntegrityReport;
  liveStats?: LiveActivityStats;
  notebookSummary?: {
    userChars: number;
    userLimit: number;
    projectCount: number;
    projects: ProjectMemorySummary[];
  };
  metrics: {
    activeSkills: number;
    candidateSkills?: number;
    archivedSkills: number;
    compiledPlugins: number;
    totalVaccineInterventions: number;
    teacherEscalations: number;
    estimatedTokensSaved: number;
    budgetRemaining: number;
  };
  skills: Array<{
    id: string;
    name: string;
    version: string;
    status: string;
    hitCount: number;
    successRate: number;
    lineageTrajectoryIds: string[];
    compiledPluginId?: string;
  }>;
  proposals: EvolutionProposal[];
  reports: string[];
}
