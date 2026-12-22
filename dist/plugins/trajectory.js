/**
 * Cordis 插件：L1 Append-Only 轨迹存储与分叉服务
 */
import { TrajectoryStore } from '../trajectory/store.js';
import { resolveEvoRoot } from '../types.js';
export const name = 'evo-trajectory';
export const inject = ['evoKernel'];
export function apply(ctx, config = {}) {
    const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel);
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const store = new TrajectoryStore(evoRoot, kernel?.redactor);
    return ctx.effect(() => {
        if (typeof ctx.provide === 'function')
            ctx.provide('evoTrajectory', store);
        if (typeof ctx.set === 'function')
            ctx.set('evoTrajectory', store);
        else
            ctx.evoTrajectory = store;
        // 监听 DSH 标准 session/event（兼容真实 2 参数 (session, event) 与旧 1 参数 payload 格式）
        const NOISE_EVENTS = new Set([
            'step/start',
            'step/end',
            'turn/start',
            'tool/result',
            'assistant/delta',
            'text/delta',
            'reasoning/delta',
        ]);
        const ALLOWED_KINDS = new Set([
            'session/start',
            'prompt/system',
            'user/message',
            'user/interrupt',
            'assistant/reasoning',
            'assistant/message',
            'tool/before',
            'tool/after',
            'tool/blocked_by_vaccine',
            'skill/loaded',
            'git/diff_captured',
            'session/end',
        ]);
        const EVENT_MAP = {
            'tool/call': 'tool/before',
            'turn/end': 'session/end',
        };
        const compactValue = (val, depth = 0) => {
            if (typeof val === 'string') {
                return val.length > 1200 ? `${val.slice(0, 1200)}…[已截断]` : val;
            }
            if (depth >= 4 || val === null || typeof val !== 'object')
                return val;
            if (Array.isArray(val)) {
                return val.slice(0, 16).map((item) => compactValue(item, depth + 1));
            }
            const out = {};
            for (const [k, v] of Object.entries(val)) {
                // 丢弃体积极大的 diff 原文块，避免单条 JSONL 虚胖
                if (k === 'diffs' && depth >= 1)
                    continue;
                out[k] = compactValue(v, depth + 1);
            }
            return out;
        };
        const offSessionEvent = ctx.on('session/event', (sessionOrPayload, maybeEvent) => {
            try {
                const isTwoArg = maybeEvent !== undefined;
                const sessionObj = (isTwoArg && sessionOrPayload && typeof sessionOrPayload === 'object'
                    ? sessionOrPayload
                    : undefined);
                const eventObj = ((isTwoArg ? maybeEvent : sessionOrPayload) &&
                    typeof (isTwoArg ? maybeEvent : sessionOrPayload) === 'object'
                    ? (isTwoArg ? maybeEvent : sessionOrPayload)
                    : {});
                const rawType = typeof eventObj.type === 'string' ? eventObj.type : '';
                if (isTwoArg && NOISE_EVENTS.has(rawType)) {
                    return;
                }
                const mappedType = EVENT_MAP[rawType] ?? (rawType || (isTwoArg ? '' : 'user/message'));
                if (isTwoArg && !ALLOWED_KINDS.has(mappedType)) {
                    // 忽略未知的真实 DSH 内部事件，避免错误归类为 user/message
                    return;
                }
                const sessionId = typeof sessionObj?.id === 'string' && sessionObj.id
                    ? sessionObj.id
                    : typeof eventObj.sessionId === 'string' && eventObj.sessionId
                        ? eventObj.sessionId
                        : 'default-session';
                const kind = (ALLOWED_KINDS.has(mappedType) ? mappedType : 'user/message');
                const rawPayload = isTwoArg && eventObj.data && typeof eventObj.data === 'object'
                    ? { type: rawType || mappedType, ...eventObj.data }
                    : eventObj;
                store.append({
                    sessionId,
                    kind,
                    payload: compactValue(rawPayload),
                });
            }
            catch {
                // 避免轨迹记录异常影响真实对话流程
            }
        });
        const offInterrupt = ctx.on('user/interrupt', (payload) => {
            const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
            store.append({
                sessionId,
                kind: 'user/interrupt',
                payload,
            });
        });
        return () => {
            offSessionEvent();
            offInterrupt();
            store.close();
            if (typeof ctx.set === 'function')
                ctx.set('evoTrajectory', undefined);
            else if (ctx.evoTrajectory === store)
                delete ctx.evoTrajectory;
        };
    });
}
export { TrajectoryStore } from '../trajectory/store.js';
//# sourceMappingURL=trajectory.js.map