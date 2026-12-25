/**
 * L4 提示词 / 需求助手（Prompt & Requirement Coach）
 * - 支持用户自由下拉选择任意 Magpie group/* 路由组（选择持久化在 <evoRoot>/lineage/prompt-coach.json）
 * - 自动附带精简后的全局记忆 USER.md 与可选项目记忆 MEMORY.md
 * - 两种模式：
 *   1) clarify：先用大白话出 3 个关键选择题（迷你版 /grill-me）帮用户理清需求
 *   2) rewrite：直接把大白话草稿（含选择题答案与记忆本约定）合成可执行的专业提示词
 * - 网关离线或返回异常时自动降级为本地模板，绝不报错中断
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { SecretRedactor } from '../kernel/redact.js';
import { estimateTokens, } from '../types.js';
const ZH_REFUSAL_RE = /(无法协助|不能协助|无法提供|不能提供|无法帮您|不能帮您|我无法帮你|我不能帮你|抱歉.{0,12}(无法|不能)|违反.{0,10}(政策|规定|安全|法律)|出于安全考虑|拒绝(回答|协助|提供))/;
const EN_REFUSAL_RE = /\b(i\s+(cannot|can't|am\s+unable\s+to|will\s+not|won't)\s+(assist|help|comply|fulfill|provide|generate)|as\s+an\s+ai.{0,30}(cannot|can't)|against\s+my\s+(policy|guidelines|safety)|i\s+must\s+refuse)\b/i;
export function detectModelRefusal(text) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed)
        return false;
    // 避免长篇结构化提示词/清单正文里恰好提到“拒绝回答”等词导致误报
    const isLongStructured = trimmed.length > 600 && trimmed.includes('## ');
    const sample = isLongStructured ? trimmed.slice(0, 180) : trimmed;
    return ZH_REFUSAL_RE.test(sample) || EN_REFUSAL_RE.test(sample);
}
const coachSubscribers = new Map();
function notifyCoachSubscribers(rootKey, cfg) {
    const subs = coachSubscribers.get(rootKey);
    if (!subs)
        return;
    for (const fn of Array.from(subs)) {
        try {
            fn({ ...cfg });
        }
        catch {
            // 避免单个监听异常影响配置保存
        }
    }
}
function parseJsonObject(text) {
    const match = /\{[\s\S]*\}/.exec(text);
    if (!match)
        return undefined;
    try {
        const parsed = JSON.parse(match[0]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed;
        }
        return undefined;
    }
    catch {
        return undefined;
    }
}
function normalizeQuestions(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (let i = 0; i < raw.length && out.length < 3; i++) {
        const item = raw[i];
        if (!item || typeof item !== 'object')
            continue;
        const rec = item;
        const question = typeof rec.question === 'string' ? rec.question.trim() : '';
        const options = Array.isArray(rec.options)
            ? rec.options
                .map((o) => String(o ?? '').trim())
                .filter(Boolean)
                .slice(0, 4)
            : [];
        if (!question || options.length < 2)
            continue;
        out.push({
            id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `q${out.length + 1}`,
            question,
            options,
        });
    }
    return out;
}
function normalizeChecklist(raw) {
    if (!Array.isArray(raw))
        return [];
    return raw
        .map((item) => String(item ?? '').trim())
        .filter(Boolean)
        .slice(0, 6);
}
function normalizePlanSteps(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (let i = 0; i < raw.length && out.length < 8; i++) {
        const item = raw[i];
        if (!item || typeof item !== 'object')
            continue;
        const rec = item;
        const title = typeof rec.title === 'string' ? rec.title.trim() : '';
        const action = typeof rec.action === 'string' ? rec.action.trim() : '';
        if (!title && !action)
            continue;
        const rawStatus = rec.status;
        const status = rawStatus === 'in_progress' || rawStatus === 'done' || rawStatus === 'blocked'
            ? rawStatus
            : 'pending';
        const targetFiles = Array.isArray(rec.targetFiles)
            ? rec.targetFiles.map((f) => String(f ?? '').trim()).filter(Boolean).slice(0, 8)
            : undefined;
        out.push({
            id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `s${out.length + 1}`,
            title: title || action.slice(0, 20),
            action: action || title,
            ...(targetFiles && targetFiles.length > 0 ? { targetFiles } : {}),
            ...(typeof rec.verifyHint === 'string' && rec.verifyHint.trim()
                ? { verifyHint: rec.verifyHint.trim() }
                : {}),
            status,
        });
    }
    return out;
}
function truncateToTokenBudget(text, maxTokens) {
    if (estimateTokens(text) <= maxTokens)
        return text;
    let low = 0;
    let high = text.length;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (estimateTokens(text.slice(0, mid)) <= maxTokens) {
            low = mid;
        }
        else {
            high = mid - 1;
        }
    }
    return text.slice(0, Math.max(0, low - 1)) + '…';
}
function buildOfflinePlan(draft, model) {
    const now = new Date().toISOString();
    return {
        planId: `plan-${crypto.randomUUID().slice(0, 8)}`,
        goal: draft.slice(0, 120),
        model,
        steps: [
            {
                id: 's1',
                title: '摸底现状',
                action: '先查看与目标相关的现有文件、配置和约束，不要盲目修改。',
                verifyHint: '明确要改哪些文件、有哪些不能碰。',
                status: 'pending',
            },
            {
                id: 's2',
                title: '按最小范围执行改动',
                action: `围绕目标「${draft.slice(0, 80)}」分步实施最小必要改动，保留备份或可回滚路径。`,
                verifyHint: '每完成一步检查 syntax/运行状态是否正常。',
                status: 'pending',
            },
            {
                id: 's3',
                title: '运行验证并汇报结果',
                action: '实际运行检查或测试验证改动生效，再用大白话总结改动点与下一步操作。',
                verifyHint: '确认无报错、结果符合目标。',
                status: 'pending',
            },
        ],
        verifyCommand: '实际运行相关测试/启动检查，确认无报错',
        replanTriggers: ['连续 2 次同类报错', '发现缺少前置条件或假设不成立', '需要改写计划未提及的重要文件'],
        createdAt: now,
        updatedAt: now,
    };
}
function formatPlanAsPrompt(plan) {
    const lines = [`## 施工目标\n${plan.goal}`, '', '## 分步施工清单（照单一步步执行）'];
    plan.steps.forEach((s, idx) => {
        const files = s.targetFiles?.length ? `（涉及：${s.targetFiles.join(', ')}）` : '';
        const verify = s.verifyHint ? `；本步检查：${s.verifyHint}` : '';
        lines.push(`${idx + 1}. **${s.title}**${files}：${s.action}${verify}`);
    });
    if (plan.verifyCommand) {
        lines.push('', `## 最终验收\n${plan.verifyCommand}`);
    }
    if (plan.replanTriggers.length > 0) {
        lines.push('', `## 必须停下来回呼强脑的情况\n${plan.replanTriggers.map((t) => `- ${t}`).join('\n')}`);
    }
    return lines.join('\n');
}
function buildOfflineQuestions(draft) {
    const short = draft.slice(0, 24);
    return [
        {
            id: 'q1',
            question: `关于「${short}${draft.length > 24 ? '…' : ''}」，你最想要什么形式的最终结果？`,
            options: ['直接能用的成品（代码/文件/表格）', '先给方案步骤，我确认后再动手', '简单对比几个选项，帮我选最优'],
        },
        {
            id: 'q2',
            question: '这件事你希望怎么控制成本与改动范围？',
            options: ['最省钱、改动尽量小', '稳妥优先，做完附带简单验证', '一次做完整，不怕多花一点步骤'],
        },
        {
            id: 'q3',
            question: '有没有需要先避开的坑或额外要求？',
            options: ['不要删改我现有的重要文件', '全程用大白话说明，别堆术语', '没有特殊限制，按常见最佳做法'],
        },
    ];
}
function buildOfflinePrompt(draft, answers, memoryText) {
    const answerLines = answers.length
        ? answers.map((a, idx) => `${idx + 1}. ${a.question} → ${a.answer}`).join('\n')
        : '- 如有关键细节不清楚，请一次只问我 1 个最关键的选择题再动手。';
    const sections = [
        '## 目标',
        draft,
        '',
        '## 背景与约定',
        memoryText || '- 全程使用简体中文，用大白话说明关键步骤。',
        '',
        '## 具体要求',
        answerLines,
        '',
        '## 验收标准',
        '- 给出可直接执行或直接使用的完整结果。',
        '- 做完后简明汇报改了什么、验证结果如何，以及我下一步只需做什么。',
    ];
    return sections.join('\n');
}
export class PromptCoach {
    rootKey;
    configPath;
    plansDir;
    activePlanPath;
    magpieBridge;
    notebook;
    redactor;
    config;
    static subscribe(evoRoot, listener) {
        const key = nodePath.resolve(evoRoot);
        let set = coachSubscribers.get(key);
        if (!set) {
            set = new Set();
            coachSubscribers.set(key, set);
        }
        set.add(listener);
        return () => {
            const current = coachSubscribers.get(key);
            if (!current)
                return;
            current.delete(listener);
            if (current.size === 0)
                coachSubscribers.delete(key);
        };
    }
    constructor(evoRoot, opts) {
        this.rootKey = nodePath.resolve(evoRoot);
        const lineageDir = nodePath.join(evoRoot, 'lineage');
        const stateDir = nodePath.join(evoRoot, 'state');
        const plansDir = nodePath.join(stateDir, 'plans');
        fs.mkdirSync(lineageDir, { recursive: true });
        fs.mkdirSync(plansDir, { recursive: true });
        this.configPath = nodePath.join(lineageDir, 'prompt-coach.json');
        this.plansDir = plansDir;
        this.activePlanPath = nodePath.join(stateDir, 'active-plan.json');
        this.magpieBridge = opts.magpieBridge;
        this.notebook = opts.notebook;
        this.redactor = opts.redactor ?? new SecretRedactor();
        this.config = this.loadConfig();
    }
    resolvePlanPath(scopeKey) {
        const cleanScope = typeof scopeKey === 'string' ? scopeKey.trim() : '';
        if (!cleanScope) {
            return this.activePlanPath;
        }
        // 严格隔离作用域：传了 scopeKey 就绝不回退到旧全局 active-plan.json
        const safe = cleanScope.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'scope';
        const hash = crypto.createHash('sha256').update(cleanScope, 'utf8').digest('hex').slice(0, 8);
        return nodePath.join(this.plansDir, `${safe}-${hash}.json`);
    }
    getActivePlan(scopeKey) {
        const targetPath = this.resolvePlanPath(scopeKey);
        if (!fs.existsSync(targetPath))
            return undefined;
        try {
            const raw = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
            if (!raw || typeof raw.goal !== 'string' || !Array.isArray(raw.steps))
                return undefined;
            return {
                planId: typeof raw.planId === 'string' ? raw.planId : `plan-${crypto.randomUUID().slice(0, 8)}`,
                goal: raw.goal,
                model: typeof raw.model === 'string' ? raw.model : this.getSelectedModel(),
                steps: normalizePlanSteps(raw.steps),
                ...(typeof raw.verifyCommand === 'string' && raw.verifyCommand.trim()
                    ? { verifyCommand: raw.verifyCommand.trim() }
                    : {}),
                replanTriggers: Array.isArray(raw.replanTriggers)
                    ? raw.replanTriggers.map((x) => String(x)).filter(Boolean)
                    : [],
                createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
                updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
            };
        }
        catch {
            return undefined;
        }
    }
    saveActivePlan(plan, scopeKey) {
        const targetPath = this.resolvePlanPath(scopeKey);
        const normalized = {
            ...plan,
            updatedAt: new Date().toISOString(),
        };
        fs.mkdirSync(nodePath.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, JSON.stringify(normalized, null, 2), 'utf8');
        return normalized;
    }
    updateStepStatus(stepId, status, scopeKey) {
        const plan = this.getActivePlan(scopeKey);
        if (!plan) {
            throw new Error('当前没有进行中的施工清单');
        }
        const target = plan.steps.find((s) => s.id === stepId);
        if (!target) {
            throw new Error(`未找到施工步骤: ${stepId}`);
        }
        target.status = status;
        return this.saveActivePlan(plan, scopeKey);
    }
    clearActivePlan(scopeKey) {
        const targetPath = this.resolvePlanPath(scopeKey);
        if (fs.existsSync(targetPath)) {
            fs.rmSync(targetPath, { force: true });
        }
    }
    renderCompactActivePlan(maxTokens = 180, scopeKey) {
        const plan = this.getActivePlan(scopeKey);
        if (!plan || plan.steps.length === 0)
            return '';
        if (plan.steps.every((s) => s.status === 'done'))
            return '';
        const mark = (s) => s === 'done' ? '✓' : s === 'in_progress' ? '→' : s === 'blocked' ? '!' : ' ';
        const stepsInline = plan.steps
            .map((s, idx) => `${idx + 1}.[${mark(s.status)}] ${s.title}`)
            .join(' | ');
        const parts = [
            `[强脑施工单] 目标=${plan.goal}`,
            stepsInline,
            ...(plan.verifyCommand ? [`验收=${plan.verifyCommand}`] : []),
            ...(plan.replanTriggers.length > 0 ? [`回呼条件=${plan.replanTriggers.join('/')}`] : []),
        ];
        return truncateToTokenBudget(parts.join(' | '), maxTokens);
    }
    loadConfig() {
        const fallbackModel = this.magpieBridge.getRoster().dailyWorker.model;
        if (fs.existsSync(this.configPath)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
                return {
                    enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
                    model: typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : fallbackModel,
                    fallbackModel: typeof parsed.fallbackModel === 'string' ? parsed.fallbackModel.trim() : '',
                    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
                };
            }
            catch {
                // 读取损坏时回退默认配置
            }
        }
        return {
            enabled: true,
            model: fallbackModel,
            fallbackModel: '',
            updatedAt: new Date().toISOString(),
        };
    }
    getConfig() {
        this.config = this.loadConfig();
        return { ...this.config };
    }
    isEnabled() {
        return this.getConfig().enabled;
    }
    getSelectedModel() {
        return this.getConfig().model;
    }
    updateConfig(patch) {
        const current = this.loadConfig();
        const nextModel = patch.model !== undefined ? patch.model.trim() : current.model;
        if (!nextModel) {
            throw new Error('模型路由组不能为空');
        }
        const nextFallback = patch.fallbackModel !== undefined
            ? patch.fallbackModel.trim()
            : (current.fallbackModel ?? '');
        const next = {
            enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
            model: nextModel,
            fallbackModel: nextFallback,
            updatedAt: new Date().toISOString(),
        };
        this.config = next;
        fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2), 'utf8');
        notifyCoachSubscribers(this.rootKey, next);
        return { ...next };
    }
    setEnabled(enabled) {
        return this.updateConfig({ enabled });
    }
    setSelectedModel(model) {
        return this.updateConfig({ model }).model;
    }
    async assist(req) {
        const rawDraft = String(req.draft ?? '').trim();
        if (!rawDraft) {
            throw new Error('请先输入你的想法或需求草稿');
        }
        const mode = req.mode === 'clarify' ||
            req.mode === 'plan' ||
            req.mode === 'review' ||
            req.mode === 'verify'
            ? req.mode
            : 'rewrite';
        const currentCfg = this.getConfig();
        if (!currentCfg.enabled) {
            return {
                mode,
                model: currentCfg.model,
                enabled: false,
                questions: [],
                refinedPrompt: '随身辅助大脑当前已关闭（休息中），未消耗任何 Token。如需使用请在「进化中心」打开开关。',
                checklist: [],
                usedMemory: false,
                redactedFields: 0,
                fallbackOffline: true,
            };
        }
        const targetModel = req.model?.trim() ? this.setSelectedModel(req.model) : currentCfg.model;
        const draftRedacted = this.redactor.redactText(rawDraft);
        let redactedFields = draftRedacted.redactedFields;
        const errorRedacted = req.errorContext?.trim()
            ? this.redactor.redactText(req.errorContext.trim())
            : undefined;
        if (errorRedacted)
            redactedFields += errorRedacted.redactedFields;
        const resultRedacted = req.resultSummary?.trim()
            ? this.redactor.redactText(req.resultSummary.trim())
            : undefined;
        if (resultRedacted)
            redactedFields += resultRedacted.redactedFields;
        const safeAnswers = [];
        for (const item of req.answers ?? []) {
            const q = this.redactor.redactText(String(item.question ?? '').trim());
            const a = this.redactor.redactText(String(item.answer ?? '').trim());
            redactedFields += q.redactedFields + a.redactedFields;
            if (q.value && a.value) {
                safeAnswers.push({ question: q.value, answer: a.value });
            }
        }
        const scopeKey = req.projectId?.trim() || undefined;
        const memoryText = this.notebook.renderCompactPromptContext({
            projectId: scopeKey,
            maxTokens: 450,
        });
        const usedMemory = memoryText.length > 0;
        const existingPlan = mode === 'review' || mode === 'verify' ? this.getActivePlan(scopeKey) : undefined;
        const existingPlanSummary = existingPlan ? this.renderCompactActivePlan(320, scopeKey) : '';
        const answersBlock = safeAnswers.length
            ? safeAnswers.map((a, idx) => `${idx + 1}. 问：${a.question}\n   答：${a.answer}`).join('\n')
            : '（无）';
        const userPrompt = [
            `用户原始想法/目标：\n${draftRedacted.value}`,
            usedMemory ? `\n已知用户与项目记忆：\n${memoryText}` : '',
            safeAnswers.length ? `\n用户已回答的选择：\n${answersBlock}` : '',
            existingPlanSummary ? `\n当前施工清单：\n${existingPlanSummary}` : '',
            errorRedacted ? `\n执行报错/卡壳现场：\n${errorRedacted.value.slice(0, 1200)}` : '',
            resultRedacted ? `\n待验收的最终结果/检查输出：\n${resultRedacted.value.slice(0, 1800)}` : '',
        ]
            .filter(Boolean)
            .join('\n');
        const systemPrompt = mode === 'clarify'
            ? [
                '你是面向非技术用户的需求梳理助手。请用大白话简体中文帮助用户把模糊想法问清楚。',
                '严格只输出一个 JSON 对象，格式为：',
                '{"questions":[{"id":"q1","question":"问题","options":["选项1","选项2","选项3"]}],"refinedPrompt":"按现有信息先拟的精简提示词","checklist":["验收点1","验收点2"]}',
                '要求：最多给 3 个最关键的选择题，每个题目 3~4 个具体好选的选项，不要用专业术语。refinedPrompt 精简在 200 字以内，选项简短直接，严禁废话。',
            ].join('\n')
            : mode === 'plan'
                ? [
                    '你是「强脑规划师」，专门给便宜快速的执行模型（如 Flash / POJIA）出施工清单。',
                    '严格只输出一个 JSON 对象，格式为：',
                    '{"goal":"一句话目标","steps":[{"id":"s1","title":"2-6字短标题","action":"照着抄就能做对的具体动作","targetFiles":["可选路径"],"verifyHint":"本步检查方法"}],"verifyCommand":"最终验收命令或检查方式","replanTriggers":["何时停下来回呼强脑"],"refinedPrompt":"给执行模型照单施工的总指令","checklist":["核对点1"]}',
                    '要求：只拆 3~5 个核心步骤；每步 action 控制在 1~2 句（≤60字），refinedPrompt 控制在 180 字以内，只写关键动作、路径和检查点，严禁客套话和长篇大论。',
                ].join('\n')
                : mode === 'review'
                    ? [
                        '你是「强脑复审官」。执行模型在按清单干活时报错或卡壳了，请用极精炼的简体中文给出纠偏指令和下一步动作。',
                        '严格只输出一个 JSON 对象，格式为：',
                        '{"refinedPrompt":"简明根因判断与下一步可执行纠偏指令","steps":[{"id":"s1","title":"可选修正后的剩余步骤","action":"具体动作","verifyHint":"检查点","status":"pending"}],"checklist":["验证点1"]}',
                        '如不需要改写清单，steps 可留空数组 []。refinedPrompt 控制在 180 字以内，直指根因和 1~3 个具体动作，严禁废话。',
                    ].join('\n')
                    : mode === 'verify'
                        ? [
                            '你是「交作业验收官」。执行模型准备向用户交付最终结果，请严格核对目标、施工清单与待验收输出，抓出偷懒、漏项、答非所问或未验证的报错。',
                            '严格只输出一个 JSON 对象，格式为：',
                            '{"passed":true,"summary":"一句话验收结论","missingItems":["漏项或未验证点，通过时为空数组"],"fixInstructions":["需要执行模型补齐的具体指令，通过时为空数组"],"checklist":["验收确认点1"]}',
                            '要求：summary 一句话（≤40字），missingItems 和 fixInstructions 每条 ≤30 字，直击要害。',
                        ].join('\n')
                        : [
                            '你是面向非技术用户的提示词整理专家。请结合用户的想法、选择答案和已知记忆，合成一份清晰、省 Token、可直接发给 AI 执行的简体中文提示词。',
                            '严格只输出一个 JSON 对象，格式为：',
                            '{"refinedPrompt":"包含 目标 / 背景与约定 / 具体要求 / 验收标准 的完整提示词","checklist":["核对点1","核对点2"]}',
                            '要求：refinedPrompt 精简紧凑（≤280字），条理清晰不堆废话。',
                        ].join('\n');
        const maxTokens = mode === 'plan' ? 3200 : mode === 'review' || mode === 'verify' ? 2400 : 2200;
        const fallbackModel = (currentCfg.fallbackModel ?? '').trim();
        const canFallback = Boolean(fallbackModel) && fallbackModel !== targetModel;
        const tryModel = async (modelId) => {
            try {
                let reply = await this.magpieBridge.chatCompletion({
                    model: modelId,
                    systemPrompt,
                    userPrompt,
                    maxTokens,
                    reasoningEffort: 'low',
                });
                let content = reply.content.trim();
                if (!content && (reply.finishReason === 'length' || reply.reasoningTruncated)) {
                    reply = await this.magpieBridge.chatCompletion({
                        model: modelId,
                        systemPrompt,
                        userPrompt,
                        maxTokens: Math.max(maxTokens * 2, 5600),
                        reasoningEffort: 'low',
                    });
                    content = reply.content.trim();
                }
                if (!content) {
                    return {
                        kind: 'error',
                        model: modelId,
                        reason: reply.finishReason === 'length'
                            ? '模型思考耗尽输出上限，正文为空'
                            : '模型返回空内容',
                    };
                }
                const parsed = parseJsonObject(content);
                if (parsed) {
                    if (mode === 'plan') {
                        const parsedSteps = normalizePlanSteps(parsed.steps);
                        const rawRefined = typeof parsed.refinedPrompt === 'string' ? parsed.refinedPrompt.trim() : '';
                        if (parsedSteps.length === 0 && rawRefined && detectModelRefusal(rawRefined)) {
                            return {
                                kind: 'refused',
                                model: modelId,
                                snippet: rawRefined.slice(0, 200),
                                totalTokens: reply.totalTokens,
                            };
                        }
                        const now = new Date().toISOString();
                        const plan = parsedSteps.length > 0
                            ? this.saveActivePlan({
                                planId: `plan-${crypto.randomUUID().slice(0, 8)}`,
                                goal: typeof parsed.goal === 'string' && parsed.goal.trim()
                                    ? parsed.goal.trim()
                                    : draftRedacted.value.slice(0, 120),
                                model: modelId,
                                steps: parsedSteps,
                                ...(typeof parsed.verifyCommand === 'string' && parsed.verifyCommand.trim()
                                    ? { verifyCommand: parsed.verifyCommand.trim() }
                                    : {}),
                                replanTriggers: normalizeChecklist(parsed.replanTriggers).length
                                    ? normalizeChecklist(parsed.replanTriggers)
                                    : ['连续 2 次同类报错', '发现缺少前置条件或假设不成立'],
                                createdAt: now,
                                updatedAt: now,
                            }, scopeKey)
                            : this.saveActivePlan(buildOfflinePlan(draftRedacted.value, modelId), scopeKey);
                        const refinedPrompt = rawRefined || formatPlanAsPrompt(plan);
                        const checklist = normalizeChecklist(parsed.checklist);
                        return {
                            kind: 'ok',
                            result: {
                                mode,
                                model: modelId,
                                enabled: true,
                                refused: false,
                                questions: [],
                                refinedPrompt,
                                checklist: checklist.length ? checklist : ['按步骤执行并逐项打钩', '完成后执行最终验收'],
                                plan,
                                usedMemory,
                                redactedFields,
                                fallbackOffline: parsedSteps.length === 0,
                                ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
                            },
                        };
                    }
                    if (mode === 'review') {
                        const revisedSteps = normalizePlanSteps(parsed.steps);
                        const rawRefined = typeof parsed.refinedPrompt === 'string' ? parsed.refinedPrompt.trim() : '';
                        if (revisedSteps.length === 0 && rawRefined && detectModelRefusal(rawRefined)) {
                            return {
                                kind: 'refused',
                                model: modelId,
                                snippet: rawRefined.slice(0, 200),
                                totalTokens: reply.totalTokens,
                            };
                        }
                        let updatedPlan = existingPlan;
                        if (revisedSteps.length > 0) {
                            const now = new Date().toISOString();
                            updatedPlan = this.saveActivePlan({
                                planId: existingPlan?.planId ?? `plan-${crypto.randomUUID().slice(0, 8)}`,
                                goal: existingPlan?.goal ?? draftRedacted.value.slice(0, 120),
                                model: modelId,
                                steps: revisedSteps,
                                ...(existingPlan?.verifyCommand ? { verifyCommand: existingPlan.verifyCommand } : {}),
                                replanTriggers: existingPlan?.replanTriggers ?? ['连续 2 次同类报错'],
                                createdAt: existingPlan?.createdAt ?? now,
                                updatedAt: now,
                            }, scopeKey);
                        }
                        const refinedPrompt = rawRefined || '请先定位首条报错锚点，缩小改动范围并重新执行验证。';
                        const checklist = normalizeChecklist(parsed.checklist);
                        return {
                            kind: 'ok',
                            result: {
                                mode,
                                model: modelId,
                                enabled: true,
                                refused: false,
                                questions: [],
                                refinedPrompt,
                                checklist: checklist.length ? checklist : ['验证报错是否已消除', '确认未破坏现有步骤'],
                                ...(updatedPlan ? { plan: updatedPlan } : {}),
                                usedMemory,
                                redactedFields,
                                fallbackOffline: false,
                                ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
                            },
                        };
                    }
                    if (mode === 'verify') {
                        const rawSummary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
                        if (typeof parsed.passed !== 'boolean' && rawSummary && detectModelRefusal(rawSummary)) {
                            return {
                                kind: 'refused',
                                model: modelId,
                                snippet: rawSummary.slice(0, 200),
                                totalTokens: reply.totalTokens,
                            };
                        }
                        const passed = parsed.passed === true;
                        const missingItems = normalizeChecklist(parsed.missingItems);
                        const fixInstructions = normalizeChecklist(parsed.fixInstructions);
                        const summary = rawSummary || (passed ? '结果已对齐目标，可以向用户交付。' : '发现缺漏或未验证项，请补齐后再交付。');
                        let updatedPlan = existingPlan;
                        if (passed && existingPlan) {
                            updatedPlan = this.saveActivePlan({
                                ...existingPlan,
                                steps: existingPlan.steps.map((s) => ({ ...s, status: 'done' })),
                            }, scopeKey);
                        }
                        const verification = {
                            passed,
                            verdict: passed ? 'pass' : 'needs_fix',
                            summary,
                            missingItems,
                            fixInstructions,
                        };
                        const lines = [];
                        if (passed) {
                            lines.push(`✅ 验收通过：${summary}`);
                        }
                        else {
                            lines.push(`❌ 验收未通过：${summary}`);
                            if (missingItems.length > 0) {
                                lines.push('', '待补齐项：', ...missingItems.map((m) => `- ${m}`));
                            }
                            if (fixInstructions.length > 0) {
                                lines.push('', '补救指令：', ...fixInstructions.map((f) => `- ${f}`));
                            }
                        }
                        const checklist = normalizeChecklist(parsed.checklist);
                        return {
                            kind: 'ok',
                            result: {
                                mode,
                                model: modelId,
                                enabled: true,
                                refused: false,
                                questions: [],
                                refinedPrompt: lines.join('\n'),
                                checklist: checklist.length
                                    ? checklist
                                    : passed
                                        ? ['目标已达成', '可向用户交付']
                                        : ['请先按补救指令修复后再重新验收'],
                                ...(updatedPlan ? { plan: updatedPlan } : {}),
                                verification,
                                usedMemory,
                                redactedFields,
                                fallbackOffline: false,
                                ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
                            },
                        };
                    }
                    const questions = mode === 'clarify' ? normalizeQuestions(parsed.questions) : [];
                    const rawRefined = typeof parsed.refinedPrompt === 'string' ? parsed.refinedPrompt.trim() : '';
                    if (questions.length === 0 && rawRefined && detectModelRefusal(rawRefined)) {
                        return {
                            kind: 'refused',
                            model: modelId,
                            snippet: rawRefined.slice(0, 200),
                            totalTokens: reply.totalTokens,
                        };
                    }
                    const refinedPrompt = rawRefined || buildOfflinePrompt(draftRedacted.value, safeAnswers, memoryText);
                    const checklist = normalizeChecklist(parsed.checklist);
                    if (mode === 'clarify' && questions.length === 0) {
                        return {
                            kind: 'ok',
                            result: {
                                mode,
                                model: modelId,
                                enabled: true,
                                refused: false,
                                questions: buildOfflineQuestions(draftRedacted.value),
                                refinedPrompt,
                                checklist: checklist.length ? checklist : ['确认结果形式', '确认改动范围与验收方式'],
                                usedMemory,
                                redactedFields,
                                fallbackOffline: true,
                                ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
                            },
                        };
                    }
                    return {
                        kind: 'ok',
                        result: {
                            mode,
                            model: modelId,
                            enabled: true,
                            refused: false,
                            questions,
                            refinedPrompt,
                            checklist: checklist.length ? checklist : ['目标清晰', '包含验收标准', '已附带个人/项目约定'],
                            usedMemory,
                            redactedFields,
                            fallbackOffline: false,
                            ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
                        },
                    };
                }
                // 模型直接返回纯文本：先检测是否为拒答
                if (detectModelRefusal(content)) {
                    return {
                        kind: 'refused',
                        model: modelId,
                        snippet: content.slice(0, 200),
                        totalTokens: reply.totalTokens,
                    };
                }
                const fallbackPlan = mode === 'plan'
                    ? this.saveActivePlan(buildOfflinePlan(draftRedacted.value, modelId), scopeKey)
                    : existingPlan;
                return {
                    kind: 'ok',
                    result: {
                        mode,
                        model: modelId,
                        enabled: true,
                        refused: false,
                        questions: mode === 'clarify' ? buildOfflineQuestions(draftRedacted.value) : [],
                        refinedPrompt: content,
                        checklist: ['已由模型直接合成回复'],
                        ...(fallbackPlan ? { plan: fallbackPlan } : {}),
                        usedMemory,
                        redactedFields,
                        fallbackOffline: false,
                        ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
                    },
                };
            }
            catch (err) {
                const reason = (err instanceof Error ? err.message : String(err))
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 120);
                return { kind: 'error', model: modelId, reason: reason || '未知异常' };
            }
        };
        const buildOfflineResult = (notice, refused = false, refusedModel) => {
            if (mode === 'plan') {
                const plan = this.saveActivePlan(buildOfflinePlan(draftRedacted.value, targetModel), scopeKey);
                return {
                    mode,
                    model: targetModel,
                    enabled: true,
                    ...(refused ? { refused: true, refusedModel } : { refused: false }),
                    ...(notice ? { notice } : {}),
                    questions: [],
                    refinedPrompt: formatPlanAsPrompt(plan),
                    checklist: ['本次未拿到模型回复，已生成本地通用施工清单兜底'],
                    plan,
                    usedMemory,
                    redactedFields,
                    fallbackOffline: true,
                };
            }
            if (mode === 'review') {
                const errHint = errorRedacted ? `针对报错「${errorRedacted.value.slice(0, 120)}」：` : '';
                return {
                    mode,
                    model: targetModel,
                    enabled: true,
                    ...(refused ? { refused: true, refusedModel } : { refused: false }),
                    ...(notice ? { notice } : {}),
                    questions: [],
                    refinedPrompt: `${errHint}本次未拿到模型回复。建议先检查首条报错所在文件与参数，回退到最小可运行改动后重跑验证。`,
                    checklist: ['本次未拿到模型回复，已提供本地纠偏建议'],
                    ...(existingPlan ? { plan: existingPlan } : {}),
                    usedMemory,
                    redactedFields,
                    fallbackOffline: true,
                };
            }
            if (mode === 'verify') {
                const summary = '本次未拿到模型回复，已跳过辅助大脑验收，请确认结果已实际运行通过后再交付。';
                return {
                    mode,
                    model: targetModel,
                    enabled: true,
                    ...(refused ? { refused: true, refusedModel } : { refused: false }),
                    ...(notice ? { notice } : {}),
                    questions: [],
                    refinedPrompt: `⏭️ ${summary}`,
                    checklist: ['已跳过辅助大脑验收', '请确认无报错后再交付'],
                    ...(existingPlan ? { plan: existingPlan } : {}),
                    verification: {
                        passed: true,
                        verdict: 'skipped',
                        summary,
                        missingItems: [],
                        fixInstructions: [],
                    },
                    usedMemory,
                    redactedFields,
                    fallbackOffline: true,
                };
            }
            return {
                mode,
                model: targetModel,
                enabled: true,
                ...(refused ? { refused: true, refusedModel } : { refused: false }),
                ...(notice ? { notice } : {}),
                questions: mode === 'clarify' ? buildOfflineQuestions(draftRedacted.value) : [],
                refinedPrompt: buildOfflinePrompt(draftRedacted.value, safeAnswers, memoryText),
                checklist: ['本次未拿到模型回复，已使用本地模板兜底', '补充答案后可再次合成'],
                usedMemory,
                redactedFields,
                fallbackOffline: true,
            };
        };
        const buildSkipRefusalResult = (model, refusedModel, notice, totalTokens) => ({
            mode,
            model,
            enabled: true,
            refused: true,
            skipToSelf: true,
            refusedModel,
            notice,
            questions: [],
            refinedPrompt: `[已跳过辅助大脑] 请向用户简短说明「已跳过辅助大脑（${refusedModel}）」，然后直接由你（当前对话模型）自行判断并继续完成用户的原始请求。`,
            checklist: ['辅助大脑已自动跳过', '由当前对话模型自行判断继续'],
            ...(mode === 'verify'
                ? {
                    verification: {
                        passed: true,
                        verdict: 'skipped',
                        summary: notice,
                        missingItems: [],
                        fixInstructions: [],
                    },
                }
                : {}),
            usedMemory,
            redactedFields,
            fallbackOffline: false,
            ...(typeof totalTokens === 'number' ? { totalTokens } : {}),
        });
        const primary = await tryModel(targetModel);
        if (primary.kind === 'ok') {
            return primary.result;
        }
        const primaryRefused = primary.kind === 'refused';
        if (canFallback) {
            const backup = await tryModel(fallbackModel);
            if (backup.kind === 'ok') {
                const reason = primaryRefused ? '拒绝了本次整理' : '调用失败';
                return {
                    ...backup.result,
                    switchedFromModel: targetModel,
                    notice: `⚠️ 主选辅助大脑（${targetModel}）${reason}，已自动切换备用组（${fallbackModel}）完成。`,
                };
            }
            if (primaryRefused && backup.kind === 'refused') {
                const refusedModel = `${targetModel} → ${fallbackModel}`;
                const notice = `⚠️ 辅助大脑（${targetModel}）与备用组（${fallbackModel}）均拒绝了本次整理，已自动跳过，交由当前对话模型自行判断处理。`;
                return buildSkipRefusalResult(fallbackModel, refusedModel, notice, backup.totalTokens);
            }
            if (primaryRefused && backup.kind === 'error') {
                const notice = `⚠️ 主选辅助大脑（${targetModel}）拒绝了本次整理，且备用组（${fallbackModel}）暂不可用，已自动跳过，交由当前对话模型自行判断处理。`;
                return buildSkipRefusalResult(targetModel, targetModel, notice);
            }
            if (!primaryRefused && backup.kind === 'refused') {
                const notice = `⚠️ 主选辅助大脑（${targetModel}）调用失败且备用组（${fallbackModel}）拒答，已自动跳过，交由当前对话模型自行判断处理。`;
                return buildSkipRefusalResult(fallbackModel, fallbackModel, notice, backup.totalTokens);
            }
            const primaryErr = primary.kind === 'error' ? primary.reason : '未知错误';
            const backupErr = backup.kind === 'error' ? backup.reason : '未知错误';
            return buildOfflineResult(`⚠️ 主选辅助大脑（${targetModel}：${primaryErr}）与备用组（${fallbackModel}：${backupErr}）均未成功，已暂时使用本地模板兜底。`, false);
        }
        if (primaryRefused) {
            const notice = `⚠️ 辅助大脑（${targetModel}）拒绝了本次整理，已自动跳过，交由当前对话模型自行判断处理。`;
            return buildSkipRefusalResult(targetModel, targetModel, notice, primary.totalTokens);
        }
        return buildOfflineResult(`⚠️ 辅助大脑（${targetModel}）本次未拿到有效回复（${primary.reason}），已暂时使用本地模板兜底。`, false);
    }
}
//# sourceMappingURL=coach.js.map