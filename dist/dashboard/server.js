/**
 * L4 Evolution Lineage 可视化治理看板（零第三方依赖原生 node:http）
 * 仅绑定本地 127.0.0.1，支持查看内核封条、技能血缘、省 Token 统计、一键审批/驳回/回滚与手动巩固。
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as nodePath from 'node:path';
import { MagpieTierBridge } from '../routing/magpie-bridge.js';
function renderDashboardHtml() {
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>DSH-Evo 进化看板</title>
  <style>
    :root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
    body { margin: 0; background: #0f172a; color: #e2e8f0; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 20px 28px; border-bottom: 1px solid #1e293b; background: #0b1120; }
    h1 { margin: 0; font-size: 20px; }
    .badge { padding: 6px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; }
    .ok { background: #064e3b; color: #6ee7b7; }
    .bad { background: #7f1d1d; color: #fca5a5; }
    main { max-width: 1120px; margin: 0 auto; padding: 24px; display: grid; gap: 20px; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px; }
    .card .label { font-size: 13px; color: #94a3b8; margin-bottom: 6px; }
    .card .value { font-size: 28px; font-weight: 700; color: #f8fafc; }
    section { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 18px; }
    h2 { margin: 0 0 12px; font-size: 16px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid #334155; vertical-align: top; }
    th { color: #94a3b8; font-weight: 600; }
    button { border: 0; border-radius: 8px; padding: 6px 10px; cursor: pointer; font-size: 12px; font-weight: 600; margin-right: 6px; }
    .btn-primary { background: #2563eb; color: #fff; }
    .btn-approve { background: #059669; color: #fff; }
    .btn-reject { background: #dc2626; color: #fff; }
    .btn-rollback { background: #d97706; color: #fff; }
    .btn-level { background: #334155; color: #cbd5e1; }
    .btn-level.active { background: #0ea5e9; color: #0f172a; }
    .btn-on { background: #059669; color: #fff; min-width: 78px; }
    .btn-off { background: #475569; color: #cbd5e1; min-width: 78px; }
    .roster-row { display: grid; grid-template-columns: 180px 96px 1fr; gap: 12px; align-items: center; padding: 10px 0; border-bottom: 1px solid #334155; }
    .roster-row:last-child { border-bottom: 0; }
    .roster-select { background: #0f172a; color: #f8fafc; border: 1px solid #475569; border-radius: 8px; padding: 8px 10px; font-size: 13px; width: 100%; box-sizing: border-box; cursor: pointer; }
    .roster-select:disabled { opacity: 0.45; cursor: not-allowed; }
    pre { background: #0f172a; padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 12px; color: #cbd5e1; white-space: pre-wrap; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #334155; font-size: 12px; }
  </style>
</head>
<body>
  <header>
    <h1>DSH-Evo 进化看板（Magpie t2 / t1 / t0 战力放大中心）</h1>
    <div>
      <button id="lv1" class="btn-level" onclick="setAutonomy(1)">1档 保守</button>
      <button id="lv2" class="btn-level" onclick="setAutonomy(2)">2档 顺手托管</button>
      <button id="lv3" class="btn-level" onclick="setAutonomy(3)">3档 全速</button>
      <button class="btn-primary" onclick="runDreamer()">立即整理一次</button>
      <span id="kernelBadge" class="badge ok">检查封条中...</span>
    </div>
  </header>
  <main>
    <div class="cards" id="metricsCards"></div>
    <section>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h2 style="margin:0;">3 岗位排班开关与选人台（想让谁上岗自己选）</h2>
        <div>
          <span id="rosterTip" style="font-size:12px;color:#6ee7b7;margin-right:10px;"></span>
          <button class="btn-level" onclick="refreshGroups()" style="margin-right:6px;">刷新路由组</button>
          <button class="btn-primary" onclick="saveRoster()">保存排班</button>
        </div>
      </div>
      <div id="routingBox" style="font-size:12px;color:#94a3b8;margin-bottom:8px;"></div>
      <div id="rosterPanel">
        <div class="roster-row">
          <div><b>日常干活主力</b><div style="font-size:12px;color:#94a3b8;">95% 日常任务与压缩</div></div>
          <button id="sw-dailyWorker" class="btn-on" onclick="toggleRole('dailyWorker')">已上岗</button>
          <select id="mdl-dailyWorker" class="roster-select"></select>
        </div>
        <div class="roster-row">
          <div><b>2号 红队考官</b><div style="font-size:12px;color:#94a3b8;">异构挑刺把关与降级备援</div></div>
          <button id="sw-auditor" class="btn-on" onclick="toggleRole('auditor')">已上岗</button>
          <select id="mdl-auditor" class="roster-select"></select>
        </div>
        <div class="roster-row">
          <div><b>1号 顶级救场</b><div style="font-size:12px;color:#94a3b8;">卡壳微剂量救急与高危终审</div></div>
          <button id="sw-escalation" class="btn-on" onclick="toggleRole('escalation')">已上岗</button>
          <select id="mdl-escalation" class="roster-select"></select>
        </div>
      </div>
    </section>
    <section>
      <h2>进化提案与一键审批 / 回滚</h2>
      <table>
        <thead><tr><th>提案ID</th><th>层级</th><th>目标</th><th>状态</th><th>说明与审计</th><th>操作</th></tr></thead>
        <tbody id="proposalRows"></tbody>
      </table>
    </section>
    <section>
      <h2>技能手册与血缘追踪</h2>
      <table>
        <thead><tr><th>技能ID</th><th>名称</th><th>版本</th><th>命中次数</th><th>成功率</th><th>来源轨迹</th><th>已编译插件</th></tr></thead>
        <tbody id="skillRows"></tbody>
      </table>
    </section>
    <section>
      <h2>最新《每日进化战报》</h2>
      <pre id="reportBox">暂无战报</pre>
    </section>
  </main>
  <script>
    let currentRoster = null;
    let currentGroups = [];
    const GROUP_LABELS = {
      'group/t2': 'group/t2 — T2 强力与免费（DeepSeek Flash 优先）',
      'group/t1': 'group/t1 — T1 一流（异构主力）',
      'group/t0': 'group/t0 — T0 顶尖（救急/终审）',
      'group/tier-auto': 'group/tier-auto — 三档自动分级',
      'group/pojia': 'group/pojia — POJIA（纯国内免费优先）',
      'group/locmodel': 'group/locmodel — 本地当前模型',
    };
    function esc(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    function renderRoster(roster, models) {
      currentRoster = roster;
      currentGroups = (models && models.length) ? models : currentGroups;
      ['dailyWorker', 'auditor', 'escalation'].forEach(role => {
        const item = roster[role];
        if (!item) return;
        const btn = document.getElementById('sw-' + role);
        const sel = document.getElementById('mdl-' + role);
        btn.className = item.enabled ? 'btn-on' : 'btn-off';
        btn.textContent = item.enabled ? '已上岗' : '已休息';
        const opts = Array.from(new Set([...(currentGroups || []), item.model]));
        sel.innerHTML = opts.map(m =>
          '<option value="'+esc(m)+'">'+esc(GROUP_LABELS[m] || m)+'</option>'
        ).join('');
        sel.value = item.model;
        sel.disabled = !item.enabled;
      });
    }
    function toggleRole(role) {
      if (!currentRoster || !currentRoster[role]) return;
      currentRoster[role].enabled = !currentRoster[role].enabled;
      ['dailyWorker', 'auditor', 'escalation'].forEach(r => {
        const sel = document.getElementById('mdl-' + r);
        if (sel && sel.value) currentRoster[r].model = sel.value;
      });
      renderRoster(currentRoster, currentGroups);
    }
    async function refreshGroups() {
      const rRes = await fetch('/api/routing');
      if (rRes.ok) {
        const rData = await rRes.json();
        const statusText = rData.gatewayReachable ? 'Magpie 网关在线（已同步最新路由组）' : 'Magpie 网关离线（显示内置路由组）';
        document.getElementById('routingBox').textContent = '当前网关：' + rData.roster.gatewayBaseUrl + ' ｜ ' + statusText + '（关掉的岗位彻底不发请求，0 花费）';
        renderRoster(currentRoster || rData.roster, rData.availableModels || []);
      }
    }
    async function saveRoster() {
      if (!currentRoster) return;
      const payload = {
        dailyWorker: { enabled: currentRoster.dailyWorker.enabled, model: document.getElementById('mdl-dailyWorker').value },
        auditor: { enabled: currentRoster.auditor.enabled, model: document.getElementById('mdl-auditor').value },
        escalation: { enabled: currentRoster.escalation.enabled, model: document.getElementById('mdl-escalation').value },
      };
      const res = await fetch('/api/routing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const tip = document.getElementById('rosterTip');
        tip.textContent = '已保存并生效';
        setTimeout(() => { tip.textContent = ''; }, 2500);
        await load();
      }
    }
    async function load() {
      const [res, rRes] = await Promise.all([fetch('/api/overview'), fetch('/api/routing')]);
      const data = await res.json();
      const rData = rRes.ok ? await rRes.json() : null;
      const badge = document.getElementById('kernelBadge');
      badge.className = 'badge ' + (data.kernelIntegrity.valid ? 'ok' : 'bad');
      badge.textContent = data.kernelIntegrity.valid ? '安全封条完好' : '警告：安全封条被改动';
      [1,2,3].forEach(lv => {
        const b = document.getElementById('lv' + lv);
        if (b) b.className = 'btn-level' + (data.autonomyLevel === lv ? ' active' : '');
      });
      if (data.roster) {
        const gwText = rData ? (rData.gatewayReachable ? 'Magpie 网关在线（已同步最新路由组）' : 'Magpie 网关离线（显示内置路由组）') : '';
        document.getElementById('routingBox').textContent = '当前网关：' + data.roster.gatewayBaseUrl + (gwText ? ' ｜ ' + gwText : '') + '（关掉的岗位彻底不发请求，0 花费）';
        renderRoster(data.roster, (rData && rData.availableModels) || data.availableModels || []);
      }
      const m = data.metrics;
      document.getElementById('metricsCards').innerHTML = [
        ['活跃技能手册', m.activeSkills + ' 本'],
        ['已打包小程序', m.compiledPlugins + ' 个'],
        ['疫苗拦坑/修正', m.totalVaccineInterventions + ' 次'],
        ['预估省下 Token', m.estimatedTokensSaved.toLocaleString()],
        ['微剂量借脑次数', m.teacherEscalations + ' 次'],
        ['今日剩余预算', m.budgetRemaining.toLocaleString()],
      ].map(([l,v]) => '<div class="card"><div class="label">'+esc(l)+'</div><div class="value">'+esc(v)+'</div></div>').join('');

      document.getElementById('proposalRows').innerHTML = data.proposals.map(p => {
        const btns = [];
        if (p.lifecycle === 'awaiting_human' || p.lifecycle === 'auditing') {
          btns.push('<button class="btn-approve" onclick="act(\\''+esc(p.proposalId)+'\\',\\'approve\\')">批准</button>');
          btns.push('<button class="btn-reject" onclick="act(\\''+esc(p.proposalId)+'\\',\\'reject\\')">驳回</button>');
        }
        if ((p.lifecycle === 'promoted' || p.lifecycle === 'canary') && p.rollbackPointer) {
          btns.push('<button class="btn-rollback" onclick="act(\\''+esc(p.proposalId)+'\\',\\'rollback\\')">一键撤回</button>');
        }
        const audit = p.auditResult ? ('审稿:'+esc(p.auditResult.reviewerModelId)+'('+esc(p.auditResult.verdict)+')') : '未审计';
        return '<tr><td>'+esc(p.proposalId)+'</td><td><span class="pill">'+esc(p.targetLayer)+'</span></td><td>'+esc(p.targetId)+'</td><td>'+esc(p.lifecycle)+'</td><td>'+esc(p.rationale)+'<br/>'+audit+'</td><td>'+btns.join('')+'</td></tr>';
      }).join('') || '<tr><td colspan="6">暂无提案</td></tr>';

      document.getElementById('skillRows').innerHTML = data.skills.map(s =>
        '<tr><td>'+esc(s.id)+'</td><td>'+esc(s.name)+'</td><td>'+esc(s.version)+'</td><td>'+esc(s.hitCount)+'</td><td>'+Math.round((s.successRate||0)*100)+'%</td><td>'+esc((s.lineageTrajectoryIds||[]).join(', '))+'</td><td>'+esc(s.compiledPluginId||'-')+'</td></tr>'
      ).join('') || '<tr><td colspan="7">暂无技能</td></tr>';

      document.getElementById('reportBox').textContent = data.reports.length ? data.reports[0] : '暂无战报';
    }
    async function act(id, action) {
      await fetch('/api/proposals/' + encodeURIComponent(id) + '/' + action, { method: 'POST' });
      await load();
    }
    async function runDreamer() {
      await fetch('/api/dreamer/run', { method: 'POST' });
      await load();
    }
    async function setAutonomy(level) {
      await fetch('/api/autonomy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level }),
      });
      await load();
    }
    load();
  </script>
</body>
</html>`;
}
export class EvolutionDashboardServer {
    evoRoot;
    kernelLock;
    skillManager;
    vaccine;
    flashBooster;
    gatekeeper;
    dreamer;
    magpieBridge;
    server;
    constructor(evoRoot, opts) {
        this.evoRoot = evoRoot;
        this.kernelLock = opts.kernelLock;
        this.skillManager = opts.skillManager;
        this.vaccine = opts.vaccine;
        this.flashBooster = opts.flashBooster;
        this.gatekeeper = opts.gatekeeper;
        this.dreamer = opts.dreamer;
        this.magpieBridge = opts.magpieBridge ?? new MagpieTierBridge();
    }
    buildOverview() {
        const activeSkills = this.skillManager.listAllActive();
        const archiveDir = this.skillManager.archiveDir;
        const archivedSkills = fs.existsSync(archiveDir)
            ? fs.readdirSync(archiveDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length
            : 0;
        const compiledPlugins = activeSkills.filter((s) => Boolean(s.compiledPluginId)).length;
        const vacStats = this.vaccine.getStats();
        const totalVaccineInterventions = vacStats.totalBlocked + vacStats.totalRewritten;
        // 保守估算累计节省 Token：每次技能命中 ~900 + 每次疫苗拦截/改写 ~600 + 每个编译插件 ~3500
        const skillHits = activeSkills.reduce((sum, s) => sum + s.hitCount, 0);
        const estimatedTokensSaved = skillHits * 900 + totalVaccineInterventions * 600 + compiledPlugins * 3500;
        const budgetProbe = this.flashBooster.consumeEvolutionBudget(0);
        const reportsDir = nodePath.join(this.evoRoot, 'reports');
        const reports = [];
        if (fs.existsSync(reportsDir)) {
            const files = fs
                .readdirSync(reportsDir)
                .filter((f) => f.endsWith('.md'))
                .sort()
                .reverse()
                .slice(0, 5);
            for (const f of files) {
                reports.push(fs.readFileSync(nodePath.join(reportsDir, f), 'utf8'));
            }
        }
        return {
            generatedAt: new Date().toISOString(),
            autonomyLevel: this.gatekeeper.getAutonomyLevel(),
            routing: this.magpieBridge.config,
            roster: this.magpieBridge.getRoster(),
            availableModels: this.magpieBridge.getKnownModels(),
            kernelIntegrity: this.kernelLock.verifyIntegrity(),
            metrics: {
                activeSkills: activeSkills.length,
                archivedSkills,
                compiledPlugins,
                totalVaccineInterventions,
                teacherEscalations: this.flashBooster.teacherEscalations,
                estimatedTokensSaved,
                budgetRemaining: budgetProbe.remaining,
            },
            skills: activeSkills.map((s) => ({
                id: s.id,
                name: s.name,
                version: s.version,
                status: s.status,
                hitCount: s.hitCount,
                successRate: s.successRate,
                lineageTrajectoryIds: s.lineageTrajectoryIds,
                ...(s.compiledPluginId ? { compiledPluginId: s.compiledPluginId } : {}),
            })),
            proposals: this.gatekeeper.listProposals(),
            reports,
        };
    }
    sendJson(res, status, body) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(body));
    }
    async start(port = 0) {
        if (this.server) {
            const addr = this.server.address();
            return { url: `http://127.0.0.1:${addr.port}`, port: addr.port };
        }
        const server = http.createServer((req, res) => {
            try {
                const url = new URL(req.url ?? '/', 'http://127.0.0.1');
                const method = req.method ?? 'GET';
                if (method === 'GET' && url.pathname === '/') {
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    res.end(renderDashboardHtml());
                    return;
                }
                if (method === 'GET' && url.pathname === '/api/overview') {
                    this.sendJson(res, 200, this.buildOverview());
                    return;
                }
                const actionMatch = /^\/api\/proposals\/([^/]+)\/(approve|reject|rollback)$/.exec(url.pathname);
                if (method === 'POST' && actionMatch) {
                    const proposalId = decodeURIComponent(actionMatch[1] ?? '');
                    const action = actionMatch[2];
                    if (action === 'approve') {
                        const updated = this.gatekeeper.approveProposalByHuman(proposalId);
                        this.sendJson(res, 200, updated);
                        return;
                    }
                    if (action === 'reject') {
                        const updated = this.gatekeeper.rejectProposalByHuman(proposalId);
                        this.sendJson(res, 200, updated);
                        return;
                    }
                    if (action === 'rollback') {
                        const updated = this.gatekeeper.rollback(proposalId, '看板手动一键回滚');
                        this.sendJson(res, 200, updated);
                        return;
                    }
                }
                if (method === 'GET' && url.pathname === '/api/routing') {
                    this.magpieBridge
                        .listAvailableModels()
                        .then(({ models, gatewayReachable }) => {
                        this.sendJson(res, 200, {
                            roster: this.magpieBridge.getRoster(),
                            routing: this.magpieBridge.config,
                            availableModels: models,
                            gatewayReachable,
                        });
                    })
                        .catch((e) => {
                        this.sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
                    });
                    return;
                }
                if (method === 'POST' && url.pathname === '/api/routing') {
                    let body = '';
                    req.on('data', (chunk) => {
                        body += String(chunk);
                    });
                    req.on('end', () => {
                        try {
                            const parsed = JSON.parse(body || '{}');
                            const roster = this.magpieBridge.updateRoster(parsed);
                            this.sendJson(res, 200, {
                                roster,
                                routing: this.magpieBridge.config,
                            });
                        }
                        catch (e) {
                            this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
                        }
                    });
                    return;
                }
                if (method === 'POST' && url.pathname === '/api/autonomy') {
                    let body = '';
                    req.on('data', (chunk) => {
                        body += String(chunk);
                    });
                    req.on('end', () => {
                        try {
                            const parsed = JSON.parse(body || '{}');
                            if (parsed.level !== 1 && parsed.level !== 2 && parsed.level !== 3) {
                                this.sendJson(res, 400, { error: 'level 必须是 1 / 2 / 3' });
                                return;
                            }
                            const level = this.gatekeeper.setAutonomyLevel(parsed.level);
                            this.sendJson(res, 200, { autonomyLevel: level });
                        }
                        catch (e) {
                            this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
                        }
                    });
                    return;
                }
                if (method === 'POST' && url.pathname === '/api/dreamer/run') {
                    if (!this.dreamer) {
                        this.sendJson(res, 404, { error: 'Dreamer 未挂载' });
                        return;
                    }
                    const result = this.dreamer.runConsolidation({ dryRun: false });
                    this.sendJson(res, 200, result);
                    return;
                }
                this.sendJson(res, 404, { error: 'Not Found' });
            }
            catch (err) {
                this.sendJson(res, 400, {
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        });
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, '127.0.0.1', () => resolve());
        });
        this.server = server;
        const addr = server.address();
        return { url: `http://127.0.0.1:${addr.port}`, port: addr.port };
    }
    async stop() {
        if (!this.server)
            return;
        const s = this.server;
        this.server = undefined;
        await new Promise((resolve, reject) => {
            s.close((err) => (err ? reject(err) : resolve()));
        });
    }
}
//# sourceMappingURL=server.js.map