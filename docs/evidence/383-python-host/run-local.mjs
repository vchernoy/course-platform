// Disposable real Next.js SiteFrame/SitePageArticle integration. No production route,
// configuration, trust list, secrets, account or runtime binary is published.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import { SOURCE, FIXTURE_MDX } from "./fixture.mjs";
const [target,activeMd,archivePath,screenshotDir]=process.argv.slice(2).map(x=>resolve(x));
if(!target||!activeMd||!archivePath)throw Error("Usage: node run-local.mjs <disposable fixture> <reviewed ActiveMD checkout> <official archive> [screenshots]");
if(existsSync(join(target,".git"))||readFileSync(join(target,".cp383-disposable"),"utf8").trim()!=="synthetic-only"||
 readdirSync(target).some(name=>name.startsWith(".env")||[".clerk",".vercel","external-content"].includes(name)))
 throw Error("Refusing non-disposable or credential-bearing target");
execFileSync("git",["diff","--quiet","f6b27480477a88381ef63e940a2370ee0dac9e84","--","experimental/python-wasi","docs/evidence/708-opaque-wasi"],{cwd:activeMd});
const wasi=join(activeMd,"experimental/python-wasi"),imp=p=>import(pathToFileURL(p).href);
const {DEDICATED_PATH}=await imp(join(wasi,"dedicated-loopback.mjs"));
const {dedicatedRequest}=await imp(join(wasi,"dedicated-server.mjs"));
const {chromium,firefox}=await imp(join(wasi,"node_modules/playwright/index.mjs"));
const {default:chromiumBinary}=await imp(join(wasi,"node_modules/@sparticuz/chromium/build/index.js"));
const scratch=mkdtempSync(join(tmpdir(),"cp383-packed-")),assetRequests=[];
const parentOrigin="http://localhost:4319";
const npm=(args,cwd)=>execFileSync("npm",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
const send=(res,type,value)=>{
 const bytes=Buffer.from(value);res.setHeader("Content-Type",type);res.setHeader("Content-Length",String(bytes.length));res.setHeader("Content-Encoding","identity");res.end(bytes)
};
const baseCSP="default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
let assets,assetOrigin,child,browser;
const assetServer=http.createServer((req,res)=>{
 res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Referrer-Policy","no-referrer");res.setHeader("Content-Security-Policy",baseCSP);
 const accepted=dedicatedRequest(req,{assetHost:new URL(assetOrigin).host,parentOrigin});
 assetRequests.push({path:req.url,accepted:accepted?.filename??null,cors:accepted?.cors??false,cookie:req.headers.cookie!==undefined,authorization:req.headers.authorization!==undefined,site:req.headers["sec-fetch-site"]});
 if(!accepted){res.writeHead(404).end();return}
 if(accepted.cors){res.setHeader("Access-Control-Allow-Origin",parentOrigin);res.setHeader("Access-Control-Expose-Headers","Content-Encoding, Content-Length, Content-Type");res.setHeader("Vary","Origin")}
 if(accepted.filename==="frame.html"){res.setHeader("Content-Security-Policy",assets.frameCSP);return send(res,"text/html; charset=utf-8",assets.body)}
 if(accepted.filename==="worker.js")return send(res,"text/javascript",assets.worker);
 return send(res,"application/zip",assets.archive);
});
const wait=ms=>new Promise(res=>setTimeout(res,ms));
const route=(site="sum-demo",page="index")=>`${parentOrigin}/research/${site}/${page}`;
const waitStatus=(page,status)=>page.waitForFunction(s=>document.querySelector("[data-status]")?.textContent===s,status,{timeout:25000});
const btn=(page,name)=>page.getByRole("button",{name,exact:true});
const before=()=>assetRequests.length;
try{
 const packed=JSON.parse(npm(["pack","--ignore-scripts","--json","--pack-destination",scratch],wasi))[0];
 const consumer=join(scratch,"consumer");mkdirSync(consumer);writeFileSync(join(consumer,"package.json"),JSON.stringify({name:"cp383-local",private:true,type:"module",version:"0.0.0"}));
 npm(["install","--ignore-scripts","--offline","--no-audit","--no-fund",join(scratch,packed.filename)],consumer);
 writeFileSync(join(consumer,"resolve.mjs"),"export {loadPythonAssets} from 'active-md-experimental-python-wasi/assets'; export const runner=import.meta.resolve('active-md-experimental-python-wasi');\n");
 const installed=await imp(join(consumer,"resolve.mjs"));
 copyFileSync(fileURLToPath(installed.runner),join(target,"public/cp383-runner.mjs"));
 await new Promise((resolve,reject)=>{assetServer.once("error",reject);assetServer.listen(0,"127.0.0.1",resolve)});
 assetOrigin="http://127.0.0.1:"+assetServer.address().port;
 const assetBase=assetOrigin+DEDICATED_PATH;
 assets=installed.loadPythonAssets({enabled:true,dedicatedLoopback:true,origin:parentOrigin,assetBase,archivePath});
 child=spawn(process.execPath,["node_modules/next/dist/bin/next","dev","--webpack","--hostname","127.0.0.1","--port","4319"],{cwd:target,env:{
  PATH:process.env.PATH,HOME:process.env.HOME,NEXT_TELEMETRY_DISABLED:"1",CP383_PARENT_ORIGIN:parentOrigin,CP383_ASSET_BASE:assetBase,CP383_RUNTIME_CONFIG:JSON.stringify(assets.config)
 },stdio:"inherit"});
 let ready=false;
 for(let i=0;i<60;i++){try{const response=await fetch(route(),{signal:AbortSignal.timeout(20000)});assert.equal(response.status,200);const markup=await response.text();assert.ok(markup.includes("data-cp383-lesson")&&markup.includes("Trace a Python loop"));ready=true;break}catch(error){if(child.exitCode!==null)throw error;await wait(500)}}
 assert.ok(ready,"Next reader did not start");
 for(const engine of ["chromium","firefox"]){
  const launcher={chromium,firefox}[engine];browser=await launcher.launch(engine==="chromium"?{headless:true,executablePath:await chromiumBinary.executablePath(),args:["--enable-automation"]}:{headless:true});
  if(engine==="chromium"){
   const cdp=await browser.newBrowserCDPSession();const {arguments:flags}=await cdp.send("Browser.getBrowserCommandLine");
   assert.ok(!flags.some(x=>x==="--disable-web-security"||x==="--disable-site-isolation-trials"||(/--disable-features=/.test(x)&&/IsolateOrigins|site-per-process/.test(x))));await cdp.detach()
  }
  const context=await browser.newContext({viewport:{width:900,height:950}}),page=await context.newPage(),outside=[],parentRequests=[],frameHeaders=[];
  await context.route("**/*",r=>{const origin=new URL(r.request().url()).origin;if(origin!==parentOrigin&&origin!==assetOrigin){outside.push(origin);return r.abort()}return r.continue()});
  page.on("request",r=>{if(new URL(r.url()).origin===parentOrigin)parentRequests.push(new URL(r.url()).pathname)});
  page.on("response",r=>{if(r.url()===assetBase+"frame.html")frameHeaders.push(r.headers()["content-security-policy"])});
  const initial=before();
  const noJS=await browser.newContext({javaScriptEnabled:false});try{
   const plain=await noJS.newPage();await plain.goto(route());
   assert.equal(await plain.locator("article pre code").textContent(),SOURCE+"\n");
   assert.equal(before(),initial);
  }finally{await noJS.close()}
  await page.addInitScript(()=>{
   const frames=[];Object.assign(window,{cp383Frames:frames});
   new MutationObserver(records=>{for(const r of records)for(const node of r.addedNodes){
    if(node instanceof HTMLIFrameElement){
     frames.push({sandbox:node.getAttribute("sandbox"),referrer:node.referrerPolicy});
    }
   }}).observe(document,{subtree:true,childList:true});
  });
  for(const [site,article] of [["sum-demo","static"],["other-demo","index"]]){
   await page.goto(route(site,article)+"?run=1&approved=true");
   assert.equal(await page.locator("article pre code").textContent(),SOURCE+"\n");
   assert.equal(await page.locator("[data-cp383-lesson]").count(),0);
   assert.equal(await page.getByRole("button",{name:"Run Python"}).count(),0);
  }
  assert.equal(before(),initial);assert.ok(!parentRequests.includes("/cp383-runner.mjs"));
  await page.goto(route());await waitStatus(page,"Idle");
  assert.ok(await page.getByRole("link",{name:"Sign in"}).isVisible());
  assert.equal(await page.locator("article pre code").textContent(),SOURCE+"\n");
  await page.getByRole("spinbutton",{name:"n"}).fill("101");await btn(page,"Run Python").click();await waitStatus(page,"Choose an integer from 0 to 100.");
  assert.equal(before(),initial);assert.ok(!parentRequests.includes("/cp383-runner.mjs"));

  await page.getByRole("spinbutton",{name:"n"}).fill("4");
  await btn(page,"Run Python").click();await waitStatus(page,"Complete");
  assert.equal(await page.locator("[data-output]").textContent(),"10\n");
  assert.equal(await page.locator("[data-position]").textContent(),"Event 1 of 11 · line 1");
  assert.equal(await page.locator("[data-value=n]").textContent(),"4");
  assert.equal(await page.locator("[data-value=total]").textContent(),"—");
  assert.ok(parentRequests.includes("/cp383-runner.mjs"));
  assert.equal(await page.locator("iframe").count(),0);
  const frames=await page.evaluate(()=>window.cp383Frames);
  assert.deepEqual(frames,[{sandbox:"allow-scripts",referrer:"no-referrer"}]);
  const requests=assetRequests.slice(initial);
  assert.deepEqual(requests.filter(x=>x.cors).map(x=>x.accepted).sort(),["frame.html","python.zip","worker.js"]);
  assert.ok(requests.every(x=>x.accepted&&!x.cookie&&!x.authorization&&x.site==="cross-site"));
  assert.ok(frameHeaders.some(csp=>csp?.includes("sandbox allow-scripts")&&csp.includes("connect-src 'none'")&&csp.includes("frame-ancestors "+parentOrigin)));
  if(screenshotDir&&engine==="chromium"){mkdirSync(screenshotDir,{recursive:true});await page.screenshot({path:join(screenshotDir,"cp383-run.png"),fullPage:true})}
  await btn(page,"Next event").click();await btn(page,"Next event").click();
  assert.equal(await page.locator("[data-position]").textContent(),"Event 3 of 11 · line 3");
  assert.equal(await page.locator("[data-line='3'][data-current]").count(),1);
  assert.equal(await page.locator("[data-value=total]").textContent(),"0");
  assert.equal(await page.locator("[data-value=value]").textContent(),"1");
  if(screenshotDir&&engine==="chromium")await page.screenshot({path:join(screenshotDir,"cp383-step.png"),fullPage:true});
  await btn(page,"Next event").click();assert.equal(await page.locator("[data-value=total]").textContent(),"1");
  await btn(page,"Previous event").click();assert.equal(await page.locator("[data-value=total]").textContent(),"0");
  await btn(page,"Reset lesson").click();await waitStatus(page,"Idle");assert.equal(await page.locator("[data-output]").textContent(),"");
  // Signed-in variation is a host-only synthetic cookie + viewer, not Clerk.
  await context.addCookies([{name:"synthetic_parent",value:"present",url:parentOrigin,httpOnly:true,sameSite:"Strict"}]);
  await page.reload();await waitStatus(page,"Idle");assert.ok(await page.getByRole("link",{name:"My courses"}).isVisible());
  assert.equal((await context.cookies(assetOrigin)).length,0);
  const signedStart=before();
  await page.getByRole("spinbutton",{name:"n"}).fill("100");await btn(page,"Run Python").click();await waitStatus(page,"Complete");
  assert.equal(await page.locator("[data-output]").textContent(),"5050\n");assert.match(await page.locator("[data-trace-note]").textContent(),/first 32 events/);
  assert.match(await page.locator("[data-position]").textContent(),/of 32/);
  assert.ok(assetRequests.slice(signedStart).every(x=>x.accepted&&!x.cookie&&!x.authorization&&x.site==="cross-site"));
  await btn(page,"Reset lesson").click();await page.getByRole("spinbutton",{name:"n"}).fill("0");await btn(page,"Run Python").click();await waitStatus(page,"Complete");assert.equal(await page.locator("[data-output]").textContent(),"0\n");
  // Stop while the genuine archive preflight is held. No late result or iframe.
  await btn(page,"Reset lesson").click();let unblock,seen;
  const requested=new Promise(resolve=>seen=resolve),hold=new Promise(resolve=>unblock=resolve);
  await page.route(assetBase+"python.zip",async r=>{seen();await hold;await r.continue().catch(()=>{})});
  await btn(page,"Run Python").click();await Promise.race([requested,wait(10000).then(()=>{throw Error("Archive preflight did not start")})]);await btn(page,"Stop").click();await waitStatus(page,"Stopped");unblock();await page.unroute(assetBase+"python.zip");await wait(200);
  assert.equal(await page.locator("[data-output]").textContent(),"");assert.equal(await page.locator("iframe").count(),0);
  // Next client navigation while a second genuine preflight is pending
  // must remove the mounted runner and never show a later result.
  await btn(page,"Reset lesson").click();let release,notice;
  const pending=new Promise(resolve=>notice=resolve),gate=new Promise(resolve=>release=resolve);
  await page.route(assetBase+"python.zip",async r=>{notice();await gate;await r.continue().catch(()=>{})});
  await btn(page,"Run Python").click();
  try{
   await Promise.race([pending,wait(10000).then(()=>{throw Error("Navigation preflight did not start")})]);
   await page.getByRole("link",{name:"Open the static lesson"}).click();await page.waitForURL(route("sum-demo","static"));
   await page.locator("[data-cp383-lesson]").waitFor({state:"detached"});assert.equal(await page.locator("iframe").count(),0);
  }finally{release();await page.unroute(assetBase+"python.zip")}
  await wait(200);assert.equal(await page.locator("[data-cp383-lesson]").count(),0);
  // Exact source edit revokes approval without changing the host registry.
  const sourcePath=join(target,"content/sites/sum-demo/pages/index.mdx");
  try{
   writeFileSync(sourcePath,FIXTURE_MDX+"\nExtra synthetic text.\n");
   const count=before();await page.goto(route());assert.equal(await page.locator("[data-cp383-lesson]").count(),0);assert.equal(before(),count);
  }finally{writeFileSync(sourcePath,FIXTURE_MDX)}
  assert.deepEqual(outside,[],"all observed network traffic stayed on the two local origins");
  console.log(engine,browser.version(),"actual Next site article+frame, no-fetch gates, signed-out and synthetic signed-in, exact outputs, replay, bounded trace, stop, reset, source revocation, cookie/CSP and no external egress PASS");
  await context.close();await browser.close();browser=null;
 }
}finally{
 await browser?.close();child?.kill("SIGTERM");if(assetServer.listening)await new Promise(r=>{assetServer.close(r);assetServer.closeAllConnections()});rmSync(scratch,{recursive:true,force:true});
}
