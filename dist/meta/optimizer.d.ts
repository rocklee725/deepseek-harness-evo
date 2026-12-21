/**
 * L3 元优化器（MetaOptimizer）
 * 根据真实运行指标（技能复用率、疫苗误报率、Flash 借脑次数）反向生成进化策略调优提案，
 * 严禁绕过异构审计与人类审批直接改动线上策略。
 */
import type { FlashBooster } from '../flash-booster/booster.js';
import type { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { VaccineEngine } from '../vaccine/engine.js';
import type { EvolutionProposal, MetaConfig, MetaOptimizationMetrics } from '../types.js';
export declare const DEFAULT_META_CONFIG: MetaConfig;
export declare class MetaOptimizer {
    readonly metaConfigPath: string;
    private readonly skillManager;
    private readonly vaccine;
    private readonly flashBooster;
    private readonly gatekeeper;
    constructor(evoRoot: string, opts: {
        skillManager: SkillLoopManager;
        vaccine: VaccineEngine;
        flashBooster: FlashBooster;
        gatekeeper: EvolutionGatekeeper;
    });
    getMetaConfig(): MetaConfig;
    collectMetrics(): MetaOptimizationMetrics;
    /**
     * 分析当前进化效果并生成 L3_meta 提案（不直接修改配置，需走异构审计 + 人工审批）
     */
    analyzeAndPropose(opts: {
        authorModelId: string;
    }): {
        metrics: MetaOptimizationMetrics;
        proposal?: EvolutionProposal;
        reasons: string[];
    };
}
//# sourceMappingURL=optimizer.d.ts.map