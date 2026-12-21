/**
 * Cordis 插件：L2 Hermes 渐进披露技能闭环
 */
import { SkillLoopManager } from '../skill-loop/manager.js';
import { resolveEvoRoot } from '../types.js';
export const name = 'evo-skill-loop';
export const inject = ['evoKernel', 'evoTrajectory'];
export function apply(ctx, config = {}) {
    const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel);
    const trajectory = (typeof ctx.get === 'function' ? ctx.get('evoTrajectory') : ctx.evoTrajectory);
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const summaryTokenBudget = config.summaryTokenBudget ?? 600;
    const progressiveDisclosure = config.progressiveDisclosure ?? true;
    const manager = new SkillLoopManager(evoRoot, trajectory, kernel?.redactor);
    return ctx.effect(() => {
        if (typeof ctx.provide === 'function')
            ctx.provide('evoSkillLoop', manager);
        if (typeof ctx.set === 'function')
            ctx.set('evoSkillLoop', manager);
        else
            ctx.evoSkillLoop = manager;
        // 仅在渐进披露模式下向 prompt/summaries waterfall 注入预算内摘要
        const offWaterfall = progressiveDisclosure && typeof ctx.waterfall === 'function'
            ? ctx.waterfall('evo/skill-summaries', (current, next) => {
                const summaries = manager.listSummaries(summaryTokenBudget);
                return next([...(Array.isArray(current) ? current : []), ...summaries]);
            })
            : () => { };
        return () => {
            offWaterfall();
            if (typeof ctx.set === 'function')
                ctx.set('evoSkillLoop', undefined);
            else if (ctx.evoSkillLoop === manager)
                delete ctx.evoSkillLoop;
        };
    });
}
export { SkillLoopManager } from '../skill-loop/manager.js';
//# sourceMappingURL=skill-loop.js.map