/**
 * L4 提示词 / 需求助手（Prompt & Requirement Coach）
 * - 支持用户自由下拉选择任意 Magpie group/* 路由组（选择持久化在 <evoRoot>/lineage/prompt-coach.json）
 * - 自动附带精简后的全局记忆 USER.md 与可选项目记忆 MEMORY.md
 * - 两种模式：
 *   1) clarify：先用大白话出 3 个关键选择题（迷你版 /grill-me）帮用户理清需求
 *   2) rewrite：直接把大白话草稿（含选择题答案与记忆本约定）合成可执行的专业提示词
 * - 网关离线或返回异常时自动降级为本地模板，绝不报错中断
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { SecretRedactor } from '../kernel/redact.js';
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
        fs.mkdirSync(lineageDir, { recursive: true });
        this.configPath = nodePath.join(lineageDir, 'prompt-coach.json');
        this.magpieBridge = opts.magpieBridge;
        this.notebook = opts.notebook;
        this.redactor = opts.redactor ?? new SecretRedactor();
        this.config = this.loadConfig();
    }
    loadConfig() {
        const fallbackModel = this.magpieBridge.getRoster().dailyWorker.model;
        if (fs.existsSync(this.configPath)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
                return {
                    enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
                    model: typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : fallbackModel,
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
        const next = {
            enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
            model: nextModel,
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
        const mode = req.mode === 'clarify' ? 'clarify' : 'rewrite';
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
        const safeAnswers = [];
        for (const item of req.answers ?? []) {
            const q = this.redactor.redactText(String(item.question ?? '').trim());
            const a = this.redactor.redactText(String(item.answer ?? '').trim());
            redactedFields += q.redactedFields + a.redactedFields;
            if (q.value && a.value) {
                safeAnswers.push({ question: q.value, answer: a.value });
            }
        }
        const memoryText = this.notebook.renderCompactPromptContext({
            projectId: req.projectId?.trim() || undefined,
            maxTokens: 450,
        });
        const usedMemory = memoryText.length > 0;
        const answersBlock = safeAnswers.length
            ? safeAnswers.map((a, idx) => `${idx + 1}. 问：${a.question}\n   答：${a.answer}`).join('\n')
            : '（无）';
        const userPrompt = [
            `用户原始想法：\n${draftRedacted.value}`,
            usedMemory ? `\n已知用户与项目记忆：\n${memoryText}` : '',
            safeAnswers.length ? `\n用户已回答的选择：\n${answersBlock}` : '',
        ]
            .filter(Boolean)
            .join('\n');
        const systemPrompt = mode === 'clarify'
            ? [
                '你是面向非技术用户的需求梳理助手。请用大白话简体中文帮助用户把模糊想法问清楚。',
                '严格只输出一个 JSON 对象，格式为：',
                '{"questions":[{"id":"q1","question":"问题","options":["选项1","选项2","选项3"]}],"refinedPrompt":"按现有信息先拟的精简提示词","checklist":["验收点1","验收点2"]}',
                '要求：最多给 3 个最关键的选择题，每个题目 3~4 个具体好选的选项，不要用专业术语。',
            ].join('\n')
            : [
                '你是面向非技术用户的提示词整理专家。请结合用户的想法、选择答案和已知记忆，合成一份清晰、省 Token、可直接发给 AI 执行的简体中文提示词。',
                '严格只输出一个 JSON 对象，格式为：',
                '{"refinedPrompt":"包含 目标 / 背景与约定 / 具体要求 / 验收标准 的完整提示词","checklist":["核对点1","核对点2"]}',
            ].join('\n');
        try {
            const reply = await this.magpieBridge.chatCompletion({
                model: targetModel,
                systemPrompt,
                userPrompt,
                maxTokens: 700,
            });
            const content = reply.content.trim();
            if (!content) {
                throw new Error('empty reply');
            }
            const parsed = parseJsonObject(content);
            if (parsed) {
                const questions = mode === 'clarify' ? normalizeQuestions(parsed.questions) : [];
                const refinedPrompt = typeof parsed.refinedPrompt === 'string' && parsed.refinedPrompt.trim()
                    ? parsed.refinedPrompt.trim()
                    : buildOfflinePrompt(draftRedacted.value, safeAnswers, memoryText);
                const checklist = normalizeChecklist(parsed.checklist);
                if (mode === 'clarify' && questions.length === 0) {
                    return {
                        mode,
                        model: targetModel,
                        enabled: true,
                        questions: buildOfflineQuestions(draftRedacted.value),
                        refinedPrompt,
                        checklist: checklist.length ? checklist : ['确认结果形式', '确认改动范围与验收方式'],
                        usedMemory,
                        redactedFields,
                        fallbackOffline: true,
                        ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
                    };
                }
                return {
                    mode,
                    model: targetModel,
                    enabled: true,
                    questions,
                    refinedPrompt,
                    checklist: checklist.length ? checklist : ['目标清晰', '包含验收标准', '已附带个人/项目约定'],
                    usedMemory,
                    redactedFields,
                    fallbackOffline: false,
                    ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
                };
            }
            // 模型直接返回纯文本时优雅使用原文
            return {
                mode,
                model: targetModel,
                enabled: true,
                questions: mode === 'clarify' ? buildOfflineQuestions(draftRedacted.value) : [],
                refinedPrompt: content,
                checklist: ['已由模型直接合成提示词'],
                usedMemory,
                redactedFields,
                fallbackOffline: false,
                ...(typeof reply.totalTokens === 'number' ? { totalTokens: reply.totalTokens } : {}),
            };
        }
        catch {
            return {
                mode,
                model: targetModel,
                enabled: true,
                questions: mode === 'clarify' ? buildOfflineQuestions(draftRedacted.value) : [],
                refinedPrompt: buildOfflinePrompt(draftRedacted.value, safeAnswers, memoryText),
                checklist: ['当前网关不可用，已使用本地模板兜底', '补充答案后可再次合成'],
                usedMemory,
                redactedFields,
                fallbackOffline: true,
            };
        }
    }
}
//# sourceMappingURL=coach.js.map