// Test-only materialization. Run only against an isolated source checkout; never
// copy .env, production config, content, external-content, generated or credentials.
import {mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync, readdirSync} from "node:fs";
import {resolve,join} from "node:path";
import {fileURLToPath} from "node:url";
import {FIXTURE_MDX} from "./fixture.mjs";
const root=fileURLToPath(new URL("./",import.meta.url));
const [target,activeMd]=process.argv.slice(2).map(x=>resolve(x));
if(!target||!activeMd)throw Error("Usage: node prepare.mjs <disposable CP source-only fixture> <reviewed ActiveMD checkout>");
if(existsSync(join(target,".git"))||readFileSync(join(target,".cp383-disposable"),"utf8").trim()!=="synthetic-only"||
 readdirSync(target).some(name=>name.startsWith(".env")||[".clerk",".vercel","external-content"].includes(name)))
 throw Error("Refusing non-disposable or credential-bearing target");
const route=join(target,"app/research/[site]/[page]");
mkdirSync(route,{recursive:true});mkdirSync(join(target,"config"),{recursive:true});
const copy=(from,to)=>copyFileSync(join(root,from),join(target,to));
copy("layout.tsx.fixture","app/layout.tsx");copy("page.tsx.fixture","app/research/[site]/[page]/page.tsx");
copy("FixedLesson.tsx.fixture","app/research/[site]/[page]/FixedLesson.tsx");
copy("fixture.mjs","app/research/[site]/[page]/fixture.mjs");
const wasi=join(activeMd,"experimental/python-wasi");
copyFileSync(join(wasi,"lesson-values.mjs"),join(route,"lesson-values.mjs"));
copyFileSync(join(wasi,"host.d.ts"),join(route,"runner-types.d.ts"));
const client=readFileSync(join(wasi,"lesson-client.mjs"),"utf8");
const end=client.indexOf("\nfunction mountLesson(");
if(end<0)throw Error("Reviewed replay helper unavailable");
writeFileSync(join(route,"replay-only.mjs"),client.slice(0,end)+"\n");
writeFileSync(join(target,"config/sources.yaml"),"customers:\n  - id: synthetic\n    sources:\n      - self: true\n");
for(const site of ["sum-demo","other-demo"]){
  const folder=join(target,"content/sites",site);
  mkdirSync(join(folder,"pages"),{recursive:true});
  writeFileSync(join(folder,"site.yaml"),"title: Python sandbox research lesson\nvisibility: public\nnavigation: []\n");
  for(const page of ["index","static"])writeFileSync(join(folder,"pages",page+".mdx"),FIXTURE_MDX);
}
writeFileSync(join(target,"next.config.mjs"),`
const asset=process.env.CP383_ASSET_BASE;
const parent=process.env.CP383_PARENT_ORIGIN;
if(!asset?.startsWith("http://127.0.0.1:")||!parent?.startsWith("http://localhost:"))throw Error("Loopback research config required");
const csp=[
 "default-src 'none'", "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
 "style-src 'self' 'unsafe-inline'", "font-src 'self' data:", "img-src 'self' data:",
 "connect-src 'self' "+parent.replace("http:","ws:")+" "+["python.zip","worker.js","frame.html"].map(x=>asset+x).join(" "),
 "frame-src "+asset+"frame.html", "worker-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join("; ");
export default {devIndicators:false,experimental:{authInterrupts:true},async headers(){return [{source:"/research/:path*",headers:[
 {key:"Content-Security-Policy",value:csp},{key:"Cache-Control",value:"no-store"},{key:"X-Content-Type-Options",value:"nosniff"}]}]}};`);
