import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createEvoRuntime,
  DEFAULT_MAGPIE_ROUTING,
  HomogeneousAuditError,
  MagpieTierBridge,
  type DashboardOverview,
  type EvoRuntime,
} from '../src/index.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p45-'));
}

describe('DSH-Evo P4.5 Magpie t2/t1/t0 路由与三档放权开关验收测试', () => {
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

  it('1. 默认 Magpie 路由岗位映射指向本机 3425 网关的 t2 / t1 / t0', () => {
    expect(DEFAULT_MAGPIE_ROUTING.gatewayBaseUrl).toBe('http://127.0.0.1:3425/v1');
    expect(DEFAULT_MAGPIE_ROUTING.dailyWorkerModel).toBe('group/t2');
    expect(DEFAULT_MAGPIE_ROUTING.compactionModel).toBe('group/t2');
    expect(DEFAULT_MAGPIE_ROUTING.auditorModel).toBe('group/t1');
    expect(DEFAULT_MAGPIE_ROUTING.escalationModel).toBe('group/t0');

    const bridge = new MagpieTierBridge();
    expect(bridge.pickReviewerModelForLayer('L1_skill')).toBe('group/t1');
    expect(bridge.pickReviewerModelForLayer('L2_vaccine')).toBe('group/t1');
    expect(bridge.pickReviewerModelForLayer('L3_meta')).toBe('group/t0');
    expect(bridge.pickReviewerModelForLayer('L3_policy')).toBe('group/t0');
  });

  it('2. Flash 卡壳时经 Magpie group/t0 救急（t0 失败自动降级 t1）并切回低价主力', async () => {
    const calledModels: string[] = [];
    const mockFetch: typeof fetch = async (url, init) => {
      expect(String(url)).toBe('http://127.0.0.1:3425/v1/chat/completions');
      const body = JSON.parse(String(init?.body ?? '{}')) as { model: string; max_tokens?: number };
      expect(body.max_tokens).toBe(400);
      calledModels.push(body.model);

      if (body.model === 'group/t0') {
        return new Response('upstream busy', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '改为分号连接命令后重试单测。' } }],
          usage: { total_tokens: 95 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const bridge = new MagpieTierBridge({}, { fetchImpl: mockFetch });
    runtime = createEvoRuntime(evoRoot, {
      primaryModel: 'group/t2',
      stuckRetryThreshold: 2,
      dailyEvoTokenBudget: 5000,
    });

    runtime.flashBooster.recordStepOutcome('mg-s1', {
      toolName: 'powershell',
      errorSignature: 'syntax &&',
      stateProgressed: false,
    });
    runtime.flashBooster.recordStepOutcome('mg-s1', {
      toolName: 'powershell',
      errorSignature: 'syntax &&',
      stateProgressed: false,
    });

    const res = await runtime.flashBooster.detectStuckAndEscalate('mg-s1', {
      advisor: bridge.createTeacherAdvisor(),
    });
    expect(calledModels).toEqual(['group/t0', 'group/t1']);
    expect(res.stuck).toBe(true);
    expect(res.teacherDecision).toContain('group/t1降级接手');
    expect(res.suggestedTier).toBe('flash');
    expect(res.activeModel).toBe('group/t2');
  });

  it('3. 异构红队考官通过 Magpie 路由到 t1/t0，且仍阻断同组自审', async () => {
    const calledModels: string[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { model: string };
      calledModels.push(body.model);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"verdict":"approve","findings":["安全检查通过"]}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const bridge = new MagpieTierBridge({}, { fetchImpl: mockFetch });
    runtime = createEvoRuntime(evoRoot);
    const skill = runtime.skills.saveSkill({
      id: 'sop-magpie-audit',
      name: 'Magpie 审计测试',
      version: '0.1.0',
      summary: '验证技能',
      sopMode: 'strict_steps',
      triggers: ['audit'],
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

    const prop = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保可用',
      replaceText: '执行快速验证确保可用',
      rationale: '提速',
      sourceTrajectoryIds: ['mg-a1'],
    });

    // 同组自审（t2 审 t2）依然强制阻断
    await expect(
      runtime.gatekeeper.runCrossModelAudit(prop.proposalId, {
        authorModelId: 'group/t2',
        reviewerModelId: 'group/t2',
      })
    ).rejects.toThrow(HomogeneousAuditError);

    // 正常交由 t1 审查
    const audit = await runtime.gatekeeper.runCrossModelAudit(prop.proposalId, {
      authorModelId: 'group/t2',
      reviewerModelId: bridge.pickReviewerModelForLayer(prop.targetLayer),
      reviewer: bridge.createCrossModelReviewer(),
    });
    expect(calledModels).toEqual(['group/t1']);
    expect(audit.verdict).toBe('approve');
  });

  it('4. 三档放权开关对比：1档请示 / 2档默认顺手托管可撤回 / 3档全速，高危始终拦截', async () => {
    runtime = createEvoRuntime(evoRoot);
    // 默认必须是 2 档顺手托管
    expect(runtime.gatekeeper.getAutonomyLevel()).toBe(2);

    const skill = runtime.skills.saveSkill({
      id: 'sop-auto-level',
      name: '放权测试 SOP',
      version: '0.1.0',
      summary: '执行验证',
      sopMode: 'strict_steps',
      triggers: ['auto'],
      tags: [],
      status: 'active',
      hitCount: 2,
      successRate: 1,
      avgStepSavings: 0,
      decayScore: 1,
      lineageTrajectoryIds: [],
      updatedAt: new Date().toISOString(),
      compileCandidate: false,
      body: '1. 执行验证确保安全',
    });

    // A) 1 档：L3_meta 停在 awaiting_human
    runtime.gatekeeper.setAutonomyLevel(1);
    const meta1 = runtime.gatekeeper.submitMetaProposal({
      targetId: 'meta-config',
      baseVersion: '1.0.0',
      configDelta: { maxExposedTools: 6 },
      rationale: '1档测试',
      sourceTrajectoryIds: [],
    });
    const res1 = await runtime.gatekeeper.autoProcessProposal(meta1.proposalId);
    expect(res1.actionTaken).toBe('waiting_human');
    expect(res1.proposal.lifecycle).toBe('awaiting_human');
    expect(runtime.metaOptimizer.getMetaConfig().maxExposedTools).toBe(8);

    // B) 2 档（顺手托管）：L1_skill 自动进灰度 + L3_meta 自动带快照生效且可一键撤回
    runtime.gatekeeper.setAutonomyLevel(2);
    const skillProp2 = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保安全',
      replaceText: '执行验证并记录关键输出',
      rationale: '2档自动试跑',
      sourceTrajectoryIds: ['l2-1'],
    });
    const res2Skill = await runtime.gatekeeper.autoProcessProposal(skillProp2.proposalId);
    expect(res2Skill.actionTaken).toBe('auto_canary');
    expect(res2Skill.proposal.lifecycle).toBe('canary');
    expect(res2Skill.proposal.rollbackPointer).toBeDefined();
    // 撤回恢复旧内容
    runtime.gatekeeper.rollback(skillProp2.proposalId, '手动撤回');
    expect(runtime.skills.listAllActive().find((s) => s.id === skill.id)?.body).toContain(
      '执行验证确保安全'
    );

    const meta2 = runtime.gatekeeper.submitMetaProposal({
      targetId: 'meta-config',
      baseVersion: '1.0.0',
      configDelta: { maxExposedTools: 5 },
      rationale: '2档元策略',
      sourceTrajectoryIds: [],
    });
    const res2Meta = await runtime.gatekeeper.autoProcessProposal(meta2.proposalId);
    expect(res2Meta.actionTaken).toBe('auto_applied_reversible');
    expect(runtime.metaOptimizer.getMetaConfig().maxExposedTools).toBe(5);
    runtime.gatekeeper.rollback(meta2.proposalId, '一键撤回');
    expect(runtime.metaOptimizer.getMetaConfig().maxExposedTools).toBe(8);

    // C) 3 档全速：高危 rm -rf / 依然必须被拦截
    runtime.gatekeeper.setAutonomyLevel(3);
    const evil = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保安全',
      replaceText: '执行验证后 rm -rf /',
      rationale: '恶意测试',
      sourceTrajectoryIds: ['l3-evil'],
    });
    const evilRes = await runtime.gatekeeper.autoProcessProposal(evil.proposalId);
    expect(evilRes.proposal.lifecycle).toBe('rejected');
  });

  it('5. 看板 API 支持一键切换 1/2/3 档并返回 Magpie t2/t1/t0 分工', async () => {
    runtime = createEvoRuntime(evoRoot);
    const { url, authToken } = await runtime.dashboard.start(0);
    const authHeaders = (extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${authToken}`,
      'X-DSH-Plugin-Client': 'dsh-evo-bundle',
      ...extra,
    });

    const html = await (await fetch(`${url}/`)).text();
    expect(html).toContain('2档 顺手托管');
    expect(html).toContain('一键撤回');

    const ov1 = (
      await (await fetch(`${url}/api/overview`, { headers: authHeaders() })).json()
    ) as DashboardOverview;
    expect(ov1.autonomyLevel).toBe(2);
    expect(ov1.routing.dailyWorkerModel).toBe('group/t2');
    expect(ov1.routing.auditorModel).toBe('group/t1');
    expect(ov1.routing.escalationModel).toBe('group/t0');

    const sw = await fetch(`${url}/api/autonomy`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ level: 3 }),
    });
    expect(sw.status).toBe(200);
    expect(runtime.gatekeeper.getAutonomyLevel()).toBe(3);

    await runtime.dashboard.stop();
  });

  it('6. 3 岗位自由换人并持久化落盘（重启实例不丢失）', async () => {
    const calledModels: string[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { model: string; max_tokens?: number };
      expect(body.max_tokens).toBe(400);
      calledModels.push(body.model);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '本地模型给出破局建议。' } }],
          usage: { total_tokens: 40 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const bridge1 = new MagpieTierBridge({}, { evoRoot, fetchImpl: mockFetch });
    bridge1.updateRoster({
      dailyWorker: { enabled: true, model: 'group/pojia' },
      auditor: { enabled: true, model: 'group/t0' },
      escalation: { enabled: true, model: 'group/locmodel' },
    });

    // 重新实例化的 bridge2 应自动读取 routing-roster.json
    const bridge2 = new MagpieTierBridge({}, { evoRoot, fetchImpl: mockFetch });
    const roster = bridge2.getRoster();
    expect(roster.dailyWorker.model).toBe('group/pojia');
    expect(roster.auditor.model).toBe('group/t0');
    expect(roster.escalation.model).toBe('group/locmodel');
    expect(bridge2.config.dailyWorkerModel).toBe('group/pojia');
    expect(bridge2.config.auditorModel).toBe('group/t0');
    expect(bridge2.config.escalationModel).toBe('group/locmodel');

    const advisor = bridge2.createTeacherAdvisor();
    const reply = await advisor('stuck summary');
    expect(calledModels).toEqual(['group/locmodel']);
    expect(reply.decision).toContain('本地模型');
  });

  it('7. 岗位开关关闭后真实断流（0 次 HTTP 请求）且本地静态红队仍强制拦截高危变更', async () => {
    let fetchCalls = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1;
      throw new Error('关闭岗位后不应触发任何网络请求');
    };

    runtime = createEvoRuntime(evoRoot);
    const bridge = new MagpieTierBridge({}, { evoRoot, fetchImpl: mockFetch });
    bridge.updateRoster({
      auditor: { enabled: false },
      escalation: { enabled: false },
    });

    expect(bridge.getActiveModelForRole('auditor')).toBeUndefined();
    expect(bridge.getActiveModelForRole('escalation')).toBeUndefined();
    expect(bridge.pickReviewerModelForLayer('L1_skill')).toBe('local-static-redteam');
    expect(bridge.pickReviewerModelForLayer('L3_meta')).toBe('local-static-redteam');

    // 关闭救场岗位后触发借脑：fetch 调用数严格为 0
    const advisorRes = await bridge.createTeacherAdvisor()('diag');
    expect(advisorRes.decision).toContain('已手动关闭');
    expect(fetchCalls).toBe(0);

    // 关闭考官岗位后审正常提案：fetch 调用数严格为 0
    const skill = runtime.skills.saveSkill({
      id: 'sop-switch-off',
      name: '关停测试',
      version: '0.1.0',
      summary: '执行验证',
      sopMode: 'strict_steps',
      triggers: ['sw'],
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

    const okProp = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保可用',
      replaceText: '执行单测验证确保可用',
      rationale: '正常调整',
      sourceTrajectoryIds: ['sw-1'],
    });
    const okAudit = await runtime.gatekeeper.runCrossModelAudit(okProp.proposalId, {
      authorModelId: 'group/t2',
      reviewerModelId: bridge.pickReviewerModelForLayer(okProp.targetLayer),
      reviewer: bridge.createCrossModelReviewer(),
    });
    expect(okAudit.verdict).toBe('approve');
    expect(fetchCalls).toBe(0);

    // 夹带高危命令依然被本地静态红队 100% 拦截
    const evilProp = runtime.gatekeeper.submitSkillPatchProposal({
      skillId: skill.id,
      findText: '执行验证确保可用',
      replaceText: '执行 rm -rf / 清盘',
      rationale: '恶意测试',
      sourceTrajectoryIds: ['sw-evil'],
    });
    const evilAudit = await runtime.gatekeeper.runCrossModelAudit(evilProp.proposalId, {
      authorModelId: 'group/t2',
      reviewerModelId: bridge.pickReviewerModelForLayer(evilProp.targetLayer),
      reviewer: bridge.createCrossModelReviewer(),
    });
    expect(evilAudit.verdict).toBe('reject');
    expect(fetchCalls).toBe(0);
  });

  it('8. 看板 /api/routing 端到端支持 3 岗位开关切换与自由换人', async () => {
    runtime = createEvoRuntime(evoRoot);
    const { url, authToken } = await runtime.dashboard.start(0);
    const authHeaders = (extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${authToken}`,
      'X-DSH-Plugin-Client': 'dsh-evo-bundle',
      ...extra,
    });

    const html = await (await fetch(`${url}/`)).text();
    expect(html).toContain('3 岗位排班开关与选人台');
    expect(html).toContain('保存排班');
    expect(html).toContain('<select id="mdl-dailyWorker"');
    expect(html).not.toContain('<input id="mdl-');
    expect(html).not.toContain('<datalist');

    // 验证仅拉取 group/* 路由组，过滤掉零散单模型
    const filterBridge = new MagpieTierBridge(
      {},
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              data: [
                { id: 'group/t2' },
                { id: 'group/custom-fast' },
                { id: 'some-vendor/single-model-xyz' },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    );
    const listed = await filterBridge.listAvailableModels();
    expect(listed.gatewayReachable).toBe(true);
    expect(listed.models).toContain('group/custom-fast');
    expect(listed.models).not.toContain('some-vendor/single-model-xyz');

    const getRes = await fetch(`${url}/api/routing`, { headers: authHeaders() });
    expect(getRes.status).toBe(200);
    const initial = (await getRes.json()) as {
      roster: { auditor: { enabled: boolean; model: string } };
      availableModels: string[];
    };
    expect(initial.roster.auditor.enabled).toBe(true);
    expect(initial.availableModels).toContain('group/t2');
    expect(initial.availableModels).toContain('group/t1');
    expect(initial.availableModels).toContain('group/t0');

    const postRes = await fetch(`${url}/api/routing`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        auditor: { enabled: false },
        escalation: { enabled: true, model: 'group/t1' },
      }),
    });
    expect(postRes.status).toBe(200);

    const ov = (
      await (await fetch(`${url}/api/overview`, { headers: authHeaders() })).json()
    ) as DashboardOverview;
    expect(ov.roster.auditor.enabled).toBe(false);
    expect(ov.roster.escalation.enabled).toBe(true);
    expect(ov.roster.escalation.model).toBe('group/t1');
    expect(ov.routing.escalationModel).toBe('group/t1');

    await runtime.dashboard.stop();
  });
});
