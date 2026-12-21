/**
 * Cordis 插件：L3 夜间做梦巩固与 Skill GC（evo-dreamer）
 */
import { EvoDreamer } from '../dreamer/dreamer.js';
import { resolveEvoRoot } from '../types.js';
export const name = 'evo-dreamer';
export const inject = [
    'evoKernel',
    'evoSkillLoop',
    'evoTelemetry',
    'evoFlashBooster',
    'evoGatekeeper',
];
export function apply(ctx, config = {}) {
    const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel);
    const skillLoop = (typeof ctx.get === 'function' ? ctx.get('evoSkillLoop') : ctx.evoSkillLoop);
    const telemetry = (typeof ctx.get === 'function' ? ctx.get('evoTelemetry') : ctx.evoTelemetry);
    const flashBooster = (typeof ctx.get === 'function' ? ctx.get('evoFlashBooster') : ctx.evoFlashBooster);
    const gatekeeper = (typeof ctx.get === 'function' ? ctx.get('evoGatekeeper') : ctx.evoGatekeeper);
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const dreamer = new EvoDreamer(evoRoot, {
        skillManager: skillLoop,
        telemetry,
        flashBooster,
        gatekeeper,
    });
    return ctx.effect(() => {
        if (typeof ctx.provide === 'function')
            ctx.provide('evoDreamer', dreamer);
        if (typeof ctx.set === 'function')
            ctx.set('evoDreamer', dreamer);
        else
            ctx.evoDreamer = dreamer;
        const offSchedule = ctx.on('schedule/dreaming', (payload) => {
            dreamer.runConsolidation({
                dryRun: Boolean(payload?.dryRun),
                staleDays: typeof payload?.staleDays === 'number' ? payload.staleDays : config.staleDays,
                similarityThreshold: typeof payload?.similarityThreshold === 'number'
                    ? payload.similarityThreshold
                    : config.similarityThreshold,
            });
        });
        return () => {
            offSchedule();
            if (typeof ctx.set === 'function')
                ctx.set('evoDreamer', undefined);
            else if (ctx.evoDreamer === dreamer)
                delete ctx.evoDreamer;
        };
    });
}
export { EvoDreamer } from '../dreamer/dreamer.js';
//# sourceMappingURL=dreamer.js.map