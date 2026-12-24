import { color, corners, font } from "./Tokens.ts";

/**
 * The stylesheet of artifacts: Farstep's own type, colors and controls, for the
 * pages agents make. A page asks for it with ARTIFACT_STYLE_LINK. All of it is
 * in a cascade layer, so any rule of the page wins with no fight over
 * specificity. Colors follow the page's color-scheme through light-dark().
 */

export const ARTIFACT_STYLE = "farstep.css";

export const ARTIFACT_STYLE_LINK = `<link rel="stylesheet" href="${ARTIFACT_STYLE}">`;

const { light, dark } = color;

const both = (name: string, key: keyof typeof light & keyof typeof dark) =>
  `--${name}:light-dark(${light[key]},${dark[key]});`;

export const artifactStyle = () => `@layer farstep{
:root{color-scheme:light dark;
${both("paper", "sheet")}${both("raised", "raised")}${both("sunken", "sunken")}${both("line", "line")}${both("track", "track")}
${both("ink", "ink")}${both("ink-2", "ink2")}${both("ink-3", "ink3")}${both("on-ink", "onInk")}
${both("violet", "hueViolet")}${both("blue", "hueBlue")}${both("teal", "hueTeal")}${both("green", "hueGreen")}${both("orange", "hueOrange")}${both("pink", "huePink")}${both("red", "danger")}
--edge:light-dark(rgba(23,23,22,.14),rgba(255,255,255,.16));
--accent:var(--ink);--on-accent:var(--on-ink);
--sans:${font.sans};--mono:${font.mono}}
*,::before,::after{box-sizing:border-box}
html{background:var(--paper);-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:400 15px/1.55 var(--sans);-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
main{width:100%;max-width:760px;margin-inline:auto;padding:clamp(24px,5vw,48px) clamp(16px,5vw,32px) 72px}
main.wide{max-width:1160px}
h1,h2,h3,h4{margin:0;font-weight:600;line-height:1.25;text-wrap:balance}
h1{font-size:clamp(24px,4vw,30px);line-height:1.15;letter-spacing:-.02em}
h2{font-size:18px;letter-spacing:-.01em}h3,h4{font-size:15px}
p{margin:0;max-width:68ch;text-wrap:pretty}
h1+p{margin-top:6px;color:var(--ink-2)}
main>*+*{margin-top:20px}main>:is(header,h1)+:not(p){margin-top:28px}main>.stats+*{margin-top:32px}main>progress+*{margin-top:40px}main>*+h2,main>section{margin-top:36px}section>*+*{margin-top:12px}
a{color:inherit;text-decoration-color:var(--ink-3);text-underline-offset:3px}a:hover{text-decoration-color:currentColor}
small,.muted{color:var(--ink-3);font-size:13px}
hr{height:1px;margin-block:24px;border:0;background:var(--line)}
img,svg,video,canvas{max-width:100%}
code,kbd,pre,.mono{font-family:var(--mono);font-size:.88em}
pre{overflow-x:auto;margin:0;padding:14px 16px;border-radius:${corners.button};background:var(--sunken);line-height:1.55}
button,input,select,textarea{color:inherit;font:inherit}
button,.button{display:inline-flex;min-height:36px;flex:none;align-items:center;justify-content:center;gap:6px;padding:0 14px;border:1px solid var(--edge);border-radius:${corners.button};background:var(--raised);color:var(--ink);cursor:pointer;font-size:14px;font-weight:500;text-decoration:none;white-space:nowrap;transition:background-color .15s,opacity .15s,transform .15s}
button:hover,.button:hover{background:var(--sunken)}button:active{transform:scale(.98)}
button.primary,.button.primary{border-color:transparent;background:var(--accent);color:var(--on-accent)}
button.primary:hover,.button.primary:hover{opacity:.88}
button.quiet{padding-inline:10px;border-color:transparent;background:transparent;color:var(--ink-2)}button.quiet:hover{background:var(--sunken);color:var(--ink)}
button.danger{color:var(--red)}
button.icon{width:36px;padding:0}
button:disabled{cursor:default;opacity:.45;transform:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
label,.field{display:grid;min-width:0;align-content:start;gap:6px;color:var(--ink-2);font-size:13px;font-weight:500}
label:has(>input[type=checkbox]),label:has(>input[type=radio]){display:flex;align-items:center;gap:10px;color:var(--ink);font-size:15px;font-weight:400}
input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file]),select,textarea{width:100%;min-width:0;min-height:40px;padding:8px 12px;border:1px solid var(--edge);border-radius:${corners.button};background:var(--raised);color:var(--ink);font-size:15px;font-weight:400}
@media(pointer:coarse){input,select,textarea{font-size:16px!important}button,.button{min-height:44px}}
form button{min-height:40px}
textarea{min-height:88px;line-height:1.5;resize:vertical}
input:focus-visible,select:focus-visible,textarea:focus-visible{border-color:var(--accent);outline:1px solid var(--accent);outline-offset:0}
::placeholder{color:var(--ink-3);opacity:1}
input[type=checkbox],input[type=radio]{width:18px;height:18px;flex:none;margin:0;accent-color:var(--accent)}
input[type=range]{width:100%;accent-color:var(--accent)}
progress{width:100%;height:6px;overflow:hidden;border:0;border-radius:${corners.button};appearance:none;background:var(--track)}progress::-webkit-progress-bar{background:var(--track)}progress::-webkit-progress-value{border-radius:${corners.button};background:var(--accent)}progress::-moz-progress-bar{background:var(--accent)}
table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}
th{padding:8px 12px 8px 0;border-bottom:1px solid var(--edge);color:var(--ink-3);font-size:13px;font-weight:500;text-align:start}
td{padding:11px 12px 11px 0;border-bottom:1px solid var(--line);vertical-align:top}
th.num,td.num{text-align:end}th:last-child,td:last-child{padding-inline-end:0}
.scroll{overflow-x:auto}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}.bar>:is(h1,h2,h3,.grow){min-width:0;flex:1}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:14px}
.card{padding:18px 20px;border:1px solid var(--line);border-radius:${corners.sheet};background:var(--raised)}
.card>*+*{margin-top:12px}
.list{padding:0;margin-bottom:0;border-top:1px solid var(--line);list-style:none}
.list>*{display:flex;min-height:52px;align-items:center;gap:12px;padding:10px 0;margin:0;border-bottom:1px solid var(--line)}
.list>*>.grow{min-width:0;flex:1}
.list .muted{display:block}
.done{color:var(--ink-3);text-decoration:line-through}
.stats{display:flex;flex-wrap:wrap;gap:20px 44px}
.stat{display:grid;gap:2px;color:var(--ink-3);font-size:13px}
.stat b,.figure{color:var(--ink);font-size:30px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:-.025em;line-height:1.15}
.tabs{display:inline-flex;max-width:100%;justify-self:start;overflow-x:auto;padding:3px;border-radius:${corners.button};background:var(--sunken);box-shadow:inset 0 0 0 1px var(--line)}
.tabs>button{min-height:30px;padding:0 12px;border-color:transparent;border-radius:${corners.small};background:transparent;color:var(--ink-3);font-size:13px}
.tabs>button:is([aria-selected=true],[aria-pressed=true],.on){border-color:var(--line);background:var(--raised);color:var(--ink)}
.badge{--c:var(--ink-2);display:inline-flex;flex:none;align-items:center;padding:2px 9px;border-radius:${corners.pill};background:color-mix(in srgb,var(--c) 11%,transparent);color:var(--c);font-size:12.5px;font-weight:500;white-space:nowrap}
.empty{display:grid;justify-items:center;gap:6px;padding:48px 16px;margin-inline:auto;color:var(--ink-3);text-align:center}
.error{color:var(--red);font-size:14px}
[hidden]{display:none!important}
@media(prefers-reduced-motion:reduce){*{animation-duration:.01ms!important;transition-duration:.01ms!important}}
}`;

const LINK = /<link\b[^>]*\bhref=["']?(?:\.?\/)?farstep\.css["']?[^>]*>/i;

/** Whether a page asks for the stylesheet. */
export const usesArtifactStyle = (html: string) => LINK.test(html);

/**
 * The page with the stylesheet in place of its link, so it needs no request
 * and a downloaded copy looks the same. It adds no line, so an error names the page's own line.
 */
export const withArtifactStyle = (html: string) =>
  html.replace(
    LINK,
    () =>
      `<link rel="stylesheet" href="${font.href}"><style>${artifactStyle().replaceAll("\n", "")}</style>`,
  );
