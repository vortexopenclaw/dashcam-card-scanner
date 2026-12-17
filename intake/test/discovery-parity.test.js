// SPDX-License-Identifier: AGPL-3.0-only
// Lightweight portable grammar checks. Native fixture integration lives in Vitest.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {validTechnical,validateDiscovery,validDiscovery,projectDiscovery,safeDiscoveryValue} from '../discovery.js';
const peerURL=new URL('../../../ddpai-log-offloader/workers/feedback/discovery.js',import.meta.url);
const peer=existsSync(peerURL)?await import(peerURL):null;
const cases=JSON.parse(readFileSync(new URL('../../tests/reference/discovery-validation-cases.json',import.meta.url)));
test('shared receiver API preserves both caller contracts and optional legacy payloads',()=>{
 assert.equal(validDiscovery(undefined),true);
 assert.equal(projectDiscovery(undefined),undefined);
 assert.equal(safeDiscoveryValue('Alpha A1','model'),true);
 assert.equal(safeDiscoveryValue('person@example.com','model'),false);
 assert.throws(()=>projectDiscovery({rawLine:'not technical evidence'}));
});
test('canonical receiving validator agrees on every portable grammar case',()=>{
 for(const c of cases)assert.equal(validTechnical(c.field,c.key,c.value),c.valid,JSON.stringify(c));
});
test('canonical receiving validators are byte identical and agree on every portable grammar case',{skip:!peer},()=>{
 assert.deepEqual(readFileSync(new URL('../discovery.js',import.meta.url)),readFileSync(new URL('../../../ddpai-log-offloader/workers/feedback/discovery.js',import.meta.url)));
 for(const c of cases)assert.equal(peer.validTechnical(c.field,c.key,c.value),c.valid,JSON.stringify(c));
});
test('inventory ordinals and explicit document locations, with strict coverage and non-JSON line rejection',()=>{
 const d={version:1,sources:[{id:'support-257',format:'json',encoding:'utf8',sizeBytes:20}],observations:[{sourceId:'support-257',field:'model',key:'model',value:'Alpha A1',line:0,record:0,scope:'unbound'}],coverage:{inventoriedCandidates:257,inspectedFiles:1,uninspectedFiles:256,retainedObservations:1,omittedObservations:0,bytesRead:20,limited:true,multipleModelValues:false,reasons:{oversize:256}}};
 for(const validate of [validateDiscovery,...(peer?[peer.validateDiscovery]:[])]){
  assert.doesNotThrow(()=>validate(d));
  const ini=structuredClone(d);ini.sources[0].format='ini';assert.throws(()=>validate(ini),/line/);
  const bad=structuredClone(d);bad.sources[0].id='support-258';bad.observations[0].sourceId='support-258';assert.throws(()=>validate(bad),/coverage/);
 }
});
test('embedded binary support keys and bounded prefix sources',()=>{
 const d={version:1,sources:[{id:'support-1',format:'binary',encoding:'binary',sizeBytes:100000,prefixBytes:65536}],observations:[
  {sourceId:'support-1',field:'manufacturer',key:'embedded_manufacturer',value:'Neoline',line:1,record:0,scope:'unbound'},
  {sourceId:'support-1',field:'model',key:'embedded_catalog_model',value:'X-COP 9300s',line:1,record:0,scope:'unbound'},
  {sourceId:'support-1',field:'firmware',key:'embedded_firmware',value:'V1.0.3',line:1,record:0,scope:'unbound'}],
  coverage:{inventoriedCandidates:1,inspectedFiles:1,uninspectedFiles:0,retainedObservations:3,omittedObservations:0,bytesRead:65536,limited:true,multipleModelValues:false,reasons:{prefix_only:1}}};
 assert.doesNotThrow(()=>validateDiscovery(d));
 for(const mutate of [x=>x.sources[0].prefixBytes=65535,x=>x.sources[0].format='ini',x=>x.sources[0].sizeBytes=65536,x=>x.sources[0].sizeBytes=2e12,x=>delete x.sources[0].prefixBytes,x=>x.observations[1].value='user@example.com',x=>x.observations[0].key='embedded_owner',x=>x.coverage.limited=false]){
  const bad=structuredClone(d);mutate(bad);assert.throws(()=>validateDiscovery(bad));
 }
});
