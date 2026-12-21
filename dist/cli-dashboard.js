/**
 * 本地 Evolution Lineage 可视化看板 CLI 启动入口
 * 运行：npm run dashboard
 */
import { createEvoRuntime } from './index.js';
async function main() {
    const evoRoot = process.env.DSH_EVO_ROOT ?? '~/.dsh-evo';
    const port = Number.parseInt(process.env.PORT ?? '4318', 10) || 4318;
    const runtime = createEvoRuntime(evoRoot);
    const { url } = await runtime.dashboard.start(port);
    console.log(`DSH-Evo 进化看板已启动：${url}`);
    console.log(`数据目录：${runtime.evoRoot}`);
    const shutdown = async () => {
        await runtime.dashboard.stop();
        runtime.close();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
//# sourceMappingURL=cli-dashboard.js.map