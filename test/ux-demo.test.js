import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
const html=fs.readFileSync("public/index.html","utf8"), js=fs.readFileSync("public/app.js","utf8"), i18n=fs.readFileSync("public/i18n.js","utf8"), css=fs.readFileSync("public/style.css","utf8");
test("one-click demo roles landing+login isolated no real admin",()=>{
 for(const r of ["salon","artist"]) assert.ok(html.includes(`data-demo-role="${r}"`)); assert.ok(!html.includes('data-demo-role="admin"'));
 assert.ok((html.match(/demo-entry/g)||[]).length>=2);
 assert.match(js,/enterDemo/); assert.match(js,/removeItem\("muhurat-auth-token"\)/); assert.match(js,/demoSession = crypto\.randomUUID/);
 assert.match(i18n,/Isolated demo account/); assert.match(js,/currentUser\?\.role !== "admin"/);
});
test("no public admin registration",()=>{ assert.ok(!html.includes('value="admin"')); const reg=html.slice(html.indexOf('id="registerForm"'),html.indexOf('id="authMsg"')); assert.ok(!reg.includes("bootstrapSecret")); const login=html.slice(html.indexOf('id="loginForm"'),html.indexOf('id="registerForm"')); assert.ok(login.includes("bootstrapSecret")); assert.ok(login.includes("Admin first-time setup")); });
test("sticky nav live pool add booking first active",()=>{
 const sub=html.slice(html.indexOf("subnav")); assert.ok(sub.indexOf('data-i18n="navPool"')<sub.indexOf('data-i18n="navAdd"')); assert.ok(sub.indexOf('data-i18n="navAdd"')<sub.indexOf('data-i18n="navFind"'));
 assert.match(css,/subnav\{position:sticky/); assert.match(js,/aria-current/);
});
test("offline banner skeleton retry human errors",()=>{
 assert.match(html,/offlineBanner/); assert.match(html,/retryBtn/); assert.match(html,/appSkeleton/);
 assert.match(js,/setOfflineDemo\(true\)/); assert.match(js,/humanError/); assert.match(i18n,/Offline demo/);
});
test("notification expectation + simulate payment test only EN/HI",()=>{
 assert.match(i18n,/SIMULATED payment \(test only\)/); assert.match(i18n,/केवल टेस्ट/);
 assert.match(i18n,/No automatic messages, no spam/); assert.match(html,/notifExpect/);
});
test("accessibility skip focus aria contrast",()=>{
 assert.match(html,/skip-link/); assert.match(css,/:focus-visible/); assert.match(html,/role="alert"/); assert.match(css,/\.hint\{color:#5b4034\}/);
});
