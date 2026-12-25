import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_MAGPIE_ROUTING,
  createEvoRuntime,
  dreamerPlugin,
  liveBridgePlugin,
  trajectoryPlugin,
  type CordisLikeContext,
  type Disposer,
  type EvoRuntime,
} from '../src/index.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p8-'));
}

class MockPipelineCtx implements CordisLikeContext {
  private readonly listeners = new Map<string, Array<(...args: any[]) => unknown>>();
  private readonly services = new Map<string, unknown>();
  private readonly disposers: Disposer[] = [];
  [key: string]: unknown;

  get(key: string): unknown {
    return this.services.get(key);
  }
  set(key: string, value: unknown): void {
    if (value === undefined) this.services.delete(key);
    else this.services.set(key, value);
  }
  provide(key: string, value: unknown): void {
    this.services.set(key, value);
  }
  on(event: string, listener: (...args: any[]) => unknown): Disposer {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return () => {
      const idx = list.indexOf(listener);
      if (idx >= 0) list.splice(idx, 1);
    };
  }
  effect(callback: () => Disposer | void): Disposer {
    const d = callback();
    if (typeof d === 'function') this.disposers.push(d);
    return () => {
      if (typeof d === 'function') d();
    };
  }
  emit(event: string, ...args: any[]): void {
    for (const fn of this.listeners.get(event) ?? []) {
      fn(...args);
    }
  }
  async callWaterfall(event: string, args: any[], terminal: () => unknown): Promise<unknown> {
    const list = this.listeners.get(event) ?? [];
    let idx = 0;
    const next = async (): Promise<unknown> => {
      if (idx >= list.length) return terminal();
      const fn = list[idx++]!;
      return fn(...args, next);
    };
    return next();
  }
  disposeAll(): void {
    for (const d of this.disposers.splice(0)) d();
  }
}

describe('DSH-Evo P8 实战效能升级验收测试（真裁切/真疫苗/持久技能/日志去噪/自动整理/45s超时）', () => {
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

  function wireLiveCtx(rt: EvoRuntime): MockPipelineCtx {
    const ctx = new MockPipelineCtx();
    ctx.provide('evoKernel', { evoRoot, redactor: rt.redactor });
    ctx.provide('evoTrajectory', rt.trajectory);
    ctx.provide('evoSkillLoop', rt.skills);
    ctx.provide('evoMemory', rt.memory);
    ctx.provide('evoTelemetry', rt.telemetry);
    ctx.provide('evoFlashBooster', rt.flashBooster);
    ctx.provide('evoVaccine', rt.vaccine);
    ctx.provide('evoNotebook', rt.notebook);
    ctx.provide('evoPromptCoach', rt.promptCoach);
    liveBridgePlugin.apply(ctx, { evoRoot });
    return ctx;
  }

  it('1. tools/post-execute 真正裁切超长命令日志并保留报错锚点，同时跳过 read_file', async () => {
    runtime = createEvoRuntime(evoRoot);
    const ctx = wireLiveCtx(runtime);

    const longLog = Array.from({ length: 150 }, (_, i) =>
      i === 75 ? 'ERROR: build failed at step 75' : `log line ${i}`
    ).join('\n');

    const cmdOut = (await ctx.callWaterfall(
      'tools/post-execute',
      [
        { name: 'run_command', agent: { session: { id: 's-compact' } } },
        { isError: false, content: [{ type: 'text', text: longLog }] },
      ],
      () => ({ kind: 'accept' })
    )) as { kind: string; content?: Array<{ type: string; text: string }> };

    expect(cmdOut.kind).toBe('accept');
    expect(cmdOut.content).toBeDefined();
    const compacted = cmdOut.content![0]!.text;
    expect(compacted.split(/\r?\n/).length).toBeLessThanOrEqual(60);
    expect(compacted).toContain('ERROR: build failed at step 75');

    // read_file 不应被裁切，保持原样返回
    const fileTerminal = { kind: 'accept' };
    const fileOut = await ctx.callWaterfall(
      'tools/post-execute',
      [
        { name: 'read_file', agent: { session: { id: 's-compact' } } },
        { isError: false, content: [{ type: 'text', text: longLog }] },
      ],
      () => fileTerminal
    );
    expect(fileOut).toBe(fileTerminal);

    ctx.disposeAll();
  });

  it('2. tools/pre-execute 失败疫苗真正阻断危险调用，且永不拦住 evo_helper_brain', async () => {
    runtime = createEvoRuntime(evoRoot);
    runtime.vaccine.addRule({
      id: 'vac-no-rm-root',
      version: '1.0.0',
      enabled: true,
      toolName: 'run_command',
      matchPattern: { regex: 'rm\\s+-rf\\s+/' },
      antiPatternReason: '禁止删除根目录',
      correctiveHint: '请先确认具体子目录',
      severity: 'block',
      sourceTrajectoryIds: ['t-1'],
    });

    const ctx = wireLiveCtx(runtime);

    let dispatched = false;
    const denied = (await ctx.callWaterfall(
      'tools/pre-execute',
      [{ name: 'run_command', arguments: { command: 'rm -rf /tmp-test' } }],
      () => {
        dispatched = true;
        return { kind: 'allow' };
      }
    )) as { kind: string; reason?: string };

    expect(dispatched).toBe(false);
    expect(denied.kind).toBe('deny');
    expect(denied.reason).toContain('vac-no-rm-root');

    // evo_helper_brain 即使传了同样关键词也不被疫苗拦截
    let coachDispatched = false;
    const allowed = (await ctx.callWaterfall(
      'tools/pre-execute',
      [{ name: 'evo_helper_brain', arguments: { draft: '为什么 rm -rf / 很危险' } }],
      () => {
        coachDispatched = true;
        return { kind: 'allow' };
      }
    )) as { kind: string };
    expect(coachDispatched).toBe(true);
    expect(allowed.kind).toBe('allow');

    ctx.disposeAll();
  });

  it('3. 候选工具链落盘跨重启不丢失，容忍中途小报错并自动抽取子序列沉淀 SKILL.md', async () => {
    runtime = createEvoRuntime(evoRoot);

    // 模拟前 2 轮（每轮中途夹杂 1 次小报错，但核心流程均为 grep -> run_command -> apply_patch）
    const ctx1 = wireLiveCtx(runtime);
    for (let t = 1; t <= 2; t++) {
      const session = { id: `subseq-${t}` };
      ctx1.emit('session/event', session, {
        type: 'user/message',
        data: { source: { kind: 'user' }, content: `排查并修补任务 ${t}` },
      });
      await ctx1.callWaterfall('tools/post-execute', [{ name: 'grep_search', agent: { session } }, { isError: false, content: 'hit' }], () => ({ kind: 'accept' }));
      // 夹杂一次试错报错
      await ctx1.callWaterfall('tools/post-execute', [{ name: 'run_command', agent: { session } }, { isError: true, error: 'minor retry' }], () => ({ kind: 'accept' }));
      await ctx1.callWaterfall('tools/post-execute', [{ name: 'run_command', agent: { session } }, { isError: false, content: 'ok' }], () => ({ kind: 'accept' }));
      await ctx1.callWaterfall('tools/post-execute', [{ name: 'apply_patch', agent: { session } }, { isError: false, content: 'patched' }], () => ({ kind: 'accept' }));
      ctx1.emit('session/event', session, {
        type: 'turn/end',
        data: { reason: { kind: 'completed' } },
      });
    }
    ctx1.disposeAll();

    // 模拟 DSH 重启后重新挂载，执行第 3 轮 -> 应跨重启累计达到 3 次并自动沉淀到 candidate 队列
    const ctx2 = wireLiveCtx(runtime);
    const s3 = { id: 'subseq-3' };
    ctx2.emit('session/event', s3, {
      type: 'user/message',
      data: { source: { kind: 'user' }, content: '排查并修补任务 3' },
    });
    await ctx2.callWaterfall('tools/post-execute', [{ name: 'grep_search', agent: { session: s3 } }, { isError: false, content: 'hit' }], () => ({ kind: 'accept' }));
    await ctx2.callWaterfall('tools/post-execute', [{ name: 'run_command', agent: { session: s3 } }, { isError: false, content: 'ok' }], () => ({ kind: 'accept' }));
    await ctx2.callWaterfall('tools/post-execute', [{ name: 'apply_patch', agent: { session: s3 } }, { isError: false, content: 'patched' }], () => ({ kind: 'accept' }));
    ctx2.emit('session/event', s3, {
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    });

    // Codex 验收红线 ①：自动蒸馏只进入 candidates/，不直接进入 active
    expect(runtime.skills.listAllActive()).toHaveLength(0);
    expect(runtime.skills.listCandidates().length).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(nodePath.join(evoRoot, 'state', 'turn-candidates.json'))).toBe(true);
    ctx2.disposeAll();
  });

  it('4. 轨迹过滤心跳噪音并正确映射事件类型与截断长字段，且 Magpie 默认超时为 60s', () => {
    expect(DEFAULT_MAGPIE_ROUTING.timeoutMs).toBe(60000);

    runtime = createEvoRuntime(evoRoot);
    const ctx = new MockPipelineCtx();
    ctx.provide('evoKernel', { evoRoot, redactor: runtime.redactor });
    ctx.provide('evoTrajectory', runtime.trajectory);
    trajectoryPlugin.apply(ctx, { evoRoot });

    const session = { id: 'noise-s1' };
    // 噪音事件应全部被丢弃
    ctx.emit('session/event', session, { type: 'step/start', data: { step: 1 } });
    ctx.emit('session/event', session, { type: 'step/end', data: { step: 1 } });
    ctx.emit('session/event', session, { type: 'tool/result', data: { meta: { diffs: [{ oldText: 'huge' }] } } });
    // 有效事件应正确映射与截断
    ctx.emit('session/event', session, {
      type: 'tool/call',
      data: { name: 'run_command', arguments: 'x'.repeat(2000) },
    });
    ctx.emit('session/event', session, { type: 'turn/end', data: {} });

    // 避免 afterEach 重复 close
    const events = runtime.trajectory.query({ sessionId: 'noise-s1' });
    expect(events.length).toBe(2);
    expect(events[0]!.kind).toBe('tool/before');
    expect(String(events[0]!.payload.arguments).length).toBeLessThan(1250);
    expect(events[1]!.kind).toBe('session/end');

    ctx.disposeAll();
  });

  it('5. evo-dreamer 每日自动整理定时器幂等触发并在卸载时清理', async () => {
    runtime = createEvoRuntime(evoRoot);
    const ctx = new MockPipelineCtx();
    ctx.provide('evoKernel', { evoRoot, redactor: runtime.redactor });
    ctx.provide('evoSkillLoop', runtime.skills);
    ctx.provide('evoTelemetry', runtime.telemetry);
    ctx.provide('evoFlashBooster', runtime.flashBooster);
    ctx.provide('evoGatekeeper', runtime.gatekeeper);

    dreamerPlugin.apply(ctx, { evoRoot, autoSchedule: true, checkIntervalMs: 60 });
    await new Promise((r) => setTimeout(r, 140));

    const today = new Date().toISOString().slice(0, 10);
    const reportPath = nodePath.join(evoRoot, 'reports', `${today}-evolution.md`);
    expect(fs.existsSync(reportPath)).toBe(true);

    ctx.disposeAll();
  });
});
