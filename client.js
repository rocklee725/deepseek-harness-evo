/**
 * DSH-Evo 浏览器半侧操作台（DSH Desktop / Web 原生插件 UI）
 * 挂载位置：
 *   - sidebar.panellist（左侧导航栏「进化中心」）
 *   - main（主工作区完整操作台）
 *   - plugins.bundle.config（「插件 → 已安装 → dsh-evo-bundle」设置页）
 */
window.__ModuleLoader__.load({
  id: "dsh-evo-bundle",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require("react");
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useCallback = React.useCallback;

    var PLUGIN_ID = "dsh-evo-bundle";
    var API_BASE = "/api/dsh-evo";
    var CLIENT_HEADER = "X-DSH-Plugin-Client";
    var STYLE_ID = "dsh-evo-workbench-styles";

    function apiFetch(path, init) {
      var opts = init ? Object.assign({}, init) : {};
      var headers = Object.assign({}, opts.headers || {});
      headers[CLIENT_HEADER] = PLUGIN_ID;
      opts.headers = headers;
      return fetch(API_BASE + path, opts);
    }

    var GROUP_LABELS = {
      "group/t2": "group/t2 — T2 强力与免费（DeepSeek Flash 优先）",
      "group/t1": "group/t1 — T1 一流（异构主力）",
      "group/t0": "group/t0 — T0 顶尖（救急/终审）",
      "group/tier-auto": "group/tier-auto — 三档自动分级",
      "group/pojia": "group/pojia — POJIA（纯国内免费优先）",
      "group/locmodel": "group/locmodel — 本地当前模型",
    };

    var STATUS_LABELS = {
      draft: "草稿",
      replaying: "模拟考中",
      auditing: "审计中",
      awaiting_human: "待你批准",
      canary: "灰度试跑",
      promoted: "已生效",
      rolled_back: "已撤回",
      rejected: "已拦截",
    };

    var ROLES = [
      { key: "dailyWorker", name: "日常干活主力", desc: "95% 日常任务与压缩" },
      { key: "auditor", name: "2号 红队考官", desc: "异构挑刺把关与降级备援" },
      { key: "escalation", name: "1号 顶级救场", desc: "卡壳微剂量救急与高危终审" },
    ];

    var SCOPED_CSS = [
      ".dsh-evo-root{--dsh-evo-bg:#0d0e11;--dsh-evo-surface:#131418;--dsh-evo-card:#181a20;--dsh-evo-line:rgba(255,255,255,.08);--dsh-evo-line-strong:rgba(255,255,255,.14);--dsh-evo-hover:rgba(255,255,255,.05);--dsh-evo-text:#f3f4f6;--dsh-evo-secondary:#9ca3af;--dsh-evo-muted:#6b7280;--dsh-evo-success:#10b981;--dsh-evo-warning:#f59e0b;--dsh-evo-danger:#ef4444;--dsh-evo-accent:#3b82f6;color-scheme:dark;min-height:100%;background:var(--dsh-evo-bg);color:var(--dsh-evo-text);font:400 14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;overflow-y:auto;}",
      ".dsh-evo-root,.dsh-evo-root *,.dsh-evo-root *::before,.dsh-evo-root *::after{box-sizing:border-box;}",
      ".dsh-evo-shell{max-width:1120px;margin:0 auto;padding:24px 28px 40px;display:grid;gap:18px;}",
      ".dsh-evo-header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;padding-bottom:16px;border-bottom:1px solid var(--dsh-evo-line);}",
      ".dsh-evo-title-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}",
      ".dsh-evo-title{margin:0;font-size:21px;font-weight:650;letter-spacing:-.01em;color:var(--dsh-evo-text);}",
      ".dsh-evo-sub{font-size:12px;color:var(--dsh-evo-muted);margin-top:2px;}",
      ".dsh-evo-seal{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border:1px solid var(--dsh-evo-line);border-radius:999px;background:var(--dsh-evo-surface);font-size:12px;color:var(--dsh-evo-secondary);white-space:nowrap;}",
      ".dsh-evo-dot{width:7px;height:7px;border-radius:50%;display:inline-block;flex-shrink:0;}",
      ".dsh-evo-dot.ok{background:var(--dsh-evo-success);}.dsh-evo-dot.bad{background:var(--dsh-evo-danger);}.dsh-evo-dot.off{background:var(--dsh-evo-muted);}",
      ".dsh-evo-actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px;}",
      ".dsh-evo-seg{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--dsh-evo-line);border-radius:8px;background:var(--dsh-evo-surface);}",
      ".dsh-evo-seg-btn{border:1px solid transparent;background:transparent;color:var(--dsh-evo-secondary);padding:5px 11px;border-radius:6px;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;}",
      ".dsh-evo-seg-btn:hover{background:var(--dsh-evo-hover);color:var(--dsh-evo-text);}",
      ".dsh-evo-seg-btn.active{background:var(--dsh-evo-card);border-color:var(--dsh-evo-line-strong);color:var(--dsh-evo-text);font-weight:650;}",
      ".dsh-evo-btn{display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:6px 13px;border-radius:8px;border:1px solid var(--dsh-evo-line);background:var(--dsh-evo-card);color:var(--dsh-evo-text);font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;}",
      ".dsh-evo-btn:hover:not(:disabled){border-color:var(--dsh-evo-line-strong);background:#1f2229;}",
      ".dsh-evo-btn:disabled{opacity:.5;cursor:not-allowed;}",
      ".dsh-evo-btn.primary{background:var(--dsh-evo-text);color:#0d0e11;border-color:transparent;}",
      ".dsh-evo-btn.primary:hover:not(:disabled){background:#e5e7eb;}",
      ".dsh-evo-btn.approve{background:rgba(16,185,129,.14);color:#34d399;border-color:rgba(16,185,129,.3);min-height:28px;padding:4px 10px;margin-right:6px;}",
      ".dsh-evo-btn.reject{background:rgba(239,68,68,.12);color:#f87171;border-color:rgba(239,68,68,.28);min-height:28px;padding:4px 10px;margin-right:6px;}",
      ".dsh-evo-btn.rollback{background:rgba(245,158,11,.14);color:#fbbf24;border-color:rgba(245,158,11,.32);min-height:28px;padding:4px 10px;}",
      ".dsh-evo-bento{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:12px;}",
      ".dsh-evo-card{background:var(--dsh-evo-card);border:1px solid var(--dsh-evo-line);border-radius:12px;padding:16px 18px;}",
      ".dsh-evo-metric.primary{grid-column:span 6;background:linear-gradient(180deg,#1a1d24 0%,#16181e 100%);}",
      ".dsh-evo-metric.secondary{grid-column:span 3;}",
      ".dsh-evo-metric-label{font-size:12.5px;color:var(--dsh-evo-secondary);}",
      ".dsh-evo-metric-val{font-size:26px;font-weight:700;letter-spacing:-.02em;color:var(--dsh-evo-text);margin-top:6px;font-variant-numeric:tabular-nums;}",
      ".dsh-evo-metric.primary .dsh-evo-metric-val{font-size:32px;}",
      ".dsh-evo-metric-sub{font-size:11.5px;color:var(--dsh-evo-muted);margin-top:4px;}",
      ".dsh-evo-sec-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px;}",
      ".dsh-evo-sec-title{margin:0;font-size:15px;font-weight:650;color:var(--dsh-evo-text);}",
      ".dsh-evo-meta{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsh-evo-secondary);}",
      ".dsh-evo-roster{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;}",
      ".dsh-evo-role{background:var(--dsh-evo-surface);border:1px solid var(--dsh-evo-line);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:12px;}",
      ".dsh-evo-role.off{opacity:.62;}",
      ".dsh-evo-role-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;}",
      ".dsh-evo-role-name{font-size:13.5px;font-weight:650;color:var(--dsh-evo-text);}",
      ".dsh-evo-role-desc{font-size:12px;color:var(--dsh-evo-muted);margin-top:2px;}",
      ".dsh-evo-switch{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsh-evo-secondary);cursor:pointer;white-space:nowrap;}",
      ".dsh-evo-switch-btn{position:relative;width:36px;height:20px;border-radius:999px;border:1px solid var(--dsh-evo-line-strong);background:#262933;padding:0;cursor:pointer;}",
      ".dsh-evo-switch-btn::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#9ca3af;transition:transform .16s,background .16s;}",
      ".dsh-evo-switch-btn.on{background:rgba(16,185,129,.22);border-color:rgba(16,185,129,.65);}",
      ".dsh-evo-switch-btn.on::after{transform:translateX(16px);background:var(--dsh-evo-success);}",
      ".dsh-evo-select{width:100%;height:34px;border-radius:8px;border:1px solid var(--dsh-evo-line-strong);background:var(--dsh-evo-bg);color:var(--dsh-evo-text);padding:0 10px;font-size:12.5px;cursor:pointer;}",
      ".dsh-evo-select:disabled{opacity:.45;cursor:not-allowed;}",
      ".dsh-evo-foot{display:flex;align-items:center;justify-content:flex-end;gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid var(--dsh-evo-line);flex-wrap:wrap;}",
      ".dsh-evo-tip{font-size:12px;color:var(--dsh-evo-success);margin-right:auto;}",
      ".dsh-evo-tabs{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--dsh-evo-line);border-radius:9px;background:var(--dsh-evo-surface);margin-bottom:14px;overflow-x:auto;max-width:100%;}",
      ".dsh-evo-tab{border:1px solid transparent;background:transparent;color:var(--dsh-evo-secondary);padding:6px 14px;border-radius:6px;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap;}",
      ".dsh-evo-tab.active{background:var(--dsh-evo-card);border-color:var(--dsh-evo-line-strong);color:var(--dsh-evo-text);font-weight:650;}",
      ".dsh-evo-table-wrap{overflow-x:auto;}",
      ".dsh-evo-table{width:100%;border-collapse:collapse;font-size:13px;}",
      ".dsh-evo-table th{text-align:left;padding:10px 8px;font-size:12px;font-weight:600;color:var(--dsh-evo-muted);border-bottom:1px solid var(--dsh-evo-line);white-space:nowrap;}",
      ".dsh-evo-table td{padding:11px 8px;border-bottom:1px solid var(--dsh-evo-line);vertical-align:top;color:var(--dsh-evo-text);}",
      ".dsh-evo-table tr:last-child td{border-bottom:0;}",
      ".dsh-evo-pill{display:inline-block;padding:2px 8px;border-radius:999px;border:1px solid var(--dsh-evo-line);background:var(--dsh-evo-surface);color:var(--dsh-evo-secondary);font-size:11.5px;white-space:nowrap;}",
      ".dsh-evo-empty{padding:32px 16px;text-align:center;color:var(--dsh-evo-muted);font-size:13px;}",
      ".dsh-evo-report{margin:0;padding:16px;border-radius:10px;border:1px solid var(--dsh-evo-line);background:var(--dsh-evo-bg);color:#d1d5db;font:400 12.5px/1.7 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;max-height:400px;overflow:auto;}",
      ".dsh-evo-mem-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;}",
      ".dsh-evo-mem-card{background:var(--dsh-evo-surface);border:1px solid var(--dsh-evo-line);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:10px;}",
      ".dsh-evo-mem-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}",
      ".dsh-evo-mem-count{font-size:12px;color:var(--dsh-evo-muted);font-variant-numeric:tabular-nums;}",
      ".dsh-evo-textarea{width:100%;min-height:220px;resize:vertical;border-radius:8px;border:1px solid var(--dsh-evo-line-strong);background:var(--dsh-evo-bg);color:var(--dsh-evo-text);padding:10px 12px;font:400 13px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}",
      ".dsh-evo-coach-stack{display:grid;gap:12px;}",
      ".dsh-evo-coach-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}",
      ".dsh-evo-coach-q{background:var(--dsh-evo-surface);border:1px solid var(--dsh-evo-line);border-radius:10px;padding:12px 14px;display:grid;gap:8px;}",
      ".dsh-evo-coach-opts{display:flex;flex-wrap:wrap;gap:8px;}",
      ".dsh-evo-opt-btn{border:1px solid var(--dsh-evo-line-strong);background:var(--dsh-evo-bg);color:var(--dsh-evo-secondary);padding:6px 12px;border-radius:999px;font-size:12.5px;cursor:pointer;}",
      ".dsh-evo-opt-btn.selected{background:rgba(59,130,246,.18);border-color:var(--dsh-evo-accent);color:var(--dsh-evo-text);font-weight:600;}",
      ".dsh-evo-checklist{margin:0;padding-left:18px;color:var(--dsh-evo-secondary);font-size:12.5px;display:grid;gap:4px;}",
      ".dsh-evo-alert{padding:10px 14px;border-radius:9px;border:1px solid rgba(245,158,11,.45);background:rgba(245,158,11,.12);color:#fcd34d;font-size:13px;line-height:1.5;}",
      "@media (max-width:900px){.dsh-evo-metric.secondary{grid-column:span 6;}.dsh-evo-roster,.dsh-evo-mem-grid{grid-template-columns:1fr;}}",
      "@media (max-width:600px){.dsh-evo-shell{padding:16px;}.dsh-evo-metric.primary,.dsh-evo-metric.secondary{grid-column:span 12;}}",
    ].join("\n");

    function ensureStyles() {
      if (typeof document === "undefined") return;
      if (document.getElementById(STYLE_ID)) return;
      var style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = SCOPED_CSS;
      document.head.appendChild(style);
    }

    function EvoIcon(props) {
      var size = (props && props.size) || 16;
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: "1.7",
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", { d: "M7 18c0-4 2.5-6 5.5-7 2.5-.8 4.5-2.5 4.5-5" }),
        h("path", { d: "M6 8c2-2 4.5-2.6 7-1.8" }),
        h("circle", { cx: "17", cy: "6", r: "2" }),
        h("circle", { cx: "7", cy: "18", r: "2" }),
        h("circle", { cx: "6", cy: "8", r: "1.6" })
      );
    }

    function EvoWorkbench() {
      ensureStyles();
      var stateTuple = useState(null);
      var overview = stateTuple[0];
      var setOverview = stateTuple[1];

      var rosterTuple = useState(null);
      var roster = rosterTuple[0];
      var setRoster = rosterTuple[1];

      var groupsTuple = useState(["group/t2", "group/t1", "group/t0", "group/tier-auto", "group/pojia", "group/locmodel"]);
      var groups = groupsTuple[0];
      var setGroups = groupsTuple[1];

      var gwTuple = useState(false);
      var gwOnline = gwTuple[0];
      var setGwOnline = gwTuple[1];

      var tabTuple = useState("proposals");
      var activeTab = tabTuple[0];
      var setActiveTab = tabTuple[1];

      var tipTuple = useState("");
      var tip = tipTuple[0];
      var setTip = tipTuple[1];

      var errTuple = useState("");
      var errorText = errTuple[0];
      var setErrorText = errTuple[1];

      var busyTuple = useState(false);
      var busy = busyTuple[0];
      var setBusy = busyTuple[1];

      var userMemTuple = useState("");
      var userMemory = userMemTuple[0];
      var setUserMemory = userMemTuple[1];

      var userLimitTuple = useState(1500);
      var userLimit = userLimitTuple[0];
      var setUserLimit = userLimitTuple[1];

      var projectsTuple = useState([]);
      var projects = projectsTuple[0];
      var setProjects = projectsTuple[1];

      var activeProjTuple = useState("");
      var activeProjectId = activeProjTuple[0];
      var setActiveProjectId = activeProjTuple[1];

      var projMemTuple = useState("");
      var projectMemory = projMemTuple[0];
      var setProjectMemory = projMemTuple[1];

      var projLimitTuple = useState(2400);
      var projectLimit = projLimitTuple[0];
      var setProjectLimit = projLimitTuple[1];

      var memTipTuple = useState("");
      var memTip = memTipTuple[0];
      var setMemTip = memTipTuple[1];

      var coachEnabledTuple = useState(true);
      var coachEnabled = coachEnabledTuple[0];
      var setCoachEnabled = coachEnabledTuple[1];

      var coachModelTuple = useState("group/t2");
      var coachModel = coachModelTuple[0];
      var setCoachModel = coachModelTuple[1];

      var coachFallbackTuple = useState("");
      var coachFallbackModel = coachFallbackTuple[0];
      var setCoachFallbackModel = coachFallbackTuple[1];

      var coachNoticeTuple = useState("");
      var coachNotice = coachNoticeTuple[0];
      var setCoachNotice = coachNoticeTuple[1];

      var coachModelsTuple = useState(["group/t2", "group/t1", "group/t0", "group/tier-auto", "group/pojia", "group/locmodel"]);
      var coachModels = coachModelsTuple[0];
      var setCoachModels = coachModelsTuple[1];

      var coachProjTuple = useState("");
      var coachProjectId = coachProjTuple[0];
      var setCoachProjectId = coachProjTuple[1];

      var coachDraftTuple = useState("");
      var coachDraft = coachDraftTuple[0];
      var setCoachDraft = coachDraftTuple[1];

      var coachQuestionsTuple = useState([]);
      var coachQuestions = coachQuestionsTuple[0];
      var setCoachQuestions = coachQuestionsTuple[1];

      var coachAnswersTuple = useState({});
      var coachAnswers = coachAnswersTuple[0];
      var setCoachAnswers = coachAnswersTuple[1];

      var coachOutputTuple = useState("");
      var coachOutput = coachOutputTuple[0];
      var setCoachOutput = coachOutputTuple[1];

      var coachChecklistTuple = useState([]);
      var coachChecklist = coachChecklistTuple[0];
      var setCoachChecklist = coachChecklistTuple[1];

      var coachMetaTuple = useState("生成后可一键复制，直接粘到 DSH 对话框发送");
      var coachMeta = coachMetaTuple[0];
      var setCoachMeta = coachMetaTuple[1];

      var coachTipTuple = useState("");
      var coachTip = coachTipTuple[0];
      var setCoachTip = coachTipTuple[1];

      var coachBusyTuple = useState(false);
      var coachBusy = coachBusyTuple[0];
      var setCoachBusy = coachBusyTuple[1];

      var coachActivePlanTuple = useState(null);
      var coachActivePlan = coachActivePlanTuple[0];
      var setCoachActivePlan = coachActivePlanTuple[1];

      var flashTip = useCallback(function (msg) {
        setTip(msg);
        setTimeout(function () {
          setTip(function (cur) { return cur === msg ? "" : cur; });
        }, 2600);
      }, []);

      var loadAll = useCallback(async function () {
        try {
          var responses = await Promise.all([
            apiFetch("/overview"),
            apiFetch("/routing"),
          ]);
          if (!responses[0].ok) throw new Error("HTTP " + responses[0].status);
          var ov = await responses[0].json();
          setOverview(ov);
          setErrorText("");
          if (responses[1].ok) {
            var rt = await responses[1].json();
            setRoster(rt.roster || ov.roster);
            setGroups(rt.availableModels || ov.availableModels || []);
            setGwOnline(Boolean(rt.gatewayReachable));
          } else if (ov.roster) {
            setRoster(ov.roster);
            setGroups(ov.availableModels || []);
          }
        } catch (err) {
          setErrorText("暂未连接到本地进化服务（" + API_BASE + "）。请确认插件已启用，或点击重试。");
        }
      }, []);

      var loadMemory = useCallback(async function (projectId) {
        try {
          var qs = projectId ? "?project=" + encodeURIComponent(projectId) : "";
          var res = await apiFetch("/memory" + qs);
          if (!res.ok) return;
          var snap = await res.json();
          setUserMemory(snap.userMemory || "");
          setUserLimit(snap.userLimit || 1500);
          var list = Array.isArray(snap.projects) ? snap.projects : [];
          setProjects(list);
          var chosen = snap.activeProjectId || projectId || (list[0] && list[0].projectId) || "";
          setActiveProjectId(chosen);
          setProjectMemory(snap.projectMemory || "");
          setProjectLimit(snap.projectLimit || 2400);
        } catch (err) {
          setMemTip("读取记忆本失败");
        }
      }, []);

      var loadCoachMeta = useCallback(async function () {
        try {
          var res = await apiFetch("/prompt-coach");
          if (!res.ok) return;
          var data = await res.json();
          setCoachEnabled(data.enabled !== false);
          if (data.model) setCoachModel(data.model);
          setCoachFallbackModel(typeof data.fallbackModel === "string" ? data.fallbackModel : "");
          var list = Array.isArray(data.availableModels) ? data.availableModels : [];
          if (list.length > 0 || data.model) {
            setCoachModels(Array.from(new Set(list.concat(data.model ? [data.model] : []))));
          }
          if (Array.isArray(data.projects)) {
            setProjects(data.projects);
          }
          setCoachActivePlan(data.activePlan || null);
        } catch (err) {
          setCoachTip("读取提示词助手配置失败");
        }
      }, []);

      useEffect(function () {
        loadAll();
        loadMemory("");
        loadCoachMeta();
      }, [loadAll, loadMemory, loadCoachMeta]);

      var setAutonomy = async function (level) {
        await apiFetch("/autonomy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ level: level }),
        });
        await loadAll();
      };

      var runDreamer = async function () {
        setBusy(true);
        try {
          await apiFetch("/dreamer/run", { method: "POST" });
          await loadAll();
          setActiveTab("reports");
          flashTip("整理完成，已生成最新战报");
        } finally {
          setBusy(false);
        }
      };

      var refreshGroups = async function () {
        var res = await apiFetch("/routing");
        if (res.ok) {
          var rt = await res.json();
          setGroups(rt.availableModels || []);
          setGwOnline(Boolean(rt.gatewayReachable));
          flashTip("已同步最新 Magpie 路由组");
        }
      };

      var toggleRole = function (roleKey) {
        if (!roster || !roster[roleKey]) return;
        var next = Object.assign({}, roster);
        next[roleKey] = Object.assign({}, roster[roleKey], { enabled: !roster[roleKey].enabled });
        setRoster(next);
      };

      var changeRoleGroup = function (roleKey, value) {
        if (!roster || !roster[roleKey]) return;
        var next = Object.assign({}, roster);
        next[roleKey] = Object.assign({}, roster[roleKey], { model: value });
        setRoster(next);
      };

      var saveRoster = async function () {
        if (!roster) return;
        var res = await apiFetch("/routing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dailyWorker: roster.dailyWorker,
            auditor: roster.auditor,
            escalation: roster.escalation,
          }),
        });
        if (res.ok) {
          flashTip("排班已保存并生效");
          await loadAll();
        } else {
          flashTip("保存失败，请重试");
        }
      };

      var actProposal = async function (id, action) {
        await apiFetch("/proposals/action", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ proposalId: id, action: action }),
        });
        await loadAll();
      };

      var flashMemTip = function (msg) {
        setMemTip(msg);
        setTimeout(function () {
          setMemTip(function (cur) { return cur === msg ? "" : cur; });
        }, 2600);
      };

      var createProjectMemory = function () {
        if (typeof window === "undefined" || typeof window.prompt !== "function") return;
        var raw = window.prompt("请输入新项目名称（用于隔离 MEMORY.md）：", "");
        if (!raw || !raw.trim()) return;
        var id = raw.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "default";
        setActiveProjectId(id);
        setProjectMemory("");
        setProjects(function (prev) {
          if (prev.some(function (p) { return p.projectId === id; })) return prev;
          return [{ projectId: id, chars: 0, limit: projectLimit, updatedAt: new Date().toISOString() }].concat(prev);
        });
      };

      var saveUserMemory = async function () {
        var res = await apiFetch("/memory/user", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: userMemory }),
        });
        if (res.ok) {
          var data = await res.json();
          setUserMemory(data.content || "");
          flashMemTip(data.truncated ? "全局记忆已脱敏并截断保存" : "全局记忆已保存");
        } else {
          flashMemTip("全局记忆保存失败");
        }
      };

      var flashCoachTip = function (msg) {
        setCoachTip(msg);
        setTimeout(function () {
          setCoachTip(function (cur) { return cur === msg ? "" : cur; });
        }, 3000);
      };

      var saveCoachConfig = async function (patch) {
        var res = await apiFetch("/prompt-coach/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (res.ok) {
          var data = await res.json();
          var nextOn = data.enabled !== false;
          setCoachEnabled(nextOn);
          if (data.model) setCoachModel(data.model);
          if (typeof data.fallbackModel === "string") setCoachFallbackModel(data.fallbackModel);
          var msg = nextOn
            ? (patch.fallbackModel !== undefined
                ? (data.fallbackModel ? "已设备用组：" + data.fallbackModel : "已设为拒答时自动跳过，交由当前对话模型自行判断")
                : "随身辅助大脑已上岗（" + (data.model || coachModel) + "）")
            : "随身辅助大脑已休息（已实时卸载，0 花费）";
          flashTip(msg);
          flashCoachTip(msg);
        }
      };

      var saveCoachModel = async function (nextModel) {
        setCoachModel(nextModel);
        await saveCoachConfig({ model: nextModel });
      };

      var toggleCoachEnabled = async function () {
        await saveCoachConfig({ enabled: !coachEnabled });
      };

      var runCoach = async function (mode, useAnswers) {
        var trimmed = String(coachDraft || "").trim();
        if (!trimmed) {
          flashCoachTip("请先写一句你的想法或需求");
          return;
        }
        var picked = useAnswers
          ? coachQuestions
              .filter(function (q) { return Boolean(coachAnswers[q.id]); })
              .map(function (q) { return { question: q.question, answer: coachAnswers[q.id] }; })
          : [];
        setCoachBusy(true);
        flashCoachTip(mode === "clarify" ? "正在帮你出选择题…" : mode === "plan" ? "强脑正在拆分施工清单…" : mode === "verify" ? "正在做交作业验收…" : "正在整理专业提示词…");
        try {
          var reqBody = mode === "verify"
            ? {
                draft: (coachActivePlan && coachActivePlan.goal) || trimmed,
                resultSummary: trimmed,
                mode: mode,
                model: coachModel,
                projectId: coachProjectId,
              }
            : {
                draft: trimmed,
                mode: mode,
                model: coachModel,
                projectId: coachProjectId,
                answers: picked,
              };
          var res = await apiFetch("/prompt-coach", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(reqBody),
          });
          if (!res.ok) {
            flashCoachTip("生成失败，请重试");
            return;
          }
          var data = await res.json();
          setCoachNotice(data.notice || "");
          setCoachOutput(data.refinedPrompt || "");
          setCoachChecklist(Array.isArray(data.checklist) ? data.checklist : []);
          var vLabel = data.verification
            ? (data.verification.verdict === "pass" ? "✅ 验收通过" : data.verification.verdict === "needs_fix" ? "❌ 验收打回，需补齐" : "⏭️ 已跳过验收")
            : "";
          setCoachMeta(
            (vLabel || (data.refused ? "⚠️ 辅助大脑拒答" : data.fallbackOffline ? "离线模板兜底" : "已由 " + data.model + " 生成")) +
            (data.usedMemory ? " · 已附带记忆本" : "")
          );
          if (mode === "clarify") {
            setCoachQuestions(Array.isArray(data.questions) ? data.questions : []);
            setCoachAnswers({});
          }
          if (data.plan) {
            setCoachActivePlan(data.plan);
          }
          flashCoachTip(vLabel || (data.refused ? "辅助大脑已跳过，交由当前对话模型自行判断" : data.fallbackOffline ? "网关暂不可用，已用本地模板兜底" : "已生成完毕，可一键复制"));
        } finally {
          setCoachBusy(false);
        }
      };

      var togglePlanStep = async function (stepId, nextStatus) {
        var res = await apiFetch("/prompt-coach/plan/step", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ stepId: stepId, status: nextStatus }),
        });
        if (res.ok) {
          var data = await res.json();
          setCoachActivePlan(data.activePlan || null);
        }
      };

      var clearCoachPlan = async function () {
        var res = await apiFetch("/prompt-coach/plan/clear", { method: "POST" });
        if (res.ok) {
          setCoachActivePlan(null);
          flashCoachTip("已清空施工清单");
        }
      };

      var copyCoachOutput = async function () {
        if (!coachOutput) {
          flashCoachTip("还没有可复制的内容");
          return;
        }
        try {
          if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            await navigator.clipboard.writeText(coachOutput);
            flashCoachTip("已复制到剪贴板");
          } else {
            flashCoachTip("请选中文本框按 Ctrl+C 复制");
          }
        } catch (err) {
          flashCoachTip("请选中文本框按 Ctrl+C 复制");
        }
      };

      var saveProjectMemory = async function () {
        if (!activeProjectId) {
          flashMemTip("请先新建或选择项目");
          return;
        }
        var res = await apiFetch("/memory/project", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: activeProjectId, content: projectMemory }),
        });
        if (res.ok) {
          var data = await res.json();
          setProjectMemory(data.content || "");
          setActiveProjectId(data.projectId || activeProjectId);
          flashMemTip(data.truncated ? "项目记忆已脱敏并截断保存" : "项目记忆已保存");
          await loadMemory(data.projectId || activeProjectId);
        } else {
          flashMemTip("项目记忆保存失败");
        }
      };

      if (errorText && !overview) {
        return h(
          "div",
          { className: "dsh-evo-root" },
          h(
            "div",
            { className: "dsh-evo-shell" },
            h(
              "div",
              { className: "dsh-evo-card", style: { textAlign: "center", padding: "48px 24px" } },
              h("h2", { className: "dsh-evo-title", style: { marginBottom: "8px" } }, "进化中心"),
              h("p", { style: { color: "#9ca3af", marginBottom: "18px" } }, errorText),
              h("button", { className: "dsh-evo-btn primary", onClick: loadAll }, "重试连接")
            )
          )
        );
      }

      if (!overview) {
        return h(
          "div",
          { className: "dsh-evo-root" },
          h(
            "div",
            { className: "dsh-evo-shell" },
            h("div", { className: "dsh-evo-card dsh-evo-empty" }, "正在加载进化中心数据…")
          )
        );
      }

      var m = overview.metrics;
      var metricDefs = [
        { cls: "primary", label: "预估省下 Token", value: Number(m.estimatedTokensSaved || 0).toLocaleString(), sub: "靠技能复用、避坑修正与编译插件累计节约" },
        { cls: "primary", label: "活跃技能手册", value: m.activeSkills + " 本", sub: "平时仅注入精简目录，命中时按需展开" },
        { cls: "secondary", label: "已打包小程序", value: m.compiledPlugins + " 个", sub: "多步经验固化" },
        { cls: "secondary", label: "疫苗拦坑 / 修正", value: m.totalVaccineInterventions + " 次", sub: "避免无效重试" },
        { cls: "secondary", label: "微剂量借脑", value: m.teacherEscalations + " 次", sub: "卡壳单步破局" },
        { cls: "secondary", label: "今日剩余预算", value: Number(m.budgetRemaining || 0).toLocaleString(), sub: "防进化烧钱闸门" },
      ];

      return h(
        "div",
        { className: "dsh-evo-root" },
        h(
          "div",
          { className: "dsh-evo-shell" },
          // Header
          h(
            "header",
            { className: "dsh-evo-header" },
            h(
              "div",
              null,
              h(
                "div",
                { className: "dsh-evo-title-row" },
                h("h1", { className: "dsh-evo-title" }, "进化中心"),
                h(
                  "span",
                  { className: "dsh-evo-seal" },
                  h("span", { className: "dsh-evo-dot " + (overview.kernelIntegrity.valid ? "ok" : "bad") }),
                  overview.kernelIntegrity.valid ? "安全封条完好" : "警告：安全封条被改动"
                )
              ),
              h("div", { className: "dsh-evo-sub" }, "DSH-Evo · 弱模型战力放大 · Magpie 路由排班")
            ),
            h(
              "div",
              { className: "dsh-evo-actions" },
              h(
                "div",
                { className: "dsh-evo-seg", role: "group", "aria-label": "进化放权档位" },
                [1, 2, 3].map(function (lv) {
                  var label = lv === 1 ? "1档 保守" : lv === 2 ? "2档 顺手托管" : "3档 全速";
                  return h(
                    "button",
                    {
                      key: lv,
                      type: "button",
                      className: "dsh-evo-seg-btn" + (overview.autonomyLevel === lv ? " active" : ""),
                      onClick: function () { setAutonomy(lv); },
                    },
                    label
                  );
                })
              ),
              h(
                "button",
                { type: "button", className: "dsh-evo-btn", disabled: busy, onClick: runDreamer },
                busy ? "整理中…" : "立即整理"
              )
            )
          ),
          // Bento Metrics
          h(
            "div",
            { className: "dsh-evo-bento" },
            metricDefs.map(function (item) {
              return h(
                "div",
                { key: item.label, className: "dsh-evo-card dsh-evo-metric " + item.cls },
                h("div", { className: "dsh-evo-metric-label" }, item.label),
                h("div", { className: "dsh-evo-metric-val" }, item.value),
                h("div", { className: "dsh-evo-metric-sub" }, item.sub)
              );
            })
          ),
          // 3 Role Roster Panel (Pure <select> dropdown, no text input)
          h(
            "section",
            { className: "dsh-evo-card" },
            h(
              "div",
              { className: "dsh-evo-sec-head" },
              h("h2", { className: "dsh-evo-sec-title" }, "3 岗位排班开关与选人台"),
              h(
                "div",
                { className: "dsh-evo-meta" },
                h("span", { className: "dsh-evo-dot " + (gwOnline ? "ok" : "off") }),
                gwOnline ? "Magpie 网关在线 · 关掉即 0 花费" : "Magpie 网关离线 · 显示内置路由组"
              )
            ),
            h(
              "div",
              { className: "dsh-evo-roster" },
              ROLES.map(function (r) {
                var item = (roster && roster[r.key]) || { enabled: true, model: "group/t2" };
                var options = Array.from(new Set(groups.concat([item.model])));
                return h(
                  "div",
                  { key: r.key, className: "dsh-evo-role" + (item.enabled ? "" : " off") },
                  h(
                    "div",
                    { className: "dsh-evo-role-top" },
                    h(
                      "div",
                      null,
                      h("div", { className: "dsh-evo-role-name" }, r.name),
                      h("div", { className: "dsh-evo-role-desc" }, r.desc)
                    ),
                    h(
                      "div",
                      { className: "dsh-evo-switch", onClick: function () { toggleRole(r.key); } },
                      h("span", null, item.enabled ? "已上岗" : "已休息"),
                      h("button", {
                        type: "button",
                        role: "switch",
                        "aria-checked": String(item.enabled),
                        "aria-label": "启用" + r.name,
                        className: "dsh-evo-switch-btn" + (item.enabled ? " on" : ""),
                      })
                    )
                  ),
                  h(
                    "select",
                    {
                      className: "dsh-evo-select",
                      value: item.model,
                      disabled: !item.enabled,
                      "aria-label": r.name + "路由组",
                      onChange: function (e) { changeRoleGroup(r.key, e.target.value); },
                    },
                    options.map(function (g) {
                      return h("option", { key: g, value: g }, GROUP_LABELS[g] || g);
                    })
                  )
                );
              })
            ),
            h(
              "div",
              { className: "dsh-evo-role" + (coachEnabled ? "" : " off"), style: { marginTop: "12px" } },
              h(
                "div",
                { className: "dsh-evo-role-top", style: { alignItems: "center", flexWrap: "wrap", gap: "12px" } },
                h(
                  "div",
                  { style: { flex: 1, minWidth: "220px" } },
                  h("div", { className: "dsh-evo-role-name" }, "随身辅助大脑（平时对话自动生效）"),
                  h("div", { className: "dsh-evo-role-desc" }, "打开后，平时聊天自动覆盖「理清需求 → 强脑出清单 → 报错纠偏 → 交作业验收」全流程；关掉即卸载工具（0 花费）")
                ),
                h(
                  "div",
                  { style: { flex: 1, minWidth: "220px" } },
                  h("div", { className: "dsh-evo-role-desc", style: { marginBottom: "4px" } }, "主选辅助大脑路由组"),
                  h(
                    "select",
                    {
                      className: "dsh-evo-select",
                      value: coachModel,
                      disabled: !coachEnabled,
                      "aria-label": "随身辅助大脑路由组",
                      onChange: function (e) { saveCoachModel(e.target.value); },
                    },
                    Array.from(new Set(coachModels.concat(coachModel ? [coachModel] : []))).map(function (m) {
                      return h("option", { key: m, value: m }, GROUP_LABELS[m] || m);
                    })
                  )
                ),
                h(
                  "div",
                  { style: { flex: 1, minWidth: "220px" } },
                  h("div", { className: "dsh-evo-role-desc", style: { marginBottom: "4px" } }, "拒答/失败时自动切备用组"),
                  h(
                    "select",
                    {
                      className: "dsh-evo-select",
                      value: coachFallbackModel,
                      disabled: !coachEnabled,
                      "aria-label": "随身辅助大脑备用路由组",
                      onChange: function (e) { saveCoachConfig({ fallbackModel: e.target.value }); },
                    },
                    [h("option", { key: "__none__", value: "" }, "跳过辅助大脑，由当前对话模型自行判断（默认）")].concat(
                      Array.from(new Set(coachModels.concat(coachFallbackModel ? [coachFallbackModel] : []))).map(function (m) {
                        return h("option", { key: m, value: m }, GROUP_LABELS[m] || m);
                      })
                    )
                  )
                ),
                h(
                  "div",
                  { className: "dsh-evo-switch", onClick: toggleCoachEnabled },
                  h("span", null, coachEnabled ? "已上岗" : "已休息"),
                  h("button", {
                    type: "button",
                    role: "switch",
                    "aria-checked": String(coachEnabled),
                    "aria-label": "启用随身辅助大脑",
                    className: "dsh-evo-switch-btn" + (coachEnabled ? " on" : ""),
                  })
                )
              )
            ),
            h(
              "div",
              { className: "dsh-evo-foot" },
              h("span", { className: "dsh-evo-tip", role: "status" }, tip),
              h("button", { type: "button", className: "dsh-evo-btn", onClick: refreshGroups }, "刷新路由组"),
              h("button", { type: "button", className: "dsh-evo-btn primary", onClick: saveRoster }, "保存排班")
            )
          ),
          // 3 Tabs Panel
          h(
            "section",
            { className: "dsh-evo-card" },
            h(
              "div",
              { className: "dsh-evo-tabs", role: "tablist" },
              [
                { id: "proposals", label: "进化提案与审批" },
                { id: "skills", label: "技能手册与血缘" },
                { id: "reports", label: "每日进化战报" },
                { id: "memory", label: "记忆本（USER / 项目）" },
                { id: "coach", label: "提示词 / 需求助手" },
              ].map(function (t) {
                return h(
                  "button",
                  {
                    key: t.id,
                    type: "button",
                    role: "tab",
                    "aria-selected": String(activeTab === t.id),
                    className: "dsh-evo-tab" + (activeTab === t.id ? " active" : ""),
                    onClick: function () {
                      setActiveTab(t.id);
                      if (t.id === "memory") loadMemory(activeProjectId);
                      if (t.id === "coach") loadCoachMeta();
                    },
                  },
                  t.label
                );
              })
            ),
            activeTab === "proposals"
              ? h(
                  "div",
                  { className: "dsh-evo-table-wrap", role: "tabpanel" },
                  overview.proposals.length === 0
                    ? h("div", { className: "dsh-evo-empty" }, "暂无待处理进化提案，日常使用中系统会自动沉淀并提交。")
                    : h(
                        "table",
                        { className: "dsh-evo-table" },
                        h(
                          "thead",
                          null,
                          h("tr", null, h("th", null, "提案"), h("th", null, "层级"), h("th", null, "目标"), h("th", null, "状态"), h("th", null, "说明与审计"), h("th", null, "操作"))
                        ),
                        h(
                          "tbody",
                          null,
                          overview.proposals.map(function (p) {
                            var canReview = p.lifecycle === "awaiting_human" || p.lifecycle === "auditing";
                            var canRollback = (p.lifecycle === "promoted" || p.lifecycle === "canary") && Boolean(p.rollbackPointer);
                            return h(
                              "tr",
                              { key: p.proposalId },
                              h("td", null, h("code", null, p.proposalId)),
                              h("td", null, h("span", { className: "dsh-evo-pill" }, p.targetLayer)),
                              h("td", null, p.targetId),
                              h("td", null, h("span", { className: "dsh-evo-pill" }, STATUS_LABELS[p.lifecycle] || p.lifecycle)),
                              h(
                                "td",
                                null,
                                p.rationale,
                                h(
                                  "div",
                                  { style: { fontSize: "11.5px", color: "#6b7280", marginTop: "4px" } },
                                  p.auditResult ? "审稿: " + p.auditResult.reviewerModelId + " (" + p.auditResult.verdict + ")" : "未审计"
                                )
                              ),
                              h(
                                "td",
                                { style: { whiteSpace: "nowrap" } },
                                canReview ? h("button", { type: "button", className: "dsh-evo-btn approve", onClick: function () { actProposal(p.proposalId, "approve"); } }, "批准") : null,
                                canReview ? h("button", { type: "button", className: "dsh-evo-btn reject", onClick: function () { actProposal(p.proposalId, "reject"); } }, "驳回") : null,
                                canRollback ? h("button", { type: "button", className: "dsh-evo-btn rollback", onClick: function () { actProposal(p.proposalId, "rollback"); } }, "一键撤回") : null
                              )
                            );
                          })
                        )
                      )
                )
              : null,
            activeTab === "skills"
              ? h(
                  "div",
                  { className: "dsh-evo-table-wrap", role: "tabpanel" },
                  overview.skills.length === 0
                    ? h("div", { className: "dsh-evo-empty" }, "暂无技能手册记录，完成 3 次相似任务后会自动沉淀第一本手册。")
                    : h(
                        "table",
                        { className: "dsh-evo-table" },
                        h(
                          "thead",
                          null,
                          h("tr", null, h("th", null, "技能ID"), h("th", null, "名称"), h("th", null, "版本"), h("th", null, "命中"), h("th", null, "成功率"), h("th", null, "来源轨迹"), h("th", null, "已编译插件"))
                        ),
                        h(
                          "tbody",
                          null,
                          overview.skills.map(function (s) {
                            return h(
                              "tr",
                              { key: s.id },
                              h("td", null, h("code", null, s.id)),
                              h("td", null, s.name),
                              h("td", null, h("span", { className: "dsh-evo-pill" }, "v" + s.version)),
                              h("td", null, String(s.hitCount)),
                              h("td", null, Math.round((s.successRate || 0) * 100) + "%"),
                              h("td", { style: { color: "#9ca3af", fontSize: "12px" } }, (s.lineageTrajectoryIds || []).join(", ") || "—"),
                              h("td", null, s.compiledPluginId || "—")
                            );
                          })
                        )
                      )
                )
              : null,
            activeTab === "reports"
              ? h(
                  "pre",
                  { className: "dsh-evo-report", role: "tabpanel" },
                  overview.reports && overview.reports.length ? overview.reports[0] : "今日战报尚未生成，点击右上角「立即整理」即可生成。"
                )
              : null,
            activeTab === "memory"
              ? h(
                  "div",
                  { className: "dsh-evo-mem-grid", role: "tabpanel" },
                  h(
                    "div",
                    { className: "dsh-evo-mem-card" },
                    h(
                      "div",
                      { className: "dsh-evo-mem-bar" },
                      h(
                        "div",
                        null,
                        h("div", { className: "dsh-evo-role-name" }, "全局用户记忆（USER.md）"),
                        h("div", { className: "dsh-evo-role-desc" }, "跨项目通用习惯与硬约束，自动脱敏")
                      ),
                      h("span", { className: "dsh-evo-mem-count" }, userMemory.length + " / " + userLimit + " 字")
                    ),
                    h("textarea", {
                      className: "dsh-evo-textarea",
                      value: userMemory,
                      placeholder: "例如：\n- 回答全程使用简体中文\n- 默认用 PowerShell 5.1 语法",
                      onChange: function (e) { setUserMemory(e.target.value); },
                    }),
                    h(
                      "div",
                      { className: "dsh-evo-mem-bar" },
                      h("span", { className: "dsh-evo-tip" }, memTip),
                      h("button", { type: "button", className: "dsh-evo-btn primary", onClick: saveUserMemory }, "保存全局记忆")
                    )
                  ),
                  h(
                    "div",
                    { className: "dsh-evo-mem-card" },
                    h(
                      "div",
                      { className: "dsh-evo-mem-bar" },
                      h(
                        "div",
                        null,
                        h("div", { className: "dsh-evo-role-name" }, "项目隔离记忆（MEMORY.md）"),
                        h("div", { className: "dsh-evo-role-desc" }, "不同项目分开记录，避免串台")
                      ),
                      h("span", { className: "dsh-evo-mem-count" }, projectMemory.length + " / " + projectLimit + " 字")
                    ),
                    h(
                      "div",
                      { className: "dsh-evo-mem-bar" },
                      h(
                        "select",
                        {
                          className: "dsh-evo-select",
                          style: { flex: 1 },
                          value: activeProjectId,
                          "aria-label": "选择项目记忆本",
                          onChange: function (e) { loadMemory(e.target.value); },
                        },
                        projects.length === 0 && !activeProjectId
                          ? h("option", { value: "" }, "暂无项目（点右侧新建）")
                          : Array.from(new Set(projects.map(function (p) { return p.projectId; }).concat(activeProjectId ? [activeProjectId] : []))).map(function (id) {
                              return h("option", { key: id, value: id }, id);
                            })
                      ),
                      h("button", { type: "button", className: "dsh-evo-btn", onClick: createProjectMemory }, "新建项目")
                    ),
                    h("textarea", {
                      className: "dsh-evo-textarea",
                      value: projectMemory,
                      placeholder: "先选择或新建一个项目，再记录该项目专属约定。",
                      onChange: function (e) { setProjectMemory(e.target.value); },
                    }),
                    h(
                      "div",
                      { className: "dsh-evo-mem-bar" },
                      h("span", { className: "dsh-evo-tip" }, memTip),
                      h("button", { type: "button", className: "dsh-evo-btn primary", onClick: saveProjectMemory }, "保存项目记忆")
                    )
                  )
                )
              : null,
            activeTab === "coach"
              ? h(
                  "div",
                  { className: "dsh-evo-coach-stack", role: "tabpanel" },
                  h(
                    "div",
                    { className: "dsh-evo-coach-bar", style: { justifyContent: "space-between" } },
                    h(
                      "div",
                      { className: "dsh-evo-role-desc" },
                      coachEnabled
                        ? "开启后在平时对话中自动生效，不用切换本页；这里可随时试跑或微调。"
                        : "已休息（工具已实时卸载，0 花费）。重新打开开关即可恢复对话内辅助。"
                    ),
                    h(
                      "div",
                      { className: "dsh-evo-switch", onClick: toggleCoachEnabled },
                      h("span", null, coachEnabled ? "已上岗" : "已休息"),
                      h("button", {
                        type: "button",
                        role: "switch",
                        "aria-checked": String(coachEnabled),
                        "aria-label": "切换随身辅助大脑开关",
                        className: "dsh-evo-switch-btn" + (coachEnabled ? " on" : ""),
                      })
                    )
                  ),
                  h(
                    "div",
                    { className: "dsh-evo-coach-bar" },
                    h(
                      "div",
                      { style: { flex: 1, minWidth: "220px" } },
                      h("div", { className: "dsh-evo-role-desc", style: { marginBottom: "4px" } }, "选择辅助大脑（Magpie 路由组，切换即记住）"),
                      h(
                        "select",
                        {
                          className: "dsh-evo-select",
                          value: coachModel,
                          disabled: !coachEnabled,
                          "aria-label": "提示词助手路由组",
                          onChange: function (e) { saveCoachModel(e.target.value); },
                        },
                        Array.from(new Set(coachModels.concat(coachModel ? [coachModel] : []))).map(function (m) {
                          return h("option", { key: m, value: m }, GROUP_LABELS[m] || m);
                        })
                      )
                    ),
                    h(
                      "div",
                      { style: { flex: 1, minWidth: "220px" } },
                      h("div", { className: "dsh-evo-role-desc", style: { marginBottom: "4px" } }, "拒答/失败时自动切备用组"),
                      h(
                        "select",
                        {
                          className: "dsh-evo-select",
                          value: coachFallbackModel,
                          disabled: !coachEnabled,
                          "aria-label": "提示词助手备用路由组",
                          onChange: function (e) { saveCoachConfig({ fallbackModel: e.target.value }); },
                        },
                        [h("option", { key: "__none__", value: "" }, "跳过辅助大脑，由当前对话模型自行判断（默认）")].concat(
                          Array.from(new Set(coachModels.concat(coachFallbackModel ? [coachFallbackModel] : []))).map(function (m) {
                            return h("option", { key: m, value: m }, GROUP_LABELS[m] || m);
                          })
                        )
                      )
                    ),
                    h(
                      "div",
                      { style: { flex: 1, minWidth: "200px" } },
                      h("div", { className: "dsh-evo-role-desc", style: { marginBottom: "4px" } }, "附带记忆本范围（自动带上 USER.md）"),
                      h(
                        "select",
                        {
                          className: "dsh-evo-select",
                          value: coachProjectId,
                          "aria-label": "附带项目记忆本",
                          onChange: function (e) { setCoachProjectId(e.target.value); },
                        },
                        [h("option", { key: "__none__", value: "" }, "仅附带全局 USER.md")].concat(
                          projects.map(function (p) {
                            return h("option", { key: p.projectId, value: p.projectId }, p.projectId + "（附带项目 MEMORY.md）");
                          })
                        )
                      )
                    )
                  ),
                  h(
                    "div",
                    null,
                    h("div", { className: "dsh-evo-role-desc", style: { marginBottom: "6px" } }, "把你的模糊想法用大白话写下来（会自动脱敏）"),
                    h("textarea", {
                      className: "dsh-evo-textarea",
                      style: { minHeight: "110px" },
                      value: coachDraft,
                      placeholder: "例如：帮我做个能自动整理文件夹里发票和 PDF 的小工具，但我不确定怎么做最省事。",
                      onChange: function (e) { setCoachDraft(e.target.value); },
                    })
                  ),
                  h(
                    "div",
                    { className: "dsh-evo-coach-bar" },
                    h("button", { type: "button", className: "dsh-evo-btn", disabled: coachBusy || !coachEnabled, onClick: function () { runCoach("clarify", false); } }, "① 先问我几个选择题"),
                    h("button", { type: "button", className: "dsh-evo-btn", disabled: coachBusy || !coachEnabled, onClick: function () { runCoach("rewrite", false); } }, "② 直接生成专业提示词"),
                    h("button", { type: "button", className: "dsh-evo-btn primary", disabled: coachBusy || !coachEnabled, onClick: function () { runCoach("plan", false); } }, "③ 强脑出施工清单（弱脑照着干）"),
                    h("button", { type: "button", className: "dsh-evo-btn", disabled: coachBusy || !coachEnabled, onClick: function () { runCoach("verify", false); } }, "④ 交作业验收（检查结果）"),
                    h("span", { className: "dsh-evo-tip", role: "status" }, coachTip)
                  ),
                  coachNotice
                    ? h("div", { className: "dsh-evo-alert", role: "alert" }, coachNotice)
                    : null,
                  coachActivePlan && Array.isArray(coachActivePlan.steps) && coachActivePlan.steps.length > 0
                    ? h(
                        "div",
                        { className: "dsh-evo-mem-card" },
                        h(
                          "div",
                          { className: "dsh-evo-mem-bar" },
                          h(
                            "div",
                            null,
                            h("div", { className: "dsh-evo-role-name" }, "当前强脑施工清单（自动钉进对话上下文）"),
                            h(
                              "div",
                              { className: "dsh-evo-role-desc" },
                              "来源：" + (coachActivePlan.model || "") + " · 进度 " +
                              coachActivePlan.steps.filter(function (s) { return s.status === "done"; }).length +
                              "/" + coachActivePlan.steps.length
                            )
                          ),
                          h("button", { type: "button", className: "dsh-evo-btn reject", onClick: clearCoachPlan }, "清空清单")
                        ),
                        h("div", { className: "dsh-evo-role-desc" }, "目标：" + coachActivePlan.goal),
                        h(
                          "div",
                          { className: "dsh-evo-coach-stack" },
                          coachActivePlan.steps.map(function (s, idx) {
                            var isDone = s.status === "done";
                            return h(
                              "div",
                              { key: s.id, className: "dsh-evo-coach-q", style: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "10px" } },
                              h(
                                "div",
                                { style: { flex: 1 } },
                                h("div", { className: "dsh-evo-role-name" }, String(idx + 1) + ". " + s.title),
                                h("div", { className: "dsh-evo-role-desc" }, s.action + (s.verifyHint ? "（检查：" + s.verifyHint + "）" : ""))
                              ),
                              h(
                                "button",
                                {
                                  type: "button",
                                  className: "dsh-evo-opt-btn" + (isDone ? " selected" : ""),
                                  onClick: function () { togglePlanStep(s.id, isDone ? "pending" : "done"); },
                                },
                                isDone ? "✓ 已完成" : "○ 待做"
                              )
                            );
                          })
                        ),
                        coachActivePlan.verifyCommand
                          ? h("div", { className: "dsh-evo-role-desc" }, "最终验收：" + coachActivePlan.verifyCommand)
                          : null,
                        coachActivePlan.replanTriggers && coachActivePlan.replanTriggers.length > 0
                          ? h("div", { className: "dsh-evo-role-desc" }, "回呼强脑条件：" + coachActivePlan.replanTriggers.join("；"))
                          : null
                      )
                    : null,
                  coachQuestions.length > 0
                    ? h(
                        "div",
                        { className: "dsh-evo-coach-stack" },
                        coachQuestions.map(function (q) {
                          return h(
                            "div",
                            { key: q.id, className: "dsh-evo-coach-q" },
                            h("div", { className: "dsh-evo-role-name" }, q.question),
                            h(
                              "div",
                              { className: "dsh-evo-coach-opts" },
                              (q.options || []).map(function (opt) {
                                var selected = coachAnswers[q.id] === opt;
                                return h(
                                  "button",
                                  {
                                    key: opt,
                                    type: "button",
                                    className: "dsh-evo-opt-btn" + (selected ? " selected" : ""),
                                    onClick: function () {
                                      setCoachAnswers(function (prev) {
                                        var next = Object.assign({}, prev);
                                        next[q.id] = opt;
                                        return next;
                                      });
                                    },
                                  },
                                  opt
                                );
                              })
                            )
                          );
                        }),
                        h(
                          "div",
                          null,
                          h(
                            "button",
                            { type: "button", className: "dsh-evo-btn primary", disabled: coachBusy, onClick: function () { runCoach("rewrite", true); } },
                            "按我的选择合成最终提示词"
                          )
                        )
                      )
                    : null,
                  h(
                    "div",
                    { className: "dsh-evo-mem-card" },
                    h(
                      "div",
                      { className: "dsh-evo-mem-bar" },
                      h(
                        "div",
                        null,
                        h("div", { className: "dsh-evo-role-name" }, "整理后的专业提示词"),
                        h("div", { className: "dsh-evo-role-desc" }, coachMeta)
                      ),
                      h("button", { type: "button", className: "dsh-evo-btn", onClick: copyCoachOutput }, "一键复制提示词")
                    ),
                    h("textarea", {
                      className: "dsh-evo-textarea",
                      style: { minHeight: "180px" },
                      readOnly: true,
                      value: coachOutput,
                      placeholder: "这里会出现帮你整理好的提示词…",
                    }),
                    coachChecklist.length > 0
                      ? h(
                          "ul",
                          { className: "dsh-evo-checklist" },
                          coachChecklist.map(function (item, idx) {
                            return h("li", { key: String(idx) }, item);
                          })
                        )
                      : null
                  )
                )
              : null
          )
        )
      );
    }

    var inject = ["slots"];

    function apply(ctx) {
      var slots = ctx.get("slots");
      if (!slots) return;

      slots.inject("sidebar.panellist", function () {
        return slots.register(
          {
            name: "sidebar.panellist",
            id: "dsh-evo",
            order: 25,
            label: "进化中心",
          },
          EvoIcon
        );
      });

      slots.inject("main", function () {
        return slots.register(
          {
            name: "main",
            key: "dsh-evo",
          },
          EvoWorkbench
        );
      });

      slots.inject("plugins.bundle.config", function () {
        return slots.register(
          {
            name: "plugins.bundle.config",
            key: "dsh-evo-bundle",
          },
          EvoWorkbench
        );
      });
    }

    exports.EvoIcon = EvoIcon;
    exports.EvoWorkbench = EvoWorkbench;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  },
});
