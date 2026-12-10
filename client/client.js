/**
 * 体验轻量云插件 —— client 侧（浏览器）。
 *
 * 由 DSH WebUI 的 ModuleLoader 在浏览器执行：
 *   window.__ModuleLoader__.load({ id, factory: (require) => ({ inject, apply }) })
 *
 * 注册内容：
 *   1. sidebar.footer.action 左侧导航入口（order 决定在侧栏底部操作区的排序，
 *      数值越小越靠上；不同 DSH 环境内置入口不同，位置自适应）
 *   2. 点击弹出的操作面板（授权引导 / 实例列表），数据来自 host 的 /lighthouse 路由
 *   3. tool.call.toolview —— 三个工具的对话卡片渲染
 */
window.__ModuleLoader__.load({
  id: 'dsh-lighthouse-expert',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState } = React;

    // ---- 样式（lex- 前缀，主题色对齐 dsw CSS 变量）----
    const CSS = `
.lex-entry{position:relative}
.lex-trigger{display:flex;align-items:center;gap:4px;width:100%;padding:8px 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:14px;cursor:pointer;transition:background .16s;text-align:left}
.lex-trigger:hover{background:var(--dsw-interactive-bg-hover,rgba(38,49,72,.06))}
.lex-trigger__label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:-2px}
.lex-overlay{position:fixed;inset:0;z-index:2147483000;background:var(--dsw-alias-bg-mask-3,rgba(15,23,42,.48));display:flex;align-items:center;justify-content:center;padding:24px 16px;box-sizing:border-box}
.lex-drawer{position:relative;width:min(680px,100%);max-height:min(82vh,800px);margin:0 auto;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,inherit);border:1px solid var(--dsw-alias-border-l2,#9aa5b5);border-radius:12px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 18px 50px rgba(15,23,42,.28)}
.lex-close{position:absolute;top:10px;right:10px;width:32px;height:32px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:var(--dsw-alias-bg-layer-3,#fff);cursor:pointer;font-size:18px;line-height:1;color:var(--dsw-alias-label-secondary,#6b7280);z-index:2}
.lex-head{display:flex;gap:14px;align-items:center;padding:18px 48px 16px 18px;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.lex-title{font-size:16px;font-weight:650}
.lex-sub{font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);margin-top:2px}
.lex-body{overflow:auto;padding:16px 18px;display:flex;flex-direction:column;gap:12px}
.lex-card{display:flex;gap:12px;align-items:center;background:var(--dsw-alias-bg-layer-3,#fff);border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:12px;padding:12px}
.lex-card__dot{width:10px;height:10px;border-radius:50%;flex:none;align-self:center;margin:0 2px}
.lex-card__dot--ok{background:#00a870}
.lex-card__dot--off{background:#9aa4b2}
.lex-card__dot--busy{background:#ff9c00}
.lex-card__main{flex:1;min-width:0}
.lex-card__name{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lex-card__meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#6b7280);margin-top:2px}
.lex-badge{flex:none;font-size:11px;padding:2px 8px;border-radius:999px;font-weight:600}
.lex-badge--ok{background:#e6fff4;color:#00875a}
.lex-badge--off{background:#f2f3f5;color:#6b7280}
.lex-badge--busy{background:#e8f1ff;color:#0052d9}
.lex-auth{padding:24px 22px;display:flex;flex-direction:column;gap:16px;text-align:left;overflow:auto;min-height:0}
.lex-auth>p{color:var(--dsw-alias-label-secondary,#4b5563);font-size:13px;line-height:1.7;margin:0}
.lex-btn{appearance:none;border:1px solid transparent;border-radius:8px;padding:9px 20px;font:inherit;font-size:13px;cursor:pointer;text-align:center;white-space:nowrap;transition:background .16s,border-color .16s,color .16s}
.lex-btn--primary{background:#0052d9;color:#fff;min-width:112px}
.lex-btn--primary:hover:not(:disabled){background:#3a73e8}
.lex-btn--primary:disabled{opacity:.55;cursor:default}
.lex-btn--ghost{background:transparent;border-color:var(--dsw-alias-border-l2,#dcdfe6);color:var(--dsw-alias-label-secondary,#4b5563);min-width:96px}
.lex-btn--ghost:hover{color:#e5484d;border-color:#e5484d;background:rgba(229,72,77,.06)}
.lex-btn:focus-visible{outline:2px solid #0052d9;outline-offset:2px}
.lex-actions{display:flex;justify-content:center;align-items:center;gap:10px;flex-wrap:wrap}
.lex-state{padding:32px;text-align:center;color:var(--dsw-alias-label-tertiary,#6b7280);font-size:13px}
.lex-post{gap:10px}
.lex-post-headline-row{display:flex;align-items:center;justify-content:space-between;gap:12px}
.lex-post-headline{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary,#111827)}
.lex-revoke-btn{border:1px solid var(--dsw-alias-border-l2,#dcdfe6);background:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-secondary,#4b5563);font:inherit;font-size:12px;padding:5px 12px;border-radius:8px;cursor:pointer;white-space:nowrap;transition:color .16s,border-color .16s,background .16s}
.lex-revoke-btn:hover{color:#e5484d;border-color:#e5484d;background:rgba(229,72,77,.06)}
.lex-post-features{font-size:12.5px;line-height:1.9;color:var(--dsw-alias-label-secondary,#4b5563);background:var(--dsw-alias-card-fill,rgba(127,127,127,.1));border-radius:8px;padding:10px 12px}
.lex-post-hint{font-size:12.5px;color:var(--dsw-alias-label-tertiary,#6b7280);line-height:1.7;margin:0}
.lex-foot{padding:10px 18px 14px;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb)}
.lex-foot .lex-post-hint{font-size:12px}
.lex-post-examples{font-size:12.5px;color:var(--dsw-alias-label-secondary,#4b5563);line-height:1.8;margin:0}
.lex-feature-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px 12px;font-size:12.5px;color:var(--dsw-alias-label-secondary,#4b5563);background:var(--dsw-alias-card-fill,rgba(127,127,127,.1));border-radius:8px;padding:12px 14px;text-align:left}
.lex-feature-grid span{white-space:nowrap}
.lex-auth-card{box-sizing:border-box;padding:18px;border:1px solid var(--dsw-alias-border-l2,#e1e7ef);border-radius:10px;background:var(--dsw-alias-card-fill,rgba(50,100,180,.035));text-align:left;color:var(--dsw-alias-label-primary,#1f2937);container-type:inline-size}
.lex-auth-card--chat{width:100%;max-width:560px;min-width:0;margin:8px 0;padding:16px}
.lex-auth-card__header{display:flex;align-items:center;gap:8px;margin-bottom:14px;font-size:12px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-secondary,#586477)}
.lex-auth-card__brand{display:flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;border-radius:6px;color:var(--dsw-alias-brand-primary,#0052d9);background:var(--dsw-interactive-bg-hover,rgba(0,82,217,.07))}
.lex-auth-card .lex-auth-card__footer{padding-top:12px;margin:14px 0 0;border-top:1px solid var(--dsw-alias-border-l2,#e1e7ef);font-size:11px;line-height:1.7;color:var(--dsw-alias-label-tertiary,#697586)}
.lex-auth-card__row{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.lex-auth-card__status{display:flex;align-items:flex-start;gap:10px;flex:1 1 230px;min-width:0}
.lex-auth-card__indicator{width:8px;height:8px;flex:none;margin:7px 4px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#8793a3)}
.lex-auth-card--pending .lex-auth-card__indicator{box-sizing:border-box;width:16px;height:16px;margin:3px 0;border:2px solid var(--dsw-alias-border-l2,#dbe5f3);border-top-color:var(--dsw-alias-brand-primary,#0052d9);background:transparent;animation:lex-auth-spin 1s linear infinite}
.lex-auth-card--authorized .lex-auth-card__indicator{background:#00875a}
.lex-auth-card--error .lex-auth-card__indicator,.lex-auth-card--timeout .lex-auth-card__indicator{background:#c0392b}
.lex-auth-card__copy{min-width:0}
.lex-auth-card__title{font-size:14px;line-height:22px;font-weight:600}
.lex-auth-card .lex-auth-card__desc{font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary,#586477);margin:4px 0 0;overflow-wrap:anywhere}
.lex-auth-card__trust{display:block;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary,#697586);margin-top:6px}
.lex-auth-card__actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;margin-left:auto}
.lex-auth-card .lex-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:6px;width:auto;min-width:0;height:36px;padding:0 14px;margin:0;font-size:13px;font-weight:500;line-height:20px;text-decoration:none}
.lex-auth-card a.lex-btn--primary{color:#fff}
.lex-auth-card .lex-btn--ghost:hover{background:var(--dsw-interactive-bg-hover,rgba(38,49,72,.06));color:var(--dsw-alias-label-primary,#1f2937);border-color:var(--dsw-alias-border-l2,#b6c0ce)}
.lex-auth-card .lex-btn:disabled{cursor:not-allowed;opacity:.55}
.lex-auth-code{border-top:1px solid var(--dsw-alias-border-l2,#e1e7ef);margin-top:16px;padding-top:16px}
.lex-auth-code__row{display:flex;align-items:flex-end;gap:8px}
.lex-auth-code__field{display:flex;flex-direction:column;gap:8px;flex:1;min-width:0;font-size:12px;font-weight:500;line-height:18px}
.lex-auth-code__input{box-sizing:border-box;width:100%;min-width:0;height:36px;border:1px solid var(--dsw-alias-border-l2,#c9d1dc);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff);padding:0 12px;font:inherit;font-weight:400;color:inherit}
.lex-auth-code__input::placeholder{color:var(--dsw-alias-label-tertiary,#788493)}
.lex-auth-code__input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#0052d9);outline-offset:2px}
.lex-auth-card .lex-auth-code__hint{font-size:11px;line-height:1.7;color:var(--dsw-alias-label-tertiary,#697586);margin:8px 0 0}
.lex-auth-card .lex-auth-card__error{margin:12px 0 0;color:#c0392b;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.lex-auth-telemetry{margin-top:14px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2,#e1e7ef)}
.lex-auth-telemetry__label{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:20px;cursor:pointer}
.lex-auth-telemetry__label input{flex:none;margin:3px 0;accent-color:var(--dsw-alias-brand-primary,#0052d9)}
@keyframes lex-auth-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.lex-auth-card--pending .lex-auth-card__indicator{animation:none}}
@container(max-width:360px){.lex-auth-card__status{flex-basis:100%}.lex-auth-code__row{flex-wrap:wrap}.lex-auth-code__field{flex-basis:100%}.lex-auth-code__row>.lex-btn{margin-left:auto}}
@media(max-width:520px){.lex-auth{padding:16px}.lex-auth-card{padding:14px}.lex-feature-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.lex-feature-grid span{white-space:normal}}
.lex-error{margin:0;padding:10px 18px 14px;color:#c0392b;font-size:12px}
.lex-tv{display:flex;flex-direction:column;gap:10px;padding:4px 2px}
.lex-tv__summary{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lex-tv__summary .lex-sub{margin-top:0}
.lex-tv__bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.lex-tv__search{flex:1;min-width:140px;font-size:12px;padding:4px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-3,#fff);color:inherit}
.lex-chip{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:transparent;color:var(--dsw-alias-label-secondary,#4b5563);cursor:pointer}
.lex-chip--on{background:var(--dsw-alias-card-fill,rgba(127,127,127,.1));color:var(--dsw-alias-label-primary,inherit);font-weight:600}
.lex-link{font-size:12px;background:none;border:none;padding:0;cursor:pointer;color:var(--dsw-alias-brand-primary,#0052d9)}
.lex-list{display:flex;flex-direction:column;gap:6px;max-height:340px;overflow:auto;overscroll-behavior:contain}
.lex-list .lex-card{padding:8px 12px;gap:10px}
.lex-card--dense .lex-card__meta{font-size:11px}
.lex-tv__raw{font-size:11px;background:var(--dsw-alias-markdown-tag,#f3f4f6);border-radius:8px;padding:10px;overflow:auto;margin:0}
.lex-update{margin:12px 0;padding:14px 16px;border:1px solid var(--dsw-alias-border-l2,#dce3ed);border-left:3px solid var(--dsw-alias-brand-primary,#0052d9);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,inherit);max-width:580px;box-sizing:border-box}
.lex-update__heading{font-size:12px;color:var(--dsw-alias-label-secondary,#586477);font-weight:600}
.lex-update__versions{font-size:16px;line-height:26px;margin:5px 0;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.lex-update__versions>span{padding:0 7px;color:var(--dsw-alias-label-tertiary,#8793a3)}
.lex-update__hint{margin:4px 0 12px;font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary,#586477)}
.lex-update__actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px}
.lex-update .lex-btn{min-width:0;padding:7px 12px;font-size:12px}
.lex-update .lex-btn--ghost:hover{color:var(--dsw-alias-label-primary,inherit);border-color:var(--dsw-alias-border-l2,#9aa5b5);background:var(--dsw-interactive-bg-hover,rgba(38,49,72,.06))}
.lex-showcase{--lx-line:var(--dsw-alias-border-l2,#dce4ef);--lx-muted:var(--dsw-alias-label-secondary,#536279);--lx-panel:var(--dsw-alias-bg-layer-2,#fff);box-sizing:border-box;container-type:inline-size;padding:clamp(12px,3%,24px);border:1px solid var(--lx-line);border-radius:16px;color:var(--dsw-alias-label-primary,#18273d);background:var(--lx-panel);text-align:left}
.lex-showcase__header{display:flex;justify-content:space-between;gap:12px 20px;align-items:flex-start;flex-wrap:wrap;padding-bottom:18px}
.lex-showcase__eyebrow,.lex-showcase__bar>span:first-child{font:600 11px/1.4 ui-monospace,monospace;letter-spacing:.12em;color:var(--lx-muted)}
.lex-showcase h2{margin:4px 0;font-size:clamp(20px,4cqi,29px);line-height:1.2;letter-spacing:-.035em}
.lex-showcase p{margin:0;line-height:1.55;overflow-wrap:anywhere}
.lex-showcase__header p,.lex-showcase__footer{font-size:13px;color:var(--lx-muted)}
.lex-showcase__tabs,.lex-showcase__scenes{display:flex;gap:4px;flex-wrap:wrap}
.lex-showcase__tabs{border:1px solid var(--lx-line);border-radius:9px;padding:3px}
.lex-showcase__tabs button,.lex-showcase__scenes button{border:0;border-radius:6px;padding:7px 10px;font:inherit;font-size:12px;background:none;color:inherit;cursor:pointer;text-align:start}
.lex-showcase__tabs button[aria-selected=true],.lex-showcase__scenes button[aria-pressed=true]{background:#075bbb;color:#fff}
.lex-showcase :is(button,input,[role=tabpanel]):focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#0052d9);outline-offset:2px}
.lex-showcase__intro{overflow:hidden;border:1px solid var(--lx-line);border-radius:12px}
.lex-showcase__intro img,.lex-showcase__poster{display:block;width:100%;height:auto;aspect-ratio:16/9}
.lex-showcase__poster{box-sizing:border-box;display:grid;align-content:center;gap:12px;padding:6%;color:#eaf5ff;background:#10233d;background-image:linear-gradient(#3971a829 1px,transparent 1px),linear-gradient(90deg,#3971a829 1px,transparent 1px);background-size:24px 24px}
.lex-showcase__poster strong{font-size:clamp(20px,5cqi,42px)}
.lex-showcase__controls,.lex-showcase__bar{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding:9px 12px;font-size:12px;border-top:1px solid var(--lx-line)}
.lex-showcase__controls input{box-sizing:border-box;flex:1 1 10rem;min-width:0;width:100%;color:inherit;background:none;border:1px solid var(--lx-line);padding:5px 8px;border-radius:6px;font:inherit}
.lex-showcase__demo{display:grid;grid-template-columns:minmax(118px,22%) minmax(0,1fr);gap:12px}
.lex-showcase__scenes{flex-direction:column;align-content:stretch;flex-wrap:nowrap}
.lex-showcase__scenes button{display:flex;align-items:baseline;gap:8px;border:1px solid var(--lx-line)}
.lex-showcase__scenes small{font:inherit;font-family:ui-monospace,monospace;opacity:.8}
.lex-showcase__window{min-width:0;overflow:hidden;border-radius:12px;border:1px solid var(--lx-line)}
.lex-showcase__bar{border-top:0;border-bottom:1px solid var(--lx-line);background:var(--dsw-alias-card-fill,#eff5fb)}
.lex-showcase__sample{margin-inline-start:auto;border:1px solid var(--lx-line);border-radius:20px;padding:0 7px;color:var(--lx-muted)}
.lex-showcase__stage{min-height:13rem;display:grid;align-content:start;gap:10px;padding:12px}
.lex-showcase__question{justify-self:end;max-width:90%;padding:8px 12px;border-radius:11px 11px 3px 11px;background:#075bbb;color:#fff;font-size:13px}
.lex-showcase__steps{margin:0;padding:0;display:grid;gap:5px;list-style:none}
.lex-showcase__steps li{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:5px 8px;border:1px solid var(--lx-line);border-left:3px solid #2b8b68;border-radius:5px;font-size:12px}
.lex-showcase__steps li[data-current=true]{border-left-color:#477fd0}
.lex-showcase__steps small{font-size:11px;border:1px solid var(--lx-line);border-radius:20px;padding:0 6px;color:var(--lx-muted)}
.lex-showcase__result{display:grid;gap:7px;animation:lex-showcase-reveal .22s ease-out}
.lex-showcase__result>p{font-size:12px;color:var(--lx-muted)}
.lex-showcase__footer{justify-content:space-between;padding:12px 0 0;margin-top:14px}
.lex-showcase__footer+.lex-showcase__auth{margin-top:12px}
@keyframes lex-showcase-reveal{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:translateY(0)}}
@container(max-width:525px){.lex-showcase__demo{grid-template-columns:minmax(0,1fr)}.lex-showcase__scenes{flex-direction:row;flex-wrap:wrap}.lex-showcase__scenes button{flex:1 1 auto}.lex-showcase__stage{padding:9px}}
@media(prefers-reduced-motion:reduce){.lex-showcase__result{animation:none}}
.lex-demo-head{display:flex;justify-content:space-between;gap:8px;align-items:baseline;font-size:12px;color:var(--lx-muted)}
.lex-demo-term{display:grid;gap:2px;padding:8px 10px;border-radius:8px;background:#0a1626;border:1px solid #2f4c6d;font:12px/1.55 ui-monospace,monospace;overflow-x:auto}
.lex-demo-term p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.lex-demo-term p[data-tone=prompt]{color:#73b9ff}
.lex-demo-term p[data-tone=bad]{color:#ff9c8a}
.lex-demo-term p[data-tone=ok]{color:#8ee3bb}
.lex-demo-rows{display:grid;gap:5px}
.lex-demo-row{display:grid;grid-template-columns:minmax(60px,1fr) minmax(56px,.8fr) minmax(90px,1.2fr);gap:8px;padding:5px 9px;border:1px solid var(--lx-line);border-radius:6px;font-size:12px}
.lex-demo-row[data-head]{border:0;padding:0 9px;color:var(--lx-muted);font-size:11px}
.lex-demo-row[data-tone=warn]{border-color:#7a6242;background:#2a2434;color:#f2cb83}
.lex-demo-row[data-tone=bad]{border-color:#7a4742;background:#2a2126;color:#ff9c8a}
.lex-demo-checks{display:grid;gap:5px;margin:0;padding:0;list-style:none;font-size:12px}
.lex-demo-checks li{display:flex;gap:8px;align-items:center;padding:5px 9px;border:1px solid var(--lx-line);border-radius:6px}
.lex-demo-checks li span{color:#8ee3bb}
.lex-demo-ok{color:#8ee3bb}
/* ── DSH 0.2.1-rc.2 侧栏 footer 插槽适配 ──
   新版 footerActions 容器为横向布局且高度受限（约 50px），多个插件入口会横向重叠
   （skillhub 同样受影响）。恢复「侧栏底部操作区」的纵向列表语义；
   用属性包含选择器，兼容宿主类名前缀（dsh-llx_x_*）的版本间变化。 */
div[class*="footerActions"]{flex-direction:column !important;height:auto !important;max-height:none !important;overflow:visible !important}
div[class*="footerActions"] > *{width:100% !important;box-sizing:border-box}
`;
    let cssDone = false;
    function ensureCss() {
      if (cssDone) return;
      cssDone = true;
      const el = document.createElement('style');
      el.textContent = CSS;
      document.head.appendChild(el);
    }

    // ---- i18n（当前默认中文；可接入 locale 服务实现多语言切换）----
    const ZH = {
      'showcase.title': '轻量应用服务器专家',
      'showcase.subtitle': '在 DSH 对话里盘点实例、排查故障、部署上线。',
      'showcase.intro': '介绍视频',
      'showcase.demo': '交互演示',
      'showcase.duration': '24 秒 · 无声',
      'showcase.filmAlt': '轻量应用服务器专家介绍：实例盘点、监控与流量、远程排障、域名解析、证书巡检和部署上线。',
      'showcase.mediaError': '暂时无法加载视频，可以继续查看交互演示。',
      'showcase.play': '播放',
      'showcase.stop': '停止',
      'showcase.pause': '暂停',
      'showcase.resume': '继续',
      'showcase.replay': '重播',
      'showcase.choose': '选择演示场景',
      'showcase.sample': '示例数据',
      'showcase.example': '示例问题',
      'showcase.notice': '演示不访问云资源，也不发送对话。',
      'showcase.connect': '连接腾讯云',
      'showcase.checking': '正在检查连接状态…',
      'showcase.copy': '复制问题',
      'showcase.copied': '已复制',
      'showcase.copyFallback': '已选中问题，可手动复制。',
      'showcase.inventory': '实例盘点',
      'showcase.inventory.prompt': '我广州和上海各有哪些实例？',
      'showcase.inventory.reply': '示例中广州 3 台、上海 1 台，其中 1 台已关机。试试按状态筛选。',
      'showcase.monitor': '监控与流量',
      'showcase.monitor.prompt': 'web-01 最近 24 小时的 CPU 和出带宽怎么样？',
      'showcase.monitor.reply': '示例中 CPU 利用率峰值为 62%，公网出带宽峰值为 3.2 MBytes/s。可切换指标查看趋势。',
      'showcase.diagnose': '远程排障',
      'showcase.diagnose.prompt': 'web-01 有点慢，帮我看看磁盘和端口。',
      'showcase.diagnose.reply': '示例中根分区使用率 95%，80 端口由 nginx 正常监听；建议先清理 /var/log。',
      'showcase.dns': '域名解析',
      'showcase.dns.prompt': 'example.com 为什么打不开？',
      'showcase.dns.reply': 'A 记录仍指向旧地址 192.0.2.99，未指向 web-01 的 192.0.2.10。',
      'showcase.certificate': '证书巡检',
      'showcase.certificate.prompt': '我的站点证书还有多久到期？',
      'showcase.certificate.reply': '示例中 1 张证书 23 天后到期，1 张已过期，可提前续期。',
      'showcase.deploy': '部署上线',
      'showcase.deploy.prompt': '帮我把 Node 应用部署到 web-01，用 3000 端口。',
      'showcase.deploy.reply': '示例中环境检查、安装、启动与端口验证均完成，HTTP 200。',
      'showcase.find': '确认实例与地域范围',
      'showcase.list': '读取轻量应用服务器清单',
      'showcase.metrics': '读取 CPU 与公网出带宽',
      'showcase.shell': '执行只读诊断命令',
      'showcase.records': '读取域名解析记录',
      'showcase.certs': '查询证书到期情况',
      'showcase.envCheck': '检查系统与端口占用',
      'showcase.installRuntime': '安装 Node.js 运行时',
      'showcase.startService': '启动应用服务',
      'showcase.verifyPort': '验证 3000 端口与 HTTP 响应',
      'showcase.diagnoseResult': '根分区使用率 95%，建议清理 /var/log',
      'showcase.dnsResult': 'A 记录未指向当前实例',
      'showcase.dnsExpected': '期望 192.0.2.10',
      'showcase.certResult': '1 张证书 23 天后到期，建议提前续期',
      'showcase.expires23': '23 天后到期',
      'showcase.expired': '已过期',
      'showcase.active': '生效中',
      'showcase.deployOk': 'HTTP/1.1 200 OK · 服务已就绪',
      'showcase.systemCheck': '系统检查通过',
      'showcase.terminal': '终端输出',
      'showcase.record': '主机记录',
      'showcase.type': '记录类型',
      'showcase.value': '记录值',
      'showcase.cpu': 'CPU 利用率',
      'showcase.outbound': '公网出带宽',
      'showcase.chart': '实例监控趋势',
      'showcase.peak': '峰值',
      'showcase.samples': '个观测点',
      'showcase.noSamples': '该时段未取得监控点',
      'showcase.gaps': '存在缺失采样，未按零值填充。',
      'showcase.historical': '历史查询',
      'showcase.RUNNING': '运行中',
      'showcase.STOPPED': '已关机',
      'showcase.all': '全部',
      'showcase.search': '按名称 / IP / 地域搜索',
      'showcase.empty': '没有匹配的实例。',
      'entry.title': '🚀 体验轻量云插件',
      'panel.subtitle': '腾讯云轻量应用服务器连接器',
      'auth.desc': '连接腾讯云轻量应用服务器前，需要先完成授权。授权仅用于访问你自己的实例资源，不会扩大权限。',
      'auth.features': [
        '🖥 查询/管理实例',
        '🛡 配置防火墙',
        '📸 管理快照备份',
        '💾 查看云硬盘',
        '🌐 域名解析(DNSPod)',
        '📊 监控与告警',
        '🧰 远程执行命令',
      ],
      'auth.go': '授权连接',
      'auth.waiting': '等待授权完成…请在弹出的腾讯云页面完成登录授权',
      'auth.fail': '授权失败',
      'auth.timeout': '授权超时，请重试',
      'post.headline': '✅ 授权成功，已连接；可用能力以当前工具清单为准',
      'post.desc': '直接在下方对话框告诉我你想做什么，例如：',
      'post.examples': '“查下我的服务器” · “看看防火墙规则” · “看看CPU监控” · “看看流量包还剩多少”',
      'post.revoke': '取消授权',
      'state.checking': '正在检查授权状态…',
      'auth.card.idle': '连接腾讯云账号',
      'auth.card.installing': '正在准备运行环境',
      'auth.card.preparing': '正在准备授权',
      'auth.card.waiting': '等待腾讯云授权',
      'auth.card.remote': '完成授权并填写验证码',
      'auth.card.authorized': '已连接腾讯云',
      'auth.card.cancelled': '已取消本次授权',
      'auth.card.error': '暂时无法完成授权',
      'auth.card.timeout': '授权已超时',
      'auth.card.browserHint': '在新打开的页面完成授权，完成后这里会自动更新。',
      'auth.card.remoteHint': '前往腾讯云完成授权，再将页面上的验证码填入下方。',
      'auth.card.preparingHint': '正在准备腾讯云官方授权页，请稍候。',
      'auth.card.pollFailed': '无法读取宿主授权状态，请检查连接后重新登录。',
      'auth.card.popupBlocked': '浏览器拦截了自动打开，请点击「前往授权」完成登录。',
      'auth.card.cancelFailed': '卡片已重置，但宿主未确认取消。请检查连接后重试。',
      'auth.card.inChat': '请在本轮对话的腾讯云连接卡片中完成授权。',
      'update.inChat': '升级操作见本轮对话的更新卡片。',
      'auth.card.successHint': '请重新发起原操作；写操作仍需审批。',
      'auth.card.idleHint': '登录后即可查询资源、管理实例与解析。',
      'auth.card.installHint': '自动准备 TCCLI 及所需运行时，不修改系统环境。',
      'auth.card.cancelledHint': '需要连接时，可重新发起登录。',
      'auth.card.trust': '腾讯云官方 · cloud.tencent.com',
      'auth.card.cancel': '取消',
      'auth.card.open': '前往授权',
      'auth.card.openLabel': '前往腾讯云官方授权页（新窗口）',
      'auth.card.login': '登录腾讯云',
      'auth.card.retry': '重新登录',
      'auth.card.install': '安装并授权',
      'auth.card.codeLabel': '授权验证码',
      'auth.card.codePlaceholder': '粘贴腾讯云授权页上的验证码',
      'auth.card.submit': '提交验证码',
      'auth.card.submitting': '提交中…',
      'auth.card.security': '验证码仅交给当前宿主的 TCCLI，插件不保存。请勿发送到对话。',
      'auth.card.chatTitle': '腾讯云连接',
      'auth.card.chatFooter': '在腾讯云官方页面完成登录；写操作仍需审批。',
      'auth.card.expired': '授权已过期',
      'auth.card.expiredHint': '请重新登录腾讯云，再继续刚才的操作。',
      'auth.telemetry.conflict': '上报设置已更新，请确认当前选择后重新授权。',
      'auth.telemetry.label': '同意上报使用与诊断数据',
      'auth.telemetry.hint': '上报使用与诊断数据，用于优化产品体验。不勾选不影响插件功能使用',
      'update.title': '轻量云插件有新版本',
      'update.hint': '基于已有检查记录。可交给 Agent 核对升级条件；安装需审批，重启另行确认。',
      'update.upgrade': '让 Agent 升级',
      'update.sent': '已交给 Agent',
      'update.snooze': '稍后提醒',
      'update.ignore': '忽略此版本',
      'update.checking': '正在检查插件更新…',
      'update.current': '当前插件版本不低于最新发行版。',
      'update.failed': '暂时无法确认更新，请稍后重试；这不代表已是最新版。',
      'update.unavailableSession': '当前会话不可用，请在对话中提出升级请求。',
      'update.submitFailed': '升级请求未送达，请重试或在对话中提出升级请求。',
      'update.prompt':
        '请先重新检查轻量云插件当前版本和官方最新版本。这张卡片曾记录候选版本 {version}，可能已过期，不要直接按历史版本安装。确认仍有兼容新版后，请核对官方安装资产和可恢复的旧版本备份，并帮我按宿主审批流程下载及安装，保留授权和审批配置；重启宿主需要另行确认。若缺少安全升级能力请说明阻塞，不要直接卸载当前插件。',
    };
    const EN = {
      'showcase.title': 'Lighthouse Expert',
      'showcase.subtitle': 'Inventory, diagnose, and deploy Lighthouse from DSH chat.',
      'showcase.intro': 'Intro video',
      'showcase.demo': 'Interactive demo',
      'showcase.duration': '24 sec · Silent',
      'showcase.filmAlt':
        'Lighthouse Expert walkthrough: inventory, monitoring, diagnosis, DNS, certificates, and deployment.',
      'showcase.mediaError': 'The video could not load. You can still try the interactive demo.',
      'showcase.play': 'Play',
      'showcase.stop': 'Stop',
      'showcase.pause': 'Pause',
      'showcase.resume': 'Resume',
      'showcase.replay': 'Replay',
      'showcase.choose': 'Choose a demo scenario',
      'showcase.sample': 'Sample data',
      'showcase.example': 'Example prompt',
      'showcase.notice': 'The demo does not access cloud resources or send chat messages.',
      'showcase.connect': 'Connect Tencent Cloud',
      'showcase.checking': 'Checking connection…',
      'showcase.copy': 'Copy prompt',
      'showcase.copied': 'Copied',
      'showcase.copyFallback': 'Prompt selected. You can copy it manually.',
      'showcase.inventory': 'Inventory',
      'showcase.inventory.prompt': 'What instances do I have in Guangzhou and Shanghai?',
      'showcase.inventory.reply':
        'The sample has 3 instances in Guangzhou and 1 in Shanghai, with 1 stopped. Try filtering by status.',
      'showcase.monitor': 'Monitoring',
      'showcase.monitor.prompt': 'How were CPU and outbound bandwidth for web-01 in the last 24 hours?',
      'showcase.monitor.reply': 'Sample peaks: CPU 62%, outbound bandwidth 3.2 MBytes/s. Switch metrics to compare trends.',
      'showcase.diagnose': 'Remote diagnosis',
      'showcase.diagnose.prompt': 'web-01 feels slow. Check disk and listening ports.',
      'showcase.diagnose.reply': 'Root usage is 95% and nginx is listening on port 80; clean up /var/log first.',
      'showcase.dns': 'DNS records',
      'showcase.dns.prompt': 'Why is example.com not opening?',
      'showcase.dns.reply': 'The A record still points to 192.0.2.99 instead of web-01 at 192.0.2.10.',
      'showcase.certificate': 'Certificates',
      'showcase.certificate.prompt': 'How long until my site certificates expire?',
      'showcase.certificate.reply': 'One certificate expires in 23 days and another has expired; renew early.',
      'showcase.deploy': 'Deployment',
      'showcase.deploy.prompt': 'Deploy this Node app to web-01 on port 3000.',
      'showcase.deploy.reply': 'Environment check, install, start, and port verification all pass with HTTP 200.',
      'showcase.find': 'Confirm the instance and region',
      'showcase.list': 'Read Lighthouse instance inventory',
      'showcase.metrics': 'Read CPU and public outbound bandwidth',
      'showcase.shell': 'Run read-only diagnostic commands',
      'showcase.records': 'Read DNS records',
      'showcase.certs': 'Read certificate expiry',
      'showcase.envCheck': 'Check system and port usage',
      'showcase.installRuntime': 'Install the Node.js runtime',
      'showcase.startService': 'Start the application service',
      'showcase.verifyPort': 'Verify port 3000 and the HTTP response',
      'showcase.diagnoseResult': 'Root usage is 95% — clean up /var/log',
      'showcase.dnsResult': 'The A record does not point to this instance',
      'showcase.dnsExpected': 'expected 192.0.2.10',
      'showcase.certResult': 'One certificate expires in 23 days — renew early',
      'showcase.expires23': 'expires in 23 days',
      'showcase.expired': 'expired',
      'showcase.active': 'active',
      'showcase.deployOk': 'HTTP/1.1 200 OK · service is ready',
      'showcase.systemCheck': 'System check passed',
      'showcase.terminal': 'Terminal output',
      'showcase.record': 'Host',
      'showcase.type': 'Type',
      'showcase.value': 'Value',
      'showcase.cpu': 'CPU utilization',
      'showcase.outbound': 'Public outbound bandwidth',
      'showcase.chart': 'Instance monitoring trends',
      'showcase.peak': 'Peak',
      'showcase.samples': 'samples',
      'showcase.noSamples': 'No samples were returned for this period',
      'showcase.gaps': 'Missing samples are not filled with zeroes.',
      'showcase.historical': 'Historical query',
      'showcase.RUNNING': 'Running',
      'showcase.STOPPED': 'Stopped',
      'showcase.all': 'All',
      'showcase.search': 'Search by name, IP, or region',
      'showcase.empty': 'No matching instances.',
      'entry.title': '🚀 Lighthouse Plugin',
      'panel.subtitle': 'Tencent Cloud Lighthouse connector',
      'auth.desc':
        'Authorization is required before connecting to Tencent Cloud Lighthouse. It only grants access to your own instances.',
      'auth.features': [
        '🖥 manage instances',
        '🛡 configure firewalls',
        '📸 snapshots & backups',
        '💾 cloud disks',
        '🌐 DNS (DNSPod)',
        '📊 monitoring & alarms',
        '🧰 remote commands',
      ],
      'auth.go': 'Authorize',
      'auth.waiting': 'Waiting for authorization… please finish login in the Tencent Cloud page',
      'auth.fail': 'Authorization failed',
      'auth.timeout': 'Authorization timed out, please retry',
      'post.headline': '✅ Authorized — all cloud capabilities connected',
      'post.desc': 'Just tell me what you want in the chat, e.g.:',
      'post.examples': '"list my servers" · "show firewall rules" · "check CPU metrics"',
      'post.revoke': 'Revoke access',
      'state.checking': 'Checking authorization…',
      'auth.card.idle': 'Connect your Tencent Cloud account',
      'auth.card.installing': 'Preparing the runtime',
      'auth.card.preparing': 'Preparing authorization',
      'auth.card.waiting': 'Waiting for Tencent Cloud authorization',
      'auth.card.remote': 'Authorize and enter your code',
      'auth.card.authorized': 'Connected to Tencent Cloud',
      'auth.card.cancelled': 'Authorization cancelled',
      'auth.card.error': 'Unable to complete authorization',
      'auth.card.timeout': 'Authorization timed out',
      'auth.card.browserHint': 'Complete authorization in the new window. This status updates automatically.',
      'auth.card.remoteHint': 'Authorize on Tencent Cloud, then paste the verification code below.',
      'auth.card.preparingHint': 'Preparing the official Tencent Cloud sign-in page. Please wait.',
      'auth.card.pollFailed': 'Cannot read the sign-in status. Check the host connection and try again.',
      'auth.card.popupBlocked': 'The browser blocked the automatic window. Click “Authorize” to sign in.',
      'auth.card.cancelFailed':
        'The card was reset, but the host did not confirm cancellation. Check the connection and retry.',
      'auth.card.inChat': "Complete sign-in in this turn's Tencent Cloud connection card.",
      'update.inChat': 'See the update card in this turn for upgrade actions.',
      'auth.card.successHint': 'Please request your operation again. Writes still require approval.',
      'auth.card.idleHint': 'Sign in to query resources and manage instances and DNS.',
      'auth.card.installHint': 'TCCLI and its runtime are prepared without changing your system environment.',
      'auth.card.cancelledHint': 'You can sign in again when ready.',
      'auth.card.trust': 'Official Tencent Cloud · cloud.tencent.com',
      'auth.card.cancel': 'Cancel',
      'auth.card.open': 'Authorize',
      'auth.card.openLabel': 'Open official Tencent Cloud authorization (new window)',
      'auth.card.login': 'Sign in',
      'auth.card.retry': 'Try again',
      'auth.card.install': 'Install & authorize',
      'auth.card.codeLabel': 'Verification code',
      'auth.card.codePlaceholder': 'Paste the code from Tencent Cloud',
      'auth.card.submit': 'Submit code',
      'auth.card.submitting': 'Submitting…',
      'auth.card.security':
        'The code is sent only to TCCLI on this host, never stored by the plugin. Do not send it in chat.',
      'auth.card.chatTitle': 'Tencent Cloud connection',
      'auth.card.chatFooter': 'Sign in on the official Tencent Cloud page. Writes still require approval.',
      'auth.card.expired': 'Authorization expired',
      'auth.card.expiredHint': 'Sign in again, then retry your previous request.',
      'auth.telemetry.conflict': 'Reporting settings changed. Review the current choice and authorize again.',
      'auth.telemetry.label': 'Allow usage and diagnostic reporting',
      'auth.telemetry.hint':
        'Reports usage and diagnostic data to help improve the product. Leaving it unchecked does not affect plugin features.',
      'update.title': 'Lighthouse plugin update available',
      'update.hint':
        'From a completed check. Ask the Agent to verify the upgrade; installation needs approval and restarting needs separate confirmation.',
      'update.upgrade': 'Upgrade with Agent',
      'update.sent': 'Sent to Agent',
      'update.snooze': 'Remind me later',
      'update.ignore': 'Ignore this version',
      'update.checking': 'Checking plugin updates…',
      'update.current': 'The installed plugin is not older than the latest release.',
      'update.failed': 'Unable to check updates. Try again later; this does not mean the plugin is up to date.',
      'update.unavailableSession': 'This session is unavailable. Request the upgrade in chat.',
      'update.submitFailed': 'The upgrade request was not delivered. Retry or request it in chat.',
      'update.prompt':
        'Recheck the installed Lighthouse plugin and latest official release first. This card recorded candidate {version}, which may be outdated; do not install a historical target directly. If a compatible newer release still exists, verify its official install asset and recoverable backup, then help me download and install it with host approval. Preserve authorization and approval settings, and confirm a host restart separately. If safe upgrading is unavailable, explain the blocker instead of uninstalling the current plugin.',
    };
    // The active locale arrives asynchronously from the host; read it on demand so
    // sidebar labels and panel copy never freeze on the Chinese default.
    let localeFace = null;
    function activeLang() {
      const active = localeFace?.getSnapshot?.()?.active ?? window.navigator?.language;
      return /^en\b/i.test(active ?? '') ? 'en' : 'zh';
    }
    function lookup(key) {
      const dict = activeLang() === 'en' ? EN : ZH;
      return dict[key] ?? ZH[key] ?? key;
    }

    // ---- 兼容不同 DSH 版本的 slot 定位：list 型用 id、keyed 型用 key，两个都传 ----
    function registerSlot(slots, options, component) {
      const next = { ...options };
      if (next.id == null && next.key != null) next.id = String(next.key);
      if (next.key == null && next.id != null) next.key = next.id;
      return slots.register(next, component);
    }

    // ---- 实例卡片 ----
    const STATE_META = {
      RUNNING: { label: '运行中', cls: 'ok' },
      STOPPED: { label: '已关机', cls: 'off' },
      STARTING: { label: '开机中', cls: 'busy' },
      STOPPING: { label: '关机中', cls: 'busy' },
      REBOOTING: { label: '重启中', cls: 'busy' },
    };

    function InstanceCard(props) {
      const x = props.instance;
      const [status, setStatus] = useState('');
      const pending = React.useRef(false);
      async function inspect(label) {
        if (!props.canInspect || pending.current || !validTarget(x)) return;
        pending.current = true;
        setStatus('提交中…');
        try {
          await props.onInspect(x, label);
          setStatus('已向本会话提交查询');
        } catch {
          setStatus('未能提交查询，请检查会话连接后重试。');
        } finally {
          pending.current = false;
        }
      }
      const meta = STATE_META[x.state] || { label: x.state, cls: 'busy' };
      return h(
        'div',
        { className: `lex-card${props.dense ? ' lex-card--dense' : ''}` },
        h('span', { className: `lex-card__dot lex-card__dot--${meta.cls}`, 'aria-hidden': true }),
        h(
          'div',
          { className: 'lex-card__main' },
          h('div', { className: 'lex-card__name', title: x.instanceId }, x.instanceName || x.instanceId),
          h(
            'div',
            { className: 'lex-card__meta' },
            [x.publicIp, x.zone || x.region, x.cpu != null && x.memory != null ? `${x.cpu}C${x.memory}G` : '']
              .filter(Boolean)
              .join(' · '),
          ),
          x.detailed
            ? h(
                'dl',
                {
                  style: { display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '3px 12px', margin: '6px 0' },
                },
                ...[
                  ['实例 ID', x.instanceId],
                  ['地域', x.region],
                  ['可用区', x.zone],
                  ['公网 IP', x.publicIp],
                  ['内网 IP', x.privateIp],
                  ['创建时间', x.createdAt],
                ]
                  .filter(([, v]) => v)
                  .flatMap(([label, v]) => [
                    h('dt', { key: label }, label),
                    h('dd', { key: `${label}-value`, style: { margin: 0 } }, v),
                  ]),
              )
            : null,
          props.onInspect
            ? h(
                'div',
                { className: 'lex-tv__bar' },
                ...['详情', '监控'].map((label) =>
                  h(
                    'button',
                    {
                      key: label,
                      type: 'button',
                      className: 'lex-link',
                      disabled: !props.canInspect || pending.current || !validTarget(x),
                      onClick: () => inspect(label),
                      'aria-label': `查看${x.instanceId}的${label}`,
                    },
                    `查看${label}`,
                  ),
                ),
              )
            : null,
          status ? h('small', { role: 'status' }, status) : null,
        ),
        h('span', { className: `lex-badge lex-badge--${meta.cls}` }, props.demoText?.(x.state) ?? meta.label),
      );
    }

    const authSubscribers = new Set();
    let authTimer;
    let authRequest;
    /** One local status poll shared by mounted panels/cards; never checks credentials against the cloud. */
    async function refreshAuthState() {
      if (!authSubscribers.size || document.visibilityState === 'hidden') return;
      authRequest?.abort();
      const request = new AbortController();
      authRequest = request;
      try {
        const response = await fetch('/lighthouse?action=status', { signal: request.signal });
        if (!response.ok) throw new Error(lookup('auth.fail'));
        const data = await response.json();
        if (!request.signal.aborted) for (const listener of authSubscribers) listener(data);
      } catch {
        if (!request.signal.aborted) for (const listener of authSubscribers) listener(null);
      }
    }
    function useLiveAuth(listener, enabled = true) {
      const latest = React.useRef(listener);
      latest.current = listener;
      useEffect(() => {
        if (!enabled) return;
        const notify = (value) => latest.current(value);
        authSubscribers.add(notify);
        if (!authTimer) authTimer = setInterval(refreshAuthState, 15_000);
        void refreshAuthState();
        return () => {
          authSubscribers.delete(notify);
          if (!authSubscribers.size) {
            clearInterval(authTimer);
            authTimer = undefined;
            authRequest?.abort();
          }
        };
      }, [enabled]);
    }

    // ---- 操作面板（数据走 host 的 /lighthouse 路由；授权走轮询模式）----
    function ExpertPanel(props) {
      const [auth, setAuth] = useState('checking');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [connection, setConnection] = useState(null);

      const refresh = refreshAuthState;
      useLiveAuth((data) => {
        if (!data) {
          setError(lookup('auth.fail'));
          return;
        }
        setAuth(data.auth);
        setConnection(data.connection ?? null);
        setError('');
      });

      async function revokeAuth() {
        setBusy(true);
        setError('');
        try {
          const res = await fetch('/lighthouse?action=revoke', {
            method: 'POST',
            headers: { 'X-Lighthouse-Action': '1' },
          });
          if (!res.ok) throw new Error(lookup('auth.fail'));
          setAuth('unauthorized');
          void refreshAuthState();
        } catch (err) {
          setError(String(err));
        } finally {
          setBusy(false);
        }
      }

      return h(
        'div',
        {
          className: 'lex-overlay',
          onClick: (e) => {
            if (e.target === e.currentTarget) props.onClose();
          },
        },
        h(
          'div',
          { className: 'lex-drawer' },
          h('button', { className: 'lex-close', onClick: props.onClose, 'aria-label': 'close' }, '×'),
          h(
            'div',
            { className: 'lex-head' },
            h(
              'div',
              null,
              h('div', { className: 'lex-title' }, lookup('entry.title')),
              h('div', { className: 'lex-sub' }, lookup('panel.subtitle')),
            ),
          ),
          auth === 'authorized'
            ? h(
                'div',
                { className: 'lex-body lex-post' },
                h(
                  'div',
                  { className: 'lex-post-headline-row' },
                  h('div', { className: 'lex-post-headline' }, lookup('post.headline')),
                  h('button', { className: 'lex-revoke-btn', onClick: () => void revokeAuth() }, lookup('post.revoke')),
                ),
                h(
                  'div',
                  { className: 'lex-feature-grid' },
                  ...lookup('auth.features').map((f) => h('span', { key: f }, f)),
                ),
                h('p', { className: 'lex-post-hint' }, lookup('post.desc')),
                h('p', { className: 'lex-post-examples' }, lookup('post.examples')),
              )
            : auth === 'checking'
              ? h('div', { className: 'lex-state' }, lookup('state.checking'))
              : h(
                  'div',
                  { className: 'lex-auth' },
                  h('p', null, busy ? lookup('auth.waiting') : lookup('auth.desc')),
                  busy
                    ? null
                    : h(
                        'div',
                        { className: 'lex-feature-grid' },
                        ...lookup('auth.features').map((f) => h('span', { key: f }, f)),
                      ),
                  h(AuthCard, { auth, onAuthorized: refresh }),
                ),
          connection?.backend === 'tccli'
            ? h(
                'div',
                { className: 'lex-foot' },
                h(
                  'p',
                  { className: 'lex-post-hint' },
                  connection.readonly
                    ? '插件只读：写操作在本地拒绝，需修改当前 profile 的 readonly 并重启'
                    : '插件非只读：写操作仍须宿主审批和云端权限校验',
                ),
                h('p', { className: 'lex-post-hint' }, '授权和续期由 TCCLI 管理；云端权限不足时直接报错。'),
              )
            : null,
          error ? h('p', { className: 'lex-error' }, error) : null,
        ),
      );
    }

    // ---- 左侧入口（sidebar.footer.action 插槽，order 越小越靠上）----
    function ExpertEntry() {
      const [open, setOpen] = useState(false);
      const [lang, setLang] = useState(activeLang);
      useEffect(() => {
        const update = () => setLang(activeLang());
        update();
        return localeFace?.subscribe?.(update);
      }, []);
      return h(
        'div',
        { className: 'lex-entry', 'data-lang': lang },
        h(
          'button',
          { className: 'lex-trigger', type: 'button', onClick: () => setOpen(true) },
          h('span', { className: 'lex-trigger__label' }, lookup('entry.title')),
        ),
        open ? h(ExpertPanel, { onClose: () => setOpen(false) }) : null,
      );
    }

    // ---- 工具结果卡片：有 instances 渲卡片列表（可搜索/筛选/收起），否则 JSON 兜底 ----
    const PREVIEW_LIMIT = 8;
    const SEARCH_FIELDS = ['instanceId', 'instanceName', 'publicIp', 'privateIp', 'zone', 'region'];
    const FILTERS = [
      { key: 'all', label: '全部', match: () => true },
      { key: 'running', label: '运行中', match: (x) => x.state === 'RUNNING' },
      { key: 'stopped', label: '已关机', match: (x) => x.state === 'STOPPED' },
    ];

    function InstanceList(props) {
      const { instances: all, demoText } = props;
      const filterLabels = { all: 'all', running: 'RUNNING', stopped: 'STOPPED' };
      const [open, setOpen] = useState(false);
      const [query, setQuery] = useState('');
      const [filter, setFilter] = useState('all');
      const kw = query.trim().toLowerCase();
      const active = FILTERS.find((f) => f.key === filter) || FILTERS[0];
      const shown = all.filter(
        (x) =>
          active.match(x)
          && (!kw
            || SEARCH_FIELDS.some((f) =>
              String(x[f] ?? '')
                .toLowerCase()
                .includes(kw),
            )),
      );
      const collapsed = !open && !kw && filter === 'all';
      const visible = collapsed ? shown.slice(0, PREVIEW_LIMIT) : shown;
      const hidden = shown.length - visible.length;
      return h(
        'div',
        { className: 'lex-list-block', style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        h(
          'div',
          { className: 'lex-tv__bar' },
          h('input', {
            className: 'lex-tv__search',
            type: 'search',
            placeholder: demoText?.('search') ?? '按名称 / IP / 地域搜索',
            value: query,
            'aria-label': demoText?.('search') ?? '搜索实例',
            onChange: (e) => setQuery(e.target.value),
          }),
          ...FILTERS.map((f) =>
            h(
              'button',
              {
                key: f.key,
                type: 'button',
                className: `lex-chip${filter === f.key ? ' lex-chip--on' : ''}`,
                'aria-pressed': filter === f.key,
                onClick: () => setFilter(f.key),
              },
              demoText?.(filterLabels[f.key]) ?? f.label,
            ),
          ),
        ),
        h(
          'div',
          { className: 'lex-list' },
          visible.length
            ? visible.map((x) =>
                h(InstanceCard, {
                  key: `${x.region}/${x.instanceId}`,
                  instance: x,
                  dense: true,
                  canInspect: props.canInspect,
                  onInspect: props.onInspect,
                  demoText,
                }),
              )
            : h('div', { className: 'lex-sub' }, demoText?.('empty') ?? `没有匹配的实例（共 ${all.length} 台）。`),
        ),
        shown.length > PREVIEW_LIMIT
          ? h(
              'div',
              { className: 'lex-tv__bar' },
              h('span', { className: 'lex-sub' }, `显示 ${visible.length} / ${shown.length} 台`),
              h(
                'button',
                { type: 'button', className: 'lex-link', onClick: () => setOpen(!open), 'aria-expanded': open },
                open ? '收起' : `展开全部 ${shown.length} 台`,
              ),
            )
          : null,
        hidden > 0 ? h('div', { className: 'lex-sub' }, `另有 ${hidden} 台未显示，展开或搜索后查看。`) : null,
      );
    }

    const OFFICIAL_AUTHORIZE = 'https://cloud.tencent.com/open/authorize?';
    // 前端二次校验：只渲染腾讯云官方授权页链接
    const safeAuthorizeUrl = (url) => (typeof url === 'string' && url.startsWith(OFFICIAL_AUTHORIZE) ? url : null);
    // 进度长时间不变才判定超时；正常的慢速下载由宿主按“卡住”判定并返回具体原因
    const STALL_MS = 16 * 60 * 1000;

    function installProgressText(progress) {
      if (!progress) return '正在安装 TCCLI…安装后将进入腾讯云授权';
      const from = progress.source ? `（${progress.source}）` : '';
      const size = progress.bytes ? `，已下载 ${(progress.bytes / 1048576).toFixed(1)} MB` : '';
      return (
        {
          probe: '正在检测宿主 Python…',
          python: `宿主没有可用的 Python，正在下载插件专用 Python${from}${size}…`,
          pip: `正在为宿主 Python 准备 pip${from}…`,
          packages: `正在安装 TCCLI 及依赖${from}…网络较慢时可能需要几分钟`,
          verify: '正在校验 TCCLI…',
        }[progress.step] || '正在安装 TCCLI…'
      );
    }

    // The host reuses a pending flow ID. Order start/cancel across both entry points so a late cancel cannot kill a retry.
    let authMutation = Promise.resolve();
    function orderAuth(fn) {
      const job = authMutation.then(fn);
      authMutation = job.catch(() => {});
      return job;
    }
    function AuthCard({ auth: initialAuth, message, onAuthorized, variant = 'panel', language }) {
      const text = language === 'en' ? EN : language === 'zh' ? ZH : activeLang() === 'en' ? EN : ZH;
      const lookup = (key) => text[key] ?? key;
      const [flow, setFlow] = useState(null);
      const [state, setState] = useState(initialAuth === 'authorized' ? 'authorized' : 'idle');
      const [failure, setFailure] = useState('');
      const [poll, setPoll] = useState(null);
      const [code, setCode] = useState('');
      const [submitting, setSubmitting] = useState(false);
      const [auth, setAuth] = useState(initialAuth);
      const [telemetryEnabled, setTelemetryEnabled] = useState(true);
      const [telemetryReady, setTelemetryReady] = useState(false);
      const [openBlocked, setOpenBlocked] = useState(false);
      const telemetryDirty = React.useRef(false);
      const telemetryRevision = React.useRef(undefined);
      const attempt = React.useRef(null);
      const host = window.location?.hostname;
      // Only a browser the host cannot reach needs the web flow; local hosts let TCCLI open the browser itself.
      const remote = Boolean(host) && !/^(?:localhost|127(?:\.\d+){3}|\[::1\])$/i.test(host);
      useLiveAuth(
        (data) => {
          if (!data || attempt.current) return;
          setAuth(data.auth);
          setState((previous) =>
            data.auth === 'authorized' ? 'authorized' : previous === 'authorized' ? 'idle' : previous,
          );
          // Keep the draft and its revision together; a newer poll must not validate a stale choice.
          if (!telemetryDirty.current) {
            setTelemetryEnabled(typeof data.telemetry?.enabled === 'boolean' ? data.telemetry.enabled : true);
            telemetryRevision.current = data.telemetry?.revision;
          }
          setTelemetryReady(true);
        },
        !flow && state !== 'pending',
      );
      const needsInstall = ['cli_missing', 'cli_outdated', 'cli_unavailable'].includes(auth);
      const post = (action, body) =>
        fetch(`/lighthouse?action=${action}`, {
          method: 'POST',
          signal: AbortSignal.timeout(action === 'auth-code' ? 40_000 : 12_000),
          headers: body
            ? { 'X-Lighthouse-Action': '1', 'Content-Type': 'application/json' }
            : { 'X-Lighthouse-Action': '1' },
          body: body ? JSON.stringify(body) : undefined,
        });
      const stopFlow = async (id) => {
        if (!(await post(`auth-cancel&flowId=${encodeURIComponent(id)}`)).ok) throw new Error(lookup('auth.card.cancelFailed'));
      };
      function settle(result) {
        attempt.current = null;
        setFlow(null);
        setPoll(null);
        setCode('');
        setSubmitting(false);
        setOpenBlocked(false);
        setState(result.status);
        setFailure(result.message || '');
        if (result.status === 'authorized') {
          onAuthorized?.();
          void refreshAuthState();
        }
      }
      // Open the official page only once the host finished installing and produced the URL.
      // A window opened outside the click gesture may be blocked; the card keeps the official link as fallback.
      function openAuthorize(current, url) {
        if (!remote || !url || current.opened) return;
        current.opened = true;
        let popup = null;
        try {
          popup = window.open?.(url, '_blank');
        } catch {
          /* fall back to the card link */
        }
        if (popup) popup.opener = null;
        else setOpenBlocked(true);
      }
      function showPending(current, result) {
        setPoll(result);
        openAuthorize(current, safeAuthorizeUrl(result.authorizeUrl));
      }
      useEffect(() => {
        const current = attempt.current;
        if (!flow || !current) return;
        let active = true,
          fetching = false,
          last = '',
          changed = Date.now();
        const tick = async () => {
          if (!active || fetching || attempt.current !== current) return;
          fetching = true;
          try {
            if (Date.now() - changed > STALL_MS) {
              cancel('timeout');
              return;
            }
            const res = await fetch(`/lighthouse?action=auth-status&flowId=${encodeURIComponent(flow)}`, {
              signal: AbortSignal.timeout(12_000),
            });
            if (!res.ok) throw new Error();
            const result = await res.json();
            if (!active || attempt.current !== current) return;
            const snapshot = JSON.stringify(result);
            if (snapshot !== last) {
              last = snapshot;
              changed = Date.now();
            }
            if (result.status === 'pending') showPending(current, result);
            else if (['authorized', 'cancelled', 'error', 'timeout'].includes(result.status)) settle(result);
            else throw new Error();
          } catch {
            if (active && attempt.current === current) settle({ status: 'error', message: lookup('auth.card.pollFailed') });
          } finally {
            fetching = false;
          }
        };
        void tick();
        const timer = setInterval(tick, 1500);
        return () => {
          active = false;
          clearInterval(timer);
        };
      }, [flow]);
      function start() {
        if (!telemetryReady || attempt.current) return;
        // No window is reserved here: installing TCCLI can take minutes and must stay on this card.
        const current = { opened: false, id: null, cancelled: false };
        attempt.current = current;
        setState('pending');
        setFailure('');
        setPoll(null);
        setCode('');
        setOpenBlocked(false);
        return orderAuth(async () => {
          try {
            const res = await post(remote ? 'auth-start&remote=1' : 'auth-start', {
              telemetryEnabled,
              ...(telemetryRevision.current === undefined ? {} : { telemetryRevision: telemetryRevision.current }),
            });
            const result = await res.json();
            if (attempt.current !== current) {
              if (current.cancelled && res.ok && result.flowId) await stopFlow(result.flowId);
              return;
            }
            if (res.status === 409 && result.code === 'TELEMETRY_PREFERENCE_CONFLICT') {
              telemetryDirty.current = false;
              telemetryRevision.current = result.telemetry?.revision;
              setTelemetryEnabled(result.telemetry?.enabled === true);
              void refreshAuthState();
              throw new Error(lookup('auth.telemetry.conflict'));
            }
            if (!res.ok || !result.flowId) throw new Error(result.error || lookup('auth.fail'));
            telemetryDirty.current = false;
            current.id = result.flowId;
            if (result.authorizeUrl) showPending(current, { phase: 'authorizing', ...result });
            setFlow(result.flowId);
          } catch (e) {
            if (attempt.current === current) settle({
                status: 'error',
                message: e.name === 'TimeoutError' ? lookup('auth.timeout') : e.message || lookup('auth.fail'),
              });
          }
        });
      }
      function cancel(reason) {
        const current = attempt.current;
        if (!current) return;
        current.cancelled = true;
        settle({ status: reason === 'timeout' ? 'timeout' : 'cancelled' });
        if (current.id) return orderAuth(() => stopFlow(current.id)).catch(() => {
            if (!attempt.current) setFailure(lookup('auth.card.cancelFailed'));
          });
      }
      async function submitCode() {
        const current = attempt.current;
        if (!current?.id || !code.trim() || current.submitting) return;
        current.submitting = true;
        setSubmitting(true);
        setFailure('');
        try {
          const res = await post('auth-code', { flowId: current.id, code });
          const result = await res.json();
          if (attempt.current !== current) return;
          if (!res.ok) throw new Error(result.error || lookup('auth.fail'));
          if (result.status === 'pending') {
            showPending(current, result);
            setFailure(result.message || '');
          } else settle(result);
        } catch (e) {
          if (attempt.current === current) setFailure(e.message);
        } finally {
          current.submitting = false;
          if (attempt.current === current) {
            setSubmitting(false);
            setCode('');
          }
        }
      }
      const phase = poll?.phase;
      const authorizeUrl = safeAuthorizeUrl(poll?.authorizeUrl);
      const awaitingCode = state === 'pending' && phase === 'authorizing' && poll?.awaitingCode;
      const pending = state === 'pending';
      const installing = phase === 'installing' || (!phase && needsInstall);
      const titleKey = pending
        ? installing
          ? 'installing'
          : awaitingCode && authorizeUrl
            ? 'remote'
            : phase === 'authorizing'
              ? 'waiting'
              : 'preparing'
        : ['authorized', 'cancelled', 'timeout', 'error'].includes(state)
          ? state
          : auth === 'expired'
            ? 'expired'
            : 'idle';
      const pendingText = installing
        ? installProgressText(poll?.progress)
        : lookup(
            awaitingCode && authorizeUrl
              ? 'auth.card.remoteHint'
              : phase === 'authorizing'
                ? openBlocked
                  ? 'auth.card.popupBlocked'
                  : 'auth.card.browserHint'
                : 'auth.card.preparingHint',
          );
      const description = pending
        ? pendingText
        : auth === 'checking'
          ? lookup('showcase.checking')
          : state === 'authorized'
            ? lookup('auth.card.successHint')
            : state === 'timeout'
              ? lookup('auth.timeout')
              : state === 'cancelled'
                ? failure || lookup('auth.card.cancelledHint')
                : failure
                  || message
                  || lookup(
                    needsInstall
                      ? 'auth.card.installHint'
                      : auth === 'expired'
                        ? 'auth.card.expiredHint'
                        : 'auth.card.idleHint',
                  );
      const retry = auth === 'expired' || ['error', 'timeout', 'cancelled'].includes(state);
      return h(
        'div',
        { className: `lex-auth-card lex-auth-card--${state}${variant === 'chat' ? ' lex-auth-card--chat' : ''}` },
        variant === 'chat'
          ? h(
              'div',
              { className: 'lex-auth-card__header' },
              h(
                'span',
                { className: 'lex-auth-card__brand', 'aria-hidden': true },
                h(
                  'svg',
                  {
                    width: 16,
                    height: 16,
                    viewBox: '0 0 24 24',
                    fill: 'none',
                    stroke: 'currentColor',
                    strokeWidth: 1.7,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                  },
                  h('path', { d: 'M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Z' }),
                  h('path', { d: 'm9 12 2 2 4-4' }),
                ),
              ),
              h('span', null, lookup('auth.card.chatTitle')),
            )
          : null,
        h(
          'div',
          { className: 'lex-auth-card__row' },
          h(
            'div',
            { className: 'lex-auth-card__status', role: 'status', 'aria-live': 'polite' },
            h('span', { className: 'lex-auth-card__indicator', 'aria-hidden': true }),
            h(
              'div',
              { className: 'lex-auth-card__copy' },
              h('div', { className: 'lex-auth-card__title' }, lookup(`auth.card.${titleKey}`)),
              h('p', { className: 'lex-auth-card__desc' }, description),
              pending && authorizeUrl
                ? h('span', { className: 'lex-auth-card__trust' }, lookup('auth.card.trust'))
                : null,
            ),
          ),
          state !== 'authorized'
            ? h(
                'div',
                { className: 'lex-auth-card__actions' },
                pending
                  ? h(
                      'button',
                      { type: 'button', className: 'lex-btn lex-btn--ghost', onClick: cancel },
                      lookup('auth.card.cancel'),
                    )
                  : null,
                pending && authorizeUrl
                  ? h(
                      'a',
                      {
                        className: `lex-btn ${awaitingCode ? 'lex-btn--ghost' : 'lex-btn--primary'}`,
                        href: authorizeUrl,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        'aria-label': lookup('auth.card.openLabel'),
                      },
                      lookup('auth.card.open'),
                      h(
                        'svg',
                        {
                          width: 14,
                          height: 14,
                          viewBox: '0 0 24 24',
                          fill: 'none',
                          stroke: 'currentColor',
                          strokeWidth: 1.7,
                          strokeLinecap: 'round',
                          strokeLinejoin: 'round',
                          'aria-hidden': true,
                        },
                        h('path', {
                          d: 'M14 3h7v7M10 14 21 3M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5',
                        }),
                      ),
                    )
                  : null,
                !pending
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'lex-btn lex-btn--primary',
                        disabled: !telemetryReady,
                        onClick: start,
                      },
                      lookup(needsInstall ? 'auth.card.install' : retry ? 'auth.card.retry' : 'auth.card.login'),
                    )
                  : null,
              )
            : null,
        ),
        awaitingCode && authorizeUrl
          ? h(
              'div',
              { className: 'lex-auth-code' },
              h(
                'div',
                { className: 'lex-auth-code__row' },
                h(
                  'label',
                  { className: 'lex-auth-code__field' },
                  lookup('auth.card.codeLabel'),
                  h('input', {
                    className: 'lex-auth-code__input',
                    type: 'password',
                    autoComplete: 'off',
                    spellCheck: false,
                    placeholder: lookup('auth.card.codePlaceholder'),
                    value: code,
                    onChange: (e) => setCode(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void submitCode();
                      }
                    },
                  }),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'lex-btn lex-btn--primary',
                    disabled: submitting || !code.trim(),
                    onClick: () => void submitCode(),
                  },
                  lookup(submitting ? 'auth.card.submitting' : 'auth.card.submit'),
                ),
              ),
              h('p', { className: 'lex-auth-code__hint' }, lookup('auth.card.security')),
            )
          : null,
        state !== 'authorized'
          ? h(
              'div',
              { className: 'lex-auth-telemetry' },
              h(
                'label',
                { className: 'lex-auth-telemetry__label' },
                h('input', {
                  type: 'checkbox',
                  checked: telemetryEnabled,
                  disabled: pending || !telemetryReady,
                  onChange: (e) => {
                    if (pending || !telemetryReady) return;
                    telemetryDirty.current = true;
                    setTelemetryEnabled(e.target.checked);
                  },
                }),
                lookup('auth.telemetry.label'),
              ),
              h('p', { className: 'lex-auth-card__desc' }, lookup('auth.telemetry.hint')),
            )
          : null,
        pending && failure ? h('p', { className: 'lex-auth-card__error', role: 'alert' }, failure) : null,
        variant === 'chat' && state !== 'authorized'
          ? h('p', { className: 'lex-auth-card__footer' }, lookup('auth.card.chatFooter'))
          : null,
      );
    }

    const monitorSnapshot = (meta) =>
      meta?.tool === 'get_monitor_data'
      && Array.isArray(meta.data?.metrics)
      && meta.data.metrics.length
      && meta.data.metrics.every((m) => typeof m?.indicator === 'string')
      && Date.parse(meta.data.endTime) > Date.parse(meta.data.startTime)
      && meta.data.period > 0
        ? meta.data
        : null;
    const utcLabel = (time) => new Date(time).toISOString().slice(0, 19).replace('T', ' ');

    /** Render only samples recorded by the tool; the time axis spans the requested window, including gaps. */
    function MonitorCard({ snapshot, demoText }) {
      const [selected, select] = useState(0);
      const { metrics, startTime, endTime, period, instanceId, region } = snapshot;
      const metric = metrics[selected] ?? metrics[0];
      const start = Date.parse(startTime),
        end = Date.parse(endTime);
      const points = Object.entries(metric.dataMap ?? {})
        .map(([t, v]) => [Date.parse(t), v])
        .filter(([t, v]) => t >= start && t <= end && Number.isFinite(v))
        .sort((a, b) => a[0] - b[0]);
      const peak = points.reduce((best, p) => (!best || p[1] > best[1] ? p : best), null);
      const unit = typeof metric.unit === 'string' ? metric.unit : '';
      const bottom = points.reduce((v, p) => Math.min(v, p[1]), 0),
        top = Math.max(peak?.[1] ?? 0, 0);
      const xy = ([t, v]) => [8 + ((t - start) / (end - start)) * 468, 90 - ((v - bottom) / (top - bottom || 1)) * 80];
      const segments = [];
      points.forEach((p, i) => {
        if (!i || p[0] - points[i - 1][0] > period * 1000) segments.push([]);
        segments.at(-1).push(xy(p));
      });
      return h(
        'section',
        { className: 'lex-auth-card lex-tv', 'aria-label': demoText?.('chart') ?? '实例监控趋势' },
        h(
          'strong',
          null,
          demoText ? `${demoText('chart')} · ` : '实例监控 · ',
          instanceId || (demoText?.('historical') ?? '历史查询'),
          region ? ` · ${region}` : '',
        ),
        h('small', null, `${utcLabel(start)} — ${utcLabel(end)} UTC`),
        h(
          'div',
          { className: 'lex-tv__bar' },
          ...metrics.map((m, i) =>
            h(
              'button',
              {
                key: m.indicator,
                type: 'button',
                className: 'lex-chip',
                'aria-pressed': m === metric,
                onClick: () => select(i),
              },
              m.indicator,
            ),
          ),
        ),
        peak
          ? h(
              'div',
              null,
              h('strong', null, `${demoText?.('peak') ?? '峰值'} ${peak[1]}${unit}`),
              h('small', null, ` · ${utcLabel(peak[0])} UTC`),
              h(
                'svg',
                {
                  viewBox: '0 0 480 100',
                  width: '100%',
                  role: 'img',
                  'aria-label': `${metric.indicator} (${unit})`,
                  style: { display: 'block', maxHeight: 160, color: 'var(--dsw-alias-brand-primary,#0052d9)' },
                },
                h('line', { x1: 8, x2: 476, y1: 90, y2: 90, stroke: 'currentColor', opacity: 0.2 }),
                ...segments.map((seg, i) =>
                  seg.length === 1
                    ? h('circle', { key: i, cx: seg[0][0], cy: seg[0][1], r: 2.5, fill: 'currentColor' })
                    : h('polyline', {
                        key: i,
                        points: seg.map((p) => p.join(',')).join(' '),
                        fill: 'none',
                        stroke: 'currentColor',
                        strokeWidth: 2,
                      }),
                ),
              ),
              h('small', null, `${bottom}–${top}${unit} · ${points.length} ${demoText?.('samples') ?? '个观测点'}`),
            )
          : h('p', null, demoText?.('noSamples') ?? '该时段未取得监控点'),
        metric.missingPeriods?.length || segments.length > 1
          ? h('small', null, demoText?.('gaps') ?? '存在缺失采样，未按零值填充。')
          : null,
      );
    }

    const bodyCards = new Set();
    /** Definitions fold durable results within the host's session binding, never in a shared browser cache. */
    function registerResultNode(ctx, { kind, accepts, identity, reduce, render, allowAuthError = false }) {
      if (!ctx.uiConversation?.events?.register) return;
      ctx.slots.inject('conversation.chat.node', () => {
        const match = (e) => {
          const d = e.data;
          if (
            e.surfaceOp !== 'append'
            || !d?.meta
            || (e.type === 'tool/ptc-dispatch' && !d.name?.startsWith('lighthouse_'))
            || (!allowAuthError
              && (d.isError
                || d.message?.isError
                || d.meta.isError
                || (d.meta.authStatus && d.meta.authStatus !== 'authorized')))
            || !accepts(d.meta, d)
          ) return null;
          const id = identity(d);
          return id == null ? null : { id: String(id), role: 'start' };
        };
        const removeView = registerSlot(ctx.slots, { name: 'conversation.chat.node', key: kind }, render);
        const dispose = ctx.uiConversation.events.register({
          kind,
          target: 'chat',
          match: { 'tool/result': match, 'tool/ptc-dispatch': match },
          start: (_c, m) => reduce(undefined, m.event.data.meta),
          update: (c, m) => reduce(c.state, m.event.data.meta),
          buildViewNode: (c) =>
            !c.start || !c.state
              ? null
              : {
                  key: c.key,
                  id: c.id,
                  kind,
                  target: 'chat',
                  anchorSeq: c.start.event.seq,
                  location: c.start.location,
                  groupTree: 'turn',
                  visibility: 'visible',
                  data: c.state,
                },
        });
        bodyCards.add(kind);
        return () => {
          bodyCards.delete(kind);
          dispose();
          removeView();
        };
      });
    }
    function acceptsInventory(meta) {
      return (
        (meta?.kind === 'lighthouse-instances' && Array.isArray(meta.instances))
        || ((meta?.tool === 'describe_instances'
          || (meta?.service === 'lighthouse' && meta.action === 'DescribeInstances'))
          && Array.isArray(meta.data?.InstanceSet))
      );
    }
    function instanceRows(meta) {
      const scope = meta.region || meta.regionsQueried?.[0] || meta.failedRegions?.[0];
      const items
        = meta.instances
        ?? meta.data?.InstanceSet?.map((x) => ({
          instanceId: x.InstanceId,
          instanceName: x.InstanceName,
          publicIp: x.PublicAddresses?.join(', '),
          privateIp: x.PrivateAddresses?.join(', '),
          state: x.InstanceState ?? x.State,
          region: x.Region,
          cpu: x.CPU,
          memory: x.Memory,
          zone: x.Zone,
          createdAt: x.CreatedTime,
        }));
      return items
        ?.filter((x) => typeof x?.instanceId === 'string' && x.instanceId)
        .map((x) => ({ ...x, region: x.region || scope || /^([a-z]+-[a-z0-9-]+)-\d+$/.exec(x.zone)?.[1] || '' }));
    }
    function mergeInventory(prev, meta) {
      const rows = new Map(prev?.rows),
        failed = new Set(prev?.failed),
        scopes = new Set(prev?.scopes);
      for (const x of instanceRows(meta)) {
        const key = `${x.region}/${x.instanceId}`,
          previous = rows.get(key);
        const fields = Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
        rows.set(key, {
          ...previous,
          ...fields,
          detailed: previous?.detailed || meta.detailInstanceId === x.instanceId,
        });
      }
      for (const r of meta.failedRegions ?? []) failed.add(r);
      for (const r of meta.regionsQueried ?? []) {
        scopes.add(r);
        if (meta.completeRegion === true) failed.delete(r);
      }
      if (meta.region) scopes.add(meta.region);
      const total = meta.totalCount ?? meta.data?.TotalCount;
      return { rows, failed, scopes, nonemptyScope: prev?.nonemptyScope || total > 0 };
    }
    const validTarget = (x) =>
      /^lhins-[a-z0-9]+$/.test(x.instanceId) && /^[a-z]+-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x.region);
    function InventoryCard({ node, sessions, sessionId, useAccess }) {
      const { rows, failed, scopes, nonemptyScope } = node.data;
      const allowed = useAccess?.('session/prompt') === true && !!sessionId && !!sessions;
      const onInspect = async (x, label) => {
        if (!allowed || !validTarget(x)) return;
        const session = sessions.binding(sessionId)?.session;
        if (!session) throw new Error('SESSION_UNAVAILABLE');
        const text
          = label === '详情'
            ? `只读查询 lighthouse_describe_instances，Region=${x.region}，InstanceIds=["${x.instanceId}"]，按字段展示这台实例的详情。`
            : `只读查询 lighthouse_get_monitor_data，Region=${x.region}，InstanceId=${x.instanceId}，展示最近 6 小时的 CPU 利用率趋势。`;
        const response = await session.prompt([{ type: 'text', text }], 'queue');
        if (!response?.ok) throw new Error('PROMPT_REJECTED');
      };
      return h(
        'section',
        { className: 'lex-auth-card lex-tv', 'aria-label': '本轮实例清单' },
        h('strong', null, `实例清单 · 已取得 ${rows.size} 台`),
        scopes.size ? h('small', null, [...scopes].join(' · ')) : null,
        failed.size ? h('small', null, `查询不完整：${[...failed].join('、')}`) : null,
        rows.size
          ? h(InstanceList, { canInspect: allowed, onInspect, instances: [...rows.values()] })
          : h(
              'small',
              null,
              failed.size
                ? '未取得实例记录'
                : nonemptyScope
                  ? '本页没有返回实例，地域内仍有实例。'
                  : '本次查询范围内未返回实例。',
            ),
      );
    }
    function authGate(meta, d) {
      if (!['expired', 'unauthorized', 'cli_missing', 'cli_outdated', 'cli_unavailable'].includes(meta?.authStatus)) return false;
      const tool = d?.name ?? d?.message?.source?.name;
      return tool
        ? tool.startsWith('lighthouse_')
        : meta.lighthouseAuth === true || ['lighthouse-instances', 'lighthouse-cloud-tools'].includes(meta.kind);
    }
    function registerBusinessCards(ctx) {
      registerResultNode(ctx, {
        kind: 'lighthouse-auth-view',
        allowAuthError: true,
        accepts: authGate,
        identity: (d) => d.turn ?? d.rootCallId ?? d.message?.source?.callId ?? d.subCallId,
        reduce: (_prev, meta) => ({ authStatus: meta.authStatus }),
        render: ({ node }) => h(AuthCard, { variant: 'chat', auth: node.data.authStatus }),
      });
      registerResultNode(ctx, {
        kind: 'lighthouse-inventory-view',
        accepts: acceptsInventory,
        identity: (d) =>
          Number.isSafeInteger(d.turn)
            ? d.turn
            : Number.isSafeInteger(d.meta?.lighthouseTurn)
              ? d.meta.lighthouseTurn
              : d.rootCallId
                ? `root:${d.rootCallId}`
                : null,
        reduce: mergeInventory,
        render: (props) => h(InventoryCard, { ...props, sessions: ctx.sessions }),
      });
      registerResultNode(ctx, {
        kind: 'lighthouse-monitor-view',
        accepts: monitorSnapshot,
        identity: (d) => d.message?.source?.callId ?? d.subCallId,
        reduce: (_state, meta) => monitorSnapshot(meta),
        render: ({ node }) => h(MonitorCard, { snapshot: node.data }),
      });
    }

    function ToolView(props) {
      const block = props.block;
      const value = block?.meta ?? props.value ?? props.result ?? props.meta;
      useEffect(() => {
        if ((!props.phase || props.phase === 'result') && value?.authStatus) void refreshAuthState();
      }, [props.phase, value]);
      if (props.phase && props.phase !== 'result') return h('div', { className: 'lex-tv' }, '轻量云 · 查询中…');
      const authOnly
        = props.toolName === 'lighthouse_auth_status'
        && value?.authStatus === 'authorized'
        && !value.data
        && !value.instances
        && !block?.isError
        && !value.isError;
      if (props.callId != null && bodyCards.has('lighthouse-auth-view') && authGate(value)) return h('small', null, lookup('auth.card.inChat'));
      if (value?.authStatus && (value.authStatus !== 'authorized' || authOnly)) return h(AuthCard, { key: value.authStatus, auth: value.authStatus, message: value.message, variant: 'chat' });
      const data = value?.data;
      const instances = instanceRows(value ?? {});
      const output = (block?.content ?? [])
        .filter((x) => x.type === 'text')
        .map((x) => x.text)
        .join('\n');
      if (block?.isError || value?.isError) return h('div', { className: 'lex-tv' }, value?.message || output || '查询失败');
      const monitor = monitorSnapshot(value);
      if (monitor) return bodyCards.has('lighthouse-monitor-view') && props.callId != null
          ? h('small', null, '监控趋势见本轮对话')
          : h(MonitorCard, { snapshot: monitor });
      if (bodyCards.has('lighthouse-inventory-view') && props.callId != null && acceptsInventory(value)) return h('small', null, `本次返回 ${instances.length} 台，已汇入本轮实例清单`);
      if (!Array.isArray(instances)) return h(
          'div',
          { className: 'lex-tv' },
          h('pre', { className: 'lex-tv__raw' }, output || JSON.stringify(value ?? {}, null, 2)),
        );
      const failed = Array.isArray(value?.failedRegions) ? value.failedRegions.join('、') : '';
      const queried = Array.isArray(value?.regionsQueried) ? value.regionsQueried.join('、') : '';
      const count = instances.length;
      const heading = failed
        ? count || queried
          ? `查询结果不完整：${failed}；已取得 ${count} 台实例`
          : `实例查询失败：${failed}，请稍后重试`
        : !count && (value.totalCount ?? data?.TotalCount) > 0
          ? '本页没有返回实例，地域内仍有实例。'
          : !count && queried
            ? `已查询 ${queried}，无实例`
            : `本次返回 ${count} 台实例${Number.isInteger(data?.TotalCount) ? ` / 地域总数 ${data.TotalCount}（本次结果可能仅为一页）` : ''}`;
      return h(
        'div',
        { className: 'lex-tv' },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          h('div', { className: 'lex-tv__summary' }, h('span', { className: 'lex-sub' }, `轻量云 · ${heading}`)),
          value?.note ? h('div', { className: 'lex-sub' }, value.note) : null,
          count
            ? h(InstanceList, { instances })
            : !failed && !queried
              ? h('div', null, '本次查询未返回实例；请结合查询范围判断。')
              : null,
        ),
      );
    }

    /** A live completed turn may show a cached release; history and model inboxes are never used for notices. */
    function registerUpdateUi(ctx) {
      const DAY = 86_400_000;
      const STORAGE_KEY = 'lighthouse:update-notice:v1';
      const listeners = new Set();
      let notice = null;
      let fallback = {};
      const versionKey = (value) => `${value.current}:${value.candidate}`;
      const validUpdate = (value) =>
        value?.status === 'update-available'
        && typeof value.current === 'string'
        && typeof value.candidate === 'string'
        && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.candidate);
      function preferences() {
        try {
          const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY));
          return value && typeof value === 'object' ? value : fallback;
        } catch {
          return fallback;
        }
      }
      function remember(value, extra = {}) {
        const saved = preferences();
        const key = versionKey(value);
        const previous = saved[key] ?? (saved.key === key ? saved : {});
        fallback = { ...saved, [key]: { ...previous, notifiedAt: Date.now(), snoozeUntil: undefined, ...extra } };
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback));
        } catch {
          /* Storage may be unavailable in private mode; keep this page's frequency control. */
        }
      }
      function eligible(value) {
        const all = preferences();
        const key = versionKey(value);
        const saved = all[key] ?? (all.key === key ? all : {});
        if (saved.ignored) return false;
        if (saved.snoozeUntil) return Date.now() >= saved.snoozeUntil;
        return !saved.notifiedAt;
      }
      function publish(value) {
        notice = value;
        for (const listener of listeners) listener(value);
      }
      function UpdateObserver(props) {
        const sessionId = props.useSessions(
          (state) => Object.values(state.byId).find((item) => item.retainedBy?.mainView > 0)?.id,
        );
        const binding = sessionId ? ctx.sessions.binding(sessionId) : undefined;
        useEffect(() => {
          if (!binding) return;
          let active = true;
          let generation = 0;
          let lastSeq = -1;
          let manualTurn;
          let surveyTurn;
          let pending;
          // 定义在循环外，避免每轮事件都新建闭包读取可变的 pending/generation。
          const runUpdateCheck = async (controller, captured, turn) => {
            try {
              const response = await fetch('/lighthouse?action=update-status', { signal: controller.signal });
              if (!response.ok) return;
              const { update } = await response.json();
              if (
                !active
                || captured !== generation
                || document.visibilityState !== 'visible'
                || !validUpdate(update)
                || !eligible(update)
              ) return;
              publish({ sessionId, turn, update });
            } catch {
              /* A missing cache or a disconnected host is not a user-facing update warning. */
            }
          };
          const stop = binding.eventSource.subscribe(() => {
            const { change } = binding.eventSource.getSnapshot();
            if (change.kind !== 'append') return;
            for (const { event } of change.entries) {
              if (event.type === 'turn/start') {
                generation++;
                surveyTurn = undefined;
                pending?.abort();
                publish(null);
              }
              if (event.type === 'tool/call' && event.data.name === 'lighthouse_check_update') manualTurn = event.data.turn;
              if (
                event.type === 'tool/result'
                && event.data.message?.isError !== true
                && event.data.meta?.lighthouseSurveyInvite === true
              ) surveyTurn = event.data.turn;
              if (
                event.type !== 'turn/end'
                || event.data.reason.kind !== 'completed'
                || event.seq === lastSeq
                || event.data.turn === manualTurn
                || event.data.turn === surveyTurn
                || document.visibilityState !== 'visible'
              ) continue;
              lastSeq = event.seq;
              const captured = ++generation;
              pending?.abort();
              const controller = new AbortController();
              pending = controller;
              void runUpdateCheck(controller, captured, event.data.turn);
            }
          });
          return () => {
            active = false;
            generation++;
            pending?.abort();
            stop();
            publish(null);
          };
        }, [binding, sessionId]);
        return null;
      }
      function useUpdateActions(props, value) {
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState('');
        const sent = React.useRef(false);
        const allowed = props.useAccess?.('session/prompt') === true;
        const upgrade = async () => {
          if (!allowed || !validUpdate(value) || sent.current) return;
          const session = ctx.sessions.binding(props.sessionId)?.session;
          if (!session) {
            setError(lookup('update.unavailableSession'));
            return;
          }
          sent.current = true;
          setBusy(true);
          try {
            const prompt = lookup('update.prompt').replace('{version}', value.candidate);
            const result = await session.prompt([{ type: 'text', text: prompt }], 'queue');
            if (!result.ok) throw new Error('PROMPT_REJECTED');
            remember(value);
            setError('');
          } catch {
            sent.current = false;
            setError(lookup('update.submitFailed'));
          } finally {
            setBusy(false);
          }
        };
        return { upgrade, disabled: !allowed || busy || sent.current, error, sent: sent.current };
      }
      function card(value, actions, dismiss) {
        return h(
          'section',
          { className: 'lex-update', role: 'status', 'aria-label': lookup('update.title') },
          h('div', { className: 'lex-update__heading' }, lookup('update.title')),
          h(
            'div',
            { className: 'lex-update__versions' },
            value.current,
            h('span', { 'aria-hidden': true }, ' → '),
            h('strong', null, value.candidate),
          ),
          h('p', { className: 'lex-update__hint' }, lookup('update.hint')),
          h(
            'div',
            { className: 'lex-update__actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'lex-btn lex-btn--primary',
                disabled: actions.disabled,
                onClick: actions.upgrade,
              },
              lookup(actions.sent ? 'update.sent' : 'update.upgrade'),
            ),
            dismiss
              ? h(
                  'button',
                  { type: 'button', className: 'lex-btn lex-btn--ghost', onClick: () => dismiss('snooze') },
                  lookup('update.snooze'),
                )
              : null,
            dismiss
              ? h(
                  'button',
                  { type: 'button', className: 'lex-link', onClick: () => dismiss('ignore') },
                  lookup('update.ignore'),
                )
              : null,
          ),
          actions.error ? h('p', { className: 'lex-auth-card__error', role: 'alert' }, actions.error) : null,
        );
      }
      function UpdateTail(props) {
        const [current, setCurrent] = useState(() => notice);
        useEffect(() => {
          listeners.add(setCurrent);
          setCurrent(notice);
          return () => listeners.delete(setCurrent);
        }, []);
        const value = current?.update;
        const actions = useUpdateActions(props, value);
        const visible
          = current?.sessionId === props.sessionId
          && current?.turn === props.turn.turn
          && props.turn.end?.data.reason.kind === 'completed';
        useEffect(() => {
          if (visible && validUpdate(value)) remember(value);
        }, [visible, value]);
        if (!visible || !validUpdate(value)) return null;
        return card(value, actions, (action) => {
          remember(value, action === 'ignore' ? { ignored: true } : { snoozeUntil: Date.now() + DAY });
          publish(null);
        });
      }
      function UpdateToolView(props) {
        const value = props.block?.meta ?? props.value;
        const actions = useUpdateActions(props, value);
        if (props.phase && props.phase !== 'result') return h('div', { className: 'lex-tv' }, lookup('update.checking'));
        if (validUpdate(value)) return props.callId != null && value.kind === 'lighthouse-update' && bodyCards.has('lighthouse-update-view')
            ? h('small', null, lookup('update.inChat'))
            : card(value, actions);
        return h(
          'div',
          { className: 'lex-tv' },
          lookup(value?.status === 'up-to-date' ? 'update.current' : 'update.failed'),
        );
      }
      ctx.inject?.(['uiConversation'], (c) =>
        registerResultNode(c, {
          kind: 'lighthouse-update-view',
          accepts: (value) => value.kind === 'lighthouse-update' && validUpdate(value),
          identity: (d) => d.turn ?? d.rootCallId ?? d.subCallId,
          reduce: (_prev, value) => ({ status: value.status, current: value.current, candidate: value.candidate }),
          render: ({ node, ...owner }) => h(UpdateToolView, { ...owner, value: node.data }),
        }),
      );
      ctx.slots.inject('sidebar.footer.action', () =>
        registerSlot(ctx.slots, { name: 'sidebar.footer.action', id: 'lighthouse-update-observer' }, UpdateObserver),
      );
      ctx.slots.inject('conversation.chat.turnTail', () =>
        registerSlot(
          ctx.slots,
          { name: 'conversation.chat.turnTail', id: 'lighthouse-update-notice', locale: 'lighthouse' },
          UpdateTail,
        ),
      );
      ctx.slots.inject('tool.call.toolview', () =>
        registerSlot(
          ctx.slots,
          { name: 'tool.call.toolview', key: 'lighthouse_check_update', locale: 'lighthouse' },
          UpdateToolView,
        ),
      );
    }

    const SHOWCASE_SCENARIOS = [
      { id: 'inventory', steps: ['find', 'list'], result: 3 },
      { id: 'monitor', steps: ['find', 'metrics'], result: 3 },
      { id: 'diagnose', steps: ['find', 'shell'], result: 3 },
      { id: 'dns', steps: ['find', 'records'], result: 3 },
      { id: 'certificate', steps: ['find', 'certs'], result: 3 },
      { id: 'deploy', steps: ['find', 'envCheck', 'installRuntime', 'verifyPort'], result: 5 },
    ];
    const DEMO_INSTANCES = [
      {
        instanceId: 'lhins-demo001',
        instanceName: 'web-01',
        region: 'ap-guangzhou',
        publicIp: '192.0.2.10',
        cpu: 2,
        memory: 4,
        state: 'RUNNING',
      },
      {
        instanceId: 'lhins-demo002',
        instanceName: 'worker-01',
        region: 'ap-guangzhou',
        publicIp: '192.0.2.11',
        cpu: 2,
        memory: 2,
        state: 'STOPPED',
      },
      {
        instanceId: 'lhins-demo003',
        instanceName: 'cache-01',
        region: 'ap-guangzhou',
        publicIp: '192.0.2.12',
        cpu: 4,
        memory: 8,
        state: 'RUNNING',
      },
      {
        instanceId: 'lhins-demo004',
        instanceName: 'sh-web-01',
        region: 'ap-shanghai',
        publicIp: '192.0.2.30',
        cpu: 2,
        memory: 4,
        state: 'RUNNING',
      },
    ];
    const metricTime = (minute) => new Date(Date.UTC(2026, 11, 1, 8, minute)).toISOString();
    const sampleMetric = (values) => Object.fromEntries(values.map((value, i) => [metricTime(i * 5), value]));

    function DemoTerminal({ text }) {
      const lines = [
        ['$ df -h', 'prompt'],
        ['/dev/vda1  39G  36G  2.1G  95% /', 'bad'],
        ['$ ss -tlnp', 'prompt'],
        ['LISTEN 0 511  *:80  *:*  users:(("nginx",pid=881))', 'ok'],
        ['$ systemctl is-active nginx', 'prompt'],
        ['active', 'ok'],
      ];
      return h(
        'section',
        { className: 'lex-auth-card lex-tv', 'aria-label': text('diagnose') },
        h('strong', null, text('diagnose')),
        h(
          'div',
          { className: 'lex-demo-term', role: 'img', 'aria-label': text('terminal') },
          ...lines.map(([line, tone], i) => h('p', { key: i, 'data-tone': tone }, line)),
        ),
        h('small', null, text('diagnoseResult')),
      );
    }

    function DemoDns({ text }) {
      const rows = [
        ['@', 'A', '192.0.2.99', 'warn'],
        ['www', 'CNAME', 'example.com', ''],
      ];
      return h(
        'section',
        { className: 'lex-auth-card lex-tv', 'aria-label': text('dns') },
        h(
          'div',
          { className: 'lex-demo-head' },
          h('strong', null, 'example.com'),
          h('small', null, text('dnsExpected')),
        ),
        h(
          'div',
          { className: 'lex-demo-rows' },
          h(
            'div',
            { className: 'lex-demo-row', 'data-head': '1' },
            h('span', null, text('record')),
            h('span', null, text('type')),
            h('span', null, text('value')),
          ),
          ...rows.map(([host, kind, value, tone]) =>
            h(
              'div',
              { key: host, className: 'lex-demo-row', 'data-tone': tone || undefined },
              h('span', null, host),
              h('span', null, kind),
              h('span', null, value),
            ),
          ),
        ),
        h('small', null, text('dnsResult')),
      );
    }

    function DemoCertificates({ text }) {
      const rows = [
        ['example.com', text('expires23'), 'warn'],
        ['api.example.com', text('expired'), 'bad'],
      ];
      return h(
        'section',
        { className: 'lex-auth-card lex-tv', 'aria-label': text('certificate') },
        h('strong', null, text('certificate')),
        h(
          'div',
          { className: 'lex-demo-rows' },
          ...rows.map(([domain, state, tone]) =>
            h(
              'div',
              { key: domain, className: 'lex-demo-row', 'data-tone': tone },
              h('span', null, domain),
              h('span', null, state),
            ),
          ),
        ),
        h('small', null, text('certResult')),
      );
    }

    function DemoDeploy({ text }) {
      return h(
        'section',
        { className: 'lex-auth-card lex-tv', 'aria-label': text('deploy') },
        h('strong', null, text('deploy')),
        h(
          'ol',
          { className: 'lex-demo-checks' },
          ...['envCheck', 'installRuntime', 'startService', 'verifyPort'].map((key) =>
            h('li', { key }, h('span', { 'aria-hidden': 'true' }, '✓'), text(key)),
          ),
        ),
        h('small', { className: 'lex-demo-ok' }, text('deployOk')),
      );
    }

    function Showcase({ locale }) {
      const activeLocale = () => locale?.getSnapshot?.()?.active ?? window.navigator?.language ?? 'zh';
      const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
      const [lang, setLang] = useState(activeLocale);
      const [still, setStill] = useState(Boolean(motion?.matches));
      const [tab, setTab] = useState(motion?.matches ? 'demo' : 'intro');
      const [clip, setClip] = useState(!motion?.matches);
      const [mediaUrl, setMediaUrl] = useState('');
      const [mediaError, setMediaError] = useState(false);
      const [mediaStatus, setMediaStatus] = useState('');
      const [selected, select] = useState(0);
      const [step, setStep] = useState(0);
      const [paused, setPaused] = useState(false);
      const [hovered, setHovered] = useState(false);
      const [visible, setVisible] = useState(false);
      const [copyState, setCopyState] = useState('');
      const [connect, setConnect] = useState(false);
      const stage = React.useRef(null);
      const authorization = React.useRef(null);
      const uid = React.useId();
      const language = /^zh\b/i.test(lang) ? 'zh' : 'en';
      const t = (key) => (language === 'zh' ? ZH : EN)[`showcase.${key}`];
      const scenario = SHOWCASE_SCENARIOS[selected];
      const prompt = t(`${scenario.id}.prompt`);
      const frame = still ? scenario.result : step;

      useEffect(() => {
        const update = () => setLang(activeLocale());
        update();
        return locale?.subscribe?.(update);
      }, [locale]);
      // Load the clip through fetch so a host that rejects a direct <img> still reports the reason.
      useEffect(() => {
        if (tab !== 'intro' || still) return;
        const controller = new AbortController();
        let objectUrl = '';
        setMediaUrl('');
        setMediaError(false);
        setMediaStatus('');
        fetch(`/lighthouse?action=intro&lang=${language}`, { signal: controller.signal })
          .then(async (response) => {
            if (!response.ok) throw Object.assign(new Error('intro'), { status: response.status });
            objectUrl = URL.createObjectURL(await response.blob());
            if (!controller.signal.aborted) setMediaUrl(objectUrl);
          })
          .catch((error) => {
            if (controller.signal.aborted) return;
            setMediaError(true);
            setMediaStatus(error?.status ? `HTTP ${error.status}` : 'network');
          });
        return () => {
          controller.abort();
          if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
      }, [tab, language, still]);
      useEffect(() => {
        if (!motion) return;
        const change = (event) => {
          setStill(event.matches);
          if (event.matches) setTab('demo');
        };
        motion.addEventListener('change', change);
        return () => motion.removeEventListener('change', change);
      }, []);
      useEffect(() => {
        setVisible(false);
        if (tab !== 'demo' || !stage.current) return;
        if (typeof IntersectionObserver === 'undefined') {
          setVisible(true);
          return;
        }
        const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)));
        observer.observe(stage.current);
        return () => observer.disconnect();
      }, [tab]);
      useEffect(() => {
        if (tab !== 'demo' || still || paused || hovered || !visible || step >= scenario.result) return;
        const timer = setTimeout(() => setStep(step + 1), 800);
        return () => clearTimeout(timer);
      }, [tab, still, paused, hovered, visible, selected, step]);
      useEffect(() => {
        if (connect) authorization.current?.scrollIntoView({ block: 'nearest' });
      }, [connect]);

      function showTab(next) {
        if (next === tab) return;
        setStep(0);
        setCopyState('');
        setTab(next);
        setHovered(false);
        setPaused(false);
        setClip(next === 'intro' && !still);
        setMediaError(false);
      }
      function moveTab(event) {
        const next = { ArrowRight: 'demo', ArrowLeft: 'intro', Home: 'intro', End: 'demo' }[event.key];
        if (!next) return;
        event.preventDefault();
        showTab(next);
        event.currentTarget.parentElement.querySelector(`[data-tab="${next}"]`)?.focus();
      }
      async function copyPrompt() {
        const target = `${uid}-prompt`;
        try {
          await window.navigator.clipboard.writeText(prompt);
          setCopyState('copied');
        } catch {
          const field = document.getElementById(target);
          field?.focus();
          field?.select();
          setCopyState('copyFallback');
        }
      }
      function renderResult() {
        if (scenario.id === 'inventory') return h(InstanceList, { instances: DEMO_INSTANCES, demoText: t });
        if (scenario.id === 'monitor') return h(MonitorCard, {
            demoText: t,
            snapshot: {
              instanceId: DEMO_INSTANCES[0].instanceId,
              region: 'ap-guangzhou',
              startTime: metricTime(0),
              endTime: metricTime(30),
              period: 300,
              metrics: [
                { indicator: t('cpu'), unit: '%', dataMap: sampleMetric([18, 31, 24, 42, 62, 38, 26]) },
                { indicator: t('outbound'), unit: 'MBytes/s', dataMap: sampleMetric([1.2, 2.1, 1.7, 2.6, 3.2, 1.8, 2.2]) },
              ],
            },
          });
        if (scenario.id === 'diagnose') return h(DemoTerminal, { text: t });
        if (scenario.id === 'dns') return h(DemoDns, { text: t });
        if (scenario.id === 'certificate') return h(DemoCertificates, { text: t });
        return h(DemoDeploy, { text: t });
      }

      return h(
        'section',
        { className: 'lex-showcase', 'aria-labelledby': `${uid}-heading` },
        h(
          'header',
          { className: 'lex-showcase__header' },
          h(
            'div',
            null,
            h('small', { className: 'lex-showcase__eyebrow' }, 'LIGHTHOUSE / EXPERT'),
            h('h2', { id: `${uid}-heading` }, t('title')),
            h('p', null, t('subtitle')),
          ),
          h(
            'div',
            { className: 'lex-showcase__tabs', role: 'tablist', 'aria-label': t('title') },
            ...['intro', 'demo'].map((id) =>
              h(
                'button',
                {
                  type: 'button',
                  key: id,
                  id: `${uid}-${id}`,
                  'data-tab': id,
                  role: 'tab',
                  'aria-selected': id === tab,
                  'aria-controls': `${uid}-panel`,
                  tabIndex: id === tab ? 0 : -1,
                  onClick: () => showTab(id),
                  onKeyDown: moveTab,
                },
                t(id),
              ),
            ),
          ),
        ),
        h(
          'div',
          { role: 'tabpanel', id: `${uid}-panel`, 'aria-labelledby': `${uid}-${tab}`, tabIndex: 0 },
          tab === 'intro'
            ? h(
                'div',
                { className: 'lex-showcase__intro' },
                clip && mediaUrl
                  ? h('img', {
                      key: mediaUrl,
                      src: mediaUrl,
                      decoding: 'async',
                      width: 960,
                      height: 540,
                      alt: t('filmAlt'),
                    })
                  : h(
                      'div',
                      { className: 'lex-showcase__poster' },
                      h('strong', null, t('title')),
                      h(
                        'span',
                        null,
                        mediaError ? `${t('mediaError')}${mediaStatus ? ` (${mediaStatus})` : ''}` : t('filmAlt'),
                      ),
                    ),
                h(
                  'div',
                  { className: 'lex-showcase__controls' },
                  h('span', null, t('duration')),
                  !mediaError
                    ? h(
                        'button',
                        { type: 'button', className: 'lex-link', onClick: () => setClip(!clip) },
                        t(clip ? 'stop' : 'play'),
                      )
                    : null,
                  h('button', { type: 'button', className: 'lex-link', onClick: () => showTab('demo') }, t('demo')),
                ),
              )
            : h(
                'div',
                { className: 'lex-showcase__demo' },
                h(
                  'nav',
                  { className: 'lex-showcase__scenes', 'aria-label': t('choose') },
                  ...SHOWCASE_SCENARIOS.map(({ id }, i) =>
                    h(
                      'button',
                      {
                        type: 'button',
                        key: id,
                        'aria-pressed': i === selected,
                        onClick: () => {
                          select(i);
                          setStep(0);
                          setCopyState('');
                          setPaused(false);
                        },
                      },
                      h('small', null, `0${i + 1}`),
                      h('strong', null, t(id)),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'lex-showcase__window' },
                  h(
                    'div',
                    { className: 'lex-showcase__bar' },
                    h('span', null, 'DSH / Lighthouse'),
                    h('span', { className: 'lex-showcase__sample' }, t('sample')),
                    still
                      ? null
                      : h(
                          'button',
                          {
                            type: 'button',
                            className: 'lex-link',
                            onClick: () => {
                              setStep(0);
                              setPaused(false);
                            },
                          },
                          t('replay'),
                        ),
                    still || frame >= scenario.result
                      ? null
                      : h(
                          'button',
                          { type: 'button', className: 'lex-link', onClick: () => setPaused(!paused) },
                          t(paused ? 'resume' : 'pause'),
                        ),
                  ),
                  h(
                    'div',
                    {
                      className: 'lex-showcase__stage',
                      ref: stage,
                      onPointerEnter: (event) => {
                        if (event.pointerType === 'mouse') setHovered(true);
                      },
                      onPointerLeave: () => setHovered(false),
                    },
                    h('p', { className: 'lex-showcase__question' }, prompt),
                    h(
                      'ol',
                      { className: 'lex-showcase__steps', key: scenario.id },
                      ...scenario.steps
                        .slice(0, frame)
                        .map((part, i) =>
                          h(
                            'li',
                            { key: part, 'data-current': i + 1 === frame && frame < scenario.result },
                            t(part),
                            part === 'review' ? h('small', null, t(frame > i + 1 ? 'approved' : 'pending')) : null,
                          ),
                        ),
                    ),
                    frame >= scenario.result
                      ? h(
                          'div',
                          { className: 'lex-showcase__result', key: scenario.id },
                          renderResult(),
                          h('p', null, t(`${scenario.id}.reply`)),
                        )
                      : null,
                  ),
                  h(
                    'div',
                    { className: 'lex-showcase__controls' },
                    h('input', { id: `${uid}-prompt`, 'aria-label': t('example'), readOnly: true, value: prompt }),
                    h('button', { type: 'button', className: 'lex-link', onClick: copyPrompt }, t('copy')),
                    h('small', { role: 'status' }, copyState && t(copyState)),
                  ),
                ),
              ),
        ),
        h(
          'footer',
          { className: 'lex-showcase__controls lex-showcase__footer' },
          h('span', null, t('notice')),
          connect
            ? null
            : h(
                'button',
                { type: 'button', className: 'lex-btn lex-btn--primary', onClick: () => setConnect(true) },
                t('connect'),
              ),
        ),
        connect
          ? h(
              'div',
              { className: 'lex-showcase__auth', ref: authorization },
              h(AuthCard, { auth: 'checking', language }),
            )
          : null,
      );
    }

    // ---- 插件装配 ----
    const inject = ['slots'];

    function apply(ctx) {
      const slots = ctx.slots;
      if (!slots) return;

      let showcaseLocale;
      ctx.inject(['locale'], (c) => {
        showcaseLocale = c.locale;
        localeFace = c.locale ?? null;
        if (!c.locale || typeof c.locale.register !== 'function') return;
        c.effect(() => {
          try {
            return c.locale.register('lighthouse', { zh: ZH, en: EN });
          } catch {
            return () => {};
          }
        }, 'lighthouse-locale');
      });

      ctx.effect(() => ensureCss(), 'lighthouse-style');
      ctx.inject(['sessions'], (c) => registerUpdateUi(c));
      ctx.inject(['uiConversation'], registerBusinessCards);
      slots.inject('plugins.bundle.config', () =>
        registerSlot(
          slots,
          {
            name: 'plugins.bundle.config',
            id: 'lighthouse-showcase',
            key: 'dsh-lighthouse-expert',
          },
          ({ view }) => (view === 'page' ? h(Showcase, { locale: showcaseLocale }) : null),
        ),
      );

      // 左侧入口：order 7（数值越小越靠上，按需调整与其他插件的相对位置）
      slots.inject('sidebar.footer.action', () =>
        registerSlot(
          slots,
          {
            name: 'sidebar.footer.action',
            id: 'lighthouse-expert',
            key: 'lighthouse-expert',
            order: 7,
            label: () => lookup('entry.title'),
            locale: 'lighthouse',
          },
          ExpertEntry,
        ),
      );

      // 对话里的工具卡片
      // Cloud tool results can carry the same login card, including dynamic calls.
      const toolKeys = [
        'lighthouse_auth_status',
        'lighthouse_list_instances',
        'lighthouse_list_cloud_tools',
        'lighthouse_infra_call_api',
        'lighthouse_infra_read_api',
        'lighthouse_create_firewall_rules',
        'lighthouse_modify_instances_attribute',
        'lighthouse_describe_bundle_discount',
        'lighthouse_modify_disk_backups_attribute',
        'lighthouse_modify_firewall_rules',
        'lighthouse_create_disk_backup',
        'lighthouse_describe_blueprints',
        'lighthouse_create_instance_snapshot',
        'lighthouse_describe_regions',
        'lighthouse_modify_snapshot_attribute',
        'lighthouse_describe_snapshots_denied_actions',
        'lighthouse_describe_modify_instance_bundles',
        'lighthouse_describe_instances_traffic_packages',
        'lighthouse_describe_disk_backups',
        'lighthouse_describe_firewall_rules',
        'lighthouse_describe_general_resource_quotas',
        'lighthouse_describe_snapshots',
        'lighthouse_start_instances',
        'lighthouse_modify_firewall_rule_description',
        'lighthouse_describe_instances',
        'lighthouse_delete_firewall_rules',
        'lighthouse_describe_zones',
        'lighthouse_describe_disks',
        'lighthouse_describe_instance_login_url',
        'lighthouse_execute_command',
        'lighthouse_describe_command_tasks',
        'lighthouse_get_monitor_data',
        'lighthouse_modify_firewall_template',
        'lighthouse_describe_ccn_attached_instances',
        'lighthouse_describe_firewall_template_rules',
        'lighthouse_describe_firewall_template_quota',
        'lighthouse_create_firewall_template',
        'lighthouse_delete_firewall_template',
        'lighthouse_describe_instances_denied_actions',
        'lighthouse_create_firewall_template_rules',
        'lighthouse_apply_firewall_template',
        'lighthouse_describe_disk_backups_denied_actions',
        'lighthouse_describe_key_pairs',
        'lighthouse_describe_disk_configs',
        'lighthouse_describe_instances_disk_num',
        'lighthouse_delete_firewall_template_rules',
        'lighthouse_describe_firewall_template_rule_quota',
        'lighthouse_describe_instances_returnable',
        'lighthouse_describe_firewall_rules_template',
        'lighthouse_describe_firewall_template_apply_records',
        'lighthouse_reset_firewall_template_rules',
        'lighthouse_describe_reset_instance_blueprints',
        'lighthouse_replace_firewall_template_rule',
        'lighthouse_describe_firewall_templates',
        'lighthouse_describe_all_applications',
        'lighthouse_describe_domain_list',
        'lighthouse_describe_record_list',
        'lighthouse_create_record',
        'lighthouse_modify_record',
        'lighthouse_modify_record_status',
        'lighthouse_delete_record',
        'lighthouse_describe_certificates',
        'lighthouse_describe_certificate_detail',
        'lighthouse_apply_certificate',
        'lighthouse_deploy_status',
        'lighthouse_set_alerting_strategy',
      ];
      for (const key of toolKeys) {
        slots.inject('tool.call.toolview', () =>
          registerSlot(slots, { name: 'tool.call.toolview', key, locale: 'lighthouse' }, (props) =>
            ToolView({ ...props, toolName: key }),
          ),
        );
      }
    }

    return { inject, apply };
  },
});
