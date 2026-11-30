// SPDX-License-Identifier: AGPL-3.0-or-later
// Offline synthetic fixtures only. No credentials, owner records or live requests.
// Covers the per-route hourly budgets, the IPv6 /64 client key, the separate
// direct new-record cap, and the no-KV-write-for-settled-duplicates rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as workerModule from '../worker.js';
import {sha256} from '../schema.js';
import {Storage} from './storage.js';
const worker=workerModule.default,{IntakeGate}=workerModule;

class KV {
 constructor(){this.data=new Map();this.puts=0;this.deletes=0;this.failPuts=0;}
 async put(k,v){if(this.failPuts>0){this.failPuts--;throw Error('synthetic KV failure');}this.puts++;this.data.set(k,v);}
 async delete(k){this.deletes++;this.data.delete(k);}
}
const ORIGIN='https://intake.example',ADMIN_KEY='synthetic-private-administration-key-0123456789',SALT='s'.repeat(32);
function setup(overrides={}){
 const storage=new Storage(),kv=new KV();
 const env={ENABLED:'true',IP_SALT:SALT,ADMIN_CONTROL_KEY:ADMIN_KEY,TURNSTILE_SECRET:'test-only-secret',TURNSTILE_SITE_KEY:'synthetic-key',ORIGIN,MAX_RECORDS:'10000',MAX_STORED_BYTES:'100000000',PENDING:kv,...overrides};
 const gate=new IntakeGate({storage},env);
 env.GATE={idFromName:x=>x,get:()=>({fetch:(url,init)=>gate.fetch(new Request(url,init))})};
 return {env,storage,kv,gate};
}
const load=(c,entries)=>{c.storage.data=new Map(structuredClone(entries));};
const report=(n=0)=>({schemaVersion:1,owner:{manufacturer:'Synthetic',model:'Model '+n,channelCount:1},evidence:[{channel:'front',mode:'normal',width:1920,height:1080,fps:30,bitrateKbps:10000,containerBitrateKbps:null,sizeBytes:10000000,durationSeconds:10,codec:'h264'}]});
const out=async r=>({status:r.status,body:r.headers.get('content-type')?.includes('json')?await r.json():await r.text()});
async function call(c,route,body,{ip='192.0.2.1',method='POST',headers={}}={}){
 const h={'content-type':'application/json',...(ip?{'cf-connecting-ip':ip}:{}),...headers};
 return out(await worker.fetch(new Request(ORIGIN+route,{method,headers:h,...(method==='POST'?{body:typeof body==='string'||body instanceof Uint8Array?body:JSON.stringify(body)}:{})}),c.env));
}
// What the desktop app sends: POST /submit-direct, Content-Type: application/json, exact bytes, no Authorization.
const direct=(c,body,ip)=>call(c,'/submit-direct',body,{ip});
// What the legacy challenge page sends: POST /ticket with Origin, then POST /submit with the bearer ticket.
const ticket=(c,hash,ip,token='synthetic-token')=>call(c,'/ticket',{hash,turnstile:token},{ip,headers:{origin:ORIGIN}});
const redeem=(c,body,t,ip)=>call(c,'/submit',body,{ip,headers:{authorization:'Bearer '+t}});
async function ticketFlow(c,body,ip){const t=await ticket(c,await sha256(body),ip);if(t.status!==200)return {ticket:t};return {ticket:t,submit:await redeem(c,body,t.body.ticket,ip)};}
const admin=async(c,payload,key=ADMIN_KEY)=>out(await c.gate.fetch(new Request('https://internal/',{method:'POST',headers:key?{authorization:'Bearer '+key}:{},body:JSON.stringify(payload)})));
function turnstile(t,value={success:true,hostname:'intake.example',action:'scanner_upload'}){
 return t.mock.method(globalThis,'fetch',async url=>{if(String(url)!=='https://challenges.cloudflare.com/turnstile/v0/siteverify')throw Error('unexpected outbound fetch '+url);return Response.json(value);});
}
const T0=Date.UTC(2026,10,29,12,0,5);
function clock(t,now=T0){t.mock.timers.enable({apis:['Date'],now});return {set:ms=>t.mock.timers.setTime(ms),nextHour:()=>t.mock.timers.setTime(Math.floor(Date.now()/3600000+1)*3600000+5)};}
const control=c=>c.storage.data.get('control');
const records=c=>[...c.storage.data.keys()].filter(k=>k.startsWith('record/')).sort();
const pending=c=>[...c.storage.data.keys()].filter(k=>k.startsWith('mirror/'));
// Documentation/benchmark ranges only (198.18.0.0/15, 2001:db8::/32).
const ipv4=i=>`198.${18+(i>>16&1)}.${i>>8&255}.${i&255}`;
const inSame64=i=>`2001:db8:aa:bb:${(i>>16&0xffff).toString(16)}:${(i&0xffff).toString(16)}:1:${(i*7+1&0xffff).toString(16)}`;
const bucket=async(ip,route)=>(await sha256(SALT+':'+Math.floor(Date.now()/86400000)+':'+ip)).slice(0,2)+':'+route;

test('legacy ticket + submit flow keeps its statuses, bodies and stored data',async t=>{
 const time=clock(t);turnstile(t);const c=setup();
 const a=JSON.stringify(report(1)),b=JSON.stringify(report(2)),ha=await sha256(a),hb=await sha256(b),log=[];
 const step=async p=>{const r=await p;log.push(r.status);return r;};
 const t1=await step(ticket(c,ha,'192.0.2.10'));
 assert.match(t1.body.ticket,/^[a-f0-9]{64}$/);assert.equal(t1.body.expiresAt,new Date(T0+300000).toISOString());
 await step(call(c,'/submit',a,{ip:'192.0.2.10'}));
 await step(redeem(c,a+' ',t1.body.ticket,'192.0.2.10'));
 assert.deepEqual(await step(redeem(c,a,t1.body.ticket,'192.0.2.10')),{status:202,body:{id:ha,status:'pending',duplicate:false}});
 await step(redeem(c,a,t1.body.ticket,'192.0.2.10'));
 assert.deepEqual(await step((await ticketFlow(c,a,'192.0.2.11')).submit),{status:202,body:{id:ha,status:'pending',duplicate:true}});
 const t3=await ticket(c,hb,'192.0.2.12');
 time.set(T0+300001);await step(redeem(c,b,t3.body.ticket,'192.0.2.12'));
 assert.deepEqual(await step((await ticketFlow(c,b,'192.0.2.13')).submit),{status:202,body:{id:hb,status:'pending',duplicate:false}});
 await step(call(c,'/ticket',{hash:ha,turnstile:'x'},{headers:{origin:'https://evil.example'}}));
 await step(call(c,'/ticket',{hash:'nope',turnstile:'x'},{headers:{origin:ORIGIN}}));
 await step(call(c,'/ticket',{hash:ha,turnstile:'x'.repeat(5000)},{headers:{origin:ORIGIN}}));
 turnstile(t,{success:false});await step(ticket(c,ha,'192.0.2.14'));
 turnstile(t,{success:true,hostname:'evil.example',action:'scanner_upload'});await step(ticket(c,ha,'192.0.2.14'));
 assert.deepEqual(log,[200,401,401,202,401,202,401,202,403,400,413,403,403]);
 assert.deepEqual(records(c),['record/'+ha,'record/'+hb].sort());assert.deepEqual([...c.kv.data.keys()].sort(),['pending/v1/'+ha,'pending/v1/'+hb].sort());
 // Ticket issuance is the only spender of control.attempts: four tickets were issued.
 assert.equal(control(c).records,2);assert.equal(control(c).attempts,4);assert.equal(control(c).budget.directNew,0);
});

test('submit-direct flow keeps its statuses and bodies, with or without Turnstile configuration',async t=>{
 clock(t);const c=setup({TURNSTILE_SECRET:'',TURNSTILE_SITE_KEY:''}),log=[];
 const step=async p=>{const r=await p;log.push(r.status);return r;};
 const a=JSON.stringify(report(1)),priv=report(3);priv.owner.serial='private';
 assert.deepEqual(await step(direct(c,a)),{status:202,body:{id:await sha256(a),status:'pending',duplicate:false}});
 assert.deepEqual(await step(direct(c,a)),{status:202,body:{id:await sha256(a),status:'pending',duplicate:true}});
 assert.deepEqual(await step(direct(c,a+'\n')),{status:202,body:{id:await sha256(a+'\n'),status:'pending',duplicate:true}});
 await step(direct(c,JSON.stringify(report(2)),'2001:db8:1:2:3:4:5:6'));
 await step(call(c,'/submit-direct',JSON.stringify(report(4)),{headers:{authorization:'Bearer nonsense'}}));
 await step(direct(c,'{'));
 await step(direct(c,JSON.stringify(priv)));
 await step(direct(c,' '.repeat(16385)));
 await step(call(c,'/submit-direct',a,{headers:{'content-type':'text/plain'}}));
 await step(call(c,'/submit-direct',a,{ip:null}));
 await step(call(c,'/submit-direct?x=1',a));
 await step(call(c,'/submit-direct',null,{method:'GET'}));
 await step(call(c,'/pending',a));
 await step(call(c,'/admin',{op:'admin-status'}));
 c.kv.failPuts=1;const e=JSON.stringify(report(5));
 await step(direct(c,e));await step(direct(c,e));
 c.env.ENABLED='false';await step(direct(c,a));c.env.ENABLED='true';
 assert.deepEqual(log,[202,202,202,202,202,400,400,413,400,403,403,405,404,404,503,202,503]);
 assert.equal(control(c).records,4);assert.equal(c.kv.data.size,4);assert.deepEqual(pending(c),[]);
 assert.equal((await call(c,'/challenge',null,{method:'GET',ip:null})).status,503);
});

test('IPv4 clients keep the bucket of their full address; distinct IPv4 addresses stay distinct',async t=>{
 clock(t);const c=setup(),expected={};
 for(let i=0;i<40;i++){await direct(c,'{',ipv4(i));const k=await bucket(ipv4(i),'/submit-direct');expected[k]=(expected[k]||0)+1;}
 assert.deepEqual(control(c).rates,expected);assert(Object.keys(expected).length>20);
});

test('many addresses in one IPv6 /64 are limited as one client',async t=>{
 clock(t);const body=JSON.stringify(report(1)),c=setup(),statuses=[];
 for(let i=0;i<61;i++)statuses.push((await direct(c,body,inSame64(i))).status);
 assert.deepEqual(statuses,[...Array(60).fill(202),429]);
 assert.deepEqual(control(c).rates,{[await bucket('2001:db8:aa:bb::/64','/submit-direct')]:60});
 assert.deepEqual(await direct(c,body,inSame64(9999)),{status:429,body:{error:'rate_limited'}});
 // Same /64 written differently is the same client; legacy routes get the same treatment (10/hour).
 const d=setup();
 for(const ip of ['2001:db8:aa:bb::1','2001:0db8:00aa:00bb:0:0:0:1','2001:DB8:AA:BB:ffff:ffff:ffff:ffff','2001:db8:aa:bb::192.0.2.1'])assert.equal((await direct(d,body,ip)).status,202);
 assert.deepEqual(Object.values(control(d).rates),[4]);
 for(let i=0;i<10;i++)assert.equal((await call(d,'/submit',body,{ip:inSame64(i)})).status,401);
 assert.equal((await call(d,'/submit',body,{ip:inSame64(77)})).status,429);
 // Other /64s are other clients.
 const others=[];for(let i=0;i<4;i++)others.push((await direct(c,body,`2001:db8:aa:${(0xc0+i).toString(16)}::1`)).status);
 assert(others.includes(202));
});

test('IPv4-mapped IPv6 counts as the IPv4 address; unparseable values are used as given',async t=>{
 clock(t);const c=setup();
 for(const ip of ['192.0.2.77','::ffff:192.0.2.77','::ffff:c000:24d','0:0:0:0:0:ffff:192.0.2.77'])assert.equal((await direct(c,'{',ip)).status,400);
 assert.deepEqual(control(c).rates,{[await bucket('192.0.2.77','/submit-direct')]:4});
 const d=setup(),odd=['2001:db8::1::2','2001:db8:zz::1','1:2:3:4:5:6:7:8:9','::ffff:999.0.2.1'],expected={};
 for(const ip of odd){assert.equal((await direct(d,'{',ip)).status,400);const k=await bucket(ip,'/submit-direct');expected[k]=(expected[k]||0)+1;}
 assert.deepEqual(control(d).rates,expected);
});

test('no address or address-derived value beyond the existing 2-hex bucket is stored',async t=>{
 clock(t);turnstile(t);const c=setup(),ips=['203.0.113.9','2001:db8:aa:bb:1:2:3:4'];
 for(const ip of ips){await direct(c,JSON.stringify(report(1)),ip);await ticketFlow(c,JSON.stringify(report(2)),ip);}
 const dump=JSON.stringify([...c.storage.data])+JSON.stringify([...c.kv.data]);
 for(const needle of ['203.0.113','2001:db8','/64'])assert(!dump.includes(needle));
 const s=control(c);
 assert.deepEqual(Object.keys(s).sort(),['attempts','budget','bytes','hour','rates','rawAttempts','records','tickets','version']);
 for(const k of Object.keys(s.rates))assert.match(k,/^[a-f0-9]{2}:\/(ticket|submit|submit-direct)$/);
 assert.deepEqual(Object.keys(s.budget).sort(),['directNew','hour','raw']);
 assert.deepEqual(Object.keys(s.budget.raw).sort(),['/submit','/submit-direct','/ticket']);
 assert(Object.values(s.budget.raw).every(Number.isSafeInteger));
});

test('exhausting the submit-direct attempt budget leaves /ticket and ticket redemption working',async t=>{
 const time=clock(t);turnstile(t);const body=JSON.stringify(report(1));
 // 5000 anonymous direct posts used to lock every route; now only the direct budget (3000) is spent.
 const c=setup();let limited=0;for(let i=0;i<5000;i++)if((await direct(c,'{',ipv4(i))).status===429)limited++;
 assert.equal(control(c).budget.raw['/submit-direct'],3000);assert.equal(limited,2000);
 assert.deepEqual(await direct(c,body,'203.0.113.2'),{status:429,body:{error:'rate_limited'}});
 const flow=await ticketFlow(c,body,'203.0.113.1');
 assert.equal(flow.ticket.status,200);assert.deepEqual(flow.submit,{status:202,body:{id:await sha256(body),status:'pending',duplicate:false}});
 assert.equal(c.kv.data.size,1);
 // And the reverse: spending the legacy budgets does not block direct.
 const d=setup();for(let i=0;i<1200;i++){await call(d,'/ticket','{',{ip:ipv4(i),headers:{origin:ORIGIN}});await call(d,'/submit','{',{ip:ipv4(i)});}
 assert.deepEqual(control(d).budget.raw,{'/ticket':1000,'/submit':1000});
 assert.equal((await ticket(d,await sha256(body),'203.0.113.1')).status,429);
 assert.equal((await direct(d,body,'203.0.113.2')).status,202);
 // The hour rolling over restores the direct budget.
 time.nextHour();assert.equal((await direct(c,JSON.stringify(report(2)),'203.0.113.2')).status,202);
 assert.deepEqual(control(c).budget.raw,{'/submit-direct':1});
});

test('new-record cap for submit-direct is 100/hour and does not spend the ticket budget',async t=>{
 const time=clock(t);turnstile(t);const c=setup();
 for(let i=0;i<10;i++)await direct(c,'{',ipv4(1000+i)); // rejected requests do not spend the new-record budget
 for(let i=0;i<100;i++)assert.equal((await direct(c,JSON.stringify(report(i)),ipv4(i))).status,202);
 for(let i=100;i<130;i++)assert.deepEqual(await direct(c,JSON.stringify(report(i)),ipv4(i)),{status:429,body:{error:'rate_limited'}});
 assert.equal(control(c).records,100);assert.equal(control(c).budget.directNew,100);assert.equal(c.kv.data.size,100);
 assert.equal(control(c).attempts,0);
 // Retrying an already-stored report is still accepted.
 assert.deepEqual((await direct(c,JSON.stringify(report(5)),ipv4(200))).body.duplicate,true);
 // The Turnstile ticket path still stores a new report.
 const fresh=JSON.stringify(report(900)),flow=await ticketFlow(c,fresh,'203.0.113.1');
 assert.deepEqual(flow.submit,{status:202,body:{id:await sha256(fresh),status:'pending',duplicate:false}});
 assert.equal(control(c).records,101);assert.equal(control(c).attempts,1);
 // Next hour: budget returns, stored records stay.
 time.nextHour();assert.equal((await direct(c,JSON.stringify(report(100)),ipv4(100))).status,202);
 assert.equal(control(c).records,102);assert.equal(control(c).budget.directNew,1);
 // MAX_RECORDS still wins and still answers storage_capacity.
 const d=setup({MAX_RECORDS:'1'});await direct(d,JSON.stringify(report(1)));
 assert.deepEqual(await direct(d,JSON.stringify(report(2))),{status:429,body:{error:'storage_capacity'}});
});

test('duplicate submission writes KV only while a mirror job is pending',async t=>{
 clock(t);turnstile(t);const body=JSON.stringify(report(1)),id=await sha256(body);
 const c=setup();
 assert.equal((await direct(c,body)).status,202);assert.equal(c.kv.puts,1);const stored=c.kv.data.get('pending/v1/'+id);
 for(let i=0;i<5;i++)assert.deepEqual(await direct(c,body),{status:202,body:{id,status:'pending',duplicate:true}});
 assert.deepEqual(await direct(c,body+' '),{status:202,body:{id:await sha256(body+' '),status:'pending',duplicate:true}});
 assert.equal((await ticketFlow(c,body,'203.0.113.1')).submit.body.duplicate,true);
 assert.equal(c.kv.puts,1);assert.equal(c.kv.deletes,0);assert.equal(c.kv.data.get('pending/v1/'+id),stored);assert.deepEqual(pending(c),[]);
 // A failed first write leaves the job pending; the duplicate retry repairs it.
 const d=setup();d.kv.failPuts=1;
 assert.deepEqual(await direct(d,body),{status:503,body:{error:'storage_unavailable_retry_same_bytes'}});
 assert.equal(d.kv.data.size,0);assert.deepEqual(pending(d),['mirror/'+id]);
 assert.deepEqual(await direct(d,body),{status:202,body:{id,status:'pending',duplicate:true}});
 assert.equal(d.kv.puts,1);assert.deepEqual(JSON.parse(d.kv.data.get('pending/v1/'+id)),d.storage.data.get('record/'+id));assert.deepEqual(pending(d),[]);
 // A job queued by reconciliation is also honoured by a duplicate.
 const e=setup();await direct(e,body);await e.storage.transaction(tx=>tx.put('mirror/'+id,{action:'put'}));e.kv.data.clear();
 await direct(e,body);assert.equal(e.kv.puts,2);assert.equal(e.kv.data.size,1);
});

test('state in the previous shape (no budget key) keeps working mid-hour and after rollover',async t=>{
 const time=clock(t);turnstile(t);
 const old=setup(),a=JSON.stringify(report(1)),b=JSON.stringify(report(2)),n=JSON.stringify(report(3));
 await direct(old,a,'192.0.2.1');await direct(old,'{','192.0.2.2');await ticketFlow(old,b,'192.0.2.3');
 const open=await ticket(old,await sha256(n),'192.0.2.4');assert.equal(open.status,200);
 // The previous version stored exactly these control keys and counted the direct record in `attempts`.
 const before=structuredClone(control(old));delete before.budget;before.attempts++;
 assert.deepEqual(Object.keys(before).sort(),['attempts','bytes','hour','rates','rawAttempts','records','tickets','version']);
 const c=setup();load(c,[...old.storage.data].map(([k,v])=>k==='control'?[k,before]:[k,v]));for(const [k,v] of old.kv.data)c.kv.data.set(k,v);
 assert.deepEqual((await admin(c,{op:'admin-status'})).body,{ok:true,records:2,bytes:before.bytes,reconciliationRequired:false});
 // A ticket issued before the change is still redeemable.
 assert.deepEqual(await redeem(c,n,open.body.ticket,'192.0.2.4'),{status:202,body:{id:await sha256(n),status:'pending',duplicate:false}});
 assert.deepEqual(await direct(c,a,'192.0.2.1'),{status:202,body:{id:await sha256(a),status:'pending',duplicate:true}});
 assert.equal((await direct(c,JSON.stringify(report(4)),'192.0.2.5')).status,202);
 assert.equal((await ticketFlow(c,JSON.stringify(report(5)),'192.0.2.6')).submit.status,202);
 const s=control(c);
 assert.equal(s.records,5);assert.equal(s.version,2);assert.equal(s.hour,before.hour);
 assert.equal(c.kv.puts,3);
 assert.deepEqual(s.budget,{hour:before.hour,raw:{'/submit':2,'/submit-direct':2,'/ticket':1},directNew:1});
 // Per-client buckets carry over inside the hour; rawAttempts stays an accurate total.
 for(const k of Object.keys(before.rates))assert(s.rates[k]>=before.rates[k]);
 assert.equal(s.rawAttempts,before.rawAttempts+5);
 time.nextHour();
 assert.equal((await direct(c,JSON.stringify(report(6)),'192.0.2.1')).status,202);
 assert.deepEqual(control(c).budget,{hour:before.hour+1,raw:{'/submit-direct':1},directNew:1});
 assert.equal(control(c).records,6);
});

test('hand-built old-shaped states: exhausted counters, missing optional keys, damaged or stale budget',async t=>{
 const time=clock(t);turnstile(t);const hour=Math.floor(T0/3600000),body=JSON.stringify(report(1));
 const base={hour,attempts:0,rawAttempts:0,rates:{},tickets:{},records:0,bytes:0,version:2};
 const boot=state=>{const c=setup();load(c,[['control',state]]);return c;};
 // Old state locked out by the former shared counters, same hour.
 let c=boot({...base,attempts:500,rawAttempts:5000});
 assert.equal((await direct(c,body)).status,202,'direct no longer depends on rawAttempts or attempts');
 assert.equal((await ticket(c,await sha256(body))).status,429,'ticket issuance keeps the old counter until the hour ends');
 time.nextHour();assert.equal((await ticket(c,await sha256(body))).status,200);time.set(T0);
 // State from an earlier hour, and state from before rawAttempts existed.
 c=boot({...base,hour:hour-7,attempts:500,rawAttempts:5000,rates:{'ab:/submit-direct':60}});
 assert.equal((await ticketFlow(c,body)).submit.status,202);assert.deepEqual(control(c).budget.raw,{'/ticket':1,'/submit':1});
 const noRaw={...base};delete noRaw.rawAttempts;c=boot(noRaw);
 assert.equal((await direct(c,body)).status,202);assert.equal(control(c).rawAttempts,1);
 // Damaged or stale budget values (for example left behind across a rollback) are replaced, never trusted and never fatal.
 for(const budget of [null,7,'x',[],{hour},{hour,raw:[],directNew:0},{hour,raw:{},directNew:-1},{hour,raw:{},directNew:'9'},{hour:hour-1,raw:{'/submit-direct':3000},directNew:100},{hour,raw:{'/submit-direct':'junk'},directNew:0}]){
  c=boot({...base,budget});assert.equal((await direct(c,body)).status,202,JSON.stringify(budget));
  assert.deepEqual(control(c).budget,{hour,raw:{'/submit-direct':1},directNew:1});
 }
 // Pre-v2 state still goes through the bounded rebuild.
 c=boot({hour,attempts:0,rates:{},tickets:{},records:0,bytes:0});
 assert.equal((await direct(c,body)).status,202);assert.equal(control(c).version,2);assert.equal(control(c).records,1);
});

test('admin operations and their protection are unchanged',async t=>{
 clock(t);turnstile(t);const c=setup(),log=[];
 const step=async p=>{const r=await p;log.push(r.status);return r;};
 const ids=[];for(let i=0;i<3;i++){const b=JSON.stringify(report(i));ids.push(await sha256(b));await direct(c,b,ipv4(i));}
 await step(admin(c,{op:'admin-status'},null));
 await step(admin(c,{op:'admin-status'},'x'.repeat(40)));
 assert.deepEqual((await step(admin(c,{op:'admin-status'}))).body,{ok:true,records:3,bytes:control(c).bytes,reconciliationRequired:false});
 await step(admin(c,{op:'admin-status',x:1}));
 await step(admin(c,{op:'admin-nope'}));
 await step(admin(c,{op:'admin-reclaim',ids:[ids[0]],reason:'r',archiveConfirmed:true,confirm:'no'}));
 await step(admin(c,{op:'admin-reclaim',ids:[ids[0]],reason:'synthetic reviewed archive',archiveConfirmed:true,confirm:'permanently-delete-reviewed-records'}));
 await step(admin(c,{op:'admin-status'}));
 await step(admin(c,{op:'admin-step'}));
 await step(admin(c,{op:'admin-repair-mirrors'}));
 await step(admin(c,{op:'admin-repair-mirrors'}));
 await step(admin(c,{op:'admin-reconcile'}));
 await step(admin(c,{op:'admin-status'}));
 await step(admin(c,{op:'attempt',fingerprint:'zz',kind:'/submit'},null));
 await step(call(c,'/admin',{op:'admin-status'}));
 await step(direct(c,JSON.stringify(report(0)),ipv4(0)));
 assert.deepEqual(log,[403,403,200,400,400,400,200,200,200,200,200,200,200,400,404,202]);
 assert.equal(control(c).records,3);
 const d=setup({ADMIN_CONTROL_KEY:'short'});assert.equal((await admin(d,{op:'admin-status'},'short')).status,403);
});

test('module surface is unchanged: same exports, same Durable Object name, direct route needs no Turnstile configuration',async()=>{
 const fs=await import('node:fs/promises');
 assert.deepEqual(Object.keys(workerModule).sort(),['IntakeGate','default']);
 assert.deepEqual(Object.keys(worker),['fetch']);
 const text=await fs.readFile(new URL('../worker.js',import.meta.url),'utf8');
 assert(text.includes("idFromName('scanner-intake-v1')"));assert(text.includes("configured(env,url.pathname!=='/submit-direct')"));
});
