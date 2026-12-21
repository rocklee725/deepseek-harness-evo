/**
 * L3 安全进化闸门（EvolutionGatekeeper）
 * P3 + P4 完整版：
 *   - 提案账本（proposals.jsonl）
 *   - Shadow Replay 模拟考门禁
 *   - Cross-Model 强制异构红队审计
 *   - 人类一键审批 / 驳回
 *   - Canary 灰度观察、连续打断秒级熔断与快照回滚（支持 L1_skill 与 L3_meta）
 */
import type { ImmutableKernelLock } from '../kernel/lock.js';
import { ImmutableKernelGuard } from '../kernel/redact.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import { type AutonomyLevel, type CanarySessionOutcome, type CrossModelReviewer, type EvolutionProposal, type MetaConfig, type ReplayCase, type ReplayEvaluator } from '../types.js';
import { CrossModelAuditor } from './auditor.js';
export declare class EvolutionGatekeeper {
    readonly proposalsPath: string;
    readonly snapshotsDir: string;
    readonly metaConfigPath: string;
    readonly autonomyPath: string;
    private readonly evoRoot;
    private readonly kernelLock;
    private readonly guard;
    private readonly skillManager;
    private readonly auditor;
    private readonly proposals;
    private readonly canaryTrackers;
    constructor(evoRoot: string, opts: {
        kernelLock: ImmutableKernelLock;
        skillManager: SkillLoopManager;
        guard?: ImmutableKernelGuard;
        auditor?: CrossModelAuditor;
        defaultAutonomyLevel?: AutonomyLevel;
    });
    /** 读取当前放权档位（1=保守请示，2=顺手托管默认，3=全速递归） */
    getAutonomyLevel(): AutonomyLevel;
    /** 切换放权档位并持久化 */
    setAutonomyLevel(level: AutonomyLevel): AutonomyLevel;
    private loadLedger;
    private persist;
    getProposal(proposalId: string): EvolutionProposal | undefined;
    listProposals(lifecycle?: EvolutionProposal['lifecycle']): EvolutionProposal[];
    getActiveCanaryIds(): string[];
    /** 提交技能最小增量 Patch 进化提案 */
    submitSkillPatchProposal(input: {
        skillId: string;
        findText: string;
        replaceText: string;
        rationale: string;
        sourceTrajectoryIds: string[];
        sourceSignals?: EvolutionProposal['sourceSignals'];
    }): EvolutionProposal;
    /** 提交失败疫苗提案 */
    submitVaccineProposal(input: {
        targetId: string;
        rule: Record<string, unknown>;
        rationale: string;
        sourceTrajectoryIds: string[];
    }): EvolutionProposal;
    /** 提交 L3 元优化器配置提案（必须经异构审计 + 人类审批后才可生效） */
    submitMetaProposal(input: {
        targetId: string;
        configDelta: Partial<MetaConfig>;
        baseVersion: string;
        rationale: string;
        sourceTrajectoryIds: string[];
    }): EvolutionProposal;
    /**
     * Shadow Replay 模拟考门禁
     */
    evaluateProposal(proposalId: string, opts?: {
        evaluator?: ReplayEvaluator;
        extraCases?: ReplayCase[];
    }): Promise<NonNullable<EvolutionProposal['replayResult']>>;
    /**
     * 强制异构模型红队审计：同模型自审会被 HomogeneousAuditError 直接阻断
     */
    runCrossModelAudit(proposalId: string, opts: {
        authorModelId: string;
        reviewerModelId: string;
        reviewer?: CrossModelReviewer;
    }): Promise<NonNullable<EvolutionProposal['auditResult']>>;
    /** 人类一键审批通过（L3_meta 会自动备份旧配置快照并写入新配置，仍可随时回滚） */
    approveProposalByHuman(proposalId: string, note?: string): EvolutionProposal;
    /** 人类一键驳回 */
    rejectProposalByHuman(proposalId: string, reason?: string): EvolutionProposal;
    /**
     * 按当前放权档位（1保守 / 2顺手托管 / 3全速）自动驱动提案全流程：
     * - L0 封条校验与静态红队拦截在任何档位都 100% 强制生效；
     * - 2 档默认：过模拟考+静态红队后自动进 Canary 或带快照生效，看板随时一键撤回。
     */
    autoProcessProposal(proposalId: string, opts?: {
        authorModelId?: string;
        reviewerModelId?: string;
        reviewer?: CrossModelReviewer;
        evaluator?: ReplayEvaluator;
        extraCases?: ReplayCase[];
        canaryConfig?: {
            sampleRate: number;
            minSessions: number;
            maxInterruptRate: number;
        };
    }): Promise<{
        proposal: EvolutionProposal;
        actionTaken: string;
        autonomyLevel: AutonomyLevel;
    }>;
    /** 进入 Canary 灰度阶段：自动创建旧版快照供秒级回滚 */
    enterCanary(proposalId: string, config: {
        sampleRate: number;
        minSessions: number;
        maxInterruptRate: number;
    }, onUninstall?: () => void): EvolutionProposal;
    /**
     * 观测一次 Canary 会话结果：打断率超标或连续打断 >= 2 次时自动秒级熔断回滚
     */
    observeCanarySession(proposalId: string, outcome: CanarySessionOutcome): {
        status: 'observing' | 'ready_to_promote' | 'rolled_back';
        reason?: string;
    };
    /** 灰度指标健康，正式晋级转正 */
    promote(proposalId: string): {
        snapshotId: string;
    };
    /** 秒级回滚至变更前快照（支持 L1_skill 与 L3_meta） */
    rollback(proposalId: string, _reason: string): EvolutionProposal;
}
//# sourceMappingURL=gatekeeper.d.ts.map