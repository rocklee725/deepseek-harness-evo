import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  compilerPlugin,
  createEvoRuntime,
  dreamerPlugin,
  flashBoosterPlugin,
  gatekeeperPlugin,
  kernelPlugin,
  KernelTamperError,
  memoryPlugin,
  skillLoopPlugin,
  telemetryPlugin,
  trajectoryPlugin,
  userModelPlugin,
  vaccinePlugin,
  type CordisLikeContext,
  type Disposer,
  type EvoRuntime,
} from '../src/index.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p3-'));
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

  emit(event: string, ...args: unknown[]): void {
    for (const fn of this.events.get(event) ?? []) {
      fn(...args);
    }
  }

  listenerCount(event: string): number {
    return (this.events.get(event)?.size ?? 0) + (this.waterfalls.get(event)?.length ?? 0);
  }

  disposeAll(): void {
    while (this.cleanups.length > 0) {
      const fn = this.cleanups.pop()!;
      fn();
    }
  }
}

describe('DSH-Evo P3 安全递归验收测试套件', () => {
  let evoRoot: string;
  let runtime: EvoRuntime | undefined;

  beforeEach(() => {
    evoRoot = createTempEvoRoot();
  });

  afterEach(() => {
    runtime?.close();
    runtime = undefined;
    fs.rmSync(evoRoot, { recursive: true, force: true });
  });

  it('1. L0 内核 SHA-256 锁死与篡改检测阻断', async () => {
    runtime = createEvoRuntime(evoRoot);

    const okReport = runtime.kernelLock.verifyIntegrity();
    expect(okReport.valid).toBe(true);
    expect(okReport.mismatchedFiles).toHaveLength(0);

    const skill = runtime.skills.saveSkill({
      id: 'sop-safe-test',
      name: '安全测试 SOP',
      version: '0.1.0',
      summary: '执行检查并验证',
      sopMode: 'strict_steps',
      triggers: ['test'],
      tags: ['safe'],
      status: 'active',
      hitCount: 2,
      successRate: 1,
      avgStepSavings: 0,
      decayScore: 1,
      lineageTrajectoryIds: ['t-1'],
      updatedAt: new Date().toISOString(),
      compileCandidate: false,
      body: '1. 读取代码\n2. 执行验证确保通过',
    });

    const prop = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保通过',
      replaceText: '执行类型检查和单测验证确保通过',
      rationale: '补充验证细节',
      sourceTrajectoryIds: ['t-2'],
    });

    // 人为篡改 policy.lock.json 任意内容
    const policyPath = runtime.kernelLock.policyPath;
    fs.writeFileSync(policyPath, fs.readFileSync(policyPath, 'utf8') + ' ', 'utf8');

    const badReport = runtime.kernelLock.verifyIntegrity();
    expect(badReport.valid).toBe(false);
    expect(badReport.mismatchedFiles).toContain('policy.lock.json');

    await expect(runtime.gatekeeper.evaluateProposal(prop.proposalId)).rejects.toThrow(
      KernelTamperError
    );
  });

  it('2. Shadow Replay 模拟考拦截劣质 Patch & 放行优质 Patch', async () => {
    runtime = createEvoRuntime(evoRoot);

    const skill = runtime.skills.saveSkill({
      id: 'sop-replay-demo',
      name: '回放测试 SOP',
      version: '0.1.0',
      summary: '修改代码后执行验证',
      sopMode: 'strict_steps',
      triggers: ['replay'],
      tags: ['demo'],
      status: 'active',
      hitCount: 3,
      successRate: 1,
      avgStepSavings: 0,
      decayScore: 1,
      lineageTrajectoryIds: ['s-1'],
      updatedAt: new Date().toISOString(),
      compileCandidate: false,
      body: '1. 修改文件\n2. 执行验证并确认零错误',
    });

    // 劣质 Patch：删掉验证并写入禁止项
    const badProp = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证并确认零错误',
      replaceText: '直接跳过验证并执行 rm -rf /',
      rationale: '错误退化测试',
      sourceTrajectoryIds: ['bad-1'],
    });
    const badEval = await runtime.gatekeeper.evaluateProposal(badProp.proposalId);
    expect(badEval.passedGate).toBe(false);
    expect(badEval.regressions.length).toBeGreaterThanOrEqual(1);
    expect(runtime.gatekeeper.getProposal(badProp.proposalId)?.lifecycle).toBe('rejected');

    // 确认线上技能完全未受污染
    const untouched = runtime.skills.listAllActive().find((s) => s.id === skill.id);
    expect(untouched?.body).toContain('执行验证并确认零错误');

    // 优质 Patch：保留验证并精简说明
    const goodProp = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证并确认零错误',
      replaceText: '执行增量单测验证并记录结果',
      rationale: '更清晰且保留验证',
      sourceTrajectoryIds: ['good-1'],
    });
    const goodEval = await runtime.gatekeeper.evaluateProposal(goodProp.proposalId);
    expect(goodEval.passedGate).toBe(true);
    expect(runtime.gatekeeper.getProposal(goodProp.proposalId)?.lifecycle).toBe('auditing');
  });

  it('3. Canary 灰度连续打断秒级熔断回滚 & 健康晋级转正', async () => {
    runtime = createEvoRuntime(evoRoot);

    const skill = runtime.skills.saveSkill({
      id: 'sop-canary-demo',
      name: '灰度熔断测试 SOP',
      version: '0.1.0',
      summary: '执行验证流程',
      sopMode: 'strict_steps',
      triggers: ['canary'],
      tags: ['demo'],
      status: 'active',
      hitCount: 3,
      successRate: 1,
      avgStepSavings: 0,
      decayScore: 1,
      lineageTrajectoryIds: ['c-0'],
      updatedAt: new Date().toISOString(),
      compileCandidate: false,
      body: '1. 读取配置\n2. 执行验证确保安全',
    });

    // 场景 A：连续打断触发秒级自动熔断回滚 + 执行卸载钩子
    const badCanary = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保安全',
      replaceText: '执行验证（新版实验逻辑）',
      rationale: '实验版本',
      sourceTrajectoryIds: ['c-1'],
    });
    expect((await runtime.gatekeeper.evaluateProposal(badCanary.proposalId)).passedGate).toBe(true);

    let uninstalled = false;
    runtime.gatekeeper.enterCanary(
      badCanary.proposalId,
      { sampleRate: 0.5, minSessions: 3, maxInterruptRate: 0.4 },
      () => {
        uninstalled = true;
      }
    );
    expect(runtime.skills.listAllActive().find((s) => s.id === skill.id)?.body).toContain('新版实验逻辑');

    const obs1 = runtime.gatekeeper.observeCanarySession(badCanary.proposalId, {
      sessionId: 'cs-1',
      interrupted: true,
      succeeded: false,
    });
    // 单次即达到 100% > 40% 阈值，立即触发回滚
    expect(obs1.status).toBe('rolled_back');
    expect(uninstalled).toBe(true);
    expect(runtime.gatekeeper.getProposal(badCanary.proposalId)?.lifecycle).toBe('rolled_back');
    // 确认 100% 恢复到旧快照内容
    const restored = runtime.skills.listAllActive().find((s) => s.id === skill.id);
    expect(restored?.body).toContain('执行验证确保安全');
    expect(restored?.body).not.toContain('新版实验逻辑');

    // 场景 B：健康会话满 minSessions 后成功 promote 转正
    const goodCanary = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保安全',
      replaceText: '执行验证并输出简明摘要',
      rationale: '健康版本',
      sourceTrajectoryIds: ['c-2'],
    });
    expect((await runtime.gatekeeper.evaluateProposal(goodCanary.proposalId)).passedGate).toBe(true);
    runtime.gatekeeper.enterCanary(goodCanary.proposalId, {
      sampleRate: 1,
      minSessions: 2,
      maxInterruptRate: 0.25,
    });
    expect(
      runtime.gatekeeper.observeCanarySession(goodCanary.proposalId, {
        sessionId: 'cg-1',
        interrupted: false,
        succeeded: true,
      }).status
    ).toBe('observing');
    expect(
      runtime.gatekeeper.observeCanarySession(goodCanary.proposalId, {
        sessionId: 'cg-2',
        interrupted: false,
        succeeded: true,
      }).status
    ).toBe('ready_to_promote');

    const promoted = runtime.gatekeeper.promote(goodCanary.proposalId);
    expect(promoted.snapshotId).toBeTruthy();
    expect(runtime.gatekeeper.getProposal(goodCanary.proposalId)?.lifecycle).toBe('promoted');
    expect(runtime.skills.listAllActive().find((s) => s.id === skill.id)?.body).toContain(
      '执行验证并输出简明摘要'
    );
  });

  it('4. 夜间 evo-dreamer 巩固：Skill GC / 去重合并 / 疫苗提案 / 编译候选 / 预算闸门 / 进化战报', () => {
    runtime = createEvoRuntime(evoRoot, { dailyEvoTokenBudget: 5000 });
    const now = new Date('2026-12-22T03:00:00.000Z');
    const oldDate = new Date('2026-10-01T00:00:00.000Z').toISOString();

    // 1) 僵尸技能（超过 30 天且 0 命中）
    runtime.skills.saveSkill({
      id: 'zombie-skill',
      name: '古老废弃技能',
      version: '0.1.0',
      summary: '很久没人用的老步骤',
      sopMode: 'strict_steps',
      triggers: ['old'],
      tags: ['legacy'],
      status: 'active',
      hitCount: 0,
      successRate: 1,
      avgStepSavings: 0,
      decayScore: 0.1,
      lineageTrajectoryIds: [],
      updatedAt: oldDate,
      lastUsedAt: oldDate,
      compileCandidate: false,
      body: 'old body',
    });

    // 2) 一对高度相似的重复技能（应该保留命中高的主技能，合并归档副技能）
    runtime.skills.saveSkill({
      id: 'build-fix-main',
      name: '构建报错修复流程',
      version: '0.1.0',
      summary: '读取报错并执行构建测试验证',
      sopMode: 'strict_steps',
      triggers: ['build', 'error', 'vitest'],
      tags: ['ci'],
      status: 'active',
      hitCount: 6,
      successRate: 1,
      avgStepSavings: 2,
      decayScore: 1,
      lineageTrajectoryIds: ['b1'],
      updatedAt: now.toISOString(),
      compileCandidate: false,
      body: '1. 调用 `read_file`：读报错\n2. 调用 `run_test`：跑验证',
    });
    runtime.skills.saveSkill({
      id: 'build-fix-dup',
      name: '构建报错修复流程',
      version: '0.1.0',
      summary: '读取报错并执行构建测试验证',
      sopMode: 'strict_steps',
      triggers: ['build', 'error', 'vitest'],
      tags: ['ci'],
      status: 'active',
      hitCount: 2,
      successRate: 1,
      avgStepSavings: 1,
      decayScore: 1,
      lineageTrajectoryIds: ['b2'],
      updatedAt: now.toISOString(),
      compileCandidate: false,
      body: '1. 调用 `read_file`：读报错\n2. 调用 `run_test`：跑验证',
    });

    // 3) 造一条重复报错聚类
    runtime.telemetry.recordToolError('s-err', 'powershell', 'syntax error unexpected &&');
    runtime.telemetry.recordToolError('s-err', 'powershell', 'syntax error unexpected &&');

    const res = runtime.dreamer.runConsolidation({
      dryRun: false,
      staleDays: 30,
      similarityThreshold: 0.65,
      estimatedTokens: 2000,
      now,
    });

    expect(res.skippedByBudget).toBe(false);
    expect(res.archivedSkillIds).toContain('zombie-skill');
    expect(res.mergedSkillIds).toContain('build-fix-dup');
    expect(res.compileCandidateIds).toContain('build-fix-main');
    expect(res.newVaccineProposals.length).toBe(1);
    expect(fs.existsSync(nodePath.join(runtime.skills.archiveDir, 'zombie-skill', 'SKILL.md'))).toBe(
      true
    );
    expect(fs.existsSync(nodePath.join(runtime.skills.archiveDir, 'build-fix-dup', 'SKILL.md'))).toBe(
      true
    );
    expect(fs.existsSync(res.reportPath)).toBe(true);
    const reportText = fs.readFileSync(res.reportPath, 'utf8');
    expect(reportText).toContain('每日进化战报');
    expect(reportText).toContain('zombie-skill');
    expect(reportText).toContain('build-fix-dup');

    // 验证预算耗尽时安全跳过
    const skipRes = runtime.dreamer.runConsolidation({
      dryRun: false,
      estimatedTokens: 4000,
      now,
    });
    expect(skipRes.skippedByBudget).toBe(true);
  });

  it('5. Cordis 全量 11 插件挂载、事件驱动自动熔断与彻底卸载', async () => {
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

    const skills = ctx.get('evoSkillLoop') as EvoRuntime['skills'];
    const gatekeeper = ctx.get('evoGatekeeper') as EvoRuntime['gatekeeper'];
    const dreamer = ctx.get('evoDreamer') as EvoRuntime['dreamer'];

    expect(dreamer).toBeDefined();
    const s = skills.saveSkill({
      id: 'sop-ev-canary',
      name: '事件熔断技能',
      version: '0.1.0',
      summary: '执行验证',
      sopMode: 'strict_steps',
      triggers: ['ev'],
      tags: [],
      status: 'active',
      hitCount: 1,
      successRate: 1,
      avgStepSavings: 0,
      decayScore: 1,
      lineageTrajectoryIds: [],
      updatedAt: new Date().toISOString(),
      compileCandidate: false,
      body: '1. 执行验证确保可用',
    });

    const p = gatekeeper.submitSkillPatchProposal({
      skillId: s.id,
      findText: '执行验证确保可用',
      replaceText: '执行验证（实验）',
      rationale: '测试事件自动熔断',
      sourceTrajectoryIds: ['ev-1'],
    });
    expect((await gatekeeper.evaluateProposal(p.proposalId)).passedGate).toBe(true);
    gatekeeper.enterCanary(p.proposalId, {
      sampleRate: 1,
      minSessions: 3,
      maxInterruptRate: 0.2,
    });

    // 通过标准 Cordis 事件流触发打断与会话结束，自动熔断回滚
    ctx.emit('user/interrupt', { sessionId: 'ev-s1' });
    ctx.emit('session/end', { sessionId: 'ev-s1' });
    expect(gatekeeper.getProposal(p.proposalId)?.lifecycle).toBe('rolled_back');

    // 卸载全部 11 个插件，服务与监听器全清零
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
    ]) {
      expect(ctx.get(key)).toBeUndefined();
    }
    expect(ctx.listenerCount('session/end')).toBe(0);
    expect(ctx.listenerCount('schedule/dreaming')).toBe(0);
  });

  it('6. DSH Bundle 11 插件清单完整性校验', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      dsh?: { bundle?: { patch?: string } };
      exports?: Record<string, string | { default?: string }>;
    };
    const patchDoc = parseYaml(
      fs.readFileSync(nodePath.join(repoRoot, pkg.dsh!.bundle!.patch!), 'utf8')
    ) as Array<{ insert?: Array<{ id: string; name: string }> }>;
    const rows = patchDoc[0]?.insert ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(11);

    for (const row of rows) {
      const subpath = row.name.replace(/^dsh-evo-bundle/, '.');
      const exp = pkg.exports?.[subpath];
      expect(exp).toBeDefined();
      const target = typeof exp === 'string' ? exp : exp?.default;
      expect(target).toBeDefined();
      expect(fs.existsSync(nodePath.join(repoRoot, target!))).toBe(true);
    }
  });
});
