/**
 * L3 夜间做梦巩固与 Skill GC（EvoDreamer）
 * - 遵守 dailyEvoTokenBudget 预算硬闸门
 * - Skill GC：归档长期未用/低衰减僵尸技能
 * - 碎片技能去重合并（零 LLM Jaccard 相似度）
 * - 失败聚类提交疫苗提案
 * - 标记可编译为确定性插件的高频技能
 * - 输出简体中文《进化战报》
 */
import type { FlashBooster } from '../flash-booster/booster.js';
import type { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { TelemetryCollector } from '../telemetry/collector.js';
import type { DreamerConsolidationResult } from '../types.js';
export declare class EvoDreamer {
    readonly reportsDir: string;
    private readonly skillManager;
    private readonly telemetry;
    private readonly flashBooster;
    private readonly gatekeeper;
    constructor(evoRoot: string, opts: {
        skillManager: SkillLoopManager;
        telemetry: TelemetryCollector;
        flashBooster: FlashBooster;
        gatekeeper: EvolutionGatekeeper;
    });
    private archiveSkillFile;
    runConsolidation(opts?: {
        dryRun?: boolean;
        staleDays?: number;
        similarityThreshold?: number;
        estimatedTokens?: number;
        now?: Date;
    }): DreamerConsolidationResult;
}
//# sourceMappingURL=dreamer.d.ts.map