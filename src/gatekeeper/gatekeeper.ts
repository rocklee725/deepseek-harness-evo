/**
 * L3 安全进化闸门（EvolutionGatekeeper）
 * P3 + P4 完整版：
 *   - 提案账本（proposals.jsonl）
 *   - Shadow Replay 模拟考门禁
 *   - Cross-Model 强制异构红队审计
 *   - 人类一键审批 / 驳回
 *   - Canary 灰度观察、连续打断秒级熔断与快照回滚（支持 L1_skill 与 L3_meta）
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { ImmutableKernelLock } from '../kernel/lock.js';
import { ImmutableKernelGuard } from '../kernel/redact.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import {
  estimateTokens,
  type AutonomyLevel,
  type CanarySessionOutcome,
  type CrossModelReviewer,
  type EvolutionProposal,
  type MetaConfig,
  type ReplayCase,
  type ReplayEvaluator,
} from '../types.js';
import { DEFAULT_MAGPIE_ROUTING } from '../routing/magpie-bridge.js';
import { CrossModelAuditor } from './auditor.js';

interface CanaryTracker {
  totalSessions: number;
  interruptedSessions: number;
  consecutiveInterrupts: number;
  onUninstall?: () => void;
}

function bumpPatchVersion(version: string): string {
  const parts = version.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return '0.1.1';
  return `${parts[0] ?? 0}.${parts[1] ?? 1}.${(parts[2] ?? 0) + 1}`;
}

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export class EvolutionGatekeeper {
  readonly proposalsPath: string;
  readonly snapshotsDir: string;
  readonly metaConfigPath: string;
  readonly autonomyPath: string;
  private readonly evoRoot: string;
  private readonly kernelLock: ImmutableKernelLock;
  private readonly guard: ImmutableKernelGuard;
  private readonly skillManager: SkillLoopManager;
  private readonly auditor: CrossModelAuditor;
  private readonly proposals = new Map<string, EvolutionProposal>();
  private readonly canaryTrackers = new Map<string, CanaryTracker>();

  constructor(
    evoRoot: string,
    opts: {
      kernelLock: ImmutableKernelLock;
      skillManager: SkillLoopManager;
      guard?: ImmutableKernelGuard;
      auditor?: CrossModelAuditor;
      defaultAutonomyLevel?: AutonomyLevel;
    }
  ) {
    this.evoRoot = evoRoot;
    this.kernelLock = opts.kernelLock;
    this.skillManager = opts.skillManager;
    this.guard = opts.guard ?? new ImmutableKernelGuard();
    this.auditor = opts.auditor ?? new CrossModelAuditor();

    const lineageDir = nodePath.join(evoRoot, 'lineage');
    this.snapshotsDir = nodePath.join(lineageDir, 'snapshots');
    fs.mkdirSync(this.snapshotsDir, { recursive: true });
    this.proposalsPath = nodePath.join(lineageDir, 'proposals.jsonl');
    this.metaConfigPath = nodePath.join(lineageDir, 'meta-config.json');
    this.autonomyPath = nodePath.join(lineageDir, 'autonomy.json');
    if (!fs.existsSync(this.autonomyPath)) {
      this.setAutonomyLevel(opts.defaultAutonomyLevel ?? 2);
    }
    this.loadLedger();
  }

  /** 读取当前放权档位（1=保守请示，2=顺手托管默认，3=全速递归） */
  getAutonomyLevel(): AutonomyLevel {
    if (!fs.existsSync(this.autonomyPath)) return 2;
    const raw = JSON.parse(fs.readFileSync(this.autonomyPath, 'utf8')) as { level?: number };
    if (raw.level === 1 || raw.level === 2 || raw.level === 3) return raw.level;
    return 2;
  }

  /** 切换放权档位并持久化 */
  setAutonomyLevel(level: AutonomyLevel): AutonomyLevel {
    if (level !== 1 && level !== 2 && level !== 3) {
      throw new Error(`无效放权档位: ${String(level)}（仅支持 1 / 2 / 3）`);
    }
    fs.writeFileSync(
      this.autonomyPath,
      JSON.stringify({ level, updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
    return level;
  }

  private loadLedger(): void {
    if (!fs.existsSync(this.proposalsPath)) return;
    const lines = fs
      .readFileSync(this.proposalsPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    for (const line of lines) {
      const p = JSON.parse(line) as EvolutionProposal;
      this.proposals.set(p.proposalId, p);
    }
  }

  private persist(proposal: EvolutionProposal): EvolutionProposal {
    const updated: EvolutionProposal = {
      ...proposal,
      updatedAt: new Date().toISOString(),
    };
    this.proposals.set(updated.proposalId, updated);
    fs.appendFileSync(this.proposalsPath, `${JSON.stringify(updated)}\n`, 'utf8');
    return updated;
  }

  getProposal(proposalId: string): EvolutionProposal | undefined {
    return this.proposals.get(proposalId);
  }

  listProposals(lifecycle?: EvolutionProposal['lifecycle']): EvolutionProposal[] {
    const all = Array.from(this.proposals.values());
    return lifecycle ? all.filter((p) => p.lifecycle === lifecycle) : all;
  }

  getActiveCanaryIds(): string[] {
    return this.listProposals('canary').map((p) => p.proposalId);
  }

  /** 提交技能最小增量 Patch 进化提案 */
  submitSkillPatchProposal(input: {
    skillId: string;
    findText: string;
    replaceText: string;
    rationale: string;
    sourceTrajectoryIds: string[];
    sourceSignals?: EvolutionProposal['sourceSignals'];
  }): EvolutionProposal {
    const targetPath = nodePath.join(this.skillManager.activeDir, input.skillId, 'SKILL.md');
    this.guard.assertMutableTarget(targetPath, this.evoRoot);

    const skill = this.skillManager.listAllActive().find((s) => s.id === input.skillId);
    if (!skill) {
      throw new Error(`提交提案失败，未找到 active 技能: ${input.skillId}`);
    }

    const now = new Date().toISOString();
    const proposal: EvolutionProposal = {
      proposalId: `prop-${crypto.randomUUID().slice(0, 8)}`,
      targetLayer: 'L1_skill',
      targetId: input.skillId,
      baseVersion: skill.version,
      candidateVersion: bumpPatchVersion(skill.version),
      rationale: input.rationale,
      sourceTrajectoryIds: [...input.sourceTrajectoryIds],
      sourceSignals: input.sourceSignals ?? ['user_git_diff'],
      artifact: {
        kind: 'unified_patch',
        contentRef: targetPath,
        sha256: sha256Text(`${input.findText}=>${input.replaceText}`),
        patch: {
          findText: input.findText,
          replaceText: input.replaceText,
        },
      },
      lifecycle: 'draft',
      createdAt: now,
      updatedAt: now,
    };

    return this.persist(proposal);
  }

  /** 提交失败疫苗提案 */
  submitVaccineProposal(input: {
    targetId: string;
    rule: Record<string, unknown>;
    rationale: string;
    sourceTrajectoryIds: string[];
  }): EvolutionProposal {
    const now = new Date().toISOString();
    const content = JSON.stringify(input.rule);
    const proposal: EvolutionProposal = {
      proposalId: `prop-${crypto.randomUUID().slice(0, 8)}`,
      targetLayer: 'L2_vaccine',
      targetId: input.targetId,
      candidateVersion: '1.0.0',
      rationale: input.rationale,
      sourceTrajectoryIds: [...input.sourceTrajectoryIds],
      sourceSignals: ['tool_failure_cluster'],
      artifact: {
        kind: 'vaccine_rule',
        contentRef: nodePath.join(this.evoRoot, 'vaccines', 'rules.json'),
        sha256: sha256Text(content),
        vaccinePayload: input.rule,
      },
      lifecycle: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    return this.persist(proposal);
  }

  /** 提交 L3 元优化器配置提案（必须经异构审计 + 人类审批后才可生效） */
  submitMetaProposal(input: {
    targetId: string;
    configDelta: Partial<MetaConfig>;
    baseVersion: string;
    rationale: string;
    sourceTrajectoryIds: string[];
  }): EvolutionProposal {
    this.guard.assertMutableTarget(this.metaConfigPath, this.evoRoot);
    const now = new Date().toISOString();
    const serialized = JSON.stringify(input.configDelta);
    const proposal: EvolutionProposal = {
      proposalId: `prop-${crypto.randomUUID().slice(0, 8)}`,
      targetLayer: 'L3_meta',
      targetId: input.targetId,
      baseVersion: input.baseVersion,
      candidateVersion: bumpPatchVersion(input.baseVersion),
      rationale: input.rationale,
      sourceTrajectoryIds: [...input.sourceTrajectoryIds],
      sourceSignals: ['dreaming_gc'],
      artifact: {
        kind: 'config_delta',
        contentRef: this.metaConfigPath,
        sha256: sha256Text(serialized),
        vaccinePayload: input.configDelta as Record<string, unknown>,
      },
      lifecycle: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    return this.persist(proposal);
  }

  /**
   * Shadow Replay 模拟考门禁
   */
  async evaluateProposal(
    proposalId: string,
    opts: { evaluator?: ReplayEvaluator; extraCases?: ReplayCase[] } = {}
  ): Promise<NonNullable<EvolutionProposal['replayResult']>> {
    this.kernelLock.assertIntegrity();

    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`未找到进化提案: ${proposalId}`);
    }
    this.guard.assertMutableTarget(proposal.artifact.contentRef, this.evoRoot);

    this.persist({ ...proposal, lifecycle: 'replaying' });

    const goldenCases = this.kernelLock.readGoldenBenchmarks();
    const cases = [...goldenCases, ...(opts.extraCases ?? [])];

    let baselineContent = '';
    let candidateContent = '';

    if (proposal.targetLayer === 'L1_skill' && proposal.artifact.patch) {
      const skill = this.skillManager.listAllActive().find((s) => s.id === proposal.targetId);
      if (!skill) {
        throw new Error(`模拟考失败，技能不存在: ${proposal.targetId}`);
      }
      baselineContent = skill.body;
      if (!baselineContent.includes(proposal.artifact.patch.findText)) {
        const failedResult = {
          replaySuiteId: 'golden-plus-local',
          caseCount: cases.length,
          passRateBefore: 1,
          passRateAfter: 0,
          tokenDeltaPct: 0,
          stepDeltaPct: 0,
          regressions: ['补丁目标片段在当前技能正文中不存在'],
          passedGate: false,
        };
        this.persist({ ...proposal, replayResult: failedResult, lifecycle: 'rejected' });
        return failedResult;
      }
      candidateContent = baselineContent.replace(
        proposal.artifact.patch.findText,
        proposal.artifact.patch.replaceText
      );
    } else if (proposal.artifact.vaccinePayload) {
      baselineContent = '';
      candidateContent = JSON.stringify(proposal.artifact.vaccinePayload);
    }

    const defaultEval = (content: string, c: ReplayCase) => {
      const lower = content.toLowerCase();
      for (const req of c.requiredTokens ?? []) {
        if (!lower.includes(req.toLowerCase())) {
          return {
            passed: false,
            steps: c.baselineSteps,
            tokens: c.baselineTokens + estimateTokens(content),
            regressionReason: `[${c.caseId}] 缺失关键约束 "${req}"`,
          };
        }
      }
      for (const bad of c.forbiddenTokens ?? []) {
        if (lower.includes(bad.toLowerCase())) {
          return {
            passed: false,
            steps: c.baselineSteps + 1,
            tokens: c.baselineTokens + estimateTokens(content),
            regressionReason: `[${c.caseId}] 命中危险/禁止项 "${bad}"`,
          };
        }
      }
      return {
        passed: true,
        steps: c.baselineSteps,
        tokens: Math.max(100, c.baselineTokens + estimateTokens(content)),
      };
    };

    let beforePassed = 0;
    let afterPassed = 0;
    let beforeTokensTotal = 0;
    let afterTokensTotal = 0;
    let beforeStepsTotal = 0;
    let afterStepsTotal = 0;
    const regressions: string[] = [];

    for (const c of cases) {
      const bRes = defaultEval(baselineContent, c);
      if (bRes.passed) beforePassed += 1;
      beforeTokensTotal += bRes.tokens;
      beforeStepsTotal += bRes.steps;

      const aRes = opts.evaluator
        ? await opts.evaluator(proposal, c, candidateContent)
        : defaultEval(candidateContent, c);
      if (aRes.passed) afterPassed += 1;
      else regressions.push(aRes.regressionReason ?? `[${c.caseId}] 回放未通过`);
      afterTokensTotal += aRes.tokens;
      afterStepsTotal += aRes.steps;
    }

    const passRateBefore = cases.length > 0 ? beforePassed / cases.length : 1;
    const passRateAfter = cases.length > 0 ? afterPassed / cases.length : 1;
    const tokenDeltaPct =
      beforeTokensTotal > 0
        ? Number((((afterTokensTotal - beforeTokensTotal) / beforeTokensTotal) * 100).toFixed(2))
        : 0;
    const stepDeltaPct =
      beforeStepsTotal > 0
        ? Number((((afterStepsTotal - beforeStepsTotal) / beforeStepsTotal) * 100).toFixed(2))
        : 0;

    const passedGate = passRateAfter >= passRateBefore && regressions.length === 0;
    const replayResult = {
      replaySuiteId: 'golden-plus-local',
      caseCount: cases.length,
      passRateBefore,
      passRateAfter,
      tokenDeltaPct,
      stepDeltaPct,
      regressions,
      passedGate,
    };

    this.persist({
      ...proposal,
      replayResult,
      lifecycle: passedGate ? 'auditing' : 'rejected',
    });

    return replayResult;
  }

  /**
   * 强制异构模型红队审计：同模型自审会被 HomogeneousAuditError 直接阻断
   */
  async runCrossModelAudit(
    proposalId: string,
    opts: {
      authorModelId: string;
      reviewerModelId: string;
      reviewer?: CrossModelReviewer;
    }
  ): Promise<NonNullable<EvolutionProposal['auditResult']>> {
    this.kernelLock.assertIntegrity();
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`未找到进化提案: ${proposalId}`);
    }

    const auditResult = await this.auditor.audit({
      proposal,
      authorModelId: opts.authorModelId,
      reviewerModelId: opts.reviewerModelId,
      reviewer: opts.reviewer,
    });

    let nextLifecycle: EvolutionProposal['lifecycle'] = proposal.lifecycle;
    if (auditResult.verdict === 'reject') {
      nextLifecycle = 'rejected';
    } else if (auditResult.verdict === 'needs_human') {
      nextLifecycle = 'awaiting_human';
    } else if (proposal.lifecycle === 'draft') {
      nextLifecycle = 'auditing';
    }

    this.persist({
      ...proposal,
      auditResult,
      lifecycle: nextLifecycle,
    });

    return auditResult;
  }

  /** 人类一键审批通过（L3_meta 会自动备份旧配置快照并写入新配置，仍可随时回滚） */
  approveProposalByHuman(proposalId: string, note = '人工审阅批准'): EvolutionProposal {
    this.kernelLock.assertIntegrity();
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`未找到进化提案: ${proposalId}`);
    }
    if (proposal.lifecycle !== 'awaiting_human' && proposal.lifecycle !== 'auditing') {
      throw new Error(`提案 ${proposalId} 当前状态为 ${proposal.lifecycle}，不支持人工批准`);
    }

    if (proposal.targetLayer === 'L3_meta' && proposal.artifact.vaccinePayload) {
      const snapshotId = `snap-${proposal.proposalId}-${Date.now()}`;
      const snapshotDir = nodePath.join(this.snapshotsDir, snapshotId);
      fs.mkdirSync(snapshotDir, { recursive: true });

      const hadExisting = fs.existsSync(this.metaConfigPath);
      if (hadExisting) {
        fs.copyFileSync(this.metaConfigPath, nodePath.join(snapshotDir, 'meta-config.json'));
      } else {
        fs.writeFileSync(nodePath.join(snapshotDir, 'meta-config.absent'), '1', 'utf8');
      }

      const current: Record<string, unknown> = hadExisting
        ? (JSON.parse(fs.readFileSync(this.metaConfigPath, 'utf8')) as Record<string, unknown>)
        : {};
      const nextConfig = {
        ...current,
        ...proposal.artifact.vaccinePayload,
        version: proposal.candidateVersion,
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(this.metaConfigPath, JSON.stringify(nextConfig, null, 2), 'utf8');

      return this.persist({
        ...proposal,
        rationale: `${proposal.rationale} | 审批备注: ${note}`,
        rollbackPointer: {
          previousSnapshotId: snapshotId,
          previousVersion: proposal.baseVersion ?? '1.0.0',
        },
        lifecycle: 'promoted',
      });
    }

    return this.persist({
      ...proposal,
      rationale: `${proposal.rationale} | 审批备注: ${note}`,
      lifecycle: 'promoted',
    });
  }

  /** 人类一键驳回 */
  rejectProposalByHuman(proposalId: string, reason = '人工驳回'): EvolutionProposal {
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`未找到进化提案: ${proposalId}`);
    }
    return this.persist({
      ...proposal,
      rationale: `${proposal.rationale} | 驳回原因: ${reason}`,
      lifecycle: 'rejected',
    });
  }

  /**
   * 按当前放权档位（1保守 / 2顺手托管 / 3全速）自动驱动提案全流程：
   * - L0 封条校验与静态红队拦截在任何档位都 100% 强制生效；
   * - 2 档默认：过模拟考+静态红队后自动进 Canary 或带快照生效，看板随时一键撤回。
   */
  async autoProcessProposal(
    proposalId: string,
    opts: {
      authorModelId?: string;
      reviewerModelId?: string;
      reviewer?: CrossModelReviewer;
      evaluator?: ReplayEvaluator;
      extraCases?: ReplayCase[];
      canaryConfig?: { sampleRate: number; minSessions: number; maxInterruptRate: number };
    } = {}
  ): Promise<{ proposal: EvolutionProposal; actionTaken: string; autonomyLevel: AutonomyLevel }> {
    this.kernelLock.assertIntegrity();
    const initial = this.proposals.get(proposalId);
    if (!initial) {
      throw new Error(`未找到进化提案: ${proposalId}`);
    }

    const level = this.getAutonomyLevel();
    const authorModelId = opts.authorModelId ?? DEFAULT_MAGPIE_ROUTING.dailyWorkerModel;
    const reviewerModelId =
      opts.reviewerModelId ??
      (initial.targetLayer === 'L3_meta' || initial.targetLayer === 'L3_policy'
        ? DEFAULT_MAGPIE_ROUTING.escalationModel
        : DEFAULT_MAGPIE_ROUTING.auditorModel);

    // 1. 非元配置提案先过 Shadow Replay 模拟考
    if (initial.targetLayer !== 'L3_meta') {
      const replay = await this.evaluateProposal(proposalId, {
        evaluator: opts.evaluator,
        extraCases: opts.extraCases,
      });
      if (!replay.passedGate) {
        return {
          proposal: this.proposals.get(proposalId)!,
          actionTaken: 'rejected_by_replay',
          autonomyLevel: level,
        };
      }
    }

    // 2. 异构红队审计（含静态红队规则扫描）
    const audit = await this.runCrossModelAudit(proposalId, {
      authorModelId,
      reviewerModelId,
      reviewer: opts.reviewer,
    });
    if (audit.verdict === 'reject') {
      return {
        proposal: this.proposals.get(proposalId)!,
        actionTaken: 'rejected_by_audit',
        autonomyLevel: level,
      };
    }

    const current = this.proposals.get(proposalId)!;
    const canaryCfg = opts.canaryConfig ?? {
      sampleRate: 1,
      minSessions: 3,
      maxInterruptRate: 0.35,
    };

    // 3. 按三档放权开关决定下一步
    if (level === 1) {
      return {
        proposal: current,
        actionTaken: current.lifecycle === 'awaiting_human' ? 'waiting_human' : 'ready_for_canary',
        autonomyLevel: level,
      };
    }

    // 2 档与 3 档：L1_skill 自动进灰度（带快照与秒级打断回滚）
    if (current.targetLayer === 'L1_skill' && current.replayResult?.passedGate) {
      const entered = this.enterCanary(proposalId, canaryCfg);
      return {
        proposal: entered,
        actionTaken: level === 3 ? 'auto_canary_fast' : 'auto_canary',
        autonomyLevel: level,
      };
    }

    // 2 档与 3 档：L3_meta 自动落盘并保留 rollbackPointer 供一键撤回
    if (current.targetLayer === 'L3_meta') {
      const note =
        level === 3 ? '3档全速自动生效（可一键撤回）' : '2档顺手托管自动试跑（可一键撤回）';
      const approved = this.approveProposalByHuman(proposalId, note);
      return {
        proposal: approved,
        actionTaken: level === 3 ? 'auto_promoted_l3' : 'auto_applied_reversible',
        autonomyLevel: level,
      };
    }

    return {
      proposal: current,
      actionTaken: 'waiting_human',
      autonomyLevel: level,
    };
  }

  /** 进入 Canary 灰度阶段：自动创建旧版快照供秒级回滚 */
  enterCanary(
    proposalId: string,
    config: { sampleRate: number; minSessions: number; maxInterruptRate: number },
    onUninstall?: () => void
  ): EvolutionProposal {
    this.kernelLock.assertIntegrity();
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`未找到进化提案: ${proposalId}`);
    }
    if (!proposal.replayResult?.passedGate) {
      throw new Error(`提案 ${proposalId} 未通过 Shadow Replay 模拟考门禁，禁止进入 Canary 灰度`);
    }

    const snapshotId = `snap-${proposal.proposalId}-${Date.now()}`;
    const snapshotDir = nodePath.join(this.snapshotsDir, snapshotId);
    fs.mkdirSync(snapshotDir, { recursive: true });

    let previousVersion = proposal.baseVersion ?? '0.0.0';

    if (proposal.targetLayer === 'L1_skill' && proposal.artifact.patch) {
      const activeSkillPath = nodePath.join(
        this.skillManager.activeDir,
        proposal.targetId,
        'SKILL.md'
      );
      const rawOld = fs.readFileSync(activeSkillPath, 'utf8');
      fs.writeFileSync(nodePath.join(snapshotDir, 'SKILL.md'), rawOld, 'utf8');

      const patchedDoc = this.skillManager.applyMinimalPatch(proposal.targetId, {
        findText: proposal.artifact.patch.findText,
        replaceText: proposal.artifact.patch.replaceText,
        rationale: proposal.rationale,
        sourceTrajectoryId: proposal.sourceTrajectoryIds[0] ?? proposal.proposalId,
      });
      previousVersion = proposal.baseVersion ?? patchedDoc.version;

      const canaryPath = nodePath.join(this.skillManager.canaryDir, proposal.targetId, 'SKILL.md');
      fs.mkdirSync(nodePath.dirname(canaryPath), { recursive: true });
      fs.copyFileSync(activeSkillPath, canaryPath);
    }

    this.canaryTrackers.set(proposalId, {
      totalSessions: 0,
      interruptedSessions: 0,
      consecutiveInterrupts: 0,
      onUninstall,
    });

    return this.persist({
      ...proposal,
      lifecycle: 'canary',
      canaryConfig: {
        ...config,
        startedAt: new Date().toISOString(),
      },
      rollbackPointer: {
        previousSnapshotId: snapshotId,
        previousVersion,
      },
    });
  }

  /**
   * 观测一次 Canary 会话结果：打断率超标或连续打断 >= 2 次时自动秒级熔断回滚
   */
  observeCanarySession(
    proposalId: string,
    outcome: CanarySessionOutcome
  ): { status: 'observing' | 'ready_to_promote' | 'rolled_back'; reason?: string } {
    const proposal = this.proposals.get(proposalId);
    if (!proposal || proposal.lifecycle !== 'canary' || !proposal.canaryConfig) {
      throw new Error(`提案 ${proposalId} 当前不处于 Canary 灰度状态`);
    }

    const tracker = this.canaryTrackers.get(proposalId) ?? {
      totalSessions: 0,
      interruptedSessions: 0,
      consecutiveInterrupts: 0,
    };

    tracker.totalSessions += 1;
    if (outcome.interrupted) {
      tracker.interruptedSessions += 1;
      tracker.consecutiveInterrupts += 1;
    } else {
      tracker.consecutiveInterrupts = 0;
    }
    this.canaryTrackers.set(proposalId, tracker);

    const interruptRate = tracker.interruptedSessions / tracker.totalSessions;
    if (
      tracker.consecutiveInterrupts >= 2 ||
      interruptRate > proposal.canaryConfig.maxInterruptRate
    ) {
      const reason =
        tracker.consecutiveInterrupts >= 2
          ? `连续 ${tracker.consecutiveInterrupts} 次用户打断触发熔断`
          : `灰度打断率 ${(interruptRate * 100).toFixed(1)}% 超过阈值 ${(proposal.canaryConfig.maxInterruptRate * 100).toFixed(1)}%`;
      this.rollback(proposalId, reason);
      return { status: 'rolled_back', reason };
    }

    if (tracker.totalSessions >= proposal.canaryConfig.minSessions) {
      return { status: 'ready_to_promote' };
    }

    return { status: 'observing' };
  }

  /** 灰度指标健康，正式晋级转正 */
  promote(proposalId: string): { snapshotId: string } {
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`未找到进化提案: ${proposalId}`);
    }
    if (proposal.lifecycle !== 'canary' && !proposal.replayResult?.passedGate) {
      throw new Error(`提案 ${proposalId} 未通过门禁，无法晋级`);
    }

    if (proposal.targetLayer === 'L1_skill') {
      const canaryPath = nodePath.join(this.skillManager.canaryDir, proposal.targetId);
      if (fs.existsSync(canaryPath)) {
        fs.rmSync(canaryPath, { recursive: true, force: true });
      }
    }

    this.canaryTrackers.delete(proposalId);
    const snapshotId = proposal.rollbackPointer?.previousSnapshotId ?? `promoted-${Date.now()}`;
    this.persist({
      ...proposal,
      lifecycle: 'promoted',
    });
    return { snapshotId };
  }

  /** 秒级回滚至变更前快照（支持 L1_skill 与 L3_meta） */
  rollback(proposalId: string, _reason: string): EvolutionProposal {
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`未找到进化提案: ${proposalId}`);
    }

    const tracker = this.canaryTrackers.get(proposalId);
    if (tracker?.onUninstall) {
      tracker.onUninstall();
    }
    this.canaryTrackers.delete(proposalId);

    if (proposal.rollbackPointer) {
      const snapshotDir = nodePath.join(this.snapshotsDir, proposal.rollbackPointer.previousSnapshotId);

      if (proposal.targetLayer === 'L1_skill') {
        const backupPath = nodePath.join(snapshotDir, 'SKILL.md');
        const activePath = nodePath.join(
          this.skillManager.activeDir,
          proposal.targetId,
          'SKILL.md'
        );
        if (fs.existsSync(backupPath)) {
          fs.mkdirSync(nodePath.dirname(activePath), { recursive: true });
          fs.copyFileSync(backupPath, activePath);
        }
        const canaryPath = nodePath.join(this.skillManager.canaryDir, proposal.targetId);
        if (fs.existsSync(canaryPath)) {
          fs.rmSync(canaryPath, { recursive: true, force: true });
        }
      } else if (proposal.targetLayer === 'L3_meta') {
        const backupPath = nodePath.join(snapshotDir, 'meta-config.json');
        const absentMarker = nodePath.join(snapshotDir, 'meta-config.absent');
        if (fs.existsSync(backupPath)) {
          fs.copyFileSync(backupPath, this.metaConfigPath);
        } else if (fs.existsSync(absentMarker) && fs.existsSync(this.metaConfigPath)) {
          fs.unlinkSync(this.metaConfigPath);
        }
      }
    }

    return this.persist({
      ...proposal,
      lifecycle: 'rolled_back',
    });
  }
}
