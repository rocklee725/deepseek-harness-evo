/**
 * Cordis 插件：L2 分层记忆（SQLite FTS5 情景检索 + 脱敏长期事实）
 */
import { MemoryStore } from '../memory/store.js';
import { resolveEvoRoot } from '../types.js';
export const name = 'evo-memory-tiers';
export const inject = ['evoKernel'];
export function apply(ctx, config = {}) {
    const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel);
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const store = new MemoryStore(evoRoot, kernel?.redactor);
    return ctx.effect(() => {
        if (typeof ctx.provide === 'function')
            ctx.provide('evoMemory', store);
        if (typeof ctx.set === 'function')
            ctx.set('evoMemory', store);
        else
            ctx.evoMemory = store;
        return () => {
            store.close();
            if (typeof ctx.set === 'function')
                ctx.set('evoMemory', undefined);
            else if (ctx.evoMemory === store)
                delete ctx.evoMemory;
        };
    });
}
export { MemoryStore } from '../memory/store.js';
//# sourceMappingURL=memory.js.map