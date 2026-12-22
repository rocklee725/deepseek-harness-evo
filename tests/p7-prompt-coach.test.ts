import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EvoNotebookStore,
  MagpieTierBridge,
  PromptCoach,
  createEvoRuntime,
  liveBridgePlugin,
  type CordisLikeContext,
  type Disposer,
  type EvoRuntime,
} from '../src/index.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p7-'));
}

describe('DSH-Evo P7 提示词 / 需求助手（辅助大脑）验收测试', () => {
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

  it('1. PromptCoach 支持模型选择持久化、脱敏、记忆本注入及 clarify/rewrite 解析', async () => {
    const calls: Array<{ model: string; userPrompt: string }> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      const userMsg = body.messages.find((m) => m.role === 'user')?.content ?? '';
      calls.push({ model: body.model, userPrompt: userMsg });

      const isClarify = body.messages.some((m) => m.content.includes('最多给 3 个最关键的选择题'));
      const content = isClarify
        ? JSON.stringify({
            questions: [
              { id: 'q1', question: '你想整理哪类文件？', options: ['PDF 发票', '截图图片', '混在一起'] },
            ],
            refinedPrompt: '初步整理方案',
            checklist: ['明确文件范围'],
          })
        : JSON.stringify({
            refinedPrompt: '## 目标\n自动分类发票 PDF\n## 验收标准\n跑通测试并保留原件',
            checklist: ['保留原件', '输出汇总表'],
          });

      return new Response(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { total_tokens: 120 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const notebook = new EvoNotebookStore(evoRoot);
    notebook.writeUserMemory('- 始终用简体中文');
    notebook.writeProjectMemory('tax-helper', '- 按月份建文件夹');

    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: mockFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook });

    // 选择模型应持久化
    expect(coach.setSelectedModel('group/t1')).toBe('group/t1');
    const coachReloaded = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook });
    expect(coachReloaded.getSelectedModel()).toBe('group/t1');

    const clarifyRes = await coachReloaded.assist({
      draft: '整理发票 api_key=sk-1234567890abcdef123456',
      mode: 'clarify',
      projectId: 'tax-helper',
    });
    expect(clarifyRes.fallbackOffline).toBe(false);
    expect(clarifyRes.model).toBe('group/t1');
    expect(clarifyRes.usedMemory).toBe(true);
    expect(clarifyRes.redactedFields).toBeGreaterThanOrEqual(1);
    expect(clarifyRes.questions.length).toBe(1);
    expect(calls[0]!.userPrompt).toContain('始终用简体中文');
    expect(calls[0]!.userPrompt).toContain('按月份建文件夹');
    expect(calls[0]!.userPrompt).not.toContain('sk-1234567890abcdef123456');

    const rewriteRes = await coachReloaded.assist({
      draft: '整理发票',
      mode: 'rewrite',
      model: 'group/t0',
      projectId: 'tax-helper',
      answers: [{ question: '你想整理哪类文件？', answer: 'PDF 发票' }],
    });
    expect(rewriteRes.model).toBe('group/t0');
    expect(coachReloaded.getSelectedModel()).toBe('group/t0');
    expect(rewriteRes.refinedPrompt).toContain('自动分类发票 PDF');
    expect(rewriteRes.checklist).toContain('保留原件');
  });

  it('2. 网关不可达时自动降级为本地模板兜底（clarify + rewrite 均不报错）', async () => {
    const failFetch: typeof fetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    const notebook = new EvoNotebookStore(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: failFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook });

    const cRes = await coach.assist({ draft: '做个整理工具', mode: 'clarify' });
    expect(cRes.fallbackOffline).toBe(true);
    expect(cRes.questions.length).toBe(3);
    expect(cRes.refinedPrompt).toContain('做个整理工具');

    const rRes = await coach.assist({
      draft: '做个整理工具',
      mode: 'rewrite',
      answers: [{ question: '想要什么形式？', answer: '直接能用的成品' }],
    });
    expect(rRes.fallbackOffline).toBe(true);
    expect(rRes.refinedPrompt).toContain('直接能用的成品');
  });

  it('3. 看板 HTTP 接口（GET/POST /api/prompt-coach & /model）与网页第 5 页签完整可用', async () => {
    runtime = createEvoRuntime(evoRoot);
    runtime.notebook.writeProjectMemory('demo-proj', '- 偏好轻量方案');
    const { url } = await runtime.dashboard.start(0);

    const htmlRes = await fetch(`${url}/`);
    const html = await htmlRes.text();
    expect(html).toContain('提示词 / 需求助手');
    expect(html).toContain('id="coachModelSelect"');

    const setRes = await fetch(`${url}/api/prompt-coach/model`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'group/pojia' }),
    });
    expect(setRes.status).toBe(200);
    expect(((await setRes.json()) as { model: string }).model).toBe('group/pojia');

    const metaRes = await fetch(`${url}/api/prompt-coach`);
    expect(metaRes.status).toBe(200);
    const meta = (await metaRes.json()) as {
      model: string;
      projects: Array<{ projectId: string }>;
      availableModels: string[];
    };
    expect(meta.model).toBe('group/pojia');
    expect(meta.projects.some((p) => p.projectId === 'demo-proj')).toBe(true);
    expect(meta.availableModels.length).toBeGreaterThan(0);

    const badRes = await fetch(`${url}/api/prompt-coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draft: '   ', mode: 'clarify' }),
    });
    expect(badRes.status).toBe(400);
  });

  it('4. client.js 包含第 5 页签与随身辅助大脑开关，严格保持纯 select/textarea/button（无 input/datalist）', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const clientCode = fs.readFileSync(nodePath.join(repoRoot, 'client.js'), 'utf8');
    expect(clientCode).toContain('提示词 / 需求助手');
    expect(clientCode).toContain('随身辅助大脑（平时对话自动生效）');
    expect(clientCode).toContain('"select"');
    expect(clientCode).toContain('"textarea"');
    expect(clientCode).not.toContain('"input"');
    expect(clientCode).not.toContain('datalist');
  });

  it('5. 关闭随身辅助大脑开关后 0 请求，且 evo-live-bridge 实时卸载/重挂 evo_helper_brain 与提示词指引', async () => {
    let httpCalls = 0;
    const mockFetch: typeof fetch = async () => {
      httpCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  questions: [{ id: 'q1', question: '目标是什么？', options: ['工具', '脚本'] }],
                  refinedPrompt: '已整理需求',
                  checklist: ['确认目标'],
                }),
              },
            },
          ],
          usage: { total_tokens: 60 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: mockFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook: runtime.notebook });

    // 先测试开关关闭时 0 次 HTTP 请求
    coach.setEnabled(false);
    const offRes = await coach.assist({ draft: '做个小工具', mode: 'clarify' });
    expect(offRes.enabled).toBe(false);
    expect(httpCalls).toBe(0);

    // 打开后测试 live-bridge 实时注册、执行、动态提示词注入及热卸载/热重挂
    coach.setEnabled(true);
    const tools = new Map<string, any>();
    const promptTexts: Array<() => string> = [];
    const disposers: Disposer[] = [];
    const mockCtx: CordisLikeContext = {
      get: (k: string) => {
        if (k === 'evoKernel') return { evoRoot, redactor: runtime!.redactor };
        if (k === 'evoTrajectory') return runtime!.trajectory;
        if (k === 'evoSkillLoop') return runtime!.skills;
        if (k === 'evoMemory') return runtime!.memory;
        if (k === 'evoTelemetry') return runtime!.telemetry;
        if (k === 'evoFlashBooster') return runtime!.flashBooster;
        if (k === 'evoVaccine') return runtime!.vaccine;
        if (k === 'evoNotebook') return runtime!.notebook;
        if (k === 'evoPromptCoach') return coach;
        if (k === 'tools') {
          return {
            register(def: any) {
              tools.set(def.name, def);
              return () => {
                tools.delete(def.name);
              };
            },
          };
        }
        if (k === 'systemPrompt') {
          return {
            context(reg: { text: () => string }) {
              promptTexts.push(reg.text);
              return () => {};
            },
          };
        }
        return undefined;
      },
      on: () => () => {},
      effect: (cb) => {
        const d = cb();
        if (typeof d === 'function') disposers.push(d);
        return () => {};
      },
    };

    liveBridgePlugin.apply(mockCtx, { evoRoot });
    expect(tools.has('evo_helper_brain')).toBe(true);
    expect(promptTexts[0]!()).toContain('evo_helper_brain');

    const tool = tools.get('evo_helper_brain');
    const out = await tool.execute({ draft: '想做个自动整理工具', mode: 'clarify' });
    expect(out.enabled).toBe(true);
    expect(out.questions.length).toBe(1);
    const rendered = tool.output.render({ draft: '想做个自动整理工具' }, out);
    expect(rendered[0].text).toContain('随身辅助大脑');
    expect(httpCalls).toBe(1);

    // 运行时关闭开关 -> 无需重启立即卸载工具并清空指引
    coach.updateConfig({ enabled: false });
    expect(tools.has('evo_helper_brain')).toBe(false);
    expect(promptTexts[0]!()).not.toContain('evo_helper_brain');

    // 重新打开 -> 无需重启立即重新挂载
    coach.updateConfig({ enabled: true, model: 'group/pojia' });
    expect(tools.has('evo_helper_brain')).toBe(true);
    expect(promptTexts[0]!()).toContain('evo_helper_brain');

    for (const d of disposers) d();
    expect(tools.has('evo_helper_brain')).toBe(false);

    // 看板 API /api/prompt-coach/config 端到端切换开关与模型
    const { url } = await runtime.dashboard.start(0);
    const cfgRes = await fetch(`${url}/api/prompt-coach/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false, model: 'group/locmodel' }),
    });
    expect(cfgRes.status).toBe(200);
    const cfg = (await cfgRes.json()) as { enabled: boolean; model: string };
    expect(cfg.enabled).toBe(false);
    expect(cfg.model).toBe('group/locmodel');
  });
});
