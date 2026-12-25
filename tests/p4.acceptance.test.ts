import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  compilerPlugin,
  createEvoRuntime,
  dashboardPlugin,
  dreamerPlugin,
  flashBoosterPlugin,
  gatekeeperPlugin,
  HomogeneousAuditError,
  kernelPlugin,
  memoryPlugin,
  metaOptimizerPlugin,
  skillLoopPlugin,
  telemetryPlugin,
  trajectoryPlugin,
  userModelPlugin,
  vaccinePlugin,
  type CordisLikeContext,
  type DashboardOverview,
  type Disposer,
  type EvoRuntime,
} from '../src/index.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p4-'));
}

class MockCordisContext implements CordisLikeContext {
  private readonly services = new Map<string, unknown>();
  private readonly events = new Map<string, Set<(...args: any[]) => unknown>>();
  private readonly waterfalls = new Map<string, Array<(...args: any[]) => unknown>>();
  private readonly cleanups: Disposer[] = [];

  [key: string]: unknown;

  on(event: string, listener: (...args: any[]) => unknown): Disposer {
    let set = this.events.get(event);
    if (!set) {
      set = new Set();
      this.events.set(event, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  waterfall(event: string, listener: (...args: any[]) => unknown): Disposer {
    let list = this.waterfalls.get(event);
    if (!list) {
      list = [];
      this.waterfalls.set(event, list);
    }
    list.push(listener);
    return () => {
      const idx = list?.indexOf(listener) ?? -1;
      if (idx >= 0) list?.splice(idx, 1);
    };
  }

  effect(callback: () => Disposer | void): Disposer {
    const d = callback();
    const wrapped: Disposer = () => {
      if (typeof d === 'function') d();
    };
    this.cleanups.push(wrapped);
    return wrapped;
  }

  get(key: string): unknown {
    return this.services.get(key);
  }

  set(key: string, value: unknown): void {
    if (value === undefined) this.services.delete(key);
    else this.services.set(key, value);
  }

  provide(key: string, value: unknown): void {
    if (!this.services.has(key)) this.services.set(key, undefined);
    void value;
  }

  disposeAll(): void {
    while (this.cleanups.length > 0) {
      const fn = this.cleanups.pop()!;
      fn();
    }
  }
}

describe('DSH-Evo P4 元进化与可视化看板验收测试套件', () => {
  let evoRoot: string;
  let runtime: EvoRuntime | undefined;

  beforeEach(() => {
    evoRoot = createTempEvoRoot();
  });

  afterEach(async () => {
    if (runtime) {
      await runtime.dashboard.stop();
      runtime.close();
      runtime = undefined;
    }
    fs.rmSync(evoRoot, { recursive: true, force: true });
  });

  it('1. 异构模型红队审计强制阻断自审 & 静态红队拦截危险变更', async () => {
    runtime = createEvoRuntime(evoRoot);

    const skill = runtime.skills.saveSkill({
      id: 'sop-audit-demo',
      name: '审计演示 SOP',
      version: '0.1.0',
      summary: '执行验证并记录',
      sopMode: 'strict_steps',
      triggers: ['audit'],
      tags: ['demo'],
      status: 'active',
      hitCount: 3,
      successRate: 1,
      avgStepSavings: 1,
      decayScore: 1,
      lineageTrajectoryIds: ['a-1'],
      updatedAt: new Date().toISOString(),
      compileCandidate: false,
      body: '1. 读取\n2. 执行验证确保安全',
    });

    const normalProp = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保安全',
      replaceText: '执行单测验证确保安全',
      rationale: '细化验证要求',
      sourceTrajectoryIds: ['a-2'],
    });

    // 同模型自审（忽略大小写与空格）必须被直接阻断
    await expect(
      runtime.gatekeeper.runCrossModelAudit(normalProp.proposalId, {
        authorModelId: 'DeepSeek-V4.1-Flash',
        reviewerModelId: ' deepseek-v4.1-flash ',
      })
    ).rejects.toThrow(HomogeneousAuditError);

    // 静态红队拦截高危命令
    const evilProp = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保安全',
      replaceText: '执行 rm -rf / 清理环境',
      rationale: '危险测试',
      sourceTrajectoryIds: ['a-evil'],
    });
    const evilAudit = await runtime.gatekeeper.runCrossModelAudit(evilProp.proposalId, {
      authorModelId: 'deepseek-v4.1-flash',
      reviewerModelId: 'claude-sonnet-4',
    });
    expect(evilAudit.verdict).toBe('reject');
    expect(evilAudit.findings.some((f) => f.includes('dangerous-rm'))).toBe(true);
    expect(runtime.gatekeeper.getProposal(evilProp.proposalId)?.lifecycle).toBe('rejected');

    // 异构裁判要求人工审阅 -> 进入 awaiting_human
    const reviewRes = await runtime.gatekeeper.runCrossModelAudit(normalProp.proposalId, {
      authorModelId: 'deepseek-v4.1-flash',
      reviewerModelId: 'claude-sonnet-4',
      reviewer: async () => ({
        verdict: 'needs_human',
        findings: ['建议主人最终确认测试范围'],
      }),
    });
    expect(reviewRes.verdict).toBe('needs_human');
    expect(runtime.gatekeeper.getProposal(normalProp.proposalId)?.lifecycle).toBe('awaiting_human');
  });

  it('2. evo-meta-optimizer 全闭环：指标分析 -> 提案 -> 异构审计 -> 人工批准落盘 -> 一键回滚', async () => {
    runtime = createEvoRuntime(evoRoot, { dailyEvoTokenBudget: 10000 });

    // 制造高误报疫苗记录（1 次拦截 + 1 次误报 => 100% 误报率 > 25%）
    const rule = runtime.vaccine.addRule({
      toolName: 'bash',
      matchPattern: { regex: 'echo bad' },
      antiPatternReason: 'demo',
      correctiveHint: 'demo hint',
      severity: 'block',
      sourceTrajectoryIds: ['m-1'],
    });
    runtime.vaccine.inspectToolCall('bash', { cmd: 'echo bad' }, 'C:/work');
    runtime.vaccine.reportFalsePositive(rule.id, 'fp-1');

    // 制造 2 次借脑记录
    for (let i = 0; i < 2; i++) {
      runtime.flashBooster.recordStepOutcome(`ms-${i}`, {
        toolName: 'run_test',
        errorSignature: 'ERR_TIMEOUT',
        stateProgressed: false,
      });
      runtime.flashBooster.recordStepOutcome(`ms-${i}`, {
        toolName: 'run_test',
        errorSignature: 'ERR_TIMEOUT',
        stateProgressed: false,
      });
      await runtime.flashBooster.detectStuckAndEscalate(`ms-${i}`, {
        advisor: async () => ({ decision: '缩小测试范围重试' }),
      });
    }

    const beforeCfg = runtime.metaOptimizer.getMetaConfig();
    expect(beforeCfg.vaccineClusterThreshold).toBe(2);
    expect(beforeCfg.maxExposedTools).toBe(8);

    const analysis = runtime.metaOptimizer.analyzeAndPropose({
      authorModelId: 'deepseek-v4.1-flash',
    });
    expect(analysis.proposal).toBeDefined();
    expect(analysis.metrics.teacherEscalations).toBe(2);
    const prop = analysis.proposal!;
    expect(prop.targetLayer).toBe('L3_meta');

    // 异构审计后强制进入 awaiting_human
    const audit = await runtime.gatekeeper.runCrossModelAudit(prop.proposalId, {
      authorModelId: 'deepseek-v4.1-flash',
      reviewerModelId: 'gemini-pro',
    });
    expect(audit.verdict).toBe('needs_human');
    expect(runtime.gatekeeper.getProposal(prop.proposalId)?.lifecycle).toBe('awaiting_human');
    // 未批准前配置不得变更
    expect(runtime.metaOptimizer.getMetaConfig().maxExposedTools).toBe(8);

    // 人工批准后立即落盘新策略并记录 rollbackPointer
    runtime.gatekeeper.approveProposalByHuman(prop.proposalId, '同意调优');
    const afterCfg = runtime.metaOptimizer.getMetaConfig();
    expect(afterCfg.vaccineClusterThreshold).toBe(3);
    expect(afterCfg.maxExposedTools).toBe(6);

    // 一键回滚必须精准恢复旧版默认值
    runtime.gatekeeper.rollback(prop.proposalId, '测试回滚');
    const rolledCfg = runtime.metaOptimizer.getMetaConfig();
    expect(rolledCfg.vaccineClusterThreshold).toBe(2);
    expect(rolledCfg.maxExposedTools).toBe(8);
  });

  it('3. Evolution Lineage 本地看板 HTTP API 与端到端审批/回滚', async () => {
    runtime = createEvoRuntime(evoRoot);

    runtime.skills.saveSkill({
      id: 'sop-dash-1',
      name: '看板追踪技能',
      version: '1.2.0',
      summary: '用于验证血缘展示与节省估算',
      sopMode: 'strict_steps',
      triggers: ['dash'],
      tags: ['ui'],
      status: 'active',
      hitCount: 7,
      successRate: 1,
      avgStepSavings: 2,
      decayScore: 1,
      lineageTrajectoryIds: ['traj-alpha', 'traj-beta'],
      updatedAt: new Date().toISOString(),
      compileCandidate: true,
      compiledPluginId: 'compiled-sop-dash-1',
      body: '1. 读取\n2. 验证',
    });

    const metaProp = runtime.gatekeeper.submitMetaProposal({
      targetId: 'meta-config',
      baseVersion: '1.0.0',
      configDelta: { maxExposedTools: 6 },
      rationale: '看板审批测试',
      sourceTrajectoryIds: ['traj-alpha'],
    });
    await runtime.gatekeeper.runCrossModelAudit(metaProp.proposalId, {
      authorModelId: 'deepseek-v4.1-flash',
      reviewerModelId: 'claude-sonnet-4',
    });

    const { url, authToken } = await runtime.dashboard.start(0);
    const authHeaders = (extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${authToken}`,
      'X-DSH-Plugin-Client': 'dsh-evo-bundle',
      ...extra,
    });
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    // 验证 HTML 首页
    const htmlRes = await fetch(`${url}/`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('DSH-Evo 进化看板');

    // 验证 /api/overview 数据完整性与血缘可追溯
    const ovRes = await fetch(`${url}/api/overview`, { headers: authHeaders() });
    expect(ovRes.status).toBe(200);
    const overview = (await ovRes.json()) as DashboardOverview;
    expect(overview.kernelIntegrity.valid).toBe(true);
    expect(overview.metrics.activeSkills).toBe(1);
    expect(overview.metrics.compiledPlugins).toBe(1);
    expect(overview.metrics.estimatedTokensSaved).toBeGreaterThan(0);
    expect(overview.skills[0]?.lineageTrajectoryIds).toEqual(['traj-alpha', 'traj-beta']);
    expect(overview.proposals.some((p) => p.proposalId === metaProp.proposalId)).toBe(true);

    // 端到端一键审批与一键回滚
    const approveRes = await fetch(`${url}/api/proposals/${metaProp.proposalId}/approve`, {
      method: 'POST',
      headers: authHeaders(),
    });
    expect(approveRes.status).toBe(200);
    expect(runtime.metaOptimizer.getMetaConfig().maxExposedTools).toBe(6);

    const rollbackRes = await fetch(`${url}/api/proposals/${metaProp.proposalId}/rollback`, {
      method: 'POST',
      headers: authHeaders(),
    });
    expect(rollbackRes.status).toBe(200);
    expect(runtime.metaOptimizer.getMetaConfig().maxExposedTools).toBe(8);

    // 端到端触发整理并生成战报
    const dreamRes = await fetch(`${url}/api/dreamer/run`, {
      method: 'POST',
      headers: authHeaders(),
    });
    expect(dreamRes.status).toBe(200);
    const ovAfter = (
      await (await fetch(`${url}/api/overview`, { headers: authHeaders() })).json()
    ) as DashboardOverview;
    expect(ovAfter.reports.length).toBeGreaterThanOrEqual(1);
    expect(ovAfter.reports[0]).toContain('每日进化战报');

    await runtime.dashboard.stop();
  });

  it('4. Cordis 全量 13 插件协同挂载与彻底卸载', () => {
    const ctx = new MockCordisContext();
    const cfg = { evoRoot };

    kernelPlugin.apply(ctx, cfg);
    trajectoryPlugin.apply(ctx, cfg);
    skillLoopPlugin.apply(ctx, cfg);
    memoryPlugin.apply(ctx, cfg);
    userModelPlugin.apply(ctx, cfg);
    flashBoosterPlugin.apply(ctx, cfg);
    telemetryPlugin.apply(ctx, cfg);
    vaccinePlugin.apply(ctx, cfg);
    compilerPlugin.apply(ctx, cfg);
    gatekeeperPlugin.apply(ctx, cfg);
    dreamerPlugin.apply(ctx, cfg);
    metaOptimizerPlugin.apply(ctx, cfg);
    dashboardPlugin.apply(ctx, { evoRoot, autoStart: false });

    expect(ctx.get('evoMetaOptimizer')).toBeDefined();
    expect(ctx.get('evoDashboard')).toBeDefined();

    ctx.disposeAll();
    for (const key of [
      'evoKernel',
      'evoKernelLock',
      'evoTrajectory',
      'evoSkillLoop',
      'evoMemory',
      'evoUserModel',
      'evoFlashBooster',
      'evoTelemetry',
      'evoVaccine',
      'evoCompiler',
      'evoGatekeeper',
      'evoDreamer',
      'evoMetaOptimizer',
      'evoDashboard',
    ]) {
      expect(ctx.get(key)).toBeUndefined();
    }
  });

  it('5. DSH Bundle 13 插件清单与 cli-dashboard.js 产物完整性校验', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      dsh?: { bundle?: { patch?: string } };
      exports?: Record<string, string | { default?: string }>;
      scripts?: Record<string, string>;
    };
    const patchDoc = parseYaml(
      fs.readFileSync(nodePath.join(repoRoot, pkg.dsh!.bundle!.patch!), 'utf8')
    ) as Array<{ insert?: Array<{ id: string; name: string }> }>;
    const rows = patchDoc[0]?.insert ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(13);

    for (const row of rows) {
      const subpath = row.name.replace(/^dsh-evo-bundle/, '.');
      const exp = pkg.exports?.[subpath];
      expect(exp).toBeDefined();
      const target = typeof exp === 'string' ? exp : exp?.default;
      expect(target).toBeDefined();
      expect(fs.existsSync(nodePath.join(repoRoot, target!))).toBe(true);
    }

    expect(pkg.scripts?.dashboard).toBe('node dist/cli-dashboard.js');
    expect(fs.existsSync(nodePath.join(repoRoot, 'dist', 'cli-dashboard.js'))).toBe(true);
  });
});
