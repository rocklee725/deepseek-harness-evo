/**
 * Cordis 插件：DSH 真实对话事件桥接器（evo-live-bridge）
 * - 使用官方真实签名监听：
 *   - `session/event (session, event)`
 *   - `tools/post-execute (exec, result, next)`（纯旁路观察，永远透传 next()）
 *   - `agent/pre-step ({ agent, messages }, next)`（纯透传）
 *   - 可选 `systemPrompt.context({ name, order, interpolate: false, text })`（无则回退 .section()）
 * - 持久化真实对话统计到 `<evoRoot>/lineage/live-stats.json`
 * - 零额外 LLM 成本：自动沉淀用户偏好到 USER.md、聚类报错信号、3 次相似工具链自动沉淀 SKILL.md
 */

import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { FlashBooster } from '../flash-booster/booster.js';
import { EvoNotebookStore } from '../memory/notebook.js';
import type { MemoryStore } from '../memory/store.js';
import { PromptCoach } from '../prompt-coach/coach.js';
import { MagpieTierBridge } from '../routing/magpie-bridge.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { TelemetryCollector } from '../telemetry/collector.js';
import type { TrajectoryStore } from '../trajectory/store.js';
import type { VaccineEngine } from '../vaccine/engine.js';
import {
  resolveEvoRoot,
  type CordisLikeContext,
  type Disposer,
  type DistillCandidateSession,
  type EvoRootConfig,
  type LiveActivityStats,
} from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-live-bridge';
export const inject = [
  'evoKernel',
  'evoTrajectory',
  'evoSkillLoop',
  'evoMemory',
  'evoTelemetry',
  'evoFlashBooster',
  'evoVaccine',
];

const PREFERENCE_TRIGGER_RE = /(记住以后|以后都|下次别|不要再|别再|始终用|默认用|请记住)/;
const DEFAULT_STATS: LiveActivityStats = {
  liveTurns: 0,
  liveToolCalls: 0,
  liveErrors: 0,
  liveOutputLinesTrimmed: 0,
  autoDistilledSkills: 0,
};

export function readLiveStats(evoRoot: string): LiveActivityStats {
  const statsPath = nodePath.join(evoRoot, 'lineage', 'live-stats.json');
  if (!fs.existsSync(statsPath)) {
    return { ...DEFAULT_STATS };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(statsPath, 'utf8')) as Partial<LiveActivityStats>;
    return {
      liveTurns: typeof parsed.liveTurns === 'number' ? parsed.liveTurns : 0,
      liveToolCalls: typeof parsed.liveToolCalls === 'number' ? parsed.liveToolCalls : 0,
      liveErrors: typeof parsed.liveErrors === 'number' ? parsed.liveErrors : 0,
      liveOutputLinesTrimmed:
        typeof parsed.liveOutputLinesTrimmed === 'number' ? parsed.liveOutputLinesTrimmed : 0,
      autoDistilledSkills:
        typeof parsed.autoDistilledSkills === 'number' ? parsed.autoDistilledSkills : 0,
      ...(typeof parsed.lastActiveAt === 'string' ? { lastActiveAt: parsed.lastActiveAt } : {}),
    };
  } catch {
    return { ...DEFAULT_STATS };
  }
}

function writeLiveStats(evoRoot: string, stats: LiveActivityStats): void {
  const lineageDir = nodePath.join(evoRoot, 'lineage');
  fs.mkdirSync(lineageDir, { recursive: true });
  const statsPath = nodePath.join(lineageDir, 'live-stats.json');
  fs.writeFileSync(statsPath, JSON.stringify(stats, null, 2), 'utf8');
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.text === 'string') parts.push(rec.text);
        else if (typeof rec.content === 'string') parts.push(rec.content);
      }
    }
    return parts.join('\n');
  }
  if (content && typeof content === 'object') {
    const rec = content as Record<string, unknown>;
    if (typeof rec.text === 'string') return rec.text;
    try {
      return JSON.stringify(content);
    } catch {
      return '';
    }
  }
  return '';
}

function extractSessionId(
  session: unknown,
  event: unknown
): string {
  if (session && typeof session === 'object') {
    const s = session as Record<string, unknown>;
    if (typeof s.id === 'string' && s.id) return s.id;
    if (typeof s.sessionId === 'string' && s.sessionId) return s.sessionId;
  }
  if (event && typeof event === 'object') {
    const e = event as Record<string, unknown>;
    if (typeof e.sessionId === 'string' && e.sessionId) return e.sessionId;
  }
  return 'default-session';
}

function extractProjectId(session: unknown, event?: unknown): string | undefined {
  for (const obj of [session, event]) {
    if (!obj || typeof obj !== 'object') continue;
    const rec = obj as Record<string, unknown>;
    if (typeof rec.projectId === 'string' && rec.projectId.trim()) return rec.projectId.trim();
    if (typeof rec.workspace === 'string' && rec.workspace.trim()) {
      return nodePath.basename(rec.workspace.trim());
    }
    if (typeof rec.cwd === 'string' && rec.cwd.trim()) {
      return nodePath.basename(rec.cwd.trim());
    }
    const data = rec.data;
    if (data && typeof data === 'object') {
      const d = data as Record<string, unknown>;
      if (typeof d.projectId === 'string' && d.projectId.trim()) return d.projectId.trim();
      if (typeof d.cwd === 'string' && d.cwd.trim()) return nodePath.basename(d.cwd.trim());
    }
  }
  return undefined;
}

function extractExecSessionId(exec: unknown): string {
  if (exec && typeof exec === 'object') {
    const e = exec as Record<string, unknown>;
    if (typeof e.sessionId === 'string' && e.sessionId) return e.sessionId;
    const agent = e.agent;
    if (agent && typeof agent === 'object') {
      const a = agent as Record<string, unknown>;
      if (typeof a.sessionId === 'string' && a.sessionId) return a.sessionId;
      const sess = a.session;
      if (sess && typeof sess === 'object') {
        const s = sess as Record<string, unknown>;
        if (typeof s.id === 'string' && s.id) return s.id;
      }
    }
  }
  return 'default-session';
}

function extractToolErrorMessage(result: Record<string, unknown>): string {
  const err = result.error;
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err === 'object') {
    const er = err as Record<string, unknown>;
    if (typeof er.message === 'string' && er.message.trim()) return er.message.trim();
    try {
      return JSON.stringify(err).slice(0, 300);
    } catch {
      return 'tool error';
    }
  }
  const contentText = extractTextFromContent(result.content);
  if (contentText.trim()) return contentText.trim().slice(0, 300);
  return 'unknown tool error';
}

function getService<T>(ctx: CordisLikeContext, key: string): T | undefined {
  return (typeof ctx.get === 'function' ? ctx.get(key) : ctx[key]) as T | undefined;
}

interface SystemPromptLike {
  context?(contribution: {
    name: string;
    order: number;
    interpolate?: boolean;
    text: string | (() => string);
  }): Disposer | void;
  section?(contribution: {
    name: string;
    order: number;
    interpolate?: boolean;
    text: string | (() => string);
  }): Disposer | void;
}

interface ToolsServiceLike {
  register(definition: Record<string, unknown>): Disposer | void;
}

function formatPlanSummary(plan?: {
  goal: string;
  steps: Array<{ id: string; title: string; action: string; status: string; verifyHint?: string }>;
  verifyCommand?: string;
  replanTriggers: string[];
}): string {
  if (!plan || plan.steps.length === 0) return '';
  const lines = [`目标：${plan.goal}`];
  plan.steps.forEach((s, idx) => {
    const verify = s.verifyHint ? `（检查：${s.verifyHint}）` : '';
    lines.push(`${idx + 1}. [${s.status}] ${s.title}：${s.action}${verify}`);
  });
  if (plan.verifyCommand) lines.push(`最终验收：${plan.verifyCommand}`);
  if (plan.replanTriggers.length > 0) lines.push(`回呼强脑条件：${plan.replanTriggers.join('；')}`);
  return lines.join('\n');
}

function buildHelperBrainToolDef(
  promptCoach: PromptCoach,
  getActiveProjectId: () => string | undefined
): Record<string, unknown> {
  return {
    name: 'evo_helper_brain',
    description:
      '随身辅助大脑（规划/救场/验收闭环：由用户在「进化中心」选择开关与 Magpie 路由组）。clarify=模糊需求出选择题；rewrite=整理专业提示词；plan=复杂多步任务先让强脑出施工清单；review=报错卡壳带 errorContext 让强脑复审纠偏；verify=完工交付前带 resultSummary 做交作业验收，未通过先修完再交付。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        draft: {
          type: 'string',
          description: '用户的原始大白话想法、任务目标或复审/验收说明',
        },
        mode: {
          type: 'string',
          enum: ['clarify', 'rewrite', 'plan', 'review', 'verify'],
          description: 'clarify=出选择题（默认）；rewrite=整理提示词；plan=强脑出施工清单；review=报错纠偏；verify=交作业验收',
        },
        projectId: {
          type: 'string',
          description: '可选：附带指定项目的 MEMORY.md 标识',
        },
        errorContext: {
          type: 'string',
          description: '可选：review 模式下传入报错摘要或卡壳现场（会自动脱敏）',
        },
        resultSummary: {
          type: 'string',
          description: '可选：verify 模式下传入最终产物摘要或测试/运行输出（会自动脱敏）',
        },
      },
      required: ['draft'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          enabled: { type: 'boolean' },
          refused: { type: 'boolean' },
          skipToSelf: { type: 'boolean' },
          notice: { type: 'string' },
          verifyVerdict: { type: 'string' },
          verifyPassed: { type: 'boolean' },
          model: { type: 'string' },
          mode: { type: 'string' },
          refinedPrompt: { type: 'string' },
          planSummary: { type: 'string' },
          stepsCount: { type: 'number' },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                question: { type: 'string' },
                options: { type: 'array', items: { type: 'string' } },
              },
              required: ['id', 'question', 'options'],
            },
          },
          checklist: { type: 'array', items: { type: 'string' } },
          fallbackOffline: { type: 'boolean' },
        },
        required: [
          'enabled',
          'refused',
          'skipToSelf',
          'notice',
          'verifyVerdict',
          'verifyPassed',
          'model',
          'mode',
          'refinedPrompt',
          'planSummary',
          'stepsCount',
          'questions',
          'checklist',
          'fallbackOffline',
        ],
      },
      render(_args: unknown, value: Record<string, unknown>) {
        const lines: string[] = [];
        if (typeof value.notice === 'string' && value.notice.trim()) {
          lines.push(value.notice.trim());
        }
        if (value.enabled === false) {
          lines.push(String(value.refinedPrompt ?? '随身辅助大脑当前已关闭。'));
          return [{ type: 'text', text: lines.join('\n') }];
        }
        lines.push(
          `[随身辅助大脑 · ${String(value.model)} · ${String(value.mode)}${value.fallbackOffline ? '（离线模板兜底）' : ''}]`
        );
        const questions = Array.isArray(value.questions)
          ? (value.questions as Array<{ id: string; question: string; options: string[] }>)
          : [];
        if (questions.length > 0) {
          lines.push('建议先确认的关键选择题：');
          for (const q of questions) {
            lines.push(`- ${q.question}`);
            lines.push(`  选项：${q.options.join(' / ')}`);
          }
        }
        if (typeof value.planSummary === 'string' && value.planSummary.trim()) {
          lines.push('');
          lines.push('强脑施工清单（已自动钉入上下文）：');
          lines.push(value.planSummary.trim());
        }
        if (typeof value.refinedPrompt === 'string' && value.refinedPrompt.trim()) {
          lines.push('');
          if (value.mode === 'verify' && value.verifyVerdict === 'needs_fix') {
            lines.push('❌ 交作业验收未通过（请先按下方指令补齐后再向用户交付）：');
          } else if (value.mode === 'verify' && value.verifyVerdict === 'pass') {
            lines.push('✅ 交作业验收通过：');
          } else {
            lines.push(value.mode === 'review' ? '强脑纠偏指令：' : '整理后的任务提示词：');
          }
          lines.push(value.refinedPrompt.trim());
        }
        const checklist = Array.isArray(value.checklist)
          ? (value.checklist as string[])
          : [];
        if (checklist.length > 0) {
          lines.push('');
          lines.push(`核对点：${checklist.join('；')}`);
        }
        if (value.skipToSelf === true) {
          lines.push('');
          lines.push(
            '【继续执行】已跳过辅助大脑：请先用 1 句简短提示告知用户上述情况，然后直接由你（当前对话模型）自行判断思路并继续完成用户的原始请求，不要中断。'
          );
        } else if (value.refused === true) {
          lines.push('');
          lines.push('【重要】请向用户如实转告上述拒答提醒，不要假装辅助大脑已成功完成整理。');
        }
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    host: 'independent',
    timeoutMs: 65000,
    async execute(args: {
      draft: string;
      mode?: 'clarify' | 'rewrite' | 'plan' | 'review' | 'verify';
      projectId?: string;
      errorContext?: string;
      resultSummary?: string;
    }) {
      const mode =
        args.mode === 'rewrite' ||
        args.mode === 'plan' ||
        args.mode === 'review' ||
        args.mode === 'verify'
          ? args.mode
          : 'clarify';
      const res = await promptCoach.assist({
        draft: args.draft,
        mode,
        projectId: args.projectId?.trim() || getActiveProjectId(),
        errorContext: args.errorContext,
        resultSummary: args.resultSummary,
      });
      return {
        enabled: res.enabled,
        refused: Boolean(res.refused),
        skipToSelf: Boolean(res.skipToSelf),
        notice: res.notice ?? '',
        verifyVerdict: res.verification?.verdict ?? '',
        verifyPassed: Boolean(res.verification?.passed),
        model: res.model,
        mode: res.mode,
        refinedPrompt: res.refinedPrompt,
        planSummary: formatPlanSummary(res.plan),
        stepsCount: res.plan?.steps.length ?? 0,
        questions: res.questions,
        checklist: res.checklist,
        fallbackOffline: res.fallbackOffline,
      };
    },
  };
}

export function apply(ctx: CordisLikeContext, config: EvoRootConfig = {}): Disposer {
  const kernel = getService<EvoKernelService>(ctx, 'evoKernel');
  const trajectory = getService<TrajectoryStore>(ctx, 'evoTrajectory');
  const skillLoop = getService<SkillLoopManager>(ctx, 'evoSkillLoop');
  const memory = getService<MemoryStore>(ctx, 'evoMemory');
  const telemetry = getService<TelemetryCollector>(ctx, 'evoTelemetry');
  const flashBooster = getService<FlashBooster>(ctx, 'evoFlashBooster');
  const vaccine = getService<VaccineEngine>(ctx, 'evoVaccine');
  const existingNotebook = getService<EvoNotebookStore>(ctx, 'evoNotebook');

  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const notebook = existingNotebook ?? new EvoNotebookStore(evoRoot, kernel?.redactor);
  const existingCoach = getService<PromptCoach>(ctx, 'evoPromptCoach');
  const promptCoach =
    existingCoach ??
    new PromptCoach(evoRoot, {
      magpieBridge: new MagpieTierBridge({}, { evoRoot }),
      notebook,
      redactor: kernel?.redactor,
    });
  const stats = readLiveStats(evoRoot);
  const maxLines = flashBooster?.config.toolOutputMaxLines ?? 60;

  const NON_COMPACT_TOOLS = new Set([
    'read_file',
    'view_file',
    'view_file_outline',
    'view_code_item',
    'evo_helper_brain',
  ]);
  const SHELL_TOOLS_RE = /(command|shell|bash|powershell|terminal|exec|grep|search|find)/i;

  const stateDir = nodePath.join(evoRoot, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const candidatesPath = nodePath.join(stateDir, 'turn-candidates.json');

  const loadCandidates = (): DistillCandidateSession[] => {
    if (!fs.existsSync(candidatesPath)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(candidatesPath, 'utf8'));
      return Array.isArray(raw) ? (raw as DistillCandidateSession[]).slice(-120) : [];
    } catch {
      return [];
    }
  };

  const persistCandidates = (list: DistillCandidateSession[]) => {
    try {
      fs.writeFileSync(candidatesPath, JSON.stringify(list.slice(-120), null, 2), 'utf8');
    } catch {
      // 旁路候选落盘失败绝不阻断对话
    }
  };

  const compressAdjacentTools = (
    seq: Array<{ toolName: string; actionSummary: string }>
  ): Array<{ toolName: string; actionSummary: string }> => {
    const out: Array<{ toolName: string; actionSummary: string }> = [];
    for (const step of seq) {
      const prev = out[out.length - 1];
      if (prev && prev.toolName.trim().toLowerCase() === step.toolName.trim().toLowerCase()) {
        continue;
      }
      out.push(step);
    }
    return out;
  };

  const extractPatternWindows = (
    seq: Array<{ toolName: string; actionSummary: string }>
  ): Array<Array<{ toolName: string; actionSummary: string }>> => {
    const clean = compressAdjacentTools(seq);
    if (clean.length < 2) return [];
    if (clean.length <= 4) return [clean];
    const windows: Array<Array<{ toolName: string; actionSummary: string }>> = [];
    const seen = new Set<string>();
    for (const winLen of [3, 2]) {
      for (let i = 0; i + winLen <= clean.length && windows.length < 6; i++) {
        const slice = clean.slice(i, i + winLen);
        const sig = slice.map((s) => s.toolName.trim().toLowerCase()).join(' -> ');
        if (!seen.has(sig)) {
          seen.add(sig);
          windows.push(slice);
        }
      }
    }
    return windows;
  };

  let activeProjectId: string | undefined;
  const turnToolBuffers = new Map<
    string,
    { toolSequence: Array<{ toolName: string; actionSummary: string }>; hadError: boolean; taskTitle: string }
  >();
  const completedCandidates: DistillCandidateSession[] = loadCandidates();
  const distilledSignatures = new Set<string>();

  const persistStats = () => {
    stats.lastActiveAt = new Date().toISOString();
    try {
      writeLiveStats(evoRoot, stats);
    } catch {
      // 旁路统计写入失败绝不阻断真实对话
    }
  };

  const getTurnBuffer = (sessionId: string) => {
    let buf = turnToolBuffers.get(sessionId);
    if (!buf) {
      buf = { toolSequence: [], hadError: false, taskTitle: `工作流 ${sessionId}` };
      turnToolBuffers.set(sessionId, buf);
    }
    return buf;
  };

  return ctx.effect(() => {
    const offSessionEvent = ctx.on('session/event', (sessionOrPayload: unknown, maybeEvent?: unknown) => {
      try {
        const isTwoArg = maybeEvent !== undefined;
        const session = isTwoArg ? sessionOrPayload : undefined;
        const eventObj = (isTwoArg ? maybeEvent : sessionOrPayload) as
          | Record<string, unknown>
          | undefined;
        if (!eventObj || typeof eventObj !== 'object') return;

        const sessionId = extractSessionId(session, eventObj);
        const proj = extractProjectId(session, eventObj);
        if (proj) activeProjectId = proj;

        const eventType =
          typeof eventObj.type === 'string'
            ? eventObj.type
            : typeof eventObj.kind === 'string'
              ? eventObj.kind
              : '';
        const data =
          eventObj.data && typeof eventObj.data === 'object'
            ? (eventObj.data as Record<string, unknown>)
            : eventObj;

        if (eventType === 'user/message') {
          const source =
            data.source && typeof data.source === 'object'
              ? (data.source as Record<string, unknown>)
              : undefined;
          const sourceKind = typeof source?.kind === 'string' ? source.kind : undefined;
          // 仅处理真实用户发言（若无 source 字段也兼容单参数/测试数据）
          if (sourceKind && sourceKind !== 'user') return;

          const text = extractTextFromContent(data.content ?? data.text ?? data.message).trim();
          if (!text) return;

          const buf = getTurnBuffer(sessionId);
          buf.taskTitle = text.slice(0, 36);
          memory?.indexEpisode(sessionId, text, activeProjectId);

          if (PREFERENCE_TRIGGER_RE.test(text)) {
            notebook.appendUserNote(text);
          }
          persistStats();
          return;
        }

        if (eventType === 'turn/end') {
          stats.liveTurns += 1;
          const buf = turnToolBuffers.get(sessionId);
          turnToolBuffers.delete(sessionId);

          // 容忍中途小试错，只要求本轮有 >= 2 步成功工具记录，抽取 2~4 步高频核心子序列并持久化
          if (buf && buf.toolSequence.length >= 2 && skillLoop) {
            const windows = extractPatternWindows(buf.toolSequence);
            const turnKey = `${sessionId}-t${stats.liveTurns}`;
            const touchedSigs: string[] = [];

            for (const win of windows) {
              const signature = win
                .map((s) => s.toolName.trim().toLowerCase())
                .join(' -> ');
              touchedSigs.push(signature);
              completedCandidates.push({
                sessionId: turnKey,
                taskTitle: buf.taskTitle || `自动沉淀工作流`,
                toolSequence: win,
                success: true,
                tags: ['live-bridge'],
              });
            }

            if (completedCandidates.length > 120) {
              completedCandidates.splice(0, completedCandidates.length - 120);
            }
            persistCandidates(completedCandidates);

            const existingSkillSigs = new Set(
              skillLoop.listAllActive().map((s) => s.id)
            );
            for (const signature of touchedSigs) {
              if (distilledSignatures.has(signature)) continue;
              const byTurn = new Map<string, DistillCandidateSession>();
              for (const c of completedCandidates) {
                const cSig = c.toolSequence
                  .map((s) => s.toolName.trim().toLowerCase())
                  .join(' -> ');
                if (cSig === signature && !byTurn.has(c.sessionId)) {
                  byTurn.set(c.sessionId, c);
                }
              }
              if (byTurn.size >= 3) {
                const matched = Array.from(byTurn.values()).slice(-5);
                const created = skillLoop.distillFromTrajectories(matched, 3);
                if (created.length > 0) {
                  distilledSignatures.add(signature);
                  const newlyAdded = created.filter((s) => !existingSkillSigs.has(s.id)).length;
                  stats.autoDistilledSkills += newlyAdded > 0 ? newlyAdded : created.length;
                }
              }
            }
          }
          persistStats();
        }
      } catch {
        // 旁路观测绝不影响 DSH 主对话流
      }
    });

    // 真实 DSH Pre-Tool 失败疫苗门禁（tools/pre-execute）
    const offPreExecute = ctx.on(
      'tools/pre-execute',
      async (exec: unknown, next?: () => Promise<unknown> | unknown) => {
        try {
          if (vaccine && exec && typeof exec === 'object') {
            const execObj = exec as Record<string, unknown>;
            const toolName =
              typeof execObj.name === 'string'
                ? execObj.name
                : typeof execObj.toolName === 'string'
                  ? execObj.toolName
                  : '';
            if (toolName && toolName !== 'evo_helper_brain') {
              const args =
                execObj.arguments !== undefined ? execObj.arguments : execObj.args;
              const hostObj =
                execObj.host && typeof execObj.host === 'object'
                  ? (execObj.host as Record<string, unknown>)
                  : undefined;
              const cwd =
                typeof hostObj?.cwd === 'string' && hostObj.cwd
                  ? hostObj.cwd
                  : process.cwd();
              const sessionId = extractExecSessionId(execObj);
              const decision = vaccine.inspectToolCall(toolName, args, cwd, sessionId);
              if (decision.action === 'block') {
                return {
                  kind: 'deny',
                  reason: `[失败疫苗 ${decision.ruleId}] ${decision.reason}。建议修正：${decision.hint}`,
                };
              }
              if (decision.action === 'rewrite') {
                return {
                  kind: 'deny',
                  reason: `[失败疫苗建议修正 ${decision.ruleId}] ${decision.hint}。推荐参数：${JSON.stringify(decision.rewrittenArgs).slice(0, 300)}`,
                };
              }
            }
          }
        } catch {
          // 疫苗异常绝不阻断真实工具执行
        }
        return typeof next === 'function' ? next() : { kind: 'allow' };
      }
    );

    const offPostExecute = ctx.on(
      'tools/post-execute',
      async (exec: unknown, result: unknown, next?: () => Promise<unknown> | unknown) => {
        const execObj = (exec && typeof exec === 'object' ? exec : {}) as Record<string, unknown>;
        const resObj = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
        const toolName =
          typeof execObj.name === 'string'
            ? execObj.name
            : typeof execObj.toolName === 'string'
              ? execObj.toolName
              : 'unknown_tool';

        try {
          const sessionId = extractExecSessionId(execObj);
          const isError = Boolean(resObj.isError);

          stats.liveToolCalls += 1;

          const outputText =
            extractTextFromContent(resObj.content) ||
            extractTextFromContent(resObj.value) ||
            (isError ? extractToolErrorMessage(resObj) : '');
          const lineCount = outputText ? outputText.split(/\r?\n/).length : 0;
          if (lineCount > maxLines) {
            stats.liveOutputLinesTrimmed += lineCount - maxLines;
          }

          trajectory?.append({
            sessionId,
            kind: 'tool/after',
            payload: {
              toolName,
              isError,
              lineCount,
              preview: outputText.slice(0, 400),
            },
          });

          const buf = getTurnBuffer(sessionId);
          if (isError) {
            buf.hadError = true;
            stats.liveErrors += 1;
            const errMsg = extractToolErrorMessage(resObj);
            const rec = telemetry?.recordToolError(sessionId, toolName, errMsg);
            flashBooster?.recordStepOutcome(sessionId, {
              toolName,
              errorSignature: rec?.signature ?? errMsg.slice(0, 120),
              stateProgressed: false,
            });
          } else {
            buf.toolSequence.push({
              toolName,
              actionSummary: `执行 ${toolName}`,
            });
            flashBooster?.recordStepOutcome(sessionId, {
              toolName,
              stateProgressed: true,
            });
          }

          persistStats();
        } catch {
          // 旁路观测异常吞掉，确保永远调用并透传 next()
        }

        if (typeof next === 'function') {
          const downstream = await next();
          // 真正把超长纯文本工具日志裁切后返回给 DSH（跳过 read_file 等文件读取工具和图片块）
          try {
            if (
              flashBooster &&
              !NON_COMPACT_TOOLS.has(toolName.toLowerCase()) &&
              downstream &&
              typeof downstream === 'object'
            ) {
              const dec = downstream as Record<string, unknown>;
              if (dec.kind === 'accept' && dec.value === undefined) {
                const sourceBlocks = Array.isArray(dec.content)
                  ? dec.content
                  : Array.isArray(resObj.content)
                    ? resObj.content
                    : undefined;
                if (
                  sourceBlocks &&
                  sourceBlocks.length > 0 &&
                  sourceBlocks.every(
                    (b) =>
                      b &&
                      typeof b === 'object' &&
                      (b as Record<string, unknown>).type === 'text' &&
                      typeof (b as Record<string, unknown>).text === 'string'
                  )
                ) {
                  const limitLines = SHELL_TOOLS_RE.test(toolName)
                    ? maxLines
                    : Math.max(maxLines * 2, 140);
                  let changed = false;
                  const compactedBlocks = sourceBlocks.map((b) => {
                    const block = b as { type: 'text'; text: string };
                    const lines = block.text.split(/\r?\n/).length;
                    if (lines > limitLines) {
                      changed = true;
                      return {
                        type: 'text',
                        text: flashBooster.compactToolOutput(toolName, block.text, limitLines),
                      };
                    }
                    return block;
                  });
                  if (changed) {
                    return {
                      ...dec,
                      kind: 'accept',
                      content: compactedBlocks,
                    };
                  }
                }
              }
            }
          } catch {
            // 裁切异常时原样放行 downstream
          }
          return downstream;
        }
        return result;
      }
    );

    const offPreStep = ctx.on(
      'agent/pre-step',
      async (_input: unknown, next?: () => Promise<unknown> | unknown) => {
        if (typeof next === 'function') {
          return next();
        }
        return undefined;
      }
    );

    // 动态注册随身辅助大脑原生工具 `evo_helper_brain`（随开关实时挂载/卸载，无需重启 DSH）
    let activeToolsSvc: ToolsServiceLike | undefined;
    let toolDisposer: Disposer | undefined;
    let injectDisposer: Disposer | undefined;
    const toolDef = buildHelperBrainToolDef(promptCoach, () => activeProjectId);

    const syncToolRegistration = () => {
      const enabled = promptCoach.isEnabled();
      if (activeToolsSvc && enabled && !toolDisposer) {
        try {
          const d = activeToolsSvc.register(toolDef);
          toolDisposer = typeof d === 'function' ? d : () => {};
        } catch {
          // 宿主若重复注册或拒绝时静默降级，绝不中断聊天
        }
      } else if (!enabled && toolDisposer) {
        try {
          toolDisposer();
        } catch {
          // ignore
        }
        toolDisposer = undefined;
      }
    };

    const directTools = getService<ToolsServiceLike>(ctx, 'tools');
    if (directTools && typeof directTools.register === 'function') {
      activeToolsSvc = directTools;
      syncToolRegistration();
    } else if (typeof ctx.inject === 'function') {
      const d = ctx.inject(['tools'], (tctx) => {
        const svc = getService<ToolsServiceLike>(tctx, 'tools');
        if (svc && typeof svc.register === 'function') {
          activeToolsSvc = svc;
          syncToolRegistration();
        }
        return () => {
          if (toolDisposer) {
            try {
              toolDisposer();
            } catch {
              // ignore
            }
            toolDisposer = undefined;
          }
          activeToolsSvc = undefined;
        };
      });
      if (typeof d === 'function') injectDisposer = d;
    }

    const unsubscribeCoach = PromptCoach.subscribe(evoRoot, () => {
      syncToolRegistration();
    });

    // 可选接入 DSH 系统提示词动态上下文（缓存安全、interpolate: false）
    let disposePrompt: Disposer | undefined;
    try {
      const promptSvc = getService<SystemPromptLike>(ctx, 'systemPrompt');
      const renderText = () => {
        const summaries = skillLoop?.listSummaries(450) ?? [];
        const skillText = summaries
          .map((s) => `- [${s.id}] ${s.name}: ${s.summary}`)
          .join('\n');
        const base = notebook.renderCompactPromptContext({
          projectId: activeProjectId,
          skillSummariesText: skillText,
          maxTokens: 960,
        });
        const coachHint = promptCoach.isEnabled()
          ? '[随身辅助大脑已上岗 · 规划/救场/验收闭环] 需求模糊→调 `evo_helper_brain(mode="clarify")`；多步复杂任务→先调 `mode="plan"` 出施工清单再按步干；报错卡壳→带 `errorContext` 调 `mode="review"`；完成复杂任务向用户交付前→带 `resultSummary` 调 `mode="verify"` 做交作业验收，未通过先修完再交付。'
          : '';
        const activePlanText = promptCoach.isEnabled()
          ? promptCoach.renderCompactActivePlan(180)
          : '';
        return [base, coachHint, activePlanText].filter(Boolean).join('\n\n');
      };

      if (promptSvc && typeof promptSvc.context === 'function') {
        const d = promptSvc.context({
          name: 'dsh-evo:memory-and-skills',
          order: 900,
          interpolate: false,
          text: renderText,
        });
        if (typeof d === 'function') disposePrompt = d;
      } else if (promptSvc && typeof promptSvc.section === 'function') {
        const d = promptSvc.section({
          name: 'dsh-evo:memory-and-skills',
          order: 900,
          interpolate: false,
          text: renderText,
        });
        if (typeof d === 'function') disposePrompt = d;
      }
    } catch {
      // 宿主无 systemPrompt 服务或签名不匹配时优雅跳过
    }

    return () => {
      offSessionEvent();
      offPreExecute();
      offPostExecute();
      offPreStep();
      unsubscribeCoach();
      toolDisposer?.();
      injectDisposer?.();
      disposePrompt?.();
    };
  });
}

export { EvoNotebookStore } from '../memory/notebook.js';
