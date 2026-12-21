/**
 * L3 元优化器（MetaOptimizer）
 * 根据真实运行指标（技能复用率、疫苗误报率、Flash 借脑次数）反向生成进化策略调优提案，
 * 严禁绕过异构审计与人类审批直接改动线上策略。
 */

import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { FlashBooster } from '../flash-booster/booster.js';
import type { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { VaccineEngine } from '../vaccine/engine.js';
import type {
  EvolutionProposal,
  MetaConfig,
  MetaOptimizationMetrics,
} from '../types.js';

export const DEFAULT_META_CONFIG: MetaConfig = {
  version: '1.0.0',
  minDistillMatches: 3,
  vaccineClusterThreshold: 2,
  maxExposedTools: 8,
  stuckRetryThreshold: 2,
  reflectorGuidance: '优先沉淀可复用的 strict_steps 傻瓜式步骤，确保验证命令明确可执行。',
  updatedAt: new Date(0).toISOString(),
};

export class MetaOptimizer {
  readonly metaConfigPath: string;
  private readonly skillManager: SkillLoopManager;
  private readonly vaccine: VaccineEngine;
  private readonly flashBooster: FlashBooster;
  private readonly gatekeeper: EvolutionGatekeeper;

  constructor(
    evoRoot: string,
    opts: {
      skillManager: SkillLoopManager;
      vaccine: VaccineEngine;
      flashBooster: FlashBooster;
      gatekeeper: EvolutionGatekeeper;
    }
  ) {
    this.metaConfigPath = nodePath.join(evoRoot, 'lineage', 'meta-config.json');
    this.skillManager = opts.skillManager;
    this.vaccine = opts.vaccine;
    this.flashBooster = opts.flashBooster;
    this.gatekeeper = opts.gatekeeper;
  }

  getMetaConfig(): MetaConfig {
    if (!fs.existsSync(this.metaConfigPath)) {
      return { ...DEFAULT_META_CONFIG };
    }
    return {
      ...DEFAULT_META_CONFIG,
      ...(JSON.parse(fs.readFileSync(this.metaConfigPath, 'utf8')) as Partial<MetaConfig>),
    };
  }

  collectMetrics(): MetaOptimizationMetrics {
    const activeSkills = this.skillManager.listAllActive();
    const archiveDir = this.skillManager.archiveDir;
    const archivedSkillCount = fs.existsSync(archiveDir)
      ? fs.readdirSync(archiveDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length
      : 0;

    const totalHits = activeSkills.reduce((acc, s) => acc + s.hitCount, 0);
    const avgSkillHits = activeSkills.length > 0 ? Number((totalHits / activeSkills.length).toFixed(2)) : 0;
    const compiledPluginCount = activeSkills.filter((s) => Boolean(s.compiledPluginId)).length;

    const vacStats = this.vaccine.getStats();
    const totalInterventions = vacStats.totalBlocked + vacStats.totalRewritten + vacStats.totalWarned;
    const vaccineFalsePositiveRate =
      totalInterventions > 0
        ? Number((vacStats.totalFalsePositives / totalInterventions).toFixed(3))
        : 0;

    return {
      activeSkillCount: activeSkills.length,
      archivedSkillCount,
      avgSkillHits,
      vaccineFalsePositiveRate,
      teacherEscalations: this.flashBooster.teacherEscalations,
      compiledPluginCount,
    };
  }

  /**
   * 分析当前进化效果并生成 L3_meta 提案（不直接修改配置，需走异构审计 + 人工审批）
   */
  analyzeAndPropose(opts: { authorModelId: string }): {
    metrics: MetaOptimizationMetrics;
    proposal?: EvolutionProposal;
    reasons: string[];
  } {
    const metrics = this.collectMetrics();
    const current = this.getMetaConfig();
    const delta: Partial<MetaConfig> = {};
    const reasons: string[] = [];

    if (metrics.vaccineFalsePositiveRate > 0.25) {
      delta.vaccineClusterThreshold = Math.min(5, current.vaccineClusterThreshold + 1);
      reasons.push(
        `疫苗误报率 ${(metrics.vaccineFalsePositiveRate * 100).toFixed(1)}% 偏高，建议提高自动建规则聚类阈值至 ${delta.vaccineClusterThreshold}`
      );
    }

    if (metrics.teacherEscalations >= 2) {
      delta.maxExposedTools = Math.max(4, current.maxExposedTools - 2);
      delta.reflectorGuidance =
        'Flash 近期借脑偏多：进一步收紧每轮工具数，强化 strict_steps 前置校验与报错锚点说明。';
      reasons.push(
        `检测到 ${metrics.teacherEscalations} 次借脑，建议将每轮暴露工具上限收紧至 ${delta.maxExposedTools}`
      );
    }

    const totalSkills = metrics.activeSkillCount + metrics.archivedSkillCount;
    if (totalSkills >= 4 && metrics.archivedSkillCount / totalSkills > 0.4) {
      delta.minDistillMatches = Math.min(6, current.minDistillMatches + 1);
      reasons.push(
        `归档废手册占比偏高（${metrics.archivedSkillCount}/${totalSkills}），建议提高自动沉淀门槛至 ${delta.minDistillMatches} 次`
      );
    }

    if (Object.keys(delta).length === 0) {
      return { metrics, reasons: ['当前进化指标健康，无需调整元策略参数'] };
    }

    const proposal = this.gatekeeper.submitMetaProposal({
      targetId: 'meta-config',
      baseVersion: current.version,
      configDelta: delta,
      rationale: `[author=${opts.authorModelId}] ${reasons.join('；')}`,
      sourceTrajectoryIds: [],
    });

    return { metrics, proposal, reasons };
  }
}
