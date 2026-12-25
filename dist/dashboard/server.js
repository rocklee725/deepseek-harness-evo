/**
 * L4 Evolution Lineage 可视化治理看板（零第三方依赖原生 node:http）
 * - 仅绑定本地 127.0.0.1，完整支持 CORS 供 DSH 桌面端左侧栏「进化中心」直连调用
 * - 端口已被占用（EADDRINUSE）时温和复用已运行实例，避免插件启用失败
 * - UI 采用 DSH 桌面端同款哑光深炭黑设计体系（12列 Bento + 滑动开关 + 纯下拉选人 + 三标签页）
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as nodePath from 'node:path';
import { EvoNotebookStore } from '../memory/notebook.js';
import { readLiveStats } from '../plugins/live-bridge.js';
import { PromptCoach } from '../prompt-coach/coach.js';
import { MagpieTierBridge } from '../routing/magpie-bridge.js';
export const PLUGIN_ID = 'dsh-evo-bundle';
export const ROUTE_PREFIX = '/api/dsh-evo';
export const CLIENT_HEADER = 'x-dsh-plugin-client';
const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
function getHeaderString(req, name) {
    const val = req.headers[name.toLowerCase()];
    if (typeof val === 'string')
        return val.trim();
    if (Array.isArray(val) && typeof val[0] === 'string')
        return val[0].trim();
    return '';
}
function timingSafeEqualStr(a, b) {
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    if (ba.length !== bb.length)
        return false;
    return crypto.timingSafeEqual(ba, bb);
}
export function validateIncomingRequest(req, opts) {
    const host = getHeaderString(req, 'host');
    if (!host || !LOOPBACK_HOST_RE.test(host)) {
        return { ok: false, status: 403, error: 'Forbidden: 非本机 loopback Host' };
    }
    const secFetchSite = getHeaderString(req, 'sec-fetch-site').toLowerCase();
    if (secFetchSite === 'cross-site') {
        return { ok: false, status: 403, error: 'Forbidden: 拒绝跨站请求 (Sec-Fetch-Site: cross-site)' };
    }
    const origin = getHeaderString(req, 'origin');
    if (origin) {
        let originHost = '';
        try {
            originHost = new URL(origin).host;
        }
        catch {
            return { ok: false, status: 403, error: 'Forbidden: 非法的 Origin 请求头' };
        }
        if (originHost.toLowerCase() !== host.toLowerCase()) {
            return { ok: false, status: 403, error: 'Forbidden: Origin 与 Host 不同源' };
        }
    }
    if (opts.bearerToken) {
        const auth = getHeaderString(req, 'authorization');
        const expected = `Bearer ${opts.bearerToken}`;
        if (!auth || !timingSafeEqualStr(auth, expected)) {
            return { ok: false, status: 401, error: 'Unauthorized: 缺少或无效的 Bearer Token' };
        }
    }
    if (opts.requireClientHeader) {
        const clientId = getHeaderString(req, CLIENT_HEADER);
        if (clientId !== PLUGIN_ID) {
            return { ok: false, status: 403, error: `Forbidden: 缺少有效的 ${CLIENT_HEADER} 请求头` };
        }
    }
    return { ok: true };
}
function renderDashboardHtml() {
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>DSH-Evo 进化看板</title>
  <style>
    .dsh-evo-root {
      --dsh-evo-bg: #0d0e11;
      --dsh-evo-surface: #131418;
      --dsh-evo-card: #181a20;
      --dsh-evo-line: rgba(255, 255, 255, 0.08);
      --dsh-evo-line-strong: rgba(255, 255, 255, 0.14);
      --dsh-evo-hover: rgba(255, 255, 255, 0.05);
      --dsh-evo-text: #f3f4f6;
      --dsh-evo-secondary: #9ca3af;
      --dsh-evo-muted: #6b7280;
      --dsh-evo-success: #10b981;
      --dsh-evo-warning: #f59e0b;
      --dsh-evo-danger: #ef4444;
      --dsh-evo-accent: #3b82f6;
      --dsh-evo-radius: 12px;
      --dsh-evo-control-radius: 8px;
      color-scheme: dark;
      min-height: 100vh;
      background: var(--dsh-evo-bg);
      color: var(--dsh-evo-text);
      font: 400 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    html, body { margin: 0; padding: 0; background: #0d0e11; }
    .dsh-evo-root *, .dsh-evo-root *::before, .dsh-evo-root *::after { box-sizing: border-box; }
    .dsh-evo-shell { max-width: 1160px; margin: 0 auto; padding: 24px 28px 40px; display: grid; gap: 20px; }
    .dsh-evo-header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 14px; padding-bottom: 18px; border-bottom: 1px solid var(--dsh-evo-line); }
    .dsh-evo-title-group { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .dsh-evo-title { margin: 0; font-size: 21px; font-weight: 650; letter-spacing: -0.01em; color: var(--dsh-evo-text); }
    .dsh-evo-subtitle { font-size: 12px; color: var(--dsh-evo-muted); margin-top: 2px; }
    .dsh-evo-seal { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border: 1px solid var(--dsh-evo-line); border-radius: 999px; background: var(--dsh-evo-surface); font-size: 12px; color: var(--dsh-evo-secondary); white-space: nowrap; }
    .dsh-evo-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
    .dsh-evo-dot.ok { background: var(--dsh-evo-success); }
    .dsh-evo-dot.bad { background: var(--dsh-evo-danger); }
    .dsh-evo-dot.off { background: var(--dsh-evo-muted); }
    .dsh-evo-header-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
    .dsh-evo-segmented { display: inline-flex; gap: 2px; padding: 3px; border: 1px solid var(--dsh-evo-line); border-radius: var(--dsh-evo-control-radius); background: var(--dsh-evo-surface); }
    .dsh-evo-seg-btn { border: 1px solid transparent; background: transparent; color: var(--dsh-evo-secondary); padding: 5px 12px; border-radius: 6px; font-size: 12.5px; font-weight: 500; cursor: pointer; white-space: nowrap; transition: background .15s, color .15s; }
    .dsh-evo-seg-btn:hover { background: var(--dsh-evo-hover); color: var(--dsh-evo-text); }
    .dsh-evo-seg-btn.active { background: var(--dsh-evo-card); border-color: var(--dsh-evo-line-strong); color: var(--dsh-evo-text); font-weight: 650; }
    .dsh-evo-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 6px 13px; border-radius: var(--dsh-evo-control-radius); border: 1px solid var(--dsh-evo-line); background: var(--dsh-evo-card); color: var(--dsh-evo-text); font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: border-color .15s, background .15s; }
    .dsh-evo-btn:hover:not(:disabled) { border-color: var(--dsh-evo-line-strong); background: #1f2229; }
    .dsh-evo-btn.primary { background: var(--dsh-evo-text); color: #0d0e11; border-color: transparent; }
    .dsh-evo-btn.primary:hover:not(:disabled) { background: #e5e7eb; }
    .dsh-evo-btn.approve { background: rgba(16,185,129,0.14); color: #34d399; border-color: rgba(16,185,129,0.3); min-height: 28px; padding: 4px 10px; }
    .dsh-evo-btn.reject { background: rgba(239,68,68,0.12); color: #f87171; border-color: rgba(239,68,68,0.28); min-height: 28px; padding: 4px 10px; }
    .dsh-evo-btn.rollback { background: rgba(245,158,11,0.14); color: #fbbf24; border-color: rgba(245,158,11,0.32); min-height: 28px; padding: 4px 10px; }
    .dsh-evo-bento { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 12px; }
    .dsh-evo-metric { background: var(--dsh-evo-card); border: 1px solid var(--dsh-evo-line); border-radius: var(--dsh-evo-radius); padding: 16px 18px; display: flex; flex-direction: column; justify-content: space-between; min-height: 92px; }
    .dsh-evo-metric.primary { grid-column: span 6; background: linear-gradient(180deg, #1a1d24 0%, #16181e 100%); min-height: 108px; }
    .dsh-evo-metric.secondary { grid-column: span 3; }
    .dsh-evo-metric-label { font-size: 12.5px; color: var(--dsh-evo-secondary); }
    .dsh-evo-metric-value { font-size: 28px; font-weight: 700; letter-spacing: -0.02em; color: var(--dsh-evo-text); margin-top: 6px; font-variant-numeric: tabular-nums; }
    .dsh-evo-metric.primary .dsh-evo-metric-value { font-size: 34px; }
    .dsh-evo-metric-sub { font-size: 11.5px; color: var(--dsh-evo-muted); margin-top: 4px; }
    .dsh-evo-panel { background: var(--dsh-evo-card); border: 1px solid var(--dsh-evo-line); border-radius: var(--dsh-evo-radius); padding: 18px 20px; }
    .dsh-evo-section-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin-bottom: 14px; }
    .dsh-evo-section-title { margin: 0; font-size: 15px; font-weight: 650; color: var(--dsh-evo-text); }
    .dsh-evo-roster-meta { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--dsh-evo-secondary); }
    .dsh-evo-roster-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .dsh-evo-role-card { background: var(--dsh-evo-surface); border: 1px solid var(--dsh-evo-line); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 12px; transition: border-color .15s, opacity .15s; }
    .dsh-evo-role-card.off { opacity: 0.62; }
    .dsh-evo-role-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
    .dsh-evo-role-name { font-size: 13.5px; font-weight: 650; color: var(--dsh-evo-text); }
    .dsh-evo-role-desc { font-size: 12px; color: var(--dsh-evo-muted); margin-top: 2px; }
    .dsh-evo-switch { position: relative; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 12px; color: var(--dsh-evo-secondary); white-space: nowrap; }
    .dsh-evo-switch-btn { position: relative; width: 36px; height: 20px; border-radius: 999px; border: 1px solid var(--dsh-evo-line-strong); background: #262933; padding: 0; cursor: pointer; transition: background .18s, border-color .18s; }
    .dsh-evo-switch-btn::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #9ca3af; transition: transform .18s, background .18s; }
    .dsh-evo-switch-btn.on { background: rgba(16,185,129,0.22); border-color: rgba(16,185,129,0.65); }
    .dsh-evo-switch-btn.on::after { transform: translateX(16px); background: var(--dsh-evo-success); }
    .dsh-evo-select { width: 100%; height: 34px; border-radius: 8px; border: 1px solid var(--dsh-evo-line-strong); background: var(--dsh-evo-bg); color: var(--dsh-evo-text); padding: 0 10px; font-size: 12.5px; cursor: pointer; }
    .dsh-evo-select:disabled { opacity: 0.45; cursor: not-allowed; }
    .dsh-evo-roster-foot { display: flex; align-items: center; justify-content: flex-end; gap: 10px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--dsh-evo-line); flex-wrap: wrap; }
    .dsh-evo-status-msg { font-size: 12px; color: var(--dsh-evo-success); margin-right: auto; }
    .dsh-evo-tabs { display: inline-flex; gap: 2px; padding: 3px; border: 1px solid var(--dsh-evo-line); border-radius: 9px; background: var(--dsh-evo-surface); margin-bottom: 14px; overflow-x: auto; max-width: 100%; }
    .dsh-evo-tab { border: 1px solid transparent; background: transparent; color: var(--dsh-evo-secondary); padding: 6px 14px; border-radius: 6px; font-size: 13px; font-weight: 500; cursor: pointer; white-space: nowrap; }
    .dsh-evo-tab:hover { color: var(--dsh-evo-text); background: var(--dsh-evo-hover); }
    .dsh-evo-tab.active { background: var(--dsh-evo-card); border-color: var(--dsh-evo-line-strong); color: var(--dsh-evo-text); font-weight: 650; }
    .dsh-evo-table-wrap { overflow-x: auto; }
    .dsh-evo-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .dsh-evo-table th { text-align: left; padding: 10px 10px; font-size: 12px; font-weight: 600; color: var(--dsh-evo-muted); border-bottom: 1px solid var(--dsh-evo-line); white-space: nowrap; }
    .dsh-evo-table td { padding: 12px 10px; border-bottom: 1px solid var(--dsh-evo-line); vertical-align: top; color: var(--dsh-evo-text); }
    .dsh-evo-table tr:last-child td { border-bottom: 0; }
    .dsh-evo-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--dsh-evo-line); background: var(--dsh-evo-surface); color: var(--dsh-evo-secondary); font-size: 11.5px; white-space: nowrap; }
    .dsh-evo-empty { padding: 34px 16px; text-align: center; color: var(--dsh-evo-muted); font-size: 13px; }
    .dsh-evo-report { margin: 0; padding: 16px; border-radius: 10px; border: 1px solid var(--dsh-evo-line); background: var(--dsh-evo-bg); color: #d1d5db; font: 400 12.5px/1.7 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; max-height: 420px; overflow: auto; }
    .dsh-evo-mem-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
    .dsh-evo-mem-card { background: var(--dsh-evo-surface); border: 1px solid var(--dsh-evo-line); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
    .dsh-evo-mem-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .dsh-evo-mem-count { font-size: 12px; color: var(--dsh-evo-muted); font-variant-numeric: tabular-nums; }
    .dsh-evo-textarea { width: 100%; min-height: 220px; resize: vertical; border-radius: 8px; border: 1px solid var(--dsh-evo-line-strong); background: var(--dsh-evo-bg); color: var(--dsh-evo-text); padding: 10px 12px; font: 400 13px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .dsh-evo-coach-stack { display: grid; gap: 12px; }
    .dsh-evo-coach-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .dsh-evo-coach-q { background: var(--dsh-evo-surface); border: 1px solid var(--dsh-evo-line); border-radius: 10px; padding: 12px 14px; display: grid; gap: 8px; }
    .dsh-evo-coach-opts { display: flex; flex-wrap: wrap; gap: 8px; }
    .dsh-evo-opt-btn { border: 1px solid var(--dsh-evo-line-strong); background: var(--dsh-evo-bg); color: var(--dsh-evo-secondary); padding: 6px 12px; border-radius: 999px; font-size: 12.5px; cursor: pointer; transition: border-color .15s, background .15s, color .15s; }
    .dsh-evo-opt-btn:hover { color: var(--dsh-evo-text); border-color: var(--dsh-evo-accent); }
    .dsh-evo-opt-btn.selected { background: rgba(59,130,246,0.18); border-color: var(--dsh-evo-accent); color: var(--dsh-evo-text); font-weight: 600; }
    .dsh-evo-checklist { margin: 0; padding-left: 18px; color: var(--dsh-evo-secondary); font-size: 12.5px; display: grid; gap: 4px; }
    .dsh-evo-alert { padding: 10px 14px; border-radius: 9px; border: 1px solid rgba(245,158,11,0.45); background: rgba(245,158,11,0.12); color: #fcd34d; font-size: 13px; line-height: 1.5; }
    @media (max-width: 900px) {
      .dsh-evo-metric.secondary { grid-column: span 6; }
      .dsh-evo-roster-grid, .dsh-evo-mem-grid { grid-template-columns: 1fr; }
    }
    @media (max-width: 600px) {
      .dsh-evo-shell { padding: 16px; }
      .dsh-evo-metric.primary, .dsh-evo-metric.secondary { grid-column: span 12; }
    }
  </style>
</head>
<body>
  <div class="dsh-evo-root">
    <div class="dsh-evo-shell">
      <header class="dsh-evo-header">
        <div>
          <div class="dsh-evo-title-group">
            <h1 class="dsh-evo-title">DSH-Evo 进化看板</h1>
            <span id="kernelBadge" class="dsh-evo-seal"><span class="dsh-evo-dot ok"></span>检查封条中…</span>
          </div>
          <div class="dsh-evo-subtitle">弱模型战力放大 · Magpie 路由排班 · 越用越省 Token</div>
        </div>
        <div class="dsh-evo-header-actions">
          <div class="dsh-evo-segmented" role="group" aria-label="进化放权档位">
            <button id="lv1" class="dsh-evo-seg-btn" onclick="setAutonomy(1)">1档 保守</button>
            <button id="lv2" class="dsh-evo-seg-btn" onclick="setAutonomy(2)">2档 顺手托管</button>
            <button id="lv3" class="dsh-evo-seg-btn" onclick="setAutonomy(3)">3档 全速</button>
          </div>
          <button id="dreamerBtn" class="dsh-evo-btn" onclick="runDreamer()">立即整理</button>
        </div>
      </header>

      <div class="dsh-evo-bento" id="metricsCards"></div>

      <section class="dsh-evo-panel">
        <div class="dsh-evo-section-head">
          <h2 class="dsh-evo-section-title">3 岗位排班开关与选人台</h2>
          <div class="dsh-evo-roster-meta">
            <span id="gwDot" class="dsh-evo-dot off"></span>
            <span id="routingBox">正在同步 Magpie 路由组…</span>
          </div>
        </div>
        <div class="dsh-evo-roster-grid">
          <div id="card-dailyWorker" class="dsh-evo-role-card">
            <div class="dsh-evo-role-top">
              <div>
                <div class="dsh-evo-role-name">日常干活主力</div>
                <div class="dsh-evo-role-desc">95% 日常任务与压缩</div>
              </div>
              <div class="dsh-evo-switch" onclick="toggleRole('dailyWorker')">
                <span id="txt-dailyWorker">已上岗</span>
                <button type="button" role="switch" id="sw-dailyWorker" class="dsh-evo-switch-btn on" aria-checked="true" aria-label="启用日常干活主力"></button>
              </div>
            </div>
            <select id="mdl-dailyWorker" class="dsh-evo-select" aria-label="日常干活主力路由组"></select>
          </div>

          <div id="card-auditor" class="dsh-evo-role-card">
            <div class="dsh-evo-role-top">
              <div>
                <div class="dsh-evo-role-name">2号 红队考官</div>
                <div class="dsh-evo-role-desc">异构挑刺把关与降级备援</div>
              </div>
              <div class="dsh-evo-switch" onclick="toggleRole('auditor')">
                <span id="txt-auditor">已上岗</span>
                <button type="button" role="switch" id="sw-auditor" class="dsh-evo-switch-btn on" aria-checked="true" aria-label="启用2号红队考官"></button>
              </div>
            </div>
            <select id="mdl-auditor" class="dsh-evo-select" aria-label="2号红队考官路由组"></select>
          </div>

          <div id="card-escalation" class="dsh-evo-role-card">
            <div class="dsh-evo-role-top">
              <div>
                <div class="dsh-evo-role-name">1号 顶级救场</div>
                <div class="dsh-evo-role-desc">卡壳微剂量救急与高危终审</div>
              </div>
              <div class="dsh-evo-switch" onclick="toggleRole('escalation')">
                <span id="txt-escalation">已上岗</span>
                <button type="button" role="switch" id="sw-escalation" class="dsh-evo-switch-btn on" aria-checked="true" aria-label="启用1号顶级救场"></button>
              </div>
            </div>
            <select id="mdl-escalation" class="dsh-evo-select" aria-label="1号顶级救场路由组"></select>
          </div>
        </div>
        <div class="dsh-evo-role-card" id="card-coachRole" style="margin-top:12px;">
          <div class="dsh-evo-role-top" style="align-items:center;flex-wrap:wrap;gap:12px;">
            <div style="min-width:220px;flex:1;">
              <div class="dsh-evo-role-name">随身辅助大脑（平时对话自动生效）</div>
              <div class="dsh-evo-role-desc">打开后，平时聊天自动覆盖「理清需求 → 强脑出清单 → 报错纠偏 → 交作业验收」全流程；关掉即卸载工具（0 花费）</div>
            </div>
            <div style="min-width:220px;flex:1;">
              <div class="dsh-evo-role-desc" style="margin-bottom:4px;">主选辅助大脑路由组</div>
              <select id="mdl-coach" class="dsh-evo-select" aria-label="随身辅助大脑路由组" onchange="saveCoachConfig({ model: this.value })"></select>
            </div>
            <div style="min-width:220px;flex:1;">
              <div class="dsh-evo-role-desc" style="margin-bottom:4px;">拒答/失败时自动切备用组</div>
              <select id="mdl-coachFallback" class="dsh-evo-select" aria-label="随身辅助大脑备用路由组" onchange="saveCoachConfig({ fallbackModel: this.value })"></select>
            </div>
            <div class="dsh-evo-switch" onclick="toggleCoachEnabled()">
              <span id="txt-coach">已上岗</span>
              <button type="button" role="switch" id="sw-coach" class="dsh-evo-switch-btn on" aria-checked="true" aria-label="启用随身辅助大脑"></button>
            </div>
          </div>
        </div>
        <div class="dsh-evo-roster-foot">
          <span id="rosterTip" class="dsh-evo-status-msg" role="status"></span>
          <button class="dsh-evo-btn" onclick="refreshGroups()">刷新路由组</button>
          <button class="dsh-evo-btn primary" onclick="saveRoster()">保存排班</button>
        </div>
      </section>

      <section class="dsh-evo-panel">
        <div class="dsh-evo-tabs" role="tablist">
          <button id="tab-proposals" class="dsh-evo-tab active" role="tab" aria-selected="true" onclick="switchTab('proposals')">进化提案与审批</button>
          <button id="tab-skills" class="dsh-evo-tab" role="tab" aria-selected="false" onclick="switchTab('skills')">技能手册与血缘</button>
          <button id="tab-reports" class="dsh-evo-tab" role="tab" aria-selected="false" onclick="switchTab('reports')">每日进化战报</button>
          <button id="tab-memory" class="dsh-evo-tab" role="tab" aria-selected="false" onclick="switchTab('memory')">记忆本（USER / 项目）</button>
          <button id="tab-coach" class="dsh-evo-tab" role="tab" aria-selected="false" onclick="switchTab('coach')">提示词 / 需求助手</button>
        </div>

        <div id="pane-proposals" role="tabpanel">
          <div class="dsh-evo-table-wrap">
            <table class="dsh-evo-table">
              <thead><tr><th>提案</th><th>层级</th><th>目标</th><th>状态</th><th>说明与审计</th><th>操作</th></tr></thead>
              <tbody id="proposalRows"></tbody>
            </table>
          </div>
        </div>

        <div id="pane-skills" role="tabpanel" hidden>
          <div class="dsh-evo-table-wrap">
            <table class="dsh-evo-table">
              <thead><tr><th>技能ID</th><th>名称</th><th>版本</th><th>命中</th><th>成功率</th><th>来源轨迹</th><th>已编译插件</th></tr></thead>
              <tbody id="skillRows"></tbody>
            </table>
          </div>
        </div>

        <div id="pane-reports" role="tabpanel" hidden>
          <pre id="reportBox" class="dsh-evo-report">今日战报尚未生成，点击右上角「立即整理」即可生成。</pre>
        </div>

        <div id="pane-memory" role="tabpanel" hidden>
          <div class="dsh-evo-mem-grid">
            <div class="dsh-evo-mem-card">
              <div class="dsh-evo-mem-bar">
                <div>
                  <div class="dsh-evo-role-name">全局用户记忆（USER.md）</div>
                  <div class="dsh-evo-role-desc">跨项目通用习惯与硬约束，自动脱敏</div>
                </div>
                <span id="userMemCount" class="dsh-evo-mem-count">0 / 1500 字</span>
              </div>
              <textarea id="userMemBox" class="dsh-evo-textarea" placeholder="例如：- 回答全程使用简体中文&#10;- 默认用 PowerShell 5.1 语法"></textarea>
              <div class="dsh-evo-mem-bar">
                <span id="userMemTip" class="dsh-evo-status-msg"></span>
                <button class="dsh-evo-btn primary" onclick="saveUserMemory()">保存全局记忆</button>
              </div>
            </div>

            <div class="dsh-evo-mem-card">
              <div class="dsh-evo-mem-bar">
                <div>
                  <div class="dsh-evo-role-name">项目隔离记忆（MEMORY.md）</div>
                  <div class="dsh-evo-role-desc">不同项目分开记录，避免串台</div>
                </div>
                <span id="projMemCount" class="dsh-evo-mem-count">0 / 2400 字</span>
              </div>
              <div class="dsh-evo-mem-bar">
                <select id="projMemSelect" class="dsh-evo-select" style="flex:1;" aria-label="选择项目记忆本" onchange="loadMemory(this.value)"></select>
                <button class="dsh-evo-btn" onclick="createProjectMemory()">新建项目</button>
              </div>
              <textarea id="projMemBox" class="dsh-evo-textarea" placeholder="先选择或新建一个项目，再记录该项目专属约定。"></textarea>
              <div class="dsh-evo-mem-bar">
                <span id="projMemTip" class="dsh-evo-status-msg"></span>
                <button class="dsh-evo-btn primary" onclick="saveProjectMemory()">保存项目记忆</button>
              </div>
            </div>
          </div>
        </div>

        <div id="pane-coach" role="tabpanel" hidden>
          <div class="dsh-evo-coach-stack">
            <div class="dsh-evo-coach-bar" style="justify-content:space-between;">
              <div class="dsh-evo-role-desc" id="coachModeHint">开启后在平时对话中自动生效，不用切换本页；这里可随时试跑或微调。</div>
              <div class="dsh-evo-switch" onclick="toggleCoachEnabled()">
                <span id="txt-coach-tab">已上岗</span>
                <button type="button" role="switch" id="sw-coach-tab" class="dsh-evo-switch-btn on" aria-checked="true" aria-label="切换随身辅助大脑开关"></button>
              </div>
            </div>
            <div class="dsh-evo-coach-bar">
              <div style="flex:1;min-width:220px;">
                <div class="dsh-evo-role-desc" style="margin-bottom:4px;">选择辅助大脑（Magpie 路由组，切换即记住）</div>
                <select id="coachModelSelect" class="dsh-evo-select" aria-label="提示词助手路由组" onchange="saveCoachModel(this.value)"></select>
              </div>
              <div style="flex:1;min-width:220px;">
                <div class="dsh-evo-role-desc" style="margin-bottom:4px;">拒答/失败时自动切备用组</div>
                <select id="coachFallbackSelect" class="dsh-evo-select" aria-label="提示词助手备用路由组" onchange="saveCoachConfig({ fallbackModel: this.value })"></select>
              </div>
              <div style="flex:1;min-width:200px;">
                <div class="dsh-evo-role-desc" style="margin-bottom:4px;">附带记忆本范围（自动带上 USER.md）</div>
                <select id="coachProjSelect" class="dsh-evo-select" aria-label="附带项目记忆本"></select>
              </div>
            </div>

            <div>
              <div class="dsh-evo-role-desc" style="margin-bottom:6px;">把你的模糊想法用大白话写下来（会自动脱敏）</div>
              <textarea id="coachDraft" class="dsh-evo-textarea" style="min-height:110px;" placeholder="例如：帮我做个能自动整理文件夹里发票和 PDF 的小工具，但我不确定怎么做最省事。"></textarea>
            </div>

            <div class="dsh-evo-coach-bar">
              <button id="coachClarifyBtn" class="dsh-evo-btn" onclick="runCoach('clarify')">① 先问我几个选择题</button>
              <button id="coachRewriteBtn" class="dsh-evo-btn" onclick="runCoach('rewrite')">② 直接生成专业提示词</button>
              <button id="coachPlanBtn" class="dsh-evo-btn primary" onclick="runCoach('plan')">③ 强脑出施工清单（弱脑照着干）</button>
              <button id="coachVerifyBtn" class="dsh-evo-btn" onclick="runCoach('verify')">④ 交作业验收（检查结果）</button>
              <span id="coachTip" class="dsh-evo-status-msg" role="status"></span>
            </div>

            <div id="coachNotice" class="dsh-evo-alert" role="alert" hidden></div>

            <div id="coachPlanWrap" class="dsh-evo-mem-card" hidden></div>

            <div id="coachQuestionsWrap" class="dsh-evo-coach-stack" hidden></div>

            <div class="dsh-evo-mem-card">
              <div class="dsh-evo-mem-bar">
                <div>
                  <div class="dsh-evo-role-name">整理后的专业提示词</div>
                  <div id="coachMeta" class="dsh-evo-role-desc">生成后可一键复制，直接粘到 DSH 对话框发送</div>
                </div>
                <button class="dsh-evo-btn" onclick="copyCoachOutput()">一键复制提示词</button>
              </div>
              <textarea id="coachOutput" class="dsh-evo-textarea" style="min-height:180px;" readonly placeholder="这里会出现帮你整理好的提示词…"></textarea>
              <ul id="coachChecklist" class="dsh-evo-checklist"></ul>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>

  <script>
    let currentRoster = null;
    let currentGroups = [];
    let currentProjectId = '';
    let userMemLimit = 1500;
    let projMemLimit = 2400;
    let coachQuestions = [];
    let coachAnswers = {};
    let coachEnabled = true;
    let coachModel = 'group/t2';
    let coachFallbackModel = '';
    let coachActivePlan = null;
    const GROUP_LABELS = {
      'group/t2': 'group/t2 — T2 强力与免费（DeepSeek Flash 优先）',
      'group/t1': 'group/t1 — T1 一流（异构主力）',
      'group/t0': 'group/t0 — T0 顶尖（救急/终审）',
      'group/tier-auto': 'group/tier-auto — 三档自动分级',
      'group/pojia': 'group/pojia — POJIA（纯国内免费优先）',
      'group/locmodel': 'group/locmodel — 本地当前模型',
    };
    const STATUS_LABELS = {
      draft: '草稿', replaying: '模拟考中', auditing: '审计中',
      awaiting_human: '待你批准', canary: '灰度试跑', promoted: '已生效',
      rolled_back: '已撤回', rejected: '已拦截',
    };
    function esc(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    function switchTab(tab) {
      ['proposals', 'skills', 'reports', 'memory', 'coach'].forEach(t => {
        const active = t === tab;
        const btn = document.getElementById('tab-' + t);
        const pane = document.getElementById('pane-' + t);
        btn.className = 'dsh-evo-tab' + (active ? ' active' : '');
        btn.setAttribute('aria-selected', String(active));
        pane.hidden = !active;
      });
      if (tab === 'memory') {
        loadMemory(currentProjectId);
      }
      if (tab === 'coach') {
        loadCoachMeta();
      }
    }
    function flashCoachTip(msg) {
      const el = document.getElementById('coachTip');
      if (!el) return;
      el.textContent = msg;
      setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 3000);
    }
    function renderCoachControls(models) {
      const list = Array.from(new Set([...(models || currentGroups || []), coachModel].filter(Boolean)));
      ['mdl-coach', 'coachModelSelect'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.innerHTML = list.map(m => '<option value="'+esc(m)+'">'+esc(GROUP_LABELS[m] || m)+'</option>').join('');
        el.value = coachModel;
        el.disabled = !coachEnabled;
      });
      const fbList = Array.from(new Set([...list, ...(coachFallbackModel ? [coachFallbackModel] : [])]));
      ['mdl-coachFallback', 'coachFallbackSelect'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.innerHTML = '<option value="">跳过辅助大脑，由当前对话模型自行判断（默认）</option>' +
          fbList.map(m => '<option value="'+esc(m)+'">'+esc(GROUP_LABELS[m] || m)+'</option>').join('');
        el.value = coachFallbackModel || '';
        el.disabled = !coachEnabled;
      });
      const card = document.getElementById('card-coachRole');
      if (card) card.className = 'dsh-evo-role-card' + (coachEnabled ? '' : ' off');
      ['sw-coach', 'sw-coach-tab'].forEach(id => {
        const sw = document.getElementById(id);
        if (!sw) return;
        sw.className = 'dsh-evo-switch-btn' + (coachEnabled ? ' on' : '');
        sw.setAttribute('aria-checked', String(coachEnabled));
      });
      ['txt-coach', 'txt-coach-tab'].forEach(id => {
        const tx = document.getElementById(id);
        if (tx) tx.textContent = coachEnabled ? '已上岗' : '已休息';
      });
      const hint = document.getElementById('coachModeHint');
      if (hint) {
        hint.textContent = coachEnabled
          ? '开启后在平时对话中自动生效，不用切换本页；这里可随时试跑或微调。'
          : '已休息（工具已实时卸载，0 花费）。重新打开开关即可恢复对话内辅助。';
      }
      ['coachClarifyBtn', 'coachRewriteBtn', 'coachPlanBtn', 'coachVerifyBtn'].forEach(id => {
        const b = document.getElementById(id);
        if (b) b.disabled = !coachEnabled;
      });
    }
    function renderCoachPlan() {
      const wrap = document.getElementById('coachPlanWrap');
      if (!wrap) return;
      if (!coachActivePlan || !Array.isArray(coachActivePlan.steps) || !coachActivePlan.steps.length) {
        wrap.hidden = true;
        wrap.innerHTML = '';
        return;
      }
      wrap.hidden = false;
      const doneCount = coachActivePlan.steps.filter(s => s.status === 'done').length;
      const rows = coachActivePlan.steps.map((s, idx) => {
        const isDone = s.status === 'done';
        return '<div class="dsh-evo-coach-q" style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">' +
          '<div style="flex:1;"><div class="dsh-evo-role-name">'+(idx+1)+'. '+esc(s.title)+'</div>' +
          '<div class="dsh-evo-role-desc">'+esc(s.action)+(s.verifyHint ? '（检查：'+esc(s.verifyHint)+'）' : '')+'</div></div>' +
          '<button type="button" class="dsh-evo-opt-btn'+(isDone ? ' selected' : '')+'" onclick="togglePlanStep(\\''+esc(s.id)+'\\', \\''+(isDone ? 'pending' : 'done')+'\\')">'+(isDone ? '✓ 已完成' : '○ 待做')+'</button>' +
          '</div>';
      }).join('');
      const meta = '来源：'+esc(coachActivePlan.model || '')+' · 进度 '+doneCount+'/'+coachActivePlan.steps.length;
      const verify = coachActivePlan.verifyCommand ? '<div class="dsh-evo-role-desc">最终验收：'+esc(coachActivePlan.verifyCommand)+'</div>' : '';
      const triggers = (coachActivePlan.replanTriggers || []).length
        ? '<div class="dsh-evo-role-desc">回呼强脑条件：'+esc(coachActivePlan.replanTriggers.join('；'))+'</div>'
        : '';
      wrap.innerHTML = '<div class="dsh-evo-mem-bar"><div><div class="dsh-evo-role-name">当前强脑施工清单（自动钉进对话上下文）</div><div class="dsh-evo-role-desc">'+meta+'</div></div>' +
        '<button type="button" class="dsh-evo-btn reject" onclick="clearCoachPlan()">清空清单</button></div>' +
        '<div class="dsh-evo-role-desc">目标：'+esc(coachActivePlan.goal)+'</div>' +
        '<div class="dsh-evo-coach-stack">'+rows+'</div>' + verify + triggers;
    }
    async function togglePlanStep(stepId, nextStatus) {
      const res = await fetch('/api/prompt-coach/plan/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepId, status: nextStatus }),
      });
      if (res.ok) {
        const data = await res.json();
        coachActivePlan = data.activePlan || null;
        renderCoachPlan();
      }
    }
    async function clearCoachPlan() {
      const res = await fetch('/api/prompt-coach/plan/clear', { method: 'POST' });
      if (res.ok) {
        coachActivePlan = null;
        renderCoachPlan();
        flashCoachTip('已清空施工清单');
      }
    }
    async function loadCoachMeta() {
      const res = await fetch('/api/prompt-coach');
      if (!res.ok) return;
      const data = await res.json();
      coachEnabled = data.enabled !== false;
      if (data.model) coachModel = data.model;
      coachFallbackModel = typeof data.fallbackModel === 'string' ? data.fallbackModel : '';
      coachActivePlan = data.activePlan || null;
      renderCoachControls(data.availableModels || currentGroups || []);
      renderCoachPlan();
      const projects = Array.isArray(data.projects) ? data.projects : [];
      const pSel = document.getElementById('coachProjSelect');
      if (pSel) {
        pSel.innerHTML = '<option value="">仅附带全局 USER.md</option>' +
          projects.map(p => '<option value="'+esc(p.projectId)+'">'+esc(p.projectId)+'（附带项目 MEMORY.md）</option>').join('');
      }
    }
    async function saveCoachConfig(patch) {
      const res = await fetch('/api/prompt-coach/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = await res.json();
        coachEnabled = data.enabled !== false;
        if (data.model) coachModel = data.model;
        if (typeof data.fallbackModel === 'string') coachFallbackModel = data.fallbackModel;
        renderCoachControls(currentGroups);
        const msg = coachEnabled
          ? (patch.fallbackModel !== undefined
              ? (coachFallbackModel ? ('已设备用组：' + coachFallbackModel) : '已设为拒答时自动跳过，交由当前对话模型自行判断')
              : ('随身辅助大脑已上岗（' + coachModel + '）'))
          : '随身辅助大脑已休息（已实时卸载，0 花费）';
        showTip(msg);
        flashCoachTip(msg);
      }
    }
    async function toggleCoachEnabled() {
      await saveCoachConfig({ enabled: !coachEnabled });
    }
    async function saveCoachModel(model) {
      if (!model) return;
      await saveCoachConfig({ model });
    }
    function renderCoachQuestions() {
      const wrap = document.getElementById('coachQuestionsWrap');
      if (!coachQuestions.length) {
        wrap.hidden = true;
        wrap.innerHTML = '';
        return;
      }
      wrap.hidden = false;
      const cards = coachQuestions.map(q => {
        const btns = (q.options || []).map(opt => {
          const sel = coachAnswers[q.id] === opt;
          return '<button type="button" class="dsh-evo-opt-btn'+(sel ? ' selected' : '')+'" onclick="pickCoachOpt(\\''+esc(q.id)+'\\', \\''+esc(opt)+'\\')">'+esc(opt)+'</button>';
        }).join('');
        return '<div class="dsh-evo-coach-q"><div class="dsh-evo-role-name">'+esc(q.question)+'</div><div class="dsh-evo-coach-opts">'+btns+'</div></div>';
      }).join('');
      wrap.innerHTML = cards + '<div><button type="button" class="dsh-evo-btn primary" onclick="runCoach(\\'rewrite\\', true)">按我的选择合成最终提示词</button></div>';
    }
    function pickCoachOpt(qid, opt) {
      coachAnswers[qid] = opt;
      renderCoachQuestions();
    }
    async function runCoach(mode, useAnswers) {
      const draft = (document.getElementById('coachDraft').value || '').trim();
      if (!draft) {
        flashCoachTip('请先写一句你的想法或需求');
        return;
      }
      const model = document.getElementById('coachModelSelect').value;
      const projectId = document.getElementById('coachProjSelect').value;
      const answers = useAnswers
        ? coachQuestions.filter(q => coachAnswers[q.id]).map(q => ({ question: q.question, answer: coachAnswers[q.id] }))
        : [];
      const b1 = document.getElementById('coachClarifyBtn');
      const b2 = document.getElementById('coachRewriteBtn');
      const b3 = document.getElementById('coachPlanBtn');
      const b4 = document.getElementById('coachVerifyBtn');
      b1.disabled = true; b2.disabled = true; if (b3) b3.disabled = true; if (b4) b4.disabled = true;
      flashCoachTip(mode === 'clarify' ? '正在帮你出选择题…' : mode === 'plan' ? '强脑正在拆分施工清单…' : mode === 'verify' ? '正在做交作业验收…' : '正在整理专业提示词…');
      try {
        const reqBody = mode === 'verify'
          ? { draft: (coachActivePlan && coachActivePlan.goal) || draft, resultSummary: draft, mode, model, projectId }
          : { draft, mode, model, projectId, answers };
        const res = await fetch('/api/prompt-coach', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reqBody),
        });
        if (!res.ok) {
          flashCoachTip('生成失败，请检查输入');
          return;
        }
        const data = await res.json();
        const noticeEl = document.getElementById('coachNotice');
        if (noticeEl) {
          if (data.notice) {
            noticeEl.textContent = data.notice;
            noticeEl.hidden = false;
          } else {
            noticeEl.textContent = '';
            noticeEl.hidden = true;
          }
        }
        document.getElementById('coachOutput').value = data.refinedPrompt || '';
        const list = Array.isArray(data.checklist) ? data.checklist : [];
        document.getElementById('coachChecklist').innerHTML = list.map(i => '<li>'+esc(i)+'</li>').join('');
        const vLabel = data.verification
          ? (data.verification.verdict === 'pass' ? '✅ 验收通过' : data.verification.verdict === 'needs_fix' ? '❌ 验收打回，需补齐' : '⏭️ 已跳过验收')
          : null;
        document.getElementById('coachMeta').textContent = (vLabel || (data.refused ? '⚠️ 辅助大脑拒答' : data.fallbackOffline ? '离线模板兜底' : ('已由 ' + data.model + ' 生成'))) +
          (data.usedMemory ? ' · 已附带记忆本' : '');
        if (mode === 'clarify') {
          coachQuestions = Array.isArray(data.questions) ? data.questions : [];
          coachAnswers = {};
          renderCoachQuestions();
        }
        if (data.plan) {
          coachActivePlan = data.plan;
          renderCoachPlan();
        }
        flashCoachTip(vLabel || (data.refused ? '辅助大脑已跳过，交由当前对话模型自行判断' : data.fallbackOffline ? '网关暂不可用，已用本地模板兜底' : '已生成完毕，可一键复制'));
      } finally {
        b1.disabled = !coachEnabled; b2.disabled = !coachEnabled; if (b3) b3.disabled = !coachEnabled; if (b4) b4.disabled = !coachEnabled;
      }
    }
    async function copyCoachOutput() {
      const txt = document.getElementById('coachOutput').value || '';
      if (!txt) { flashCoachTip('还没有可复制的内容'); return; }
      try {
        await navigator.clipboard.writeText(txt);
        flashCoachTip('已复制到剪贴板');
      } catch {
        document.getElementById('coachOutput').select();
        flashCoachTip('请按 Ctrl+C 复制');
      }
    }
    function updateMemCounters() {
      const u = document.getElementById('userMemBox');
      const p = document.getElementById('projMemBox');
      document.getElementById('userMemCount').textContent = (u ? u.value.length : 0) + ' / ' + userMemLimit + ' 字';
      document.getElementById('projMemCount').textContent = (p ? p.value.length : 0) + ' / ' + projMemLimit + ' 字';
    }
    function flashMemTip(id, msg) {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = msg;
      setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 2600);
    }
    async function loadMemory(projectId) {
      const qs = projectId ? ('?project=' + encodeURIComponent(projectId)) : '';
      const res = await fetch('/api/memory' + qs);
      if (!res.ok) return;
      const snap = await res.json();
      userMemLimit = snap.userLimit || 1500;
      projMemLimit = snap.projectLimit || 2400;
      document.getElementById('userMemBox').value = snap.userMemory || '';
      const projects = Array.isArray(snap.projects) ? snap.projects : [];
      const active = snap.activeProjectId || projectId || (projects[0] && projects[0].projectId) || '';
      currentProjectId = active;
      const opts = Array.from(new Set([...projects.map(p => p.projectId), ...(active ? [active] : [])]));
      const sel = document.getElementById('projMemSelect');
      sel.innerHTML = opts.length
        ? opts.map(id => '<option value="'+esc(id)+'">'+esc(id)+'</option>').join('')
        : '<option value="">暂无项目（点右侧新建）</option>';
      if (active) sel.value = active;
      document.getElementById('projMemBox').value = snap.projectMemory || '';
      updateMemCounters();
    }
    function createProjectMemory() {
      const name = window.prompt('请输入新项目名称（用于隔离 MEMORY.md）：', '');
      if (!name || !name.trim()) return;
      const id = name.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'default';
      currentProjectId = id;
      const sel = document.getElementById('projMemSelect');
      const existing = Array.from(sel.options).map(o => o.value).filter(Boolean);
      const opts = Array.from(new Set([id, ...existing]));
      sel.innerHTML = opts.map(v => '<option value="'+esc(v)+'">'+esc(v)+'</option>').join('');
      sel.value = id;
      document.getElementById('projMemBox').value = '';
      updateMemCounters();
    }
    async function saveUserMemory() {
      const content = document.getElementById('userMemBox').value;
      const res = await fetch('/api/memory/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      });
      if (res.ok) {
        const data = await res.json();
        document.getElementById('userMemBox').value = data.content || '';
        updateMemCounters();
        flashMemTip('userMemTip', data.truncated ? '已自动脱敏并截断保存' : '已保存全局记忆');
      } else {
        flashMemTip('userMemTip', '保存失败');
      }
    }
    async function saveProjectMemory() {
      const sel = document.getElementById('projMemSelect');
      const projectId = (sel && sel.value) || currentProjectId;
      if (!projectId) {
        flashMemTip('projMemTip', '请先新建或选择项目');
        return;
      }
      const content = document.getElementById('projMemBox').value;
      const res = await fetch('/api/memory/project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, content }),
      });
      if (res.ok) {
        const data = await res.json();
        currentProjectId = data.projectId || projectId;
        document.getElementById('projMemBox').value = data.content || '';
        updateMemCounters();
        flashMemTip('projMemTip', data.truncated ? '已自动脱敏并截断保存' : '已保存项目记忆');
      } else {
        flashMemTip('projMemTip', '保存失败');
      }
    }
    function renderRoster(roster, models) {
      currentRoster = roster;
      currentGroups = (models && models.length) ? models : currentGroups;
      ['dailyWorker', 'auditor', 'escalation'].forEach(role => {
        const item = roster[role];
        if (!item) return;
        const card = document.getElementById('card-' + role);
        const sw = document.getElementById('sw-' + role);
        const txt = document.getElementById('txt-' + role);
        const sel = document.getElementById('mdl-' + role);
        card.className = 'dsh-evo-role-card' + (item.enabled ? '' : ' off');
        sw.className = 'dsh-evo-switch-btn' + (item.enabled ? ' on' : '');
        sw.setAttribute('aria-checked', String(item.enabled));
        txt.textContent = item.enabled ? '已上岗' : '已休息';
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
      ['dailyWorker', 'auditor', 'escalation'].forEach(r => {
        const sel = document.getElementById('mdl-' + r);
        if (sel && sel.value) currentRoster[r].model = sel.value;
      });
      currentRoster[role].enabled = !currentRoster[role].enabled;
      renderRoster(currentRoster, currentGroups);
    }
    function updateGwStatus(rData) {
      const dot = document.getElementById('gwDot');
      const box = document.getElementById('routingBox');
      if (!rData) return;
      dot.className = 'dsh-evo-dot ' + (rData.gatewayReachable ? 'ok' : 'off');
      box.textContent = rData.gatewayReachable
        ? 'Magpie 网关在线 · 关掉岗位即彻底停调（0 花费）'
        : 'Magpie 网关离线 · 显示内置路由组';
    }
    async function refreshGroups() {
      const rRes = await fetch('/api/routing');
      if (rRes.ok) {
        const rData = await rRes.json();
        updateGwStatus(rData);
        renderRoster(currentRoster || rData.roster, rData.availableModels || []);
        showTip('已同步最新 Magpie 路由组');
      }
    }
    function showTip(msg) {
      const tip = document.getElementById('rosterTip');
      tip.textContent = msg;
      setTimeout(() => { if (tip.textContent === msg) tip.textContent = ''; }, 2600);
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
        showTip('排班已保存并生效');
        await load();
      } else {
        showTip('保存失败，请重试');
      }
    }
    async function load() {
      const [res, rRes] = await Promise.all([fetch('/api/overview'), fetch('/api/routing')]);
      const data = await res.json();
      const rData = rRes.ok ? await rRes.json() : null;
      const badge = document.getElementById('kernelBadge');
      badge.innerHTML = '<span class="dsh-evo-dot ' + (data.kernelIntegrity.valid ? 'ok' : 'bad') + '"></span>' +
        (data.kernelIntegrity.valid ? '安全封条完好' : '警告：安全封条被改动');
      [1,2,3].forEach(lv => {
        const b = document.getElementById('lv' + lv);
        if (b) b.className = 'dsh-evo-seg-btn' + (data.autonomyLevel === lv ? ' active' : '');
      });
      if (rData) updateGwStatus(rData);
      if (data.roster) {
        renderRoster(data.roster, (rData && rData.availableModels) || data.availableModels || []);
      }
      const m = data.metrics;
      document.getElementById('metricsCards').innerHTML = [
        ['primary', '预估省下 Token', m.estimatedTokensSaved.toLocaleString(), '靠技能复用、避坑修正与编译插件累计节约'],
        ['primary', '活跃技能手册', m.activeSkills + ' 本', '平时仅加载精简目录，命中时按需展开'],
        ['secondary', '已打包小程序', m.compiledPlugins + ' 个', '多步经验固化'],
        ['secondary', '疫苗拦坑 / 修正', m.totalVaccineInterventions + ' 次', '避免无效重试'],
        ['secondary', '微剂量借脑', m.teacherEscalations + ' 次', '卡壳单步破局'],
        ['secondary', '今日剩余预算', m.budgetRemaining.toLocaleString(), '防进化烧钱闸门'],
      ].map(([cls, l, v, sub]) =>
        '<div class="dsh-evo-metric '+cls+'"><div class="dsh-evo-metric-label">'+esc(l)+'</div><div class="dsh-evo-metric-value">'+esc(v)+'</div><div class="dsh-evo-metric-sub">'+esc(sub)+'</div></div>'
      ).join('');

      document.getElementById('proposalRows').innerHTML = data.proposals.map(p => {
        const btns = [];
        if (p.lifecycle === 'awaiting_human' || p.lifecycle === 'auditing') {
          btns.push('<button class="dsh-evo-btn approve" onclick="act(\\''+esc(p.proposalId)+'\\',\\'approve\\')">批准</button>');
          btns.push('<button class="dsh-evo-btn reject" onclick="act(\\''+esc(p.proposalId)+'\\',\\'reject\\')">驳回</button>');
        }
        if ((p.lifecycle === 'promoted' || p.lifecycle === 'canary') && p.rollbackPointer) {
          btns.push('<button class="dsh-evo-btn rollback" onclick="act(\\''+esc(p.proposalId)+'\\',\\'rollback\\')">一键撤回</button>');
        }
        const audit = p.auditResult ? ('审稿: '+esc(p.auditResult.reviewerModelId)+' ('+esc(p.auditResult.verdict)+')') : '未审计';
        return '<tr><td><code>'+esc(p.proposalId)+'</code></td><td><span class="dsh-evo-pill">'+esc(p.targetLayer)+'</span></td><td>'+esc(p.targetId)+'</td><td><span class="dsh-evo-pill">'+esc(STATUS_LABELS[p.lifecycle] || p.lifecycle)+'</span></td><td>'+esc(p.rationale)+'<div style="font-size:11.5px;color:#6b7280;margin-top:4px;">'+audit+'</div></td><td style="white-space:nowrap;">'+btns.join(' ')+'</td></tr>';
      }).join('') || '<tr><td colspan="6" class="dsh-evo-empty">暂无待处理进化提案，日常使用中系统会自动沉淀并提交。</td></tr>';

      document.getElementById('skillRows').innerHTML = data.skills.map(s =>
        '<tr><td><code>'+esc(s.id)+'</code></td><td>'+esc(s.name)+'</td><td><span class="dsh-evo-pill">v'+esc(s.version)+'</span></td><td>'+esc(s.hitCount)+'</td><td>'+Math.round((s.successRate||0)*100)+'%</td><td style="color:#9ca3af;font-size:12px;">'+esc((s.lineageTrajectoryIds||[]).join(', ') || '—')+'</td><td>'+esc(s.compiledPluginId||'—')+'</td></tr>'
      ).join('') || '<tr><td colspan="7" class="dsh-evo-empty">暂无技能手册记录，完成 3 次相似任务后会自动沉淀第一本手册。</td></tr>';

      document.getElementById('reportBox').textContent = data.reports.length ? data.reports[0] : '今日战报尚未生成，点击右上角「立即整理」即可生成。';
    }
    async function act(id, action) {
      await fetch('/api/proposals/' + encodeURIComponent(id) + '/' + action, { method: 'POST' });
      await load();
    }
    async function runDreamer() {
      const btn = document.getElementById('dreamerBtn');
      btn.textContent = '整理中…';
      btn.disabled = true;
      try {
        await fetch('/api/dreamer/run', { method: 'POST' });
        await load();
        switchTab('reports');
      } finally {
        btn.textContent = '立即整理';
        btn.disabled = false;
      }
    }
    async function setAutonomy(level) {
      await fetch('/api/autonomy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level }),
      });
      await load();
    }
    document.getElementById('userMemBox').addEventListener('input', updateMemCounters);
    document.getElementById('projMemBox').addEventListener('input', updateMemCounters);
    load();
    loadCoachMeta();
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
    notebook;
    promptCoach;
    authToken;
    server;
    retryTimer;
    stopped = false;
    constructor(evoRoot, opts) {
        this.evoRoot = evoRoot;
        this.kernelLock = opts.kernelLock;
        this.skillManager = opts.skillManager;
        this.vaccine = opts.vaccine;
        this.flashBooster = opts.flashBooster;
        this.gatekeeper = opts.gatekeeper;
        this.dreamer = opts.dreamer;
        this.magpieBridge = opts.magpieBridge ?? new MagpieTierBridge();
        this.notebook = opts.notebook ?? new EvoNotebookStore(evoRoot);
        this.promptCoach =
            opts.promptCoach ??
                new PromptCoach(evoRoot, {
                    magpieBridge: this.magpieBridge,
                    notebook: this.notebook,
                });
        const supplied = typeof opts.authToken === 'string' ? opts.authToken.trim() : '';
        this.authToken = supplied || crypto.randomBytes(32).toString('hex');
    }
    getAuthToken() {
        return this.authToken;
    }
    buildOverview() {
        const activeSkills = this.skillManager.listAllActive();
        const candidateSkills = this.skillManager.listCandidates().length;
        const archiveDir = this.skillManager.archiveDir;
        const archivedSkills = fs.existsSync(archiveDir)
            ? fs.readdirSync(archiveDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length
            : 0;
        const compiledPlugins = activeSkills.filter((s) => Boolean(s.compiledPluginId)).length;
        const vacStats = this.vaccine.getStats();
        const totalVaccineInterventions = vacStats.totalBlocked + vacStats.totalRewritten;
        const liveStats = readLiveStats(this.evoRoot);
        const nbSnap = this.notebook.getSnapshot();
        const skillHits = activeSkills.reduce((sum, s) => sum + s.hitCount, 0);
        // 诚实口径：不再把未实测的 liveOutputLinesTrimmed * 12 混入节省 Token 估算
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
            liveStats,
            notebookSummary: {
                userChars: nbSnap.userChars,
                userLimit: nbSnap.userLimit,
                projectCount: nbSnap.projects.length,
                projects: nbSnap.projects,
            },
            metrics: {
                activeSkills: activeSkills.length,
                candidateSkills,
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
        const payload = JSON.stringify(body);
        res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(payload),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
        });
        res.end(payload);
    }
    readJsonBody(req) {
        return new Promise((resolve, reject) => {
            let body = '';
            req.on('data', (chunk) => {
                body += String(chunk);
                if (body.length > 2 * 1024 * 1024) {
                    req.destroy();
                    reject(new Error('请求体过大'));
                }
            });
            req.on('end', () => resolve(body));
            req.on('error', reject);
        });
    }
    async dispatchApi(req, res, subPath, searchParams, mode) {
        const method = (req.method ?? 'GET').toUpperCase();
        const isHealth = method === 'GET' && subPath === '/health';
        const check = validateIncomingRequest(req, {
            requireClientHeader: !isHealth,
            bearerToken: mode === 'standalone' && !isHealth ? this.authToken : undefined,
        });
        if (!check.ok) {
            this.sendJson(res, check.status, { ok: false, error: check.error });
            return;
        }
        if (isHealth) {
            this.sendJson(res, 200, {
                ok: true,
                plugin: PLUGIN_ID,
                version: '0.10.0',
                mode,
                authRequired: mode === 'standalone',
            });
            return;
        }
        if (method === 'GET' && subPath === '/overview') {
            this.sendJson(res, 200, this.buildOverview());
            return;
        }
        if (method === 'GET' && subPath === '/memory') {
            const projectId = searchParams.get('project') || undefined;
            this.sendJson(res, 200, this.notebook.getSnapshot(projectId));
            return;
        }
        if (method === 'POST' && subPath === '/memory/user') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
                this.sendJson(res, 200, this.notebook.writeUserMemory(parsed.content ?? ''));
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'POST' && subPath === '/memory/project') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
                if (!parsed.projectId || !parsed.projectId.trim()) {
                    this.sendJson(res, 400, { error: 'projectId 不能为空' });
                    return;
                }
                this.sendJson(res, 200, this.notebook.writeProjectMemory(parsed.projectId, parsed.content ?? ''));
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'GET' && subPath === '/prompt-coach') {
            try {
                const projectId = searchParams.get('project') || undefined;
                const { models, gatewayReachable } = await this.magpieBridge.listAvailableModels();
                const cfg = this.promptCoach.getConfig();
                this.sendJson(res, 200, {
                    enabled: cfg.enabled,
                    model: cfg.model,
                    fallbackModel: cfg.fallbackModel ?? '',
                    availableModels: models,
                    gatewayReachable,
                    projects: this.notebook.listProjects(),
                    activePlan: this.promptCoach.getActivePlan(projectId) ?? null,
                });
            }
            catch (e) {
                this.sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'POST' && subPath === '/prompt-coach/plan/step') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
                if (!parsed.stepId || !parsed.status) {
                    this.sendJson(res, 400, { error: 'stepId 和 status 不能为空' });
                    return;
                }
                const allowed = ['pending', 'in_progress', 'done', 'blocked'];
                if (!allowed.includes(parsed.status)) {
                    this.sendJson(res, 400, { error: '非法步骤状态' });
                    return;
                }
                const activePlan = this.promptCoach.updateStepStatus(parsed.stepId, parsed.status, parsed.projectId);
                this.sendJson(res, 200, { activePlan });
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'POST' && subPath === '/prompt-coach/plan/clear') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = raw.trim() ? JSON.parse(raw) : {};
                this.promptCoach.clearActivePlan(parsed.projectId);
                this.sendJson(res, 200, { activePlan: null });
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'POST' && subPath === '/prompt-coach/config') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
                this.sendJson(res, 200, this.promptCoach.updateConfig(parsed));
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'POST' && subPath === '/prompt-coach/model') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
                if (!parsed.model || !parsed.model.trim()) {
                    this.sendJson(res, 400, { error: 'model 不能为空' });
                    return;
                }
                const updated = this.promptCoach.updateConfig({ model: parsed.model });
                this.sendJson(res, 200, { enabled: updated.enabled, model: updated.model });
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'POST' && subPath === '/prompt-coach') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
                const result = await this.promptCoach.assist(parsed);
                this.sendJson(res, 200, result);
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'GET' && subPath === '/routing') {
            try {
                const { models, gatewayReachable } = await this.magpieBridge.listAvailableModels();
                this.sendJson(res, 200, {
                    roster: this.magpieBridge.getRoster(),
                    routing: this.magpieBridge.config,
                    availableModels: models,
                    gatewayReachable,
                });
            }
            catch (e) {
                this.sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'POST' && subPath === '/routing') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
                const roster = this.magpieBridge.updateRoster(parsed);
                this.sendJson(res, 200, { roster, routing: this.magpieBridge.config });
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        if (method === 'POST' && subPath === '/autonomy') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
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
            return;
        }
        if (method === 'POST' && subPath === '/proposals/action') {
            try {
                const raw = await this.readJsonBody(req);
                const parsed = JSON.parse(raw || '{}');
                const proposalId = typeof parsed.proposalId === 'string' ? parsed.proposalId.trim() : '';
                const action = typeof parsed.action === 'string' ? parsed.action.trim() : '';
                if (!proposalId || (action !== 'approve' && action !== 'reject' && action !== 'rollback')) {
                    this.sendJson(res, 400, { error: 'proposalId 或 action 非法' });
                    return;
                }
                if (action === 'approve') {
                    this.sendJson(res, 200, this.gatekeeper.approveProposalByHuman(proposalId));
                    return;
                }
                if (action === 'reject') {
                    this.sendJson(res, 200, this.gatekeeper.rejectProposalByHuman(proposalId));
                    return;
                }
                this.sendJson(res, 200, this.gatekeeper.rollback(proposalId, '看板手动一键回滚'));
            }
            catch (e) {
                this.sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
            }
            return;
        }
        const actionMatch = /^\/proposals\/([^/]+)\/(approve|reject|rollback)$/.exec(subPath);
        if (method === 'POST' && actionMatch) {
            const proposalId = decodeURIComponent(actionMatch[1] ?? '');
            const action = actionMatch[2];
            if (action === 'approve') {
                this.sendJson(res, 200, this.gatekeeper.approveProposalByHuman(proposalId));
                return;
            }
            if (action === 'reject') {
                this.sendJson(res, 200, this.gatekeeper.rejectProposalByHuman(proposalId));
                return;
            }
            if (action === 'rollback') {
                this.sendJson(res, 200, this.gatekeeper.rollback(proposalId, '看板手动一键回滚'));
                return;
            }
        }
        if (method === 'POST' && subPath === '/dreamer/run') {
            if (!this.dreamer) {
                this.sendJson(res, 404, { error: 'Dreamer 未挂载' });
                return;
            }
            this.sendJson(res, 200, this.dreamer.runConsolidation({ dryRun: false }));
            return;
        }
        this.sendJson(res, 404, { error: 'Not Found' });
    }
    registerOnWebServer(web) {
        const subPaths = [
            '/health',
            '/overview',
            '/memory',
            '/memory/user',
            '/memory/project',
            '/prompt-coach',
            '/prompt-coach/plan/step',
            '/prompt-coach/plan/clear',
            '/prompt-coach/config',
            '/prompt-coach/model',
            '/routing',
            '/autonomy',
            '/dreamer/run',
            '/proposals/action',
        ];
        const disposers = [];
        for (const subPath of subPaths) {
            const dispose = web.register({
                kind: 'exact',
                path: `${ROUTE_PREFIX}${subPath}`,
                handler: (req, res) => {
                    const url = new URL(req.url ?? `${ROUTE_PREFIX}${subPath}`, 'http://127.0.0.1');
                    return this.dispatchApi(req, res, subPath, url.searchParams, 'webserver');
                },
            });
            if (typeof dispose === 'function')
                disposers.push(dispose);
        }
        return () => {
            while (disposers.length > 0) {
                try {
                    disposers.pop()?.();
                }
                catch {
                    // 忽略路由卸载异常
                }
            }
        };
    }
    createHttpServer() {
        return http.createServer((req, res) => {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            const method = req.method ?? 'GET';
            if (method === 'GET' && url.pathname === '/') {
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                });
                res.end(renderDashboardHtml());
                return;
            }
            let subPath = '';
            if (url.pathname.startsWith(`${ROUTE_PREFIX}/`)) {
                subPath = url.pathname.slice(ROUTE_PREFIX.length);
            }
            else if (url.pathname.startsWith('/api/')) {
                subPath = url.pathname.slice('/api'.length);
            }
            if (!subPath) {
                this.sendJson(res, 404, { error: 'Not Found' });
                return;
            }
            this.dispatchApi(req, res, subPath, url.searchParams, 'standalone').catch((err) => {
                this.sendJson(res, 400, {
                    error: err instanceof Error ? err.message : String(err),
                });
            });
        });
    }
    clearRetryTimer() {
        if (this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = undefined;
        }
    }
    scheduleTakeoverRetry(port, retryMs) {
        if (this.stopped || this.server || port === 0)
            return;
        this.clearRetryTimer();
        const timer = setTimeout(async () => {
            this.retryTimer = undefined;
            if (this.stopped || this.server)
                return;
            const server = this.createHttpServer();
            try {
                await new Promise((resolve, reject) => {
                    server.once('error', reject);
                    server.listen(port, '127.0.0.1', () => resolve());
                });
                if (this.stopped) {
                    server.close();
                    return;
                }
                this.server = server;
            }
            catch (err) {
                const code = err?.code;
                if (code === 'EADDRINUSE') {
                    this.scheduleTakeoverRetry(port, retryMs);
                }
            }
        }, Math.max(20, retryMs));
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        this.retryTimer = timer;
    }
    async start(port = 0, opts = {}) {
        this.stopped = false;
        if (this.server) {
            const addr = this.server.address();
            return {
                url: `http://127.0.0.1:${addr.port}`,
                port: addr.port,
                authToken: this.authToken,
            };
        }
        const server = this.createHttpServer();
        try {
            await new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, '127.0.0.1', () => resolve());
            });
        }
        catch (err) {
            const code = err?.code;
            if (code === 'EADDRINUSE' && port !== 0) {
                const retryMs = opts.takeoverRetryMs ?? 5000;
                this.scheduleTakeoverRetry(port, retryMs);
                return { url: `http://127.0.0.1:${port}`, port, authToken: this.authToken };
            }
            throw err;
        }
        this.clearRetryTimer();
        this.server = server;
        const addr = server.address();
        return {
            url: `http://127.0.0.1:${addr.port}`,
            port: addr.port,
            authToken: this.authToken,
        };
    }
    async stop() {
        this.stopped = true;
        this.clearRetryTimer();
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