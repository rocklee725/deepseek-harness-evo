import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeProjectId,
  createEvoRuntime,
  dashboardPlugin,
  liveBridgePlugin,
  readLiveStats,
  resolvePresetAllowlist,
  type CordisLikeContext,
  type Disposer,
  type EvoRuntime,
} from '../src/index.js';
import type { WebServerRoute } from '../src/dashboard/server.js';

class MockCordisContext implements CordisLikeContext {
  [key: string]: unknown;
  private services = new Map<string, unknown>();
  private listeners = new Map<string, Array<(...args: any[]) => unknown>>();
  private disposers: Disposer[] = [];
  private delayedInjects: Array<{
    deps: string[];
    cb: (ctx: CordisLikeContext) => Disposer | void;
  }> = [];

  provide(key: string, value: unknown): void {
    this.services.set(key, value);
    this[key] = value;
  }

  set(key: string, value: unknown): void {
    if (value === undefined) {
      this.services.delete(key);
      delete this[key];
    } else {
      this.services.set(key, value);
      this[key] = value;
    }
  }

  get(key: string): unknown {
    return this.services.get(key);
  }

  on(event: string, listener: (...args: any[]) => unknown): Disposer {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return () => {
      const cur = this.listeners.get(event) ?? [];
      this.listeners.set(
        event,
        cur.filter((fn) => fn !== listener)
      );
    };
  }

  inject(deps: string[], cb: (ctx: CordisLikeContext) => Disposer | void): Disposer {
    if (deps.every((d) => this.services.has(d))) {
      const d = cb(this);
      return typeof d === 'function' ? d : () => {};
    }
    const entry = { deps, cb };
    this.delayedInjects.push(entry);
    return () => {
      this.delayedInjects = this.delayedInjects.filter((x) => x !== entry);
    };
  }

  flushDelayed(key: string, value: unknown): void {
    this.provide(key, value);
    const ready = this.delayedInjects.filter((e) => e.deps.every((d) => this.services.has(d)));
    this.delayedInjects = this.delayedInjects.filter((e) => !ready.includes(e));
    for (const e of ready) {
      const d = e.cb(this);
      if (typeof d === 'function') this.disposers.push(d);
    }
  }

  effect(cb: () => Disposer | void): Disposer {
    const d = cb();
    const fn = typeof d === 'function' ? d : () => {};
    this.disposers.push(fn);
    return fn;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const fn of this.listeners.get(event) ?? []) {
      fn(...args);
    }
  }

  async waterfall(
    event: string,
    ...args: unknown[]
  ): Promise<unknown> {
    const list = this.listeners.get(event) ?? [];
    let idx = 0;
    const baseDecision = args[args.length - 1];
    const callArgs = args.slice(0, -1);
    const next = async (): Promise<unknown> => {
      if (idx >= list.length) {
        return baseDecision;
      }
      const fn = list[idx++]!;
      return fn(...callArgs, next);
    };
    return next();
  }

  disposeAll(): void {
    while (this.disposers.length > 0) {
      this.disposers.pop()?.();
    }
  }
}

function mountLiveBridge(
  evoRoot: string,
  runtime: EvoRuntime,
  opts: {
    tools?: {
      list(): string[];
      restrict(spec: { allow?: string[]; deny?: string[] }): Disposer;
      register(def: Record<string, unknown>): Disposer;
    };
    onPromptReg?: (reg: {
      text: string | ((ctx?: unknown) => string);
    }) => void;
    defaultBudgetMode?: 'qa' | 'coding';
  } = {}
): MockCordisContext {
  const ctx = new MockCordisContext();
  ctx.provide('evoKernel', { evoRoot, redactor: runtime.redactor });
  ctx.provide('evoTrajectory', runtime.trajectory);
  ctx.provide('evoSkillLoop', runtime.skills);
  ctx.provide('evoMemory', runtime.memory);
  ctx.provide('evoNotebook', runtime.notebook);
  ctx.provide('evoTelemetry', runtime.telemetry);
  ctx.provide('evoFlashBooster', runtime.flashBooster);
  ctx.provide('evoVaccine', runtime.vaccine);
  ctx.provide('evoPromptCoach', runtime.promptCoach);
  if (opts.tools) {
    ctx.provide('tools', opts.tools);
  }
  if (opts.onPromptReg) {
    ctx.provide('systemPrompt', {
      context: (reg: { text: string | ((ctx?: unknown) => string) }) => {
        opts.onPromptReg!(reg);
        return () => {};
      },
    });
  }
  liveBridgePlugin.apply(ctx, {
    evoRoot,
    defaultBudgetMode: opts.defaultBudgetMode,
  });
  return ctx;
}

describe('P9 Codex 独立评审全部收紧验收测试', () => {
  let evoRoot: string;
  let runtime: EvoRuntime | undefined;

  beforeEach(() => {
    evoRoot = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p9-'));
  });

  afterEach(async () => {
    if (runtime) {
      await runtime.dashboard.stop();
      runtime.close();
      runtime = undefined;
    }
    fs.rmSync(evoRoot, { recursive: true, force: true });
  });

  it('1. 3 组 150 行隔离模拟与单行 >16KB UTF-8 截断：仅实际改写时计入节省行数', async () => {
    runtime = createEvoRuntime(evoRoot, { toolOutputMaxLines: 60 });
    const ctx = mountLiveBridge(evoRoot, runtime);

    const lines150 = Array.from({ length: 150 }, (_, i) => `row-${i + 1}: payload`).join('\n');

    // ① run_command 无 downstream.value → 实际裁切到 <= 60 行，准确计入 liveOutputLinesTrimmed
    const cmdOut = (await ctx.waterfall(
      'tools/post-execute',
      { name: 'run_command', agent: { session: { id: 's-trim' } } },
      { isError: false, content: [{ type: 'text', text: lines150 }] },
      { kind: 'accept', content: [{ type: 'text', text: lines150 }] }
    )) as { kind: string; content: Array<{ text: string }> };
    const cmdOutLines = cmdOut.content[0]!.text.split(/\r?\n/).length;
    expect(cmdOutLines).toBeLessThanOrEqual(60);
    const trimmedAfterCmd = readLiveStats(evoRoot).liveOutputLinesTrimmed;
    expect(trimmedAfterCmd).toBe(150 - cmdOutLines);

    // ② read_file → 不裁切，liveOutputLinesTrimmed 不增加
    const readOut = (await ctx.waterfall(
      'tools/post-execute',
      { name: 'read_file', agent: { session: { id: 's-trim' } } },
      { isError: false, content: [{ type: 'text', text: lines150 }] },
      { kind: 'accept', content: [{ type: 'text', text: lines150 }] }
    )) as { kind: string; content: Array<{ text: string }> };
    expect(readOut.content[0]!.text.split(/\r?\n/).length).toBe(150);
    expect(readLiveStats(evoRoot).liveOutputLinesTrimmed).toBe(trimmedAfterCmd);
    expect(readLiveStats(evoRoot).liveOutputSkippedByReason?.nonCompactTool).toBe(1);

    // ③ 下游带 value 的命令 → 不裁切，liveOutputLinesTrimmed 不增加
    const valDecision = { kind: 'accept', value: { rows: lines150 } };
    const valOut = await ctx.waterfall(
      'tools/post-execute',
      { name: 'run_command', agent: { session: { id: 's-trim' } } },
      { isError: false, content: [{ type: 'text', text: lines150 }] },
      valDecision
    );
    expect(valOut).toBe(valDecision);
    expect(readLiveStats(evoRoot).liveOutputLinesTrimmed).toBe(trimmedAfterCmd);
    expect(readLiveStats(evoRoot).liveOutputSkippedByReason?.downstreamValue).toBe(1);
    expect(readLiveStats(evoRoot).liveOutputOverThresholdCount).toBe(3);

    // ④ 单行 >16KB UTF-8（含多字节中文）安全截断到 <= 16384 字节且无替换乱码 U+FFFD
    const hugeLine = '中'.repeat(9000); // 27,000 UTF-8 bytes
    expect(Buffer.byteLength(hugeLine, 'utf8')).toBeGreaterThan(16384);
    const compacted = runtime.flashBooster.compactToolOutput('run_command', hugeLine, 60, 16384);
    expect(Buffer.byteLength(compacted, 'utf8')).toBeLessThanOrEqual(16384);
    expect(compacted).not.toContain('\uFFFD');

    ctx.disposeAll();
  });

  it('2. 同名双目录与并发 A/B 项目交错严格隔离，未知会话不注入任何项目记忆或施工单', () => {
    runtime = createEvoRuntime(evoRoot);
    const idA = computeProjectId({ cwd: '/work/alpha/app' })!;
    const idB = computeProjectId({ cwd: '/work/beta/app' })!;
    expect(idA).not.toBe(idB);

    runtime.notebook.writeProjectMemory(idA, '- PROJECT_A_ONLY_TOKEN');
    runtime.notebook.writeProjectMemory(idB, '- PROJECT_B_ONLY_TOKEN');
    runtime.promptCoach.saveActivePlan(
      {
        planId: 'plan-a',
        goal: 'PLAN_A_MARKER',
        model: 'group/t1',
        steps: [{ id: 's1', title: 'Step A', action: 'do A', status: 'pending' }],
        replanTriggers: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      idA
    );
    runtime.promptCoach.saveActivePlan(
      {
        planId: 'plan-b',
        goal: 'PLAN_B_MARKER',
        model: 'group/t1',
        steps: [{ id: 's1', title: 'Step B', action: 'do B', status: 'pending' }],
        replanTriggers: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      idB
    );

    let renderFn: ((ctx?: unknown) => string) | undefined;
    const ctx = mountLiveBridge(evoRoot, runtime, {
      onPromptReg: (reg) => {
        if (typeof reg.text === 'function') renderFn = reg.text;
      },
    });
    expect(renderFn).toBeDefined();

    // 交错触发 A、B 会话事件
    ctx.emit('session/event', { id: 'sess-a', meta: { cwd: '/work/alpha/app' } }, {
      type: 'user/message',
      data: { source: { kind: 'user' }, content: 'hi A' },
    });
    ctx.emit('session/event', { id: 'sess-b', meta: { cwd: '/work/beta/app' } }, {
      type: 'user/message',
      data: { source: { kind: 'user' }, content: 'hi B' },
    });

    const outA = renderFn!({ session: { id: 'sess-a', meta: { cwd: '/work/alpha/app' } } });
    expect(outA).toContain('PROJECT_A_ONLY_TOKEN');
    expect(outA).toContain('PLAN_A_MARKER');
    expect(outA).not.toContain('PROJECT_B_ONLY_TOKEN');
    expect(outA).not.toContain('PLAN_B_MARKER');

    const outB = renderFn!({ session: { id: 'sess-b', meta: { cwd: '/work/beta/app' } } });
    expect(outB).toContain('PROJECT_B_ONLY_TOKEN');
    expect(outB).toContain('PLAN_B_MARKER');
    expect(outB).not.toContain('PROJECT_A_ONLY_TOKEN');

    // 未知会话 → 0 项目记忆、0 施工单
    const outUnknown = renderFn!({});
    expect(outUnknown).not.toContain('PROJECT_A_ONLY_TOKEN');
    expect(outUnknown).not.toContain('PROJECT_B_ONLY_TOKEN');
    expect(outUnknown).not.toContain('PLAN_A_MARKER');
    expect(outUnknown).not.toContain('PLAN_B_MARKER');

    ctx.disposeAll();
  });

  it('3. turn/end 严格门槛：aborted/error/max-tokens/未知结果 0 候选；completed 仅进 candidate 且脱敏', async () => {
    runtime = createEvoRuntime(evoRoot);
    const ctx = mountLiveBridge(evoRoot, runtime);

    const secretKey = 'sk-1234567890abcdef1234567890abcdef';
    const runTurn = async (sid: string, reason?: { kind: string }) => {
      const sess = { id: sid };
      ctx.emit('session/event', sess, {
        type: 'user/message',
        data: { source: { kind: 'user' }, content: `请帮我排查密钥 ${secretKey} 的配置` },
      });
      await ctx.waterfall(
        'tools/post-execute',
        { name: 'read_file', agent: { session: sess } },
        { isError: false, content: 'ok1' },
        { kind: 'accept' }
      );
      await ctx.waterfall(
        'tools/post-execute',
        { name: 'grep_search', agent: { session: sess } },
        { isError: false, content: 'ok2' },
        { kind: 'accept' }
      );
      ctx.emit('session/event', sess, {
        type: 'turn/end',
        data: reason ? { reason } : {},
      });
    };

    // 非 completed 与无 reason 全部拒入候选与 active
    await runTurn('fail-1', { kind: 'aborted' });
    await runTurn('fail-2', { kind: 'error' });
    await runTurn('fail-3', { kind: 'max-tokens' });
    await runTurn('fail-4', undefined);
    expect(runtime.skills.listCandidates()).toHaveLength(0);
    expect(runtime.skills.listAllActive()).toHaveLength(0);

    // 3 次 completed → 仅进入 candidate（successRate === 0），绝不直接进入 active
    await runTurn('ok-1', { kind: 'completed' });
    await runTurn('ok-2', { kind: 'completed' });
    await runTurn('ok-3', { kind: 'completed' });
    expect(runtime.skills.listAllActive()).toHaveLength(0);
    expect(runtime.skills.listSummaries()).toHaveLength(0);

    const cands = runtime.skills.listCandidates();
    expect(cands.length).toBeGreaterThanOrEqual(1);
    const cand = cands[0]!;
    expect(cand.status).toBe('candidate');
    expect(cand.successRate).toBe(0);
    expect(cand.name).not.toContain(secretKey);
    expect(cand.summary).not.toContain(secretKey);
    expect(cand.body).not.toContain(secretKey);
    expect(cand.triggers.join(' ')).not.toContain(secretKey);

    // 未独立验收禁止晋升
    expect(() => runtime!.skills.promoteCandidate(cand.id, { verified: false })).toThrow();
    expect(runtime.skills.listAllActive()).toHaveLength(0);

    // 独立验收通过后才晋升为 active
    const promoted = runtime.skills.promoteCandidate(cand.id, { verified: true, successRate: 1 });
    expect(promoted.status).toBe('active');
    expect(runtime.skills.listAllActive().some((s) => s.id === cand.id)).toBe(true);

    // saveSkill 对 triggers 同样脱敏
    const saved = runtime.skills.saveSkill({
      ...promoted,
      id: 'trigger-redact-test',
      name: `技能 ${secretKey}`,
      triggers: [`key=${secretKey}`],
    });
    expect(saved.name).not.toContain(secretKey);
    expect(saved.triggers[0]).not.toContain(secretKey);

    ctx.disposeAll();
  });

  it('4. agent/pre-step 预算软4/硬8、续期、并行隔离与未固定会话自动升级 coding', async () => {
    runtime = createEvoRuntime(evoRoot);
    const ctx = mountLiveBridge(evoRoot, runtime, { defaultBudgetMode: 'qa' });
    const bridge = ctx.get('evoLiveBridge') as {
      setSessionBudgetMode(sid: string, mode: 'qa' | 'coding'): void;
      grantContinuation(sid: string, extra?: number): void;
    };

    // 会话 A 走 qa：第 4 步软提醒，保留上游消息并插在 snapshot 之前，且具备合法 id/source.kind；第 9 步硬拦截
    const passDecision = { kind: 'passthrough' };
    const userMsg = {
      id: 'u-1',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'original user msg' }],
    };
    const snapshotMsg = {
      id: 'snap-1',
      role: 'user',
      source: { kind: 'runtime-context', form: 'snapshot', sections: [] },
      content: [{ type: 'text', text: 'runtime context' }],
    };
    const enterDecision = { kind: 'enter', messages: [userMsg, snapshotMsg] };

    expect(await ctx.waterfall('agent/pre-step', { sessionId: 'qa-a' }, passDecision)).toBe(passDecision);
    expect(await ctx.waterfall('agent/pre-step', { sessionId: 'qa-a' }, passDecision)).toBe(passDecision);
    expect(await ctx.waterfall('agent/pre-step', { sessionId: 'qa-a' }, passDecision)).toBe(passDecision);
    const warn = (await ctx.waterfall('agent/pre-step', { sessionId: 'qa-a' }, enterDecision)) as {
      kind: string;
      messages: Array<{
        id?: string;
        role: string;
        source?: { kind?: string; form?: string; summary?: string };
        content: Array<{ text: string }>;
      }>;
    };
    expect(warn.kind).toBe('enter');
    expect(warn.messages).toHaveLength(3);
    expect(warn.messages[0]).toBe(userMsg);
    expect(warn.messages[2]).toBe(snapshotMsg);
    const noticeMsg = warn.messages[1]!;
    expect(typeof noticeMsg.id).toBe('string');
    expect(noticeMsg.id!.length).toBeGreaterThan(0);
    expect(noticeMsg.role).toBe('user');
    expect(noticeMsg.source).toEqual({
      kind: 'dsh-evo-budget',
      form: 'notice',
      summary: '步数预算提醒',
    });
    expect(noticeMsg.content[0]!.text).toContain('预算提醒');

    for (let i = 5; i <= 8; i++) {
      expect(await ctx.waterfall('agent/pre-step', { sessionId: 'qa-a' }, passDecision)).toBe(passDecision);
    }
    const hardReject = (await ctx.waterfall('agent/pre-step', { sessionId: 'qa-a' }, passDecision)) as {
      kind: string;
    };
    expect(hardReject.kind).toBe('reject');

    // 并行会话 B 完全不受 A 影响
    expect(await ctx.waterfall('agent/pre-step', { sessionId: 'qa-b' }, passDecision)).toBe(passDecision);

    // 显式续期后恢复放行
    bridge.grantContinuation('qa-a', 4);
    expect(await ctx.waterfall('agent/pre-step', { sessionId: 'qa-a' }, passDecision)).toBe(passDecision);

    // 未显式固定的会话调用 edit_file 或真实 DSH 工具名 pwsh 自动升级为 coding（软 16 / 硬 32）
    await ctx.waterfall(
      'tools/pre-execute',
      { name: 'edit_file', sessionId: 'auto-code' },
      { kind: 'allow' }
    );
    for (let i = 1; i <= 10; i++) {
      expect(await ctx.waterfall('agent/pre-step', { sessionId: 'auto-code' }, passDecision)).toBe(
        passDecision
      );
    }

    await ctx.waterfall(
      'tools/pre-execute',
      { name: 'pwsh', sessionId: 'auto-pwsh' },
      { kind: 'allow' }
    );
    for (let i = 1; i <= 10; i++) {
      expect(await ctx.waterfall('agent/pre-step', { sessionId: 'auto-pwsh' }, passDecision)).toBe(
        passDecision
      );
    }

    // 显式固定为 qa 的会话，调用 edit_file 不会升级
    bridge.setSessionBudgetMode('pinned-qa', 'qa');
    await ctx.waterfall(
      'tools/pre-execute',
      { name: 'edit_file', sessionId: 'pinned-qa' },
      { kind: 'allow' }
    );
    for (let i = 1; i <= 9; i++) {
      await ctx.waterfall('agent/pre-step', { sessionId: 'pinned-qa' }, passDecision);
    }
    expect(
      await ctx.waterfall('agent/pre-step', { sessionId: 'pinned-qa' }, passDecision)
    ).toEqual({ kind: 'reject' });

    ctx.disposeAll();
  });

  it('5. 重复检索熔断器：连续 3 次相同参数与摘要后拦截，改词或编辑文件立即重置', async () => {
    runtime = createEvoRuntime(evoRoot);
    const ctx = mountLiveBridge(evoRoot, runtime);

    const exec = { name: 'search_web', sessionId: 'loop-s', arguments: { query: 'foo', page: 1 } };
    for (let i = 0; i < 3; i++) {
      expect(await ctx.waterfall('tools/pre-execute', exec, { kind: 'allow' })).toEqual({
        kind: 'allow',
      });
      await ctx.waterfall(
        'tools/post-execute',
        exec,
        { isError: false, content: [{ type: 'text', text: 'same result' }] },
        { kind: 'accept' }
      );
    }

    // 第 4 次相同请求被熔断拦截
    const denied = (await ctx.waterfall('tools/pre-execute', exec, { kind: 'allow' })) as {
      kind: string;
      reason: string;
    };
    expect(denied.kind).toBe('deny');
    expect(denied.reason).toContain('重复检索熔断');

    // 更换参数 → 放行
    const nextPage = { name: 'search_web', sessionId: 'loop-s', arguments: { query: 'foo', page: 2 } };
    expect(await ctx.waterfall('tools/pre-execute', nextPage, { kind: 'allow' })).toEqual({
      kind: 'allow',
    });

    // 执行编辑工具后重置
    await ctx.waterfall(
      'tools/post-execute',
      { name: 'edit_file', sessionId: 'loop-s', arguments: { path: 'a.ts' } },
      { isError: false, content: 'ok' },
      { kind: 'accept' }
    );
    expect(await ctx.waterfall('tools/pre-execute', exec, { kind: 'allow' })).toEqual({
      kind: 'allow',
    });

    ctx.disposeAll();
  });

  it('6. 会话预设防新注册工具越权：交集排除 run_code，动态新增写工具仍被拦截且不影响并行会话', async () => {
    runtime = createEvoRuntime(evoRoot);
    const registered = new Set(['read_file', 'search_web', 'run_code', 'delete_all']);
    const restrictCalls: Array<{ allow?: string[]; deny?: string[] }> = [];
    const ctx = mountLiveBridge(evoRoot, runtime, {
      tools: {
        list: () => Array.from(registered),
        restrict: (spec) => {
          restrictCalls.push(spec);
          return () => {};
        },
        register: () => () => {},
      },
    });
    const bridge = ctx.get('evoLiveBridge') as {
      applySessionToolPreset(sid: string, allow: string[]): { allow: string[] };
    };

    expect(
      resolvePresetAllowlist(['read_file', 'nonexistent_tool', 'run_code'], Array.from(registered))
    ).toEqual(['read_file']);

    const applied = bridge.applySessionToolPreset('qa-locked', [
      'read_file',
      'search_web',
      'run_code',
      'not_yet_registered',
    ]);
    expect(applied.allow).toEqual(['read_file', 'search_web']);
    expect(restrictCalls[0]).toEqual({ allow: ['read_file', 'search_web'] });

    // 运行中动态新注册一个危险工具
    registered.add('dynamic_write_tool');
    const blocked = (await ctx.waterfall(
      'tools/pre-execute',
      { name: 'dynamic_write_tool', sessionId: 'qa-locked' },
      { kind: 'allow' }
    )) as { kind: string; reason: string };
    expect(blocked.kind).toBe('deny');
    expect(blocked.reason).toContain('会话预设拦截');

    // 并行会话不受影响
    const other = await ctx.waterfall(
      'tools/pre-execute',
      { name: 'dynamic_write_tool', sessionId: 'normal-session' },
      { kind: 'allow' }
    );
    expect(other).toEqual({ kind: 'allow' });

    ctx.disposeAll();
  });

  it('7. Dashboard 安全与诚实口径：estimatedTokensSaved 不含行数估算，延迟 webServer 挂载不抢占 4318', async () => {
    runtime = createEvoRuntime(evoRoot);
    fs.mkdirSync(nodePath.join(evoRoot, 'lineage'), { recursive: true });
    fs.writeFileSync(
      nodePath.join(evoRoot, 'lineage', 'live-stats.json'),
      JSON.stringify({
        liveTurns: 1,
        liveToolCalls: 1,
        liveErrors: 0,
        liveOutputLinesTrimmed: 50000,
        autoDistilledSkills: 0,
      }),
      'utf8'
    );
    const ov = runtime.dashboard.buildOverview();
    expect(ov.metrics.estimatedTokensSaved).toBe(0);

    // 模拟宿主延迟提供 webServer（不传 standalone: true）
    const ctx = new MockCordisContext();
    ctx.provide('evoKernel', { evoRoot, redactor: runtime.redactor });
    ctx.provide('evoKernelLock', runtime.kernelLock);
    ctx.provide('evoSkillLoop', runtime.skills);
    ctx.provide('evoVaccine', runtime.vaccine);
    ctx.provide('evoFlashBooster', runtime.flashBooster);
    ctx.provide('evoGatekeeper', runtime.gatekeeper);
    ctx.provide('evoDreamer', runtime.dreamer);
    ctx.provide('evoNotebook', runtime.notebook);

    dashboardPlugin.apply(ctx, { evoRoot, autoStart: true, port: 43189 });
    const routes: WebServerRoute[] = [];
    let disposedCount = 0;
    ctx.flushDelayed('webServer', {
      register: (r: WebServerRoute) => {
        routes.push(r);
        return () => {
          disposedCount += 1;
        };
      },
    });

    expect(routes.some((r) => r.path === '/api/dsh-evo/overview')).toBe(true);
    expect(routes.some((r) => r.path === '/api/dsh-evo/proposals/action')).toBe(true);

    // 验证 webServer handler 仍拦截 cross-site / 伪造 Origin
    const ovRoute = routes.find((r) => r.path === '/api/dsh-evo/overview')!;
    let status = 0;
    await ovRoute.handler(
      {
        method: 'GET',
        headers: {
          host: '127.0.0.1:3000',
          'sec-fetch-site': 'cross-site',
          'x-dsh-plugin-client': 'dsh-evo-bundle',
        },
      } as unknown as http.IncomingMessage,
      { writeHead: (c: number) => { status = c; }, end: () => {} } as unknown as http.ServerResponse
    );
    expect(status).toBe(403);

    // 合法同源 + 客户端头 → 200
    status = 0;
    await ovRoute.handler(
      {
        method: 'GET',
        headers: {
          host: '127.0.0.1:3000',
          origin: 'http://127.0.0.1:3000',
          'x-dsh-plugin-client': 'dsh-evo-bundle',
        },
      } as unknown as http.IncomingMessage,
      { writeHead: (c: number) => { status = c; }, end: () => {} } as unknown as http.ServerResponse
    );
    expect(status).toBe(200);

    // 验证 proposals/action 路由存在且拒收非法 action
    const actRoute = routes.find((r) => r.path === '/api/dsh-evo/proposals/action')!;
    status = 0;
    const reqMock = Object.assign(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3000',
          'x-dsh-plugin-client': 'dsh-evo-bundle',
        },
        on(ev: string, cb: (...a: any[]) => void) {
          if (ev === 'data') cb(JSON.stringify({ proposalId: 'p1', action: 'bad' }));
          if (ev === 'end') cb();
          return reqMock;
        },
      },
      {}
    ) as unknown as http.IncomingMessage;
    await actRoute.handler(reqMock, {
      writeHead: (c: number) => { status = c; },
      end: () => {},
    } as unknown as http.ServerResponse);
    expect(status).toBe(400);

    ctx.disposeAll();
    expect(disposedCount).toBe(routes.length);
  });
});
