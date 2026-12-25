// Synthetic taxonomy evidence for #372, not production loader/API.
// Run: node docs/evidence/372-taxonomy-probe.mjs
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const norm = s => s.normalize('NFC').toLowerCase().replace(/[\u2010\u2011]/g,'-').trim().replace(/\s+/gu,' ');
function vocabulary(concepts) {
  const byId = new Map();
  for (const c of concepts) {
    assert.match(c.id,/^t-[a-z0-9]+$/);
    assert.ok(!byId.has(c.id),'duplicate id');
    byId.set(c.id,c);
  }
  const canonical = id => {
    const seen = new Set();
    while (true) {
      const c=byId.get(id);
      assert.ok(c,'unknown id');
      assert.ok(!seen.has(id),'merge cycle');
      seen.add(id);
      if (!c.merge) return id;
      id=c.merge;
    }
  };
  const active = [...byId.values()].filter(c=>!c.merge);
  const parents = new Map(), children=new Map(), aliases=new Map();
  for (const c of active) {parents.set(c.id,new Set()); children.set(c.id,new Set());}
  for (const c of concepts) {
    const id=canonical(c.id);
    assert.ok(!c.merge || !(c.parents?.length || c.related?.length),'retired edges must be migrated explicitly');
    for (const [locale,labels] of Object.entries(c.labels)) {
      assert.ok(['en','ru'].includes(locale));
      assert.ok(labels.length && labels.every(x=>typeof x==='string' && norm(x) && !/[\p{Cc}\p{Cf}]/u.test(x)));
      for (const label of labels) {
        const key=locale+'|'+norm(label), prev=aliases.get(key);
        assert.ok(!prev || prev===id,'alias conflict');
        aliases.set(key,id);
      }
    }
    for (const p of c.parents??[]) {
      assert.ok(byId.has(p) && !byId.get(p).merge,'edge to retired or unknown concept');
      assert.ok(!parents.get(id).has(p),'duplicate edge');
      parents.get(id).add(p); children.get(p).add(id);
    }
  }
  const indegree = new Map(active.map(c=>[c.id,parents.get(c.id).size]));
  const queue = [...indegree].filter(([,n])=>n===0).map(([id])=>id);
  const ancestors=new Map();
  for(let i=0;i<queue.length;i++) {
    const id=queue[i], a=new Set([id]); 
    for (const p of parents.get(id)) for (const ancestor of ancestors.get(p)) a.add(ancestor);
    ancestors.set(id,a);
    for (const ch of children.get(id)) {
      const n=indegree.get(ch)-1; indegree.set(ch,n);
      if (!n) queue.push(ch);
    }
  }
  assert.equal(queue.length,active.length,'broader cycle');
  const related=new Map(active.map(c=>[c.id,new Set()]));
  for(const c of active) for(const other of c.related??[]) {
    assert.ok(related.has(other),'unknown related id');
    assert.ok(!ancestors.get(c.id).has(other) && !ancestors.get(other).has(c.id),'hierarchical related clash');
    related.get(c.id).add(other); related.get(other).add(c.id);
  }
  const resolve=(locale,label)=>aliases.get(locale+'|'+norm(label));
  return {canonical,parents,ancestors,related,resolve};
}
function index(vocab, site, authorizedArticles) {
  const universe = new Set(), exact = new Map(), inclusive = new Map(), direct = new Map();
  const add=(map,key,id)=>{if(!map.has(key))map.set(key,new Set());map.get(key).add(id);};
  for(const article of authorizedArticles) {
    assert.equal(article.site,site,'site mismatch');
    assert.ok(!universe.has(article.id),'duplicate article id');
    universe.add(article.id);
    const tags=new Set(article.tags.map(vocab.canonical));
    direct.set(article.id,tags);
    for(const t of tags) {
      add(exact,t,article.id);
      for(const a of vocab.ancestors.get(t)) add(inclusive,a,article.id);
    }
  }
  const query=(tags,mode='all',exactOnly=false)=>{
    assert.ok(['all','any'].includes(mode));
    const ids=[...new Set(tags.map(vocab.canonical))];
    if(!ids.length)return new Set(universe);
    const sets=ids.map(id=>(exactOnly?exact:inclusive).get(id)??new Set());
    if(mode==='any')return new Set(sets.flatMap(x=>[...x]));
    sets.sort((a,b)=>a.size-b.size);
    return new Set([...sets[0]].filter(id=>sets.every(x=>x.has(id))));
  };
  const redundant=tags=>{
    const ids=[...new Set(tags.map(vocab.canonical))];
    return ids.filter(t=>ids.some(s=>s!==t && vocab.ancestors.get(s).has(t)));
  };
  return { query, redundant, exact, inclusive, universe, direct };
}
const C=(id,en,parents=[],extra={})=>({id,labels:{en:[en]},parents,...extra});
const sample=[
  C('t-root','Retirement',[],{labels:{en:['Retirement'],ru:['Пенсия']}}),
  C('t-ira','IRA',['t-root']),
  C('t-tax','Tax'),
  C('t-roth','Roth IRA',['t-ira','t-tax']),
  C('t-401','401(k)',['t-root']),
  C('t-back','Backdoor Roth',['t-roth','t-tax'],{labels:{en:['Backdoor Roth','Backdoor-Roth'],ru:['Бэкдор Рот']}}),
  C('t-rate','Interest rate',[],{related:['t-tax']}),
  C('t-old','Old name',[],{merge:'t-back'}),
  C('t-empty','Empty')
];
const v=vocabulary(sample);
assert.equal(v.resolve('en',' BACKDOOR‑ROTH '),'t-back');
assert.equal(v.resolve('ru','БЭКДОР   РОТ'),'t-back');
assert.equal(v.resolve('en','old name'),'t-back');
assert.equal(v.resolve('en','401k'),undefined);
assert.notEqual(norm('ё'),norm('е'));
assert.equal(norm('Cafe\u0301'),norm('CAFÉ'));
assert.deepEqual([...v.related.get('t-tax')],['t-rate']);
const rows=[
  {site:'sample',id:'a',tags:['t-ira']},
  {site:'sample',id:'b',tags:['t-back','t-root']},
  {site:'sample',id:'c',tags:['t-401']},
  {site:'sample',id:'d',tags:['t-rate']},
  {site:'sample',id:'e',tags:[]},
  {site:'sample',id:'f',tags:['t-old']},
];
const idx=index(v,'sample',rows);
const sorted=s=>[...s].sort();
assert.deepEqual(sorted(idx.query(['t-root'])),['a','b','c','f']);
assert.deepEqual(sorted(idx.query(['t-roth'])),['b','f']);
assert.deepEqual(sorted(idx.query(['t-root','t-back'],'all')),['b','f']);
assert.deepEqual(sorted(idx.query(['t-root','t-back'],'any')),['a','b','c','f']);
assert.deepEqual(sorted(idx.query(['t-root'],'all',true)),['b']);
assert.deepEqual(sorted(idx.query(['t-tax'])),['b','f']); // related d not inherited
assert.deepEqual(sorted(idx.query(['t-empty'])),[]);
assert.deepEqual(sorted(idx.query([])),['a','b','c','d','e','f']);
assert.deepEqual(sorted(idx.query(['t-old','t-back'],'all')),['b','f']);
assert.deepEqual(idx.redundant(['t-root','t-back']),['t-root']);
assert.deepEqual(sorted(new Set([...idx.universe].filter(x=>!idx.query(['t-root']).has(x)))),['d','e']);
assert.throws(()=>idx.query(['t-unknown']),/unknown id/);
// Same IDs/URLs under a different site are independent; only the passed, authorized rows participate.
assert.throws(()=>index(v,'sample',[{site:'other',id:'b',tags:['t-back']}]),/site mismatch/);
assert.deepEqual(sorted(index(v,'other',[{site:'other',id:'b',tags:['t-back']}]).query(['t-root'])),['b']);
assert.ok(!idx.universe.has('private-or-draft'));
assert.throws(()=>vocabulary([...sample,C('t-x','IRA')]),/alias conflict/);
for (const hidden of ['Roth\u200bIRA','Roth\u00adIRA','Roth\u0001IRA']) assert.throws(()=>vocabulary([...sample,C('t-x',hidden)]));
assert.throws(()=>vocabulary([...sample,C('t-x','X',['t-x'])]),/broader cycle/);
assert.throws(()=>vocabulary([...sample,C('t-x','X',['t-missing'])]),/unknown concept/);
assert.throws(()=>vocabulary([...sample,C('t-x','X',[],{merge:'t-y'}),C('t-y','Y',[],{merge:'t-x'})]),/merge cycle/);
assert.throws(()=>vocabulary([...sample,C('t-x','X',['t-roth'],{related:['t-ira']})]),/hierarchical related clash/);

// Independent oracle: walk upward on original direct parent edges per row, not the materialized closure.
const n=1200, m=10000;
const graph=Array.from({length:n},(_,i)=>C('t-'+i,'Topic '+i,i===0?[]:
  [...new Set([Math.floor((i-1)/3),Math.floor((i-1)/7)])].map(j=>'t-'+j)));
const articles=Array.from({length:m},(_,i)=>({site:'bench',id:'a'+i,
  tags:[(i*17)%n,(i*59+31)%n,(i*91+47)%n].map(j=>'t-'+j)}));
let t=performance.now();const bv=vocabulary(graph);const graphMs=performance.now()-t;
t=performance.now();const bi=index(bv,'bench',articles);const indexMs=performance.now()-t;
function ancestryFromEdges(id,target) {
  const seen=new Set(), pending=[id];
  while(pending.length) {
    const current=pending.pop(); if(current===target)return true;
    if(seen.has(current))continue;seen.add(current);
    pending.push(...graph[Number(current.slice(2))].parents);
  }
  return false;
}
for(const terms of [['t-0'],['t-2','t-11'],['t-12','t-31'],['t-300','t-500']]) for(const mode of ['all','any']) {
  const got=sorted(bi.query(terms,mode));
  const want=articles.filter(row=>terms[mode==='all'?'every':'some'](tag=>row.tags.some(x=>ancestryFromEdges(x,tag)))).map(x=>x.id).sort();
  assert.deepEqual(got,want);
}
t=performance.now();for(let i=0;i<1000;i++)bi.query(['t-'+(i%n),'t-'+((i*17)%n)],i%2?'all':'any');const queryMs=performance.now()-t;
const count = map=>[...map.values()].reduce((sum,s)=>sum+s.size,0);
const chain = Array.from({length:1000},(_,i)=>C('t-'+i,'Chain '+i,i?['t-'+(i-1)]:[]));
t=performance.now();const chainV=vocabulary(chain);const chainMs=performance.now()-t;
assert.equal(count(chainV.ancestors),500500);
console.log(JSON.stringify({concepts:n,rows:m,closurePairs:count(bv.ancestors),directPostings:count(bi.exact),expandedPostings:count(bi.inclusive),graphMs,indexMs,query1000Ms:queryMs,chainPairs:count(chainV.ancestors),chainMs,oracleQueries:8},null,2));
