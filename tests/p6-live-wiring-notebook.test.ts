import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  EvoNotebookStore,
  PROJECT_MEMORY_CHAR_LIMIT,
  USER_MEMORY_CHAR_LIMIT,
  createEvoRuntime,
  estimateTokens,
  liveBridgePlugin,
  type CordisLikeContext,
  type Disposer,
  type EvoRuntime,
} from '../src/index.js';
import { readLiveStats } from '../src/plugins/live-bridge.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p6-'));
}

class MockLiveCordisContext implements CordisLikeContext {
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

  async waterfall(event: string, ...args: any[]): Promise<unknown> {
    const list = this.listeners.get(event) ?? [];
    let idx = 0;
    const next = async (): Promise<unknown> => {
      if (idx >= list.length) {
        return args.length >= 2 ? args[1] : undefined;
      }
      const fn = list[idx++]!;
      return fn(...args, next);
    };
    return next();
  }

  disposeAll(): void {
    for (const d of this.disposers.splice(0)) d();
  }
}

describe('DSH-Evo P6 真实对话桥接、记忆本与端口自动接管验收测试', () => {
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

  it('1. EvoNotebookStore 支持 USER.md / 按项目隔离 MEMORY.md、自动脱敏与字数硬上限截断', () => {
    const store = new EvoNotebookStore(evoRoot);

    const longUser = `记住用简体中文。api_key=sk-1234567890abcdef123456 ${'A'.repeat(2000)}`;
    const userSaved = store.writeUserMemory(longUser);
    expect(userSaved.truncated).toBe(true);
    expect(userSaved.redactedFields).toBeGreaterThanOrEqual(1);
    expect(userSaved.chars).toBe(USER_MEMORY_CHAR_LIMIT);
    expect(userSaved.content).not.toContain('sk-1234567890abcdef123456');

    store.writeUserMemory('- 初始规则');
    const dedup1 = store.appendUserNote('默认使用 PowerShell 5.1');
    const dedup2 = store.appendUserNote('默认使用 PowerShell 5.1');
    expect(dedup1.deduplicated).toBe(false);
    expect(dedup2.deduplicated).toBe(true);

    const projA = store.writeProjectMemory('Project Alpha', `Alpha 约定 ${'B'.repeat(3000)}`);
    const projB = store.writeProjectMemory('Project Beta', 'Beta 专用笔记');
    expect(projA.truncated).toBe(true);
    expect(projA.chars).toBe(PROJECT_MEMORY_CHAR_LIMIT);
    expect(projB.projectId).toBe('project-beta');
    expect(store.readProjectMemory('project-alpha')).toContain('Alpha');
    expect(store.readProjectMemory('project-beta')).toContain('Beta');
    expect(store.readProjectMemory('project-beta')).not.toContain('Alpha');

    const rendered = store.renderCompactPromptContext({
      projectId: 'project-beta',
      skillSummariesText: '- [sop-1] 测试技能: 自动沉淀',
    });
    expect(rendered).toContain('USER.md');
    expect(rendered).toContain('Beta 专用笔记');
    expect(rendered).not.toContain('Alpha 约定');
    expect(estimateTokens(rendered)).toBeLessThanOrEqual(1200);
  });

  it('2. evo-live-bridge 接入真实 DSH 事件签名，实现旁路采集、USER 沉淀、报错聚类与 3 轮自动技能沉淀', async () => {
    runtime = createEvoRuntime(evoRoot);
    const ctx = new MockLiveCordisContext();
    ctx.provide('evoKernel', { evoRoot, redactor: runtime.redactor });
    ctx.provide('evoTrajectory', runtime.trajectory);
    ctx.provide('evoSkillLoop', runtime.skills);
    ctx.provide('evoMemory', runtime.memory);
    ctx.provide('evoTelemetry', runtime.telemetry);
    ctx.provide('evoFlashBooster', runtime.flashBooster);
    ctx.provide('evoVaccine', runtime.vaccine);
    ctx.provide('evoNotebook', runtime.notebook);

    const promptRegistrations: Array<{ name: string; interpolate?: boolean; text: string | (() => string) }> = [];
    ctx.provide('systemPrompt', {
      context(reg: { name: string; interpolate?: boolean; text: string | (() => string) }) {
        promptRegistrations.push(reg);
        return () => {};
      },
    });

    liveBridgePlugin.apply(ctx, { evoRoot });

    // 验证 systemPrompt.context 注册且 interpolate: false
    expect(promptRegistrations.length).toBe(1);
    expect(promptRegistrations[0]!.name).toBe('dsh-evo:memory-and-skills');
    expect(promptRegistrations[0]!.interpolate).toBe(false);

    // 模拟 3 轮成功相似工具链（read_file -> edit_file），第 1 轮附带用户偏好句
    for (let i = 1; i <= 3; i++) {
      const session = { id: `live-s${i}`, projectId: 'demo-app' };
      ctx.emit('session/event', session, {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: i === 1 ? '记住以后所有命令都优先用 PowerShell 5.1' : `修改文件第 ${i} 次`,
        },
      });

      const okRes1 = { isError: false, content: Array(80).fill('line').join('\n') };
      const pass1 = await ctx.waterfall('tools/post-execute', { name: 'read_file', agent: { session } }, okRes1);
      expect(pass1).toBe(okRes1);

      const okRes2 = { isError: false, content: 'updated ok' };
      const pass2 = await ctx.waterfall('tools/post-execute', { name: 'edit_file', agent: { session } }, okRes2);
      expect(pass2).toBe(okRes2);

      const prePass = await ctx.waterfall('agent/pre-step', { agent: { session }, messages: [] });
      expect(prePass).toBeUndefined();

      ctx.emit('session/event', session, {
        type: 'turn/end',
        data: { reason: { kind: 'completed' } },
      });
    }

    // 模拟连续 2 次同类报错
    const errSession = { id: 'live-err' };
    await ctx.waterfall(
      'tools/post-execute',
      { name: 'run_command', agent: { session: errSession } },
      { isError: true, error: 'ENOENT: missing config file' }
    );
    await ctx.waterfall(
      'tools/post-execute',
      { name: 'run_command', agent: { session: errSession } },
      { isError: true, error: 'ENOENT: missing config file' }
    );

    expect(runtime.notebook.readUserMemory()).toContain('PowerShell 5.1');
    // Codex 验收红线 ①：completed 仅入 candidates/，绝不直接晋升 active
    expect(runtime.skills.listAllActive()).toHaveLength(0);
    expect(runtime.skills.listCandidates().length).toBeGreaterThanOrEqual(1);
    expect(runtime.telemetry.getFailureClusters(2).length).toBeGreaterThanOrEqual(1);

    const stats = readLiveStats(evoRoot);
    expect(stats.liveTurns).toBe(3);
    expect(stats.liveToolCalls).toBe(8);
    expect(stats.liveErrors).toBe(2);
    // read_file 属于非裁切工具，实际未改写输出时 liveOutputLinesTrimmed 必须为 0
    expect(stats.liveOutputLinesTrimmed).toBe(0);
    expect(stats.autoCandidateSkills).toBe(1);
    expect(stats.autoDistilledSkills).toBe(0);

    // 动态提示词求值应按 session 隔离，传入带 projectId 的 assembleCtx 才包含用户记忆与项目范围
    const ctxText =
      typeof promptRegistrations[0]!.text === 'function'
        ? (promptRegistrations[0]!.text as (ctx?: unknown) => string)({
            session: { id: 'live-s1', projectId: 'demo-app' },
          })
        : promptRegistrations[0]!.text;
    expect(ctxText).toContain('PowerShell 5.1');

    ctx.disposeAll();
  });

  it('3. 端口被占用时启动 4318 接管看门狗，原占坑释放后自动接管提供 /api/overview', async () => {
    const blocker = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ holder: 'old' }));
    });
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const busyPort = (blocker.address() as AddressInfo).port;

    runtime = createEvoRuntime(evoRoot);
    const { authToken } = await runtime.dashboard.start(busyPort, { takeoverRetryMs: 80 });

    // 确认此时旧进程仍占坑
    const beforeRes = await fetch(`http://127.0.0.1:${busyPort}/api/overview`, {
      headers: {
        Authorization: `Bearer ${authToken}`,
        'X-DSH-Plugin-Client': 'dsh-evo-bundle',
      },
    });
    const beforeJson = (await beforeRes.json()) as { holder?: string };
    expect(beforeJson.holder).toBe('old');

    // 关闭占坑服务，等待看门狗自动接管
    await new Promise<void>((resolve) => blocker.close(() => resolve()));

    let takenOver = false;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 60));
      try {
        const res = await fetch(`http://127.0.0.1:${busyPort}/api/overview`, {
          headers: {
            Authorization: `Bearer ${authToken}`,
            'X-DSH-Plugin-Client': 'dsh-evo-bundle',
          },
        });
        if (res.ok) {
          const data = (await res.json()) as { kernelIntegrity?: { valid: boolean } };
          if (data.kernelIntegrity?.valid) {
            takenOver = true;
            break;
          }
        }
      } catch {
        // 接管中短暂不可达
      }
    }
    expect(takenOver).toBe(true);
  });

  it('4. /api/memory GET/POST 与 client.js 记忆本页签联动完整', async () => {
    runtime = createEvoRuntime(evoRoot);
    const { url, authToken } = await runtime.dashboard.start(0);
    const authHeaders = (extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${authToken}`,
      'X-DSH-Plugin-Client': 'dsh-evo-bundle',
      ...extra,
    });

    const postUser = await fetch(`${url}/api/memory/user`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ content: '- 偏好简洁中文回复\n- secret_key=my_super_secret' }),
    });
    expect(postUser.status).toBe(200);
    const uData = (await postUser.json()) as { content: string; redactedFields: number };
    expect(uData.content).toContain('偏好简洁中文回复');
    expect(uData.content).not.toContain('my_super_secret');

    const postProj = await fetch(`${url}/api/memory/project`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectId: 'dsh-evo', content: '- 保持 400 token 救场上限' }),
    });
    expect(postProj.status).toBe(200);

    const getMem = await fetch(`${url}/api/memory?project=dsh-evo`, { headers: authHeaders() });
    expect(getMem.status).toBe(200);
    const snap = (await getMem.json()) as {
      userMemory: string;
      activeProjectId: string;
      projectMemory: string;
      projects: Array<{ projectId: string }>;
    };
    expect(snap.userMemory).toContain('偏好简洁中文回复');
    expect(snap.activeProjectId).toBe('dsh-evo');
    expect(snap.projectMemory).toContain('400 token');
    expect(snap.projects.some((p) => p.projectId === 'dsh-evo')).toBe(true);

    const ovRes = await fetch(`${url}/api/overview`, { headers: authHeaders() });
    const ov = (await ovRes.json()) as {
      notebookSummary?: { projectCount: number };
      liveStats?: { liveTurns: number };
    };
    expect(ov.notebookSummary?.projectCount).toBe(1);
    expect(ov.liveStats?.liveTurns).toBe(0);

    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const clientCode = fs.readFileSync(nodePath.join(repoRoot, 'client.js'), 'utf8');
    expect(clientCode).toContain('记忆本（USER / 项目）');
    expect(clientCode).toContain('"textarea"');
    expect(clientCode).not.toContain('"input"');
  });

  it('5. cordis.patch.yml 含 15 行（新增 evo-live-bridge）且 dist 产物齐全', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
      exports: Record<string, any>;
    };
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.exports['./live-bridge']?.default).toBe('./dist/plugins/live-bridge.js');

    const patchDoc = parseYaml(
      fs.readFileSync(nodePath.join(repoRoot, 'cordis.patch.yml'), 'utf8')
    ) as Array<{ insert?: Array<{ id: string; name: string }> }>;
    const rows = patchDoc[0]?.insert ?? [];
    expect(rows.length).toBe(15);
    expect(rows.some((r) => r.id === 'evo-live-bridge' && r.name === 'dsh-evo-bundle/live-bridge')).toBe(
      true
    );
    expect(fs.existsSync(nodePath.join(repoRoot, 'dist/plugins/live-bridge.js'))).toBe(true);
    expect(fs.existsSync(nodePath.join(repoRoot, 'dist/memory/notebook.js'))).toBe(true);
  });
});
