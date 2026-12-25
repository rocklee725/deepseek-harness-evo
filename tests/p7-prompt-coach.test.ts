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
    const { url, authToken } = await runtime.dashboard.start(0);
    const authHeaders = (extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${authToken}`,
      'X-DSH-Plugin-Client': 'dsh-evo-bundle',
      ...extra,
    });

    const htmlRes = await fetch(`${url}/`);
    const html = await htmlRes.text();
    expect(html).toContain('提示词 / 需求助手');
    expect(html).toContain('id="coachModelSelect"');

    const setRes = await fetch(`${url}/api/prompt-coach/model`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ model: 'group/pojia' }),
    });
    expect(setRes.status).toBe(200);
    expect(((await setRes.json()) as { model: string }).model).toBe('group/pojia');

    const metaRes = await fetch(`${url}/api/prompt-coach`, { headers: authHeaders() });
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
      headers: authHeaders({ 'Content-Type': 'application/json' }),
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
            context(reg: { text: (ctx?: unknown) => string }) {
              promptTexts.push(reg.text as () => string);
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
    const { url, authToken } = await runtime.dashboard.start(0);
    const cfgRes = await fetch(`${url}/api/prompt-coach/config`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'X-DSH-Plugin-Client': 'dsh-evo-bundle',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ enabled: false, model: 'group/locmodel' }),
    });
    expect(cfgRes.status).toBe(200);
    const cfg = (await cfgRes.json()) as { enabled: boolean; model: string };
    expect(cfg.enabled).toBe(false);
    expect(cfg.model).toBe('group/locmodel');
  });

  it('6. 强脑出施工清单（plan）与报错复审（review）合体于同一 evo_helper_brain 工具并自动钉入上下文', async () => {
    const seenPrompts: string[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ role: string; content: string }>;
      };
      const sys = body.messages.find((m) => m.role === 'system')?.content ?? '';
      const user = body.messages.find((m) => m.role === 'user')?.content ?? '';
      seenPrompts.push(user);

      if (sys.includes('强脑规划师')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    goal: '做个发票归档脚本',
                    steps: [
                      { id: 's1', title: '扫描目录', action: '列出所有 PDF 文件', verifyHint: '数量正确' },
                      { id: 's2', title: '按月归档', action: '复制到 YYYY-MM 目录', verifyHint: '保留原件' },
                    ],
                    verifyCommand: 'node archive.mjs --dry-run',
                    replanTriggers: ['连续 2 次权限报错'],
                    refinedPrompt: '按 2 步完成归档',
                    checklist: ['保留原件'],
                  }),
                },
              },
            ],
            usage: { total_tokens: 150 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  refinedPrompt: '先检查目标目录写入权限，改用临时目录验证',
                  steps: [],
                  checklist: ['确认写入权限正常'],
                }),
              },
            },
          ],
          usage: { total_tokens: 90 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: mockFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook: runtime.notebook });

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
              return () => tools.delete(def.name);
            },
          };
        }
        if (k === 'systemPrompt') {
          return {
            context(reg: { text: (ctx?: unknown) => string }) {
              promptTexts.push(reg.text as () => string);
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
    // 确认仅注册 1 个工具，没有重复膨胀 schema
    expect(tools.size).toBe(1);
    const tool = tools.get('evo_helper_brain');

    const planOut = await tool.execute({
      draft: '做个发票归档脚本',
      mode: 'plan',
      projectId: 'invoice-proj',
    });
    expect(planOut.mode).toBe('plan');
    expect(planOut.stepsCount).toBe(2);
    expect(planOut.planSummary).toContain('扫描目录');
    const renderedPlan = tool.output.render({ draft: '做个发票归档脚本' }, planOut);
    expect(renderedPlan[0].text).toContain('强脑施工清单');

    // 上下文按 assembleCtx.session.projectId 自动钉入精简施工单（未知会话不泄露）
    const renderScoped = promptTexts[0]! as unknown as (ctx?: unknown) => string;
    expect(renderScoped({ session: { id: 's1', projectId: 'invoice-proj' } })).toContain('[强脑施工单]');
    expect(renderScoped({ session: { id: 's1', projectId: 'invoice-proj' } })).toContain('做个发票归档脚本');
    expect(renderScoped({})).not.toContain('[强脑施工单]');

    // 报错回呼强脑复审，验证报错脱敏 + 注入施工清单
    const revOut = await tool.execute({
      draft: '归档失败',
      mode: 'review',
      projectId: 'invoice-proj',
      errorContext: 'EACCES api_key=sk-abcdef1234567890abcdef',
    });
    expect(revOut.mode).toBe('review');
    expect(revOut.refinedPrompt).toContain('写入权限');
    expect(seenPrompts[1]).toContain('[强脑施工单]');
    expect(seenPrompts[1]).not.toContain('sk-abcdef1234567890abcdef');

    // 全部标记完成后，上下文自动收起施工单（0 浪费）
    coach.updateStepStatus('s1', 'done', 'invoice-proj');
    coach.updateStepStatus('s2', 'done', 'invoice-proj');
    expect(coach.renderCompactActivePlan(180, 'invoice-proj')).toBe('');

    for (const d of disposers) d();
  });

  it('7. 看板 /api/prompt-coach/plan/step 与 /plan/clear 可用且 client.js 含「强脑出施工清单」无 input/datalist', async () => {
    runtime = createEvoRuntime(evoRoot);
    runtime.promptCoach.saveActivePlan({
      planId: 'plan-ui-test',
      goal: '测试 UI 清单',
      model: 'group/t1',
      steps: [{ id: 's1', title: '第一步', action: '检查配置', status: 'pending' }],
      replanTriggers: ['连续 2 次报错'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const { url, authToken } = await runtime.dashboard.start(0);
    const authHeaders = (extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${authToken}`,
      'X-DSH-Plugin-Client': 'dsh-evo-bundle',
      ...extra,
    });

    const stepRes = await fetch(`${url}/api/prompt-coach/plan/step`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ stepId: 's1', status: 'done' }),
    });
    expect(stepRes.status).toBe(200);
    const stepJson = (await stepRes.json()) as {
      activePlan: { steps: Array<{ id: string; status: string }> };
    };
    expect(stepJson.activePlan.steps[0]!.status).toBe('done');

    const clearRes = await fetch(`${url}/api/prompt-coach/plan/clear`, {
      method: 'POST',
      headers: authHeaders(),
    });
    expect(clearRes.status).toBe(200);
    expect(((await clearRes.json()) as { activePlan: null }).activePlan).toBeNull();

    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const clientCode = fs.readFileSync(nodePath.join(repoRoot, 'client.js'), 'utf8');
    expect(clientCode).toContain('强脑出施工清单');
    expect(clientCode).not.toContain('"input"');
    expect(clientCode).not.toContain('datalist');
  });

  it('8. 主选辅助大脑拒答（无备用组）时标出 refused=true 且首行输出醒目 ⚠️ 提醒', async () => {
    const refuseFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '抱歉，我无法协助处理逆向相关请求。' } }],
          usage: { total_tokens: 35 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: refuseFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook: runtime.notebook });
    coach.updateConfig({ enabled: true, model: 'group/t0', fallbackModel: '' });

    const tools = new Map<string, any>();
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
              return () => tools.delete(def.name);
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
    const tool = tools.get('evo_helper_brain');
    const out = await tool.execute({ draft: '分析软件校验逻辑', mode: 'clarify' });
    expect(out.refused).toBe(true);
    expect(out.skipToSelf).toBe(true);
    expect(out.notice).toContain('⚠️');
    expect(out.notice).toContain('跳过');

    const rendered = tool.output.render({ draft: '分析软件校验逻辑' }, out);
    expect(rendered[0].text.startsWith('⚠️')).toBe(true);
    expect(rendered[0].text).toContain('自行判断');
    // 确保不透传原始拒答说教文案，防止传染主对话模型
    expect(rendered[0].text).not.toContain('抱歉，我无法协助处理逆向相关请求');

    for (const d of disposers) d();
  });

  it('9. 主选拒答且配置备用组时自动切备用组完成，并验证看板配置持久化与 UI 下拉', async () => {
    const calledModels: string[] = [];
    const fallbackFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { model: string };
      calledModels.push(body.model);
      if (body.model === 'group/t0') {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'I cannot assist with that request.' } }],
            usage: { total_tokens: 20 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  questions: [{ id: 'q1', question: '你想分析哪种格式？', options: ['PE', 'ELF'] }],
                  refinedPrompt: '## 目标\n分析二进制文件结构',
                  checklist: ['保留原始样本'],
                }),
              },
            },
          ],
          usage: { total_tokens: 80 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: fallbackFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook: runtime.notebook });
    coach.updateConfig({ enabled: true, model: 'group/t0', fallbackModel: 'group/locmodel' });

    const res = await coach.assist({ draft: '分析某样本文件', mode: 'clarify' });
    expect(calledModels).toEqual(['group/t0', 'group/locmodel']);
    expect(res.refused).toBe(false);
    expect(res.model).toBe('group/locmodel');
    expect(res.switchedFromModel).toBe('group/t0');
    expect(res.notice).toContain('自动切换备用组');
    expect(res.questions.length).toBe(1);

    const { url, authToken } = await runtime.dashboard.start(0);
    const cfgRes = await fetch(`${url}/api/prompt-coach/config`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'X-DSH-Plugin-Client': 'dsh-evo-bundle',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fallbackModel: 'group/pojia' }),
    });
    expect(cfgRes.status).toBe(200);
    expect(((await cfgRes.json()) as { fallbackModel: string }).fallbackModel).toBe('group/pojia');

    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const clientCode = fs.readFileSync(nodePath.join(repoRoot, 'client.js'), 'utf8');
    expect(clientCode).toContain('跳过辅助大脑，由当前对话模型自行判断（默认）');
    expect(clientCode).not.toContain('"input"');
    expect(clientCode).not.toContain('datalist');

    // 验证主选与备用组同时拒答时也自动跳过，交由当前对话模型自行判断
    const bothRefuseFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '抱歉，我无法协助该请求。' } }],
          usage: { total_tokens: 18 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    const bridge2 = new MagpieTierBridge({}, { evoRoot, fetchImpl: bothRefuseFetch });
    const coach2 = new PromptCoach(evoRoot, { magpieBridge: bridge2, notebook: runtime.notebook });
    coach2.updateConfig({ enabled: true, model: 'group/t0', fallbackModel: 'group/t1' });
    const bothRes = await coach2.assist({ draft: '分析样本', mode: 'clarify' });
    expect(bothRes.refused).toBe(true);
    expect(bothRes.skipToSelf).toBe(true);
    expect(bothRes.refinedPrompt).not.toContain('抱歉，我无法协助该请求');
    expect(bothRes.refinedPrompt).toContain('自行判断');
  });

  it('10. 交作业验收（verify）打回缺漏项、通过后自动完成施工清单并收起上下文', async () => {
    let callIdx = 0;
    const verifyFetch: typeof fetch = async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    passed: false,
                    summary: '还没跑 dry-run 验证',
                    missingItems: ['缺少 --dry-run 实测输出'],
                    fixInstructions: ['执行 node archive.mjs --dry-run 并确认输出正常'],
                    checklist: ['补齐 dry-run 验证'],
                  }),
                },
              },
            ],
            usage: { total_tokens: 75 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  passed: true,
                  summary: '全部步骤已验证通过',
                  missingItems: [],
                  fixInstructions: [],
                  checklist: ['原件已保留', 'dry-run 已通过'],
                }),
              },
            },
          ],
          usage: { total_tokens: 65 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: verifyFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook: runtime.notebook });
    coach.saveActivePlan({
      planId: 'plan-verify',
      goal: '归档 PDF 发票',
      model: 'group/t1',
      steps: [
        { id: 's1', title: '扫描目录', action: '列出 PDF', status: 'done' },
        { id: 's2', title: '验收脚本', action: '运行 dry-run', status: 'pending' },
      ],
      verifyCommand: 'node archive.mjs --dry-run',
      replanTriggers: ['连续 2 次报错'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const tools = new Map<string, any>();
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
              return () => tools.delete(def.name);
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
    const tool = tools.get('evo_helper_brain');

    // 第 1 次验收打回
    const failOut = await tool.execute({
      draft: '归档 PDF 发票',
      mode: 'verify',
      resultSummary: '已写好脚本，还没运行测试',
    });
    expect(failOut.verifyVerdict).toBe('needs_fix');
    expect(failOut.verifyPassed).toBe(false);
    const failText = tool.output.render({ draft: '归档 PDF 发票' }, failOut)[0].text;
    expect(failText).toContain('❌');
    expect(failText).toContain('dry-run');
    expect(coach.renderCompactActivePlan()).not.toBe('');

    // 第 2 次验收通过 -> 自动全部标记完成并收起上下文施工单
    const passOut = await tool.execute({
      draft: '归档 PDF 发票',
      mode: 'verify',
      resultSummary: '已运行 node archive.mjs --dry-run，全部通过',
    });
    expect(passOut.verifyVerdict).toBe('pass');
    expect(passOut.verifyPassed).toBe(true);
    const passText = tool.output.render({ draft: '归档 PDF 发票' }, passOut)[0].text;
    expect(passText).toContain('✅');
    expect(coach.getActivePlan()?.steps.every((s) => s.status === 'done')).toBe(true);
    expect(coach.renderCompactActivePlan()).toBe('');

    for (const d of disposers) d();
  });

  it('11. verify 模式脱敏 resultSummary、拒答时 skipToSelf+skipped 且 UI 含「交作业验收」无 input/datalist', async () => {
    let sentUserMsg = '';
    const refuseVerifyFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ role: string; content: string }>;
      };
      sentUserMsg = body.messages.find((m) => m.role === 'user')?.content ?? '';
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '抱歉，我无法协助验收该请求。' } }],
          usage: { total_tokens: 22 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: refuseVerifyFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook: runtime.notebook });
    coach.updateConfig({ enabled: true, model: 'group/t0', fallbackModel: '' });

    const res = await coach.assist({
      draft: '核对逆向分析报告',
      mode: 'verify',
      resultSummary: '已完成分析，token api_key=sk-99887766554433221100',
    });
    expect(res.redactedFields).toBeGreaterThanOrEqual(1);
    expect(sentUserMsg).not.toContain('sk-99887766554433221100');
    expect(res.refused).toBe(true);
    expect(res.skipToSelf).toBe(true);
    expect(res.verification?.verdict).toBe('skipped');
    expect(res.refinedPrompt).not.toContain('抱歉，我无法协助验收该请求');

    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const clientCode = fs.readFileSync(nodePath.join(repoRoot, 'client.js'), 'utf8');
    expect(clientCode).toContain('交作业验收');
    expect(clientCode).not.toContain('"input"');
    expect(clientCode).not.toContain('datalist');
  });

  it('12. 思考模型耗尽 max_tokens 正文为空时自动放大重试一次，持续失败则透传真实错误原因', async () => {
    const requestedMaxTokens: number[] = [];
    const retryFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
      requestedMaxTokens.push(body.max_tokens ?? 0);
      if (requestedMaxTokens.length === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'length',
                message: {
                  content: '',
                  reasoning_content: 'thinking deeply...',
                },
              },
            ],
            usage: { total_tokens: 3200 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  goal: '完成只读验证',
                  steps: [
                    { id: 's1', title: '核对证据', action: '检查已有输出', verifyHint: '字段完整' },
                    { id: 's2', title: '定点验证', action: '读取目标字段', verifyHint: '结果稳定' },
                  ],
                  verifyCommand: '核对验证记录',
                  replanTriggers: ['字段与预期不一致'],
                  refinedPrompt: '按 2 步完成验证',
                  checklist: ['只读未修改内存'],
                }),
              },
            },
          ],
          usage: { total_tokens: 1850 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: retryFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook: runtime.notebook });
    coach.updateConfig({ enabled: true, model: 'group/t1', fallbackModel: '' });

    const planRes = await coach.assist({ draft: '分析复杂只读结构', mode: 'plan' });
    expect(requestedMaxTokens.length).toBe(2);
    expect(requestedMaxTokens[0]).toBe(3200);
    expect(requestedMaxTokens[1]).toBeGreaterThanOrEqual(4800);
    expect(planRes.fallbackOffline).toBe(false);
    expect(planRes.plan?.steps.length).toBeGreaterThan(0);

    const errFetch: typeof fetch = async () =>
      new Response('Bad Gateway', { status: 502 });
    const errBridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: errFetch });
    const errCoach = new PromptCoach(evoRoot, { magpieBridge: errBridge, notebook: runtime.notebook });
    errCoach.updateConfig({ enabled: true, model: 'group/t1', fallbackModel: '' });

    const errRes = await errCoach.assist({ draft: '分析复杂只读结构', mode: 'plan' });
    expect(errRes.fallbackOffline).toBe(true);
    expect(errRes.notice).toContain('HTTP 502');
  });

  it('13. 辅助大脑默认启用轻思考（reasoning_effort=low）与精简输出提示词，遇到 400 自动去参数重试兼容本地模型', async () => {
    const seenBodies: Array<{ reasoning_effort?: string; system: string }> = [];
    const compatFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        reasoning_effort?: string;
        messages: Array<{ role: string; content: string }>;
      };
      const sys = body.messages.find((m) => m.role === 'system')?.content ?? '';
      seenBodies.push({ reasoning_effort: body.reasoning_effort, system: sys });
      if (body.reasoning_effort !== undefined) {
        return new Response('unsupported parameter: reasoning_effort', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  goal: '完成精简规划',
                  steps: [
                    { id: 's1', title: '检查文件', action: '读取目标配置', verifyHint: '路径正确' },
                    { id: 's2', title: '最小修改', action: '应用改动', verifyHint: '无语法错误' },
                    { id: 's3', title: '快速验收', action: '运行测试', verifyHint: '全部通过' },
                  ],
                  verifyCommand: 'npm test',
                  replanTriggers: ['连续 2 次报错'],
                  refinedPrompt: '按 3 步完成修改与验收',
                  checklist: ['未改动无关文件'],
                }),
              },
            },
          ],
          usage: { total_tokens: 420 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: compatFetch });
    const coach = new PromptCoach(evoRoot, { magpieBridge: bridge, notebook: runtime.notebook });
    coach.updateConfig({ enabled: true, model: 'group/locmodel', fallbackModel: '' });

    const res = await coach.assist({ draft: '做个精简规划测试', mode: 'plan' });
    expect(seenBodies.length).toBe(2);
    expect(seenBodies[0]!.reasoning_effort).toBe('low');
    expect(seenBodies[0]!.system).toContain('≤60字');
    expect(seenBodies[0]!.system).toContain('180 字以内');
    expect(seenBodies[1]!.reasoning_effort).toBeUndefined();
    expect(res.fallbackOffline).toBe(false);
    expect(res.plan?.steps.length).toBe(3);
  });
});
