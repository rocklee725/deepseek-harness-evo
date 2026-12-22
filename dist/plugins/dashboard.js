/**
 * Cordis 插件：L4 Evolution Lineage 可视化治理看板
 */
import { EvolutionDashboardServer } from '../dashboard/server.js';
import { EvoNotebookStore } from '../memory/notebook.js';
import { PromptCoach } from '../prompt-coach/coach.js';
import { MagpieTierBridge } from '../routing/magpie-bridge.js';
import { resolveEvoRoot, } from '../types.js';
export const name = 'evo-dashboard';
export const inject = [
    'evoKernel',
    'evoKernelLock',
    'evoSkillLoop',
    'evoVaccine',
    'evoFlashBooster',
    'evoGatekeeper',
    'evoDreamer',
];
export function apply(ctx, config = {}) {
    const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel);
    const kernelLock = (typeof ctx.get === 'function' ? ctx.get('evoKernelLock') : ctx.evoKernelLock);
    const skillLoop = (typeof ctx.get === 'function' ? ctx.get('evoSkillLoop') : ctx.evoSkillLoop);
    const vaccine = (typeof ctx.get === 'function' ? ctx.get('evoVaccine') : ctx.evoVaccine);
    const flashBooster = (typeof ctx.get === 'function' ? ctx.get('evoFlashBooster') : ctx.evoFlashBooster);
    const gatekeeper = (typeof ctx.get === 'function' ? ctx.get('evoGatekeeper') : ctx.evoGatekeeper);
    const dreamer = (typeof ctx.get === 'function' ? ctx.get('evoDreamer') : ctx.evoDreamer);
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const existingNotebook = (typeof ctx.get === 'function' ? ctx.get('evoNotebook') : ctx.evoNotebook);
    const notebook = existingNotebook ?? new EvoNotebookStore(evoRoot, kernel?.redactor);
    const magpieBridge = new MagpieTierBridge(config.magpie, { evoRoot });
    const promptCoach = new PromptCoach(evoRoot, {
        magpieBridge,
        notebook,
        redactor: kernel?.redactor,
    });
    const dashboard = new EvolutionDashboardServer(evoRoot, {
        kernelLock,
        skillManager: skillLoop,
        vaccine,
        flashBooster,
        gatekeeper,
        dreamer,
        magpieBridge,
        notebook,
        promptCoach,
    });
    if (config.autoStart) {
        dashboard.start(config.port ?? 4318).catch((err) => {
            console.warn('[dsh-evo-dashboard] 本地看板自动启动失败:', err instanceof Error ? err.message : err);
        });
    }
    return ctx.effect(() => {
        if (typeof ctx.provide === 'function')
            ctx.provide('evoDashboard', dashboard);
        if (typeof ctx.set === 'function')
            ctx.set('evoDashboard', dashboard);
        else
            ctx.evoDashboard = dashboard;
        return () => {
            void dashboard.stop();
            if (typeof ctx.set === 'function')
                ctx.set('evoDashboard', undefined);
            else if (ctx.evoDashboard === dashboard)
                delete ctx.evoDashboard;
        };
    });
}
export { EvolutionDashboardServer } from '../dashboard/server.js';
//# sourceMappingURL=dashboard.js.map