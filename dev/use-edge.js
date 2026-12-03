// Preload for the older tests: launch the installed Edge instead of Playwright's own Chromium.
const pw = require("playwright"), launch = pw.chromium.launch.bind(pw.chromium);
pw.chromium.launch = (o = {}) => launch({ channel:"msedge", ...o });
