import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  compilerPlugin,
  createEvoRuntime,
  estimateTokens,
  flashBoosterPlugin,
  kernelPlugin,
  KernelViolationError,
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
import type { ToolExecutionRequest } from '../src/plugins/vaccine.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p2-'));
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

  runWaterfall<T>(event: string, args: unknown[], terminal: (...a: any[]) => T): T {
    const handlers = [...(this.waterfalls.get(event) ?? [])];
    const dispatch = (idx: number, currentArgs: unknown[]): T => {
      if (idx >= handlers.length) return terminal(...currentArgs);
      const handler = handlers[idx]!;
      return handler(...currentArgs, (...nextArgs: unknown[]) => dispatch(idx + 1, nextArgs)) as T;
    };
    return dispatch(0, args);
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

describe('DSH-Evo P2 能力复利验收测试套件', () => {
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

  it('1. evo-telemetry 隐式遥测打分、同类报错自动聚类与 git diff 脱敏回流', () => {
    runtime = createEvoRuntime(evoRoot);

    runtime.telemetry.recordSignal({ sessionId: 's-tel', signal: 'accepted_turn' });
    runtime.telemetry.recordSignal({ sessionId: 's-tel', signal: 'efficient_turn' });
    runtime.telemetry.recordSignal({ sessionId: 's-tel', signal: 'user_interrupt' });

    const err1 = runtime.telemetry.recordToolError('s-tel', 'shell', 'Command failed line 12: && invalid');
    expect(err1.clusterTriggered).toBe(false);
    const err2 = runtime.telemetry.recordToolError('s-tel', 'shell', 'Command failed line 48: && invalid');
    expect(err2.clusterTriggered).toBe(true);
    expect(err2.consecutiveCount).toBe(2);

    const clusters = runtime.telemetry.getFailureClusters(2);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.toolName).toBe('shell');
    expect(clusters[0]?.count).toBe(2);

    const score = runtime.telemetry.getSessionScore('s-tel');
    // 0.8 + 0.4 - 1.0 - 0.7 = -0.5
    expect(score.totalScore).toBeCloseTo(-0.5, 4);

    // git diff 纠错样本必须脱敏并同时回流轨迹和用户画像
    const mockSecret = 'sk-gitDiffSecret999999999999';
    const diffRes = runtime.telemetry.captureGitDiffCorrection(
      's-tel',
      `- const key = "${mockSecret}";\n+ const key = process.env.API_KEY;`,
      '移除硬编码密钥并改为环境变量'
    );
    expect(diffRes.redactedFields).toBeGreaterThanOrEqual(1);
    expect(diffRes.redactedDiff).not.toContain(mockSecret);

    const trajEvents = runtime.trajectory.query({ sessionId: 's-tel', kinds: ['git/diff_captured'] });
    expect(trajEvents).toHaveLength(1);
    expect(JSON.stringify(trajEvents[0])).not.toContain(mockSecret);

    const profile = runtime.userModel.getUserProfile();
    expect(profile.corrections).toHaveLength(1);
    expect(JSON.stringify(profile)).not.toContain(mockSecret);

    expect(runtime.flashBooster.llmCallsMade).toBe(0);
  });

  it('2. evo-vaccine 失败疫苗 block / rewrite 原地纠偏与误报自动禁用', () => {
    runtime = createEvoRuntime(evoRoot);

    // block 规则：阻止危险 rm -rf /
    const blockRule = runtime.vaccine.distillRuleFromCluster({
      toolName: 'bash',
      errorSignature: 'forbidden recursive delete',
      sampleArgs: 'rm -rf /',
      correctiveHint: '严禁删除根目录，请限定具体临时目录',
      severity: 'block',
      sourceTrajectoryIds: ['t-bad-1'],
    });

    const blockRes = runtime.vaccine.inspectToolCall(
      'bash',
      { cmd: 'rm -rf /' },
      'C:/work',
      'sess-vac'
    );
    expect(blockRes.action).toBe('block');
    const blockedEvents = runtime.trajectory.query({
      sessionId: 'sess-vac',
      kinds: ['tool/blocked_by_vaccine'],
    });
    expect(blockedEvents).toHaveLength(1);

    // rewrite 规则：PowerShell 中自动将 && 改写为 ; 省去重试 Token
    runtime.vaccine.addRule({
      toolName: 'powershell',
      matchPattern: { regex: '&&' },
      antiPatternReason: 'Windows PowerShell 5.1 不支持 &&',
      correctiveHint: '已自动将 && 改写为 ;',
      severity: 'rewrite',
      autoRewrite: { findRegex: '\\s*&&\\s*', replaceWith: '; ' },
      sourceTrajectoryIds: ['t-ps-1'],
    });

    const rewriteRes = runtime.vaccine.inspectToolCall(
      'powershell',
      { cmd: 'npm run build && npm test' },
      'C:/work',
      'sess-vac'
    );
    expect(rewriteRes.action).toBe('rewrite');
    if (rewriteRes.action === 'rewrite') {
      expect(rewriteRes.rewrittenArgs).toEqual({ cmd: 'npm run build; npm test' });
    }

    // 误报 >= 3 次自动禁用规则
    expect(runtime.vaccine.reportFalsePositive(blockRule.id, 'fp-1').disabled).toBe(false);
    expect(runtime.vaccine.reportFalsePositive(blockRule.id, 'fp-2').disabled).toBe(false);
    expect(runtime.vaccine.reportFalsePositive(blockRule.id, 'fp-3').disabled).toBe(true);

    const afterDisable = runtime.vaccine.inspectToolCall('bash', { cmd: 'rm -rf /' }, 'C:/work');
    expect(afterDisable.action).toBe('allow');
  });

  it('3. evo-flash-booster 外部状态机 <= 120 Token 与僵局微剂量借脑自动切回 Flash', async () => {
    runtime = createEvoRuntime(evoRoot, {
      primaryModel: 'deepseek-v4.1-flash',
      stuckRetryThreshold: 2,
      dailyEvoTokenBudget: 5000,
    });

    runtime.flashBooster.saveTaskState({
      sessionId: 'sess-stuck',
      goal: '修复 TypeScript 构建并确保全部单测通过，完成后输出摘要报告，注意遵守 Windows PowerShell 语法规范与最小改动原则',
      currentStep: '运行 vitest 定位失败用例',
      completedSteps: ['read_file', 'edit_file'],
      verifyCmd: 'npm test',
      remainingBudget: 4000,
      updatedAt: new Date().toISOString(),
    });

    const pinned = runtime.flashBooster.renderPinnedTaskState('sess-stuck', 120);
    expect(pinned).toContain('[TASK_STATE]');
    expect(estimateTokens(pinned)).toBeLessThanOrEqual(120);

    // 连续 2 次同类报错 -> 触发僵局检测
    runtime.flashBooster.recordStepOutcome('sess-stuck', {
      toolName: 'run_test',
      errorSignature: 'TS2345: Argument type mismatch',
      stateProgressed: false,
    });
    const firstCheck = await runtime.flashBooster.detectStuckAndEscalate('sess-stuck');
    expect(firstCheck.stuck).toBe(false);

    runtime.flashBooster.recordStepOutcome('sess-stuck', {
      toolName: 'run_test',
      errorSignature: 'TS2345: Argument type mismatch',
      stateProgressed: false,
    });

    let capturedDiagnostic = '';
    const escalated = await runtime.flashBooster.detectStuckAndEscalate('sess-stuck', {
      advisor: async (diag) => {
        capturedDiagnostic = diag;
        return { decision: '将参数类型断言为 Array<{ event_json: string }> 后重新编译。' };
      },
    });

    expect(escalated.stuck).toBe(true);
    expect(estimateTokens(capturedDiagnostic)).toBeLessThanOrEqual(500);
    expect(escalated.teacherDecision).toContain('event_json');
    // 借脑后必须立即切回廉价主力 Flash
    expect(escalated.suggestedTier).toBe('flash');
    expect(escalated.activeModel).toBe('deepseek-v4.1-flash');
    expect(runtime.flashBooster.teacherEscalations).toBe(1);

    // 失败计数已清零，下次检查不再 stuck
    const afterReset = await runtime.flashBooster.detectStuckAndEscalate('sess-stuck');
    expect(afterReset.stuck).toBe(false);
  });

  it('4. evo-compiler Skill-to-Code 编译、动态加载执行、Token 降幅 >= 60% 与内核保护', async () => {
    runtime = createEvoRuntime(evoRoot);

    const skill = runtime.skills.saveSkill({
      id: 'sop-deploy-check',
      name: '部署前校验 SOP',
      version: '0.2.0',
      summary: '执行类型检查、构建、单测和健康检查',
      sopMode: 'strict_steps',
      triggers: ['deploy', 'check'],
      tags: ['ops'],
      status: 'active',
      hitCount: 6,
      successRate: 1,
      avgStepSavings: 2,
      decayScore: 1,
      lineageTrajectoryIds: ['t1', 't2', 't3', 't4', 't5', 't6'],
      updatedAt: new Date().toISOString(),
      compileCandidate: true,
      body: [
        '# 部署前校验 SOP',
        '',
        '## 严格执行步骤（strict_steps）',
        '1. 调用 `typecheck`：执行 tsc --noEmit',
        '2. 调用 `build`：编译产物到 dist',
        '3. 调用 `unit_test`：运行全部自动化单测',
        '4. 调用 `health_probe`：验证启动入口可用',
      ].join('\n'),
    });

    // 严禁把编译输出写入 kernel/
    expect(() =>
      runtime!.compiler.compileSkill(skill.id, {
        outputBaseDir: nodePath.join(evoRoot, 'kernel', 'compiled'),
      })
    ).toThrow(KernelViolationError);

    const artifact = runtime.compiler.compileSkill(skill.id);
    expect(fs.existsSync(artifact.manifestPath)).toBe(true);
    expect(fs.existsSync(artifact.sourceTsPath)).toBe(true);
    expect(fs.existsSync(artifact.entryMjsPath)).toBe(true);
    expect(fs.existsSync(artifact.testSpecPath)).toBe(true);
    expect(artifact.stepsCount).toBe(4);
    expect(artifact.estimatedTokensSavedPct).toBeGreaterThanOrEqual(60);

    // 验证已回写 compiledPluginId 到原 SKILL.md
    const reloadedSkill = runtime.skills.listAllActive().find((s) => s.id === skill.id);
    expect(reloadedSkill?.compiledPluginId).toBe(artifact.pluginId);

    // 动态 import 编译出的 index.mjs 并挂载执行与可逆卸载
    const compiledModule = (await import(pathToFileURL(artifact.entryMjsPath).href)) as {
      name: string;
      executeDeterministic: (
        input: Record<string, unknown>,
        runner: (tool: string) => Promise<unknown>
      ) => Promise<{ ok: boolean; results: Array<{ toolName: string }> }>;
      apply: (ctx: CordisLikeContext) => Disposer;
    };

    const executed: string[] = [];
    const runRes = await compiledModule.executeDeterministic({ env: 'prod' }, async (tool) => {
      executed.push(tool);
      return { status: 'ok' };
    });
    expect(runRes.ok).toBe(true);
    expect(executed).toEqual(['typecheck', 'build', 'unit_test', 'health_probe']);

    const ctx = new MockCordisContext();
    compiledModule.apply(ctx);
    const reg = ctx.get('compiledTools') as Map<string, unknown>;
    expect(reg.has(compiledModule.name)).toBe(true);
    ctx.disposeAll();
    expect(reg.has(compiledModule.name)).toBe(false);
  });

  it('5. Cordis 全量 9 插件协同挂载与可逆卸载', () => {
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

    const vaccine = ctx.get('evoVaccine') as EvoRuntime['vaccine'];
    vaccine.addRule({
      toolName: 'powershell',
      matchPattern: { regex: '&&' },
      antiPatternReason: 'PS5.1 不支持 &&',
      correctiveHint: '改为分号',
      severity: 'rewrite',
      autoRewrite: { findRegex: '\\s*&&\\s*', replaceWith: '; ' },
      sourceTrajectoryIds: ['seed'],
    });

    // tools/before-execute waterfall 原地修正参数
    const execReq = ctx.runWaterfall<ToolExecutionRequest>(
      'tools/before-execute',
      [{ toolName: 'powershell', args: { cmd: 'echo a && echo b' }, sessionId: 's-all' }],
      (r: ToolExecutionRequest) => r
    );
    expect(execReq.blocked).toBeUndefined();
    expect(execReq.args).toEqual({ cmd: 'echo a; echo b' });

    // tools/after-output waterfall 日志裁切
    const big = Array.from({ length: 180 }, (_, i) => `out ${i}`).join('\n');
    const compacted = ctx.runWaterfall<string>(
      'tools/after-output',
      ['powershell', big],
      (_t: string, out: string) => out
    );
    expect(compacted.split(/\r?\n/).length).toBeLessThanOrEqual(60);

    // 卸载全部 9 个插件后，所有服务和监听器清零
    ctx.disposeAll();
    for (const key of [
      'evoKernel',
      'evoTrajectory',
      'evoSkillLoop',
      'evoMemory',
      'evoUserModel',
      'evoFlashBooster',
      'evoTelemetry',
      'evoVaccine',
      'evoCompiler',
    ]) {
      expect(ctx.get(key)).toBeUndefined();
    }
    expect(ctx.listenerCount('tools/before-execute')).toBe(0);
    expect(ctx.listenerCount('tools/after-output')).toBe(0);
    expect(ctx.listenerCount('tool/after')).toBe(0);
    expect(ctx.listenerCount('git/diff')).toBe(0);
  });

  it('6. DSH Bundle 9 插件清单完整性校验', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      dsh?: { bundle?: { patch?: string } };
      exports?: Record<string, string | { default?: string }>;
    };
    const patchDoc = parseYaml(
      fs.readFileSync(nodePath.join(repoRoot, pkg.dsh!.bundle!.patch!), 'utf8')
    ) as Array<{ insert?: Array<{ id: string; name: string }> }>;
    const rows = patchDoc[0]?.insert ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(9);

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
