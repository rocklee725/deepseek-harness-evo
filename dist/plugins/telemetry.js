/**
 * Cordis 插件：L3 隐式满意度遥测采集与 git diff 纠错回流
 */
import { TelemetryCollector } from '../telemetry/collector.js';
import { resolveEvoRoot } from '../types.js';
export const name = 'evo-telemetry';
export const inject = ['evoKernel', 'evoTrajectory', 'evoUserModel'];
export function apply(ctx, config = {}) {
    const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel);
    const trajectory = (typeof ctx.get === 'function' ? ctx.get('evoTrajectory') : ctx.evoTrajectory);
    const userModel = (typeof ctx.get === 'function' ? ctx.get('evoUserModel') : ctx.evoUserModel);
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const collector = new TelemetryCollector(evoRoot, {
        redactor: kernel?.redactor,
        trajectoryStore: trajectory,
        userModelStore: userModel,
    });
    return ctx.effect(() => {
        if (typeof ctx.provide === 'function')
            ctx.provide('evoTelemetry', collector);
        if (typeof ctx.set === 'function')
            ctx.set('evoTelemetry', collector);
        else
            ctx.evoTelemetry = collector;
        const offInterrupt = ctx.on('user/interrupt', (payload) => {
            const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
            collector.recordSignal({
                sessionId,
                signal: 'user_interrupt',
                details: payload ?? {},
            });
        });
        const offToolAfter = ctx.on('tool/after', (payload) => {
            if (payload?.error) {
                const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : 'default-session';
                const toolName = typeof payload.toolName === 'string' ? payload.toolName : 'unknown';
                collector.recordToolError(sessionId, toolName, String(payload.error));
            }
        });
        const offGitDiff = ctx.on('git/diff', (payload) => {
            const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
            const diff = typeof payload?.diff === 'string' ? payload.diff : '';
            if (diff) {
                collector.captureGitDiffCorrection(sessionId, diff, typeof payload?.summary === 'string' ? payload.summary : undefined);
            }
        });
        return () => {
            offInterrupt();
            offToolAfter();
            offGitDiff();
            collector.close();
            if (typeof ctx.set === 'function')
                ctx.set('evoTelemetry', undefined);
            else if (ctx.evoTelemetry === collector)
                delete ctx.evoTelemetry;
        };
    });
}
export { DEFAULT_SIGNAL_WEIGHTS, TelemetryCollector } from '../telemetry/collector.js';
//# sourceMappingURL=telemetry.js.map