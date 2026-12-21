# dsh-evo-bundle（DeepSeek Harness 进化工程 P1–P4 完整版）

面向 **DeepSeek Harness (`dsh`)** 的外部 Cordis 组合包，围绕 **`DeepSeek-V4.1-Flash` 弱模型优先与极端省钱** 目标完整落地 P1–P4 四阶段能力（共 13 个可逆插件）：

- **L0 不可变安全内核（`evo-kernel`）**：强制密钥脱敏管道（`SecretRedactor`）与 `kernel/` 目录防穿越只读守卫（`ImmutableKernelGuard`）。
- **L1 轨迹存储（`evo-trajectory`）**：Append-Only JSONL 按日分片 + `node:sqlite` FTS5 索引 + 会话分叉（`fork`）。
- **L2 渐进披露技能闭环（`evo-skill-loop`）**：兼容 `agentskills.io` 的 `SKILL.md`、`sopMode: 'strict_steps'`、摘要预算截断（默认 ≤ 600 Token）、按需加载记录 `skill/loaded`、最小增量 Patch、零 LLM 聚类沉淀。
- **L2 分层记忆与用户画像（`evo-memory-tiers` / `evo-user-model`）**：基于 Node 内置 `node:sqlite` FTS5（含中文子串回退检索）的情景记忆、脱敏长期事实与用户纠错偏好。
- **L2 弱模型战力放大器（`evo-flash-booster`）**：零 Token 动态工具裁剪（≤ 8 个）、日志裁切保留报错锚点（≤ 60 行）、三段式 Prefix Cache 冻结哈希、外部 `task_state.json` 状态机（≤ 120 Token）、僵局熔断与 ≤ 500 Token 微剂量借脑自动切回 Flash、每日进化预算硬闸门。
- **L3 隐式遥测采集（`evo-telemetry`）**：零 LLM 采集打断/重发/报错聚类与脱敏 `git diff` 纠错回流。
- **L2 失败疫苗（`evo-vaccine`）**：`tools/before-execute` Pre-Tool Hook，支持 `warn`、`block` 与 `rewrite`（原地修正省重试 Token），累计 3 次误报自动禁用。
- **L3 Skill-to-Code 编译器（`evo-compiler`）**：将高频 `strict_steps` 技能编译为可动态加载/卸载的确定性 Cordis 插件（`plugin.toml` / `index.ts` / `index.mjs` / `test.spec.ts`）。
- **L0/L3 安全进化闸门（`evo-gatekeeper`）**：`kernel/` SHA-256 防篡改锁死、Shadow Replay 模拟考门禁、Canary 灰度连续打断秒级熔断与快照回滚。
- **L3 夜间巩固与 Skill GC（`evo-dreamer`）**：预算硬限流、归档过期废手册、去重合并相似技能、失败聚类生成疫苗提案，并自动生成中文《进化战报》。
- **L3 强制异构红队审计 & 元优化器（`evo-meta-optimizer`）**：严禁同一模型自审（`HomogeneousAuditError`）；基于复用率/误报率/借脑次数生成 `L3_meta` 策略调优提案，强制人工审批后生效并支持快照回滚。
- **L4 本地可视化进化看板（`evo-dashboard`）**：零依赖原生 HTTP 看板，展示安全封条、省 Token 统计、技能血缘、一键审批/驳回/回滚与《每日进化战报》。

## 启动本地进化看板

```powershell
npm run build
npm run dashboard
```
默认打开 `http://127.0.0.1:4318`（可通过环境变量 `PORT` 与 `DSH_EVO_ROOT` 自定义）。

## Magpie 路由组岗位分工（默认直连 `http://127.0.0.1:3425/v1`）

| 岗位 | 路由组 | 作用 |
| :--- | :--- | :--- |
| 日常干活 / 后台压缩 | `group/t2` | 免费池优先，主力 DeepSeek V4.1 Flash |
| 2 号红队考官 / 降级外援 | `group/t1` | 一流异构模型（与 DeepSeek 不同源） |
| 1 号顶级救场 / 高风险终审 | `group/t0` | 顶尖模型，仅在 Flash 连续卡壳 2 次或元策略终审时微剂量介入 |

## 三档放权开关（默认 2 档：顺手托管）

- **1 档（保守请示）**：高风险变更必须停在 `awaiting_human` 等人工批准。
- **2 档（顺手托管 · 默认）**：模拟考 + 静态红队通过后自动进灰度/带快照生效，不顺手直接打断或在看板点 **一键撤回**。
- **3 档（全速递归）**：放开自动进化与快速晋级，L0 封条与静态红队依然 100% 强制拦截。

## 目录结构

```text
src/
  types.ts
  index.ts
  cli-dashboard.ts
  kernel/             # L0 强制脱敏、只读守卫与 SHA-256 封条
  trajectory/         # L1 Append-Only 轨迹存储与 FTS5 索引
  skill-loop/         # L2 渐进披露 SKILL.md 闭环
  memory/             # L2 FTS5 分层记忆与用户画像
  flash-booster/      # L2 弱模型战力放大、状态机与微剂量借脑
  telemetry/          # L3 隐式遥测与 git diff 回流
  vaccine/            # L2 失败疫苗 warn / block / rewrite
  compiler/           # L3 Skill-to-Code 确定性插件编译
  gatekeeper/         # L3 模拟考、异构审计、灰度熔断与三档放权
  dreamer/            # L3 夜间巩固、Skill GC 与战报
  meta/               # L3 元优化器
  routing/            # Magpie 统一网关 t2/t1/t0 排班开关桥接
  dashboard/          # L4 本地零依赖可视化看板
  plugins/            # 13 个标准 Cordis 插件入口
dist/                 # 预编译产物（随仓库提交，DSH 直装开箱即用）
cordis.patch.yml      # DSH 组合包清单
tests/                # P1–P4.5 全量验收测试（31 条）
```

## 本地验证

需要 Node.js >= 22.5（本机已验证 Node.js v26.15.1 内置 `node:sqlite` 与 FTS5）：

```powershell
npm install
npm run typecheck
npm run build
npm test
```

## 从 GitHub 安装到 DeepSeek Harness（推荐）

本仓库已包含预编译 `dist/` 产物与原生侧边栏 `client.js`，DSH 安装时无需运行构建脚本。

1. **添加到「插件 → 发现」标签页（推荐，以后可一键更新）**：
   在 DSH 桌面版打开 **插件 → 发现**，点左上角插件源下拉菜单 → **管理索引源…**，添加：
   ```text
   https://raw.githubusercontent.com/rocklee725/deepseek-harness-evo/main/index.json
   ```
   添加后就能在「发现」页直接搜索、安装和一键更新 **DSH-Evo 进化中心**。
2. **或直接在「插件 → 已安装 → 添加插件」粘贴 GitHub 地址**：
   ```text
   https://github.com/rocklee725/deepseek-harness-evo.git#<40位提交SHA>
   ```
3. 启用后，左侧导航栏（`插件 / 创作 / 自动化任务` 同级）会出现 **「进化中心」**，点击即可使用全新暗色操作台。

所有运行时数据默认保存在独立的 `~/.dsh-evo/` 目录下，不会污染你的业务仓库。

## 后续更新流程

1. 修改 `src/` 代码后运行校验与编译：
   ```powershell
   npm run typecheck
   npm run build
   npm test
   ```
2. 连同最新 `dist/` 一起提交并推送到 GitHub：
   ```powershell
   git add -A
   git commit -m "feat: 你的更新说明"
   git push origin main
   ```
3. 在 DSH 的「插件」页点击更新，或使用最新 40 位 SHA 重新安装即可生效。
