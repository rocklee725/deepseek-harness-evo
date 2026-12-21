/**
 * L3 夜间做梦巩固与 Skill GC（EvoDreamer）
 * - 遵守 dailyEvoTokenBudget 预算硬闸门
 * - Skill GC：归档长期未用/低衰减僵尸技能
 * - 碎片技能去重合并（零 LLM Jaccard 相似度）
 * - 失败聚类提交疫苗提案
 * - 标记可编译为确定性插件的高频技能
 * - 输出简体中文《进化战报》
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
function tokenizeForSimilarity(doc) {
    const raw = [doc.name, doc.summary, ...doc.triggers, ...doc.tags].join(' ').toLowerCase();
    const ascii = raw.match(/[a-z0-9_]{2,}/g) ?? [];
    const cjkBlocks = raw.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
    const cjkBigrams = [];
    for (const block of cjkBlocks) {
        cjkBigrams.push(block);
        for (let i = 0; i < block.length - 1; i++) {
            cjkBigrams.push(block.slice(i, i + 2));
        }
    }
    return new Set([...ascii, ...cjkBigrams]);
}
function jaccard(a, b) {
    if (a.size === 0 || b.size === 0)
        return 0;
    let inter = 0;
    for (const x of a) {
        if (b.has(x))
            inter += 1;
    }
    const union = a.size + b.size - inter;
    return union === 0 ? 0 : inter / union;
}
export class EvoDreamer {
    reportsDir;
    skillManager;
    telemetry;
    flashBooster;
    gatekeeper;
    constructor(evoRoot, opts) {
        this.reportsDir = nodePath.join(evoRoot, 'reports');
        fs.mkdirSync(this.reportsDir, { recursive: true });
        this.skillManager = opts.skillManager;
        this.telemetry = opts.telemetry;
        this.flashBooster = opts.flashBooster;
        this.gatekeeper = opts.gatekeeper;
    }
    archiveSkillFile(skill) {
        const activeDir = nodePath.join(this.skillManager.activeDir, skill.id);
        const archivedDoc = { ...skill, status: 'archived' };
        this.skillManager.saveSkill(archivedDoc);
        if (fs.existsSync(activeDir)) {
            fs.rmSync(activeDir, { recursive: true, force: true });
        }
    }
    runConsolidation(opts = {}) {
        const now = opts.now ?? new Date();
        const dateStr = now.toISOString().slice(0, 10);
        const reportPath = nodePath.join(this.reportsDir, `${dateStr}-evolution.md`);
        const dryRun = opts.dryRun ?? false;
        const staleDays = opts.staleDays ?? 30;
        const similarityThreshold = opts.similarityThreshold ?? 0.65;
        const estimatedTokens = opts.estimatedTokens ?? 2000;
        // 预算硬闸门
        const budget = dryRun
            ? { allowed: true, remaining: this.flashBooster.config.dailyEvoTokenBudget }
            : this.flashBooster.consumeEvolutionBudget(estimatedTokens);
        if (!budget.allowed) {
            const skippedReport = [
                `# 每日进化战报（${dateStr}）`,
                '',
                '> 本次夜间巩固因每日进化预算耗尽而安全跳过，顺延至次日。',
                '',
                `- **剩余预算**：${budget.remaining} Token`,
                '',
            ].join('\n');
            fs.writeFileSync(reportPath, skippedReport, 'utf8');
            return {
                skippedByBudget: true,
                mergedSkillIds: [],
                archivedSkillIds: [],
                newVaccineProposals: [],
                compileCandidateIds: [],
                reportPath,
                budgetRemaining: budget.remaining,
            };
        }
        const activeSkills = this.skillManager.listAllActive();
        const archivedSkillIds = [];
        const mergedSkillIds = [];
        const remaining = [];
        const staleMs = staleDays * 24 * 60 * 60 * 1000;
        // 1. Skill GC：归档僵尸技能
        for (const skill of activeSkills) {
            const lastRef = skill.lastUsedAt ?? skill.updatedAt;
            const ageMs = now.getTime() - new Date(lastRef).getTime();
            const isZombie = skill.decayScore < 0.2 || (skill.hitCount === 0 && ageMs > staleMs);
            if (isZombie) {
                archivedSkillIds.push(skill.id);
                if (!dryRun) {
                    this.archiveSkillFile(skill);
                }
            }
            else {
                remaining.push(skill);
            }
        }
        // 2. 碎片技能去重合并（按 hitCount 降序保留主技能）
        const removedSet = new Set();
        const tokenCache = new Map();
        for (const s of remaining) {
            tokenCache.set(s.id, tokenizeForSimilarity(s));
        }
        for (let i = 0; i < remaining.length; i++) {
            const primary = remaining[i];
            if (removedSet.has(primary.id))
                continue;
            for (let j = i + 1; j < remaining.length; j++) {
                const dup = remaining[j];
                if (removedSet.has(dup.id))
                    continue;
                const sim = jaccard(tokenCache.get(primary.id), tokenCache.get(dup.id));
                if (sim >= similarityThreshold) {
                    removedSet.add(dup.id);
                    mergedSkillIds.push(dup.id);
                    if (!dryRun) {
                        const mergedDoc = {
                            ...primary,
                            hitCount: primary.hitCount + dup.hitCount,
                            triggers: Array.from(new Set([...primary.triggers, ...dup.triggers])).slice(0, 12),
                            tags: Array.from(new Set([...primary.tags, ...dup.tags])),
                            lineageTrajectoryIds: Array.from(new Set([...primary.lineageTrajectoryIds, ...dup.lineageTrajectoryIds])),
                            compileCandidate: primary.compileCandidate || primary.hitCount + dup.hitCount >= 5,
                        };
                        this.skillManager.saveSkill(mergedDoc);
                        this.archiveSkillFile(dup);
                        remaining[i] = mergedDoc;
                    }
                }
            }
        }
        // 3. 失败聚类 -> 生成疫苗候选提案
        const clusters = this.telemetry.getFailureClusters(2);
        const existingVaccineTargets = new Set(this.gatekeeper
            .listProposals()
            .filter((p) => p.targetLayer === 'L2_vaccine')
            .map((p) => p.targetId));
        const newVaccineProposals = [];
        for (const cluster of clusters) {
            const targetId = `vac-${cluster.toolName}-${cluster.errorSignature.slice(0, 24).replace(/[^a-zA-Z0-9]+/g, '-')}`;
            if (existingVaccineTargets.has(targetId))
                continue;
            if (!dryRun) {
                const prop = this.gatekeeper.submitVaccineProposal({
                    targetId,
                    rule: {
                        toolName: cluster.toolName,
                        errorSignature: cluster.errorSignature,
                        count: cluster.count,
                    },
                    rationale: `夜间复盘发现工具 ${cluster.toolName} 重复报错 ${cluster.count} 次：${cluster.errorSignature}`,
                    sourceTrajectoryIds: cluster.sessionIds,
                });
                newVaccineProposals.push(prop.proposalId);
            }
            else {
                newVaccineProposals.push(`dryrun:${targetId}`);
            }
        }
        // 4. 筛选可编译为确定性插件的高频技能
        const compileCandidateIds = [];
        for (const skill of remaining) {
            if (removedSet.has(skill.id))
                continue;
            if (skill.hitCount >= 5 && skill.successRate >= 0.9 && !skill.compiledPluginId) {
                compileCandidateIds.push(skill.id);
                if (!dryRun && !skill.compileCandidate) {
                    this.skillManager.saveSkill({ ...skill, compileCandidate: true });
                }
            }
        }
        // 5. 输出人类可读的简体中文《进化战报》
        const reportLines = [
            `# 每日进化战报（${dateStr}${dryRun ? ' · 预演模式' : ''}）`,
            '',
            '## 一句话总览',
            `昨晚自动清理了 **${archivedSkillIds.length}** 本过期废手册、合并了 **${mergedSkillIds.length}** 份重复技能、提交了 **${newVaccineProposals.length}** 个避坑疫苗提案、标记了 **${compileCandidateIds.length}** 个可打包为小程序的熟练技能。`,
            '',
            '## 详情清单',
            `- **已归档僵尸技能（Skill GC）**：${archivedSkillIds.length > 0 ? archivedSkillIds.join(', ') : '无'}`,
            `- **已去重合并技能**：${mergedSkillIds.length > 0 ? mergedSkillIds.join(', ') : '无'}`,
            `- **新增避坑疫苗提案**：${newVaccineProposals.length > 0 ? newVaccineProposals.join(', ') : '无'}`,
            `- **建议编译为确定性插件**：${compileCandidateIds.length > 0 ? compileCandidateIds.join(', ') : '无'}`,
            `- **当日剩余进化预算**：${budget.remaining} Token`,
            '',
            '> 说明：所有归档技能都保留在 `~/.dsh-evo/skills/archive/` 中，随时可恢复，不会丢数据。',
            '',
        ];
        fs.writeFileSync(reportPath, reportLines.join('\n'), 'utf8');
        return {
            skippedByBudget: false,
            mergedSkillIds,
            archivedSkillIds,
            newVaccineProposals,
            compileCandidateIds,
            reportPath,
            budgetRemaining: budget.remaining,
        };
    }
}
//# sourceMappingURL=dreamer.js.map