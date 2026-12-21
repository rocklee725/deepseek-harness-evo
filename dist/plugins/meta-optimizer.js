/**
 * Cordis 插件：L3 元优化器（根据真实指标反向提交策略调优提案，严格走异构审计+人工审批）
 */
import { MetaOptimizer } from '../meta/optimizer.js';
import { resolveEvoRoot } from '../types.js';
export const name = 'evo-meta-optimizer';
export const inject = [
    'evoKernel',
    'evoSkillLoop',
    'evoVaccine',
    'evoFlashBooster',
    'evoGatekeeper',
];
export function apply(ctx, config = {}) {
    const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel);
    const skillLoop = (typeof ctx.get === 'function' ? ctx.get('evoSkillLoop') : ctx.evoSkillLoop);
    const vaccine = (typeof ctx.get === 'function' ? ctx.get('evoVaccine') : ctx.evoVaccine);
    const flashBooster = (typeof ctx.get === 'function' ? ctx.get('evoFlashBooster') : ctx.evoFlashBooster);
    const gatekeeper = (typeof ctx.get === 'function' ? ctx.get('evoGatekeeper') : ctx.evoGatekeeper);
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const optimizer = new MetaOptimizer(evoRoot, {
        skillManager: skillLoop,
        vaccine,
        flashBooster,
        gatekeeper,
    });
    return ctx.effect(() => {
        if (typeof ctx.provide === 'function')
            ctx.provide('evoMetaOptimizer', optimizer);
        if (typeof ctx.set === 'function')
            ctx.set('evoMetaOptimizer', optimizer);
        else
            ctx.evoMetaOptimizer = optimizer;
        return () => {
            if (typeof ctx.set === 'function')
                ctx.set('evoMetaOptimizer', undefined);
            else if (ctx.evoMetaOptimizer === optimizer)
                delete ctx.evoMetaOptimizer;
        };
    });
}
export { DEFAULT_META_CONFIG, MetaOptimizer } from '../meta/optimizer.js';
//# sourceMappingURL=meta-optimizer.js.map