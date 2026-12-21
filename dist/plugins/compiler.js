/**
 * Cordis 插件：L3 Skill-to-Code 确定性插件编译器
 */
import { SkillCompiler } from '../compiler/skill-compiler.js';
import { resolveEvoRoot } from '../types.js';
export const name = 'evo-compiler';
export const inject = ['evoKernel', 'evoSkillLoop'];
export function apply(ctx, config = {}) {
    const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel);
    const skillLoop = (typeof ctx.get === 'function' ? ctx.get('evoSkillLoop') : ctx.evoSkillLoop);
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const compiler = new SkillCompiler(evoRoot, skillLoop, kernel?.guard);
    return ctx.effect(() => {
        if (typeof ctx.provide === 'function')
            ctx.provide('evoCompiler', compiler);
        if (typeof ctx.set === 'function')
            ctx.set('evoCompiler', compiler);
        else
            ctx.evoCompiler = compiler;
        return () => {
            if (typeof ctx.set === 'function')
                ctx.set('evoCompiler', undefined);
            else if (ctx.evoCompiler === compiler)
                delete ctx.evoCompiler;
        };
    });
}
export { SkillCompiler } from '../compiler/skill-compiler.js';
//# sourceMappingURL=compiler.js.map