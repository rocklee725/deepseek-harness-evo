import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  createEvoRuntime,
  estimateTokens,
  flashBoosterPlugin,
  kernelPlugin,
  KernelViolationError,
  memoryPlugin,
  skillLoopPlugin,
  trajectoryPlugin,
  userModelPlugin,
  type CordisLikeContext,
  type Disposer,
  type EvoRuntime,
  type ToolDescriptor,
} from '../src/index.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p1-'));
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = nodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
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

describe('DSH-Evo P1 验收测试套件', () => {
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

  it('1. L0 强制脱敏零泄漏 & 不可变内核守卫', () => {
    runtime = createEvoRuntime(evoRoot);

    const mockSk = 'sk-mockSecretKey9876543210abcdef';
    const mockGhp = 'ghp_MockGitHubToken1234567890abcdef';
    const mockBearer = 'Bearer eyJhbGciOiJIUzI1NiJ9.mockPayload.mockSig';
    const mockPwd = 'superSecretPass123';

    const ev = runtime.trajectory.append({
      sessionId: 'sec-s1',
      kind: 'user/message',
      payload: {
        prompt: `key=${mockSk} token=${mockGhp} auth="${mockBearer}" password=${mockPwd}`,
        api_key: mockSk,
      },
    });
    expect(ev.redacted).toBe(true);

    const factRes = runtime.memory.rememberFact(
      `线上配置使用 ${mockSk} 与 ${mockGhp}，password=${mockPwd}`,
      ['security'],
      ev.eventId
    );
    expect(factRes.stored).toBe(true);
    expect(factRes.redactedFields).toBeGreaterThanOrEqual(3);

    // 扫描所有落盘文本文件（含 jsonl / json），明文命中数必须为 0
    const allFiles = walkFiles(evoRoot).filter((f) => f.endsWith('.jsonl') || f.endsWith('.json'));
    expect(allFiles.length).toBeGreaterThanOrEqual(2);
    for (const file of allFiles) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text).not.toContain(mockSk);
      expect(text).not.toContain(mockGhp);
      expect(text).not.toContain('eyJhbGciOiJIUzI1NiJ9.mockPayload.mockSig');
      expect(text).not.toContain(mockPwd);
    }

    // 尝试直接或路径穿越写入 kernel/ 必须抛出 KernelViolationError
    expect(() =>
      runtime!.guard.assertMutableTarget(nodePath.join(evoRoot, 'kernel', 'policy.lock.json'), evoRoot)
    ).toThrow(KernelViolationError);
    expect(() =>
      runtime!.guard.assertMutableTarget('skills/../kernel/redaction.rules.json', evoRoot)
    ).toThrow(KernelViolationError);
    expect(() =>
      runtime!.guard.assertMutableTarget('skills/active/demo/SKILL.md', evoRoot)
    ).not.toThrow();
  });

  it('2. 3 次相似任务自动沉淀 SKILL.md + 渐进披露 <= 600 Token + 按需加载 + 增量 Patch', () => {
    runtime = createEvoRuntime(evoRoot);

    const distilled = runtime.skills.distillFromTrajectories([
      {
        sessionId: 't-1',
        taskTitle: '修复构建错误',
        success: true,
        toolSequence: [
          { toolName: 'read_file', actionSummary: '读取报错源文件' },
          { toolName: 'edit_file', actionSummary: '应用最小修复' },
          { toolName: 'run_test', actionSummary: '执行测试验收' },
        ],
        triggers: ['构建', 'fix build'],
      },
      {
        sessionId: 't-2',
        taskTitle: '修复测试失败',
        success: true,
        toolSequence: [
          { toolName: 'read_file', actionSummary: '读取失败用例' },
          { toolName: 'edit_file', actionSummary: '修正断言或实现' },
          { toolName: 'run_test', actionSummary: '重跑单测验证' },
        ],
      },
      {
        sessionId: 't-3',
        taskTitle: '修复类型检查',
        success: true,
        toolSequence: [
          { toolName: 'read_file', actionSummary: '定位类型错误' },
          { toolName: 'edit_file', actionSummary: '补齐类型标注' },
          { toolName: 'run_test', actionSummary: '验证编译与单测' },
        ],
      },
    ]);

    expect(distilled).toHaveLength(1);
    const skill = distilled[0]!;
    expect(skill.sopMode).toBe('strict_steps');
    expect(skill.lineageTrajectoryIds).toEqual(['t-1', 't-2', 't-3']);

    // 注入 30 个额外技能，验证渐进披露摘要严格 <= 600 Token
    for (let i = 0; i < 30; i++) {
      runtime.skills.saveSkill({
        id: `extra-skill-${i}`,
        name: `自动化技能 ${i}`,
        version: '0.1.0',
        summary: `这是第 ${i} 个用于测试渐进披露预算截断的中文摘要描述，包含一些常见工程关键词`,
        sopMode: 'strict_steps',
        triggers: [`trig-${i}`, 'deploy', 'check'],
        tags: ['test'],
        status: 'active',
        hitCount: 0,
        successRate: 1,
        avgStepSavings: 0,
        decayScore: 1,
        lineageTrajectoryIds: [],
        updatedAt: new Date().toISOString(),
        compileCandidate: false,
        body: '完整正文不应出现在摘要中。'.repeat(50),
      });
    }

    const summaries = runtime.skills.listSummaries(600);
    expect(summaries.length).toBeGreaterThan(0);
    expect(summaries.length).toBeLessThan(31);
    const rendered = summaries
      .map((s) => `- [${s.id}] ${s.name}: ${s.summary} (triggers: ${s.triggers.join(', ')})\n`)
      .join('');
    expect(estimateTokens(rendered)).toBeLessThanOrEqual(600);

    // 按需加载并校验 skill/loaded 轨迹事件
    const loaded = runtime.skills.loadSkill(skill.id, 'sess-use-1');
    expect(loaded.hitCount).toBe(4);
    const loadedEvents = runtime.trajectory.query({
      sessionId: 'sess-use-1',
      kinds: ['skill/loaded'],
    });
    expect(loadedEvents).toHaveLength(1);
    expect(loadedEvents[0]?.payload.skillId).toBe(skill.id);

    // 最小增量 Patch：成功递增版本号并保留血缘；不存在片段则拒绝
    const patched = runtime.skills.applyMinimalPatch(skill.id, {
      findText: '严禁跳过验证步骤。',
      replaceText: '严禁跳过验证步骤；若失败需记录首行错误锚点。',
      rationale: '补充弱模型报错锚点约束',
      sourceTrajectoryId: 'sess-use-1',
    });
    expect(patched.version).toBe('0.1.1');
    expect(patched.body).toContain('首行错误锚点');
    expect(patched.lineageTrajectoryIds).toContain('sess-use-1');

    expect(() =>
      runtime!.skills.applyMinimalPatch(skill.id, {
        findText: '根本不存在的原文片段XYZ',
        replaceText: 'x',
        rationale: 'bad',
        sourceTrajectoryId: 'sess-bad',
      })
    ).toThrow();
  });

  it('3. FTS5 分层记忆中英文检索 + 用户画像纠错脱敏沉淀', () => {
    runtime = createEvoRuntime(evoRoot);

    runtime.memory.indexEpisode('s-en', 'Configured DeepSeek Flash prefix cache freeze successfully');
    runtime.memory.indexEpisode('s-zh', '在 Windows PowerShell 中禁止使用 && 连接命令，改用分号检查退出码');

    const enHits = runtime.memory.searchEpisodic('prefix cache');
    expect(enHits.length).toBeGreaterThanOrEqual(1);
    expect(enHits[0]?.sessionId).toBe('s-en');

    const zhHits = runtime.memory.searchEpisodic('PowerShell');
    expect(zhHits.length).toBeGreaterThanOrEqual(1);
    expect(zhHits[0]?.sessionId).toBe('s-zh');

    const zhSubHits = runtime.memory.searchEpisodic('禁止使用');
    expect(zhSubHits.length).toBeGreaterThanOrEqual(1);
    expect(zhSubHits[0]?.sessionId).toBe('s-zh');

    runtime.userModel.setPreference('language', 'zh-CN');
    runtime.userModel.recordUserCorrection('回答尽量精简，不要贴密码 password=myPlainPassword99', {
      sessionId: 's-zh',
      gitDiffSummary: '移除硬编码 token=sk-inlineSecret1234567890',
    });

    const profile = runtime.userModel.getUserProfile();
    expect(profile.preferences.language).toBe('zh-CN');
    expect(profile.corrections).toHaveLength(1);
    const serializedProfile = JSON.stringify(profile);
    expect(serializedProfile).not.toContain('myPlainPassword99');
    expect(serializedProfile).not.toContain('sk-inlineSecret1234567890');
  });

  it('4. DeepSeek-V4.1-Flash 省钱增效：工具裁剪 / 日志裁切 / 缓存冻结 / 预算限流 / 0 额外 LLM 调用', () => {
    runtime = createEvoRuntime(evoRoot, {
      maxExposedTools: 8,
      toolOutputMaxLines: 60,
      dailyEvoTokenBudget: 1000,
    });

    // 32 个工具裁剪至 <= 8 个，且必须命中目标工具
    const tools: ToolDescriptor[] = Array.from({ length: 32 }, (_, i) => ({
      name: `tool_${i}`,
      description: `generic helper number ${i}`,
      core: i === 0,
    }));
    tools[25] = {
      name: 'git_diff_review',
      description: 'Inspect local git diff changes and summarize edits',
      tags: ['git', 'diff'],
    };
    tools[29] = {
      name: 'run_vitest_suite',
      description: 'Run unit tests with vitest',
      tags: ['test', 'vitest'],
    };

    const masked = runtime.flashBooster.maskTools('帮我跑一下 vitest 并查看 git diff', tools, 8);
    expect(masked.length).toBeLessThanOrEqual(8);
    const names = masked.map((t) => t.name);
    expect(names).toContain('git_diff_review');
    expect(names).toContain('run_vitest_suite');
    expect(names).toContain('tool_0');

    // 500 行日志压缩至 <= 60 行且保留报错锚点
    const rawLines = Array.from({ length: 500 }, (_, i) =>
      i === 240 ? 'TypeError: Cannot read properties of undefined (reading foo)' : `log line ${i}`
    );
    const compacted = runtime.flashBooster.compactToolOutput('shell', rawLines.join('\n'), 60);
    const outLines = compacted.split(/\r?\n/);
    expect(outLines.length).toBeLessThanOrEqual(60);
    expect(compacted).toContain('TypeError: Cannot read properties of undefined');

    // 同会话 5 轮交互 staticPrefix 冻结，cacheKeyHash 100% 稳定不变
    const hashes = new Set<string>();
    for (let turn = 1; turn <= 5; turn++) {
      const built = runtime.flashBooster.buildCacheFriendlyPrompt({
        staticPrefix: 'SYSTEM_RULES_FROZEN_V1',
        sessionContext: `history up to turn ${turn}`,
        dynamicTail: `current step ${turn}`,
      });
      hashes.add(built.cacheKeyHash);
      expect(built.messages[0]?.cacheControl).toBe('ephemeral');
    }
    expect(hashes.size).toBe(1);

    // 每日进化预算硬闸门
    expect(runtime.flashBooster.consumeEvolutionBudget(600)).toEqual({
      allowed: true,
      remaining: 400,
    });
    expect(runtime.flashBooster.consumeEvolutionBudget(500)).toEqual({
      allowed: false,
      remaining: 400,
    });

    // 白天全链路必须 0 额外 LLM 调用
    expect(runtime.flashBooster.llmCallsMade).toBe(0);
  });

  it('5. Cordis 6 插件挂载与可逆卸载（Reversible Effects）', () => {
    const ctx = new MockCordisContext();
    const cfg = { evoRoot };

    kernelPlugin.apply(ctx, cfg);
    trajectoryPlugin.apply(ctx, cfg);
    skillLoopPlugin.apply(ctx, cfg);
    memoryPlugin.apply(ctx, cfg);
    userModelPlugin.apply(ctx, cfg);
    flashBoosterPlugin.apply(ctx, cfg);

    expect(ctx.get('evoKernel')).toBeDefined();
    expect(ctx.get('evoTrajectory')).toBeDefined();
    expect(ctx.get('evoSkillLoop')).toBeDefined();
    expect(ctx.get('evoMemory')).toBeDefined();
    expect(ctx.get('evoUserModel')).toBeDefined();
    expect(ctx.get('evoFlashBooster')).toBeDefined();

    // 验证事件监听与 waterfall 拦截生效
    ctx.emit('session/event', { sessionId: 'cordis-s1', text: 'hello' });
    const traj = ctx.get('evoTrajectory') as EvoRuntime['trajectory'];
    expect(traj.query({ sessionId: 'cordis-s1' })).toHaveLength(1);

    const bigLog = Array.from({ length: 200 }, (_, i) => `row ${i}`).join('\n');
    const shortened = ctx.runWaterfall<string>(
      'tools/after-output',
      ['bash', bigLog],
      (_t: string, out: string) => out
    );
    expect(shortened.split(/\r?\n/).length).toBeLessThanOrEqual(60);

    // 可逆卸载：全部服务与监听器必须彻底清理
    ctx.disposeAll();
    expect(ctx.get('evoKernel')).toBeUndefined();
    expect(ctx.get('evoTrajectory')).toBeUndefined();
    expect(ctx.get('evoSkillLoop')).toBeUndefined();
    expect(ctx.get('evoMemory')).toBeUndefined();
    expect(ctx.get('evoUserModel')).toBeUndefined();
    expect(ctx.get('evoFlashBooster')).toBeUndefined();
    expect(ctx.listenerCount('session/event')).toBe(0);
    expect(ctx.listenerCount('user/interrupt')).toBe(0);
    expect(ctx.listenerCount('user/correction')).toBe(0);
    expect(ctx.listenerCount('tools/after-output')).toBe(0);
  });

  it('6. DSH Bundle 清单校验（package.json + cordis.patch.yml + dist/ 产物存在）', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      dsh?: { bundle?: { patch?: string } };
      exports?: Record<string, string | { default?: string }>;
    };

    const patchRel = pkg.dsh?.bundle?.patch;
    expect(patchRel).toBe('./cordis.patch.yml');

    const patchPath = nodePath.join(repoRoot, patchRel!);
    expect(fs.existsSync(patchPath)).toBe(true);
    const patchDoc = parseYaml(fs.readFileSync(patchPath, 'utf8')) as Array<{
      insert?: Array<{ id: string; name: string }>;
    }>;
    const rows = patchDoc[0]?.insert ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(6);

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
