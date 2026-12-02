// The Minecraft look shared by the server's own small pages (sign-in, Scans), matching the ministries: the game's
// pixel font (mac's Minecraft, OFL, in /assets/fonts), dark panels with a coloured top edge, stone buttons, black
// text fields and the purple tooltip. Text stays on the font's 8 px grid (16, 24, 32, 48) so it is sharp.
const F = "/assets/fonts/macs-minecraft/macsMinecraft-";
const MC_CSS = `
@font-face{font-family:"MCFont";font-weight:100 550;font-display:block;src:url(${F}Regular.woff2) format("woff2")}
@font-face{font-family:"MCFont";font-weight:551 900;font-display:block;src:url(${F}Bold.woff2) format("woff2")}
:root{--bg:#131417;--p-bg:#1f2228;--p-bg2:#272a30;--p-edge:#3a3e45;--line:#2d3036;--fg:#f0f0f0;--mut:#a3a6ab;--dim:#6c7077;--red:#ff5555;--green:#5ee87d;--gold:#ffaa00;--intel:#55ffff;
  --shadow:.125em .125em 0 rgba(0,0,0,.55);--font:"MCFont",monospace;color-scheme:dark}
*{box-sizing:border-box;letter-spacing:0;border-radius:0}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 var(--font);-webkit-font-smoothing:none;font-synthesis:none}
button,input,select,textarea{font:16px var(--font)}
h1,h2,h3{text-shadow:var(--shadow)}
.mc-panel{background:var(--p-bg);border:2px solid var(--p-edge);border-top:4px solid var(--green)}
.mc-btn,button{background:#6f6f6f;color:#fff;border:2px solid #000;box-shadow:inset 2px 2px 0 #a8a8a8,inset -2px -2px 0 #4c4c4c;text-shadow:var(--shadow);padding:6px 14px;min-height:40px;cursor:pointer}
.mc-btn:hover,button:hover{background:#7b7b7b;border-color:#fff}
input{background:#000;color:#fff;border:2px solid #a0a0a0;padding:6px 8px;outline:none}input:focus{border-color:#fff}
::selection{background:#3355ff;color:#fff}
[title]{cursor:help}
`;
module.exports = { MC_CSS };
