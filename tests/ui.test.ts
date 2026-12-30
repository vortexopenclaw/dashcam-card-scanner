// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import {test,expect,vi,beforeEach} from 'vitest';
import {readFileSync} from 'node:fs';
import {mount,type Bridge} from '../src/ui';
const hash='a'.repeat(64);
const settle=async()=>{await new Promise(r=>setTimeout(r,0));};
const input=(el:HTMLInputElement,value:string)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));};
beforeEach(()=>{document.body.replaceChildren();localStorage.clear();vi.spyOn(window,'scrollTo').mockImplementation(()=>{});});
function setup(){
 const root=document.createElement('main');document.body.append(root);
 const listeners=new Map<string,(e:{payload:any})=>void>();let tokenNumber=0;
 const report={scannedFiles:2,entriesSeen:3,skipped:0,sampledFiles:2,probeAttempts:2,probeFailures:0,limited:false,cancelled:false,folders:[{path:'Movie',fileCount:2,videos:[{}]}],reviewSamples:[{index:0,folderIndex:0,folder:'Movie',filenameTemplate:'NORMAL.MP4',modeHint:'normal',roleHint:'front',video:{codec:'h264',width:1920,height:1080,nominalFrameRate:29.97002997,videoBitrate:12123456,durationSeconds:60.012345}},{index:1,folderIndex:0,folder:'Movie',filenameTemplate:'UNKNOWN.MP4'}]};
 const invoke=vi.fn(async(cmd:string,_args?:Record<string,unknown>):Promise<any>=>{if(cmd==='choose_source')return '/local/<img src=x onerror=alert(1)>';if(cmd==='scan_source')return report;if(cmd==='prepare_review')return {token:`review-${++tokenNumber}`,publicJson:'{"model":"<img src=x onerror=alert(1)>"}',privateJson:'paired-local-data',submissionJson:'{"schemaVersion":1}',payloadHash:hash,warning:'Review your labels.'};if(cmd==='submit_review')return hash;return null;});
 const ui=mount(root,{invoke,listen:async(event,handler)=>{listeners.set(event,handler);return ()=>listeners.delete(event);}} as Bridge);
 const emit=(event:string,payload:unknown)=>listeners.get(event)!({payload});
 return {ui,invoke,root,emit,report,listeners};
}
async function scan(ui:ReturnType<typeof mount>){ui.select.click();await settle();}
async function preview(ui:ReturnType<typeof mount>){await scan(ui);ui.prepare.click();await settle();}
async function submit(ui:ReturnType<typeof mount>){ui.submit.click();await settle();}
const calls=(invoke:ReturnType<typeof vi.fn>,name:string)=>invoke.mock.calls.filter(c=>c[0]===name);
// textContent alone includes hidden technical details; model the ordinary visible DOM.
const visibleText=(node:Node):string=>{if(node instanceof HTMLElement){if(node.hidden)return '';if(node.tagName==='DETAILS'&&!(node as HTMLDetailsElement).open)return node.querySelector('summary')?.textContent||'';}return node.nodeType===Node.TEXT_NODE?node.textContent||'':Array.from(node.childNodes).map(visibleText).join(' ');};
test('private filename/date retention is disclosed before explicit submission and review shows names beside pairs',async()=>{
 const {ui,root,report,invoke}=setup();Object.assign(report.reviewSamples[0],{localName:'new-camera20300115.MP4'});await scan(ui);
 expect(visibleText(root)).toContain('By clicking Submit, you explicitly approve');expect(visibleText(root)).toContain('recording dates');expect(visibleText(root)).toContain('Public exports strip original names and dates');expect(calls(invoke,'submit_review')).toHaveLength(0);
 ui.prepare.click();await settle();expect(root.textContent).toContain('Sample 1: Movie · new-camera20300115.MP4 ·');expect(calls(invoke,'submit_review')).toHaveLength(0);
 await submit(ui);expect(invoke).toHaveBeenCalledWith('submit_review',{token:'review-2',consent:true});
});
test('source and payload render as literal text, never executable HTML',async()=>{const {ui,root}=setup();await preview(ui);expect(ui.source.textContent).toContain('<img');expect(ui.publicView.textContent).toContain('<img');expect(root.querySelector('img')).toBeNull();expect(ui.reviewPanel.hidden).toBe(false);});
test('direct submission shows adjacent bottom success without hashes or verification API',async()=>{
 const {ui,invoke,root,listeners}=setup();await scan(ui);input(ui.fields.model,'Current');await submit(ui);
 expect(calls(invoke,'prepare_review')[0][1]).toMatchObject({labels:{model:'Current'},annotations:{cohorts:[],assignmentsRequired:false}});
 expect(invoke).toHaveBeenCalledWith('submit_review',{token:'review-1',consent:true});expect(ui.submit.textContent).toBe('Submitted ✓');expect(ui.submit.disabled).toBe(true);
 expect(ui.submit.nextElementSibling).toBe(ui.submitResult);expect(ui.submitResult.textContent).toBe('Report submitted. Thank you!');expect(ui.submitResult.getAttribute('aria-live')).toBe('polite');
 expect(ui.technical.open).toBe(false);expect(ui.prepare.closest('details')!.open).toBe(false);expect(ui.more.open).toBe(false);expect(ui.submission.hidden).toBe(false);
 expect(visibleText(root)).toContain('Report submitted. Thank you!');expect(visibleText(root)).not.toMatch(/[a-f0-9]{64}|Payload SHA-256|Server confirmed receipt/);expect(ui.submission.textContent).not.toContain(hash);expect(ui.status.textContent).not.toContain(hash);expect(root.querySelector('input[type=password]')).toBeNull();expect(ui.submission.querySelector('input')).toBeNull();expect(root.textContent).not.toMatch(/CAPTCHA|Verification opens|One-use verification ticket/);
 expect([...listeners.keys()].sort()).toEqual(['scan-progress','update-progress']);expect(invoke.mock.calls.some(c=>/verification/.test(c[0]))).toBe(false);expect(ui.fields.settings).toBeUndefined();expect(ui.submission.textContent).toContain('No footage is uploaded');
});
test('native recognized model and observed channels prefill without using catalog maximum',async()=>{const {ui,invoke,report}=setup();const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='scan_source'?{...report,cameraRecognition:{manufacturer:'Viofo',model:'A119M Pro',channelCount:1,channelSetup:'front',confidence:'supported'}}:base(cmd,args));await scan(ui);expect(ui.fields.manufacturer.value).toBe('Viofo');expect(ui.fields.model.value).toBe('A119M Pro');expect(ui.fields.channelSetup.value).toBe('front');expect(ui.choices.channelCount.value).toBe('1');expect(ui.submit.disabled).toBe(false);});
test('A329T observed front-only defaults, exact firmware, and owner edits reach report preparation',async()=>{
 const {ui,invoke,report}=setup();const base=invoke.getMockImplementation()!;
 invoke.mockImplementation(async(cmd:string,args?:Record<string,unknown>)=>cmd==='camera_catalog'?[{id:'viofo-a329t',manufacturer:'Viofo',model:'A329T',channelCount:3,channelSetup:'front + rear + telephoto'}]:cmd==='scan_source'?{...report,cameraRecognition:{manufacturer:'Viofo',model:'A329T',channelCount:1,channelSetup:'front'}}:base(cmd,args));
 await scan(ui);expect(ui.choices.channelCount.value).toBe('1');expect(ui.fields.channelSetup.value).toBe('front');
 input(ui.fields.firmware,'V2.2_260815');ui.prepare.click();await settle();
 expect(calls(invoke,'prepare_review').at(-1)![1]).toMatchObject({labels:{model:'A329T',channelCount:1,channelSetup:'front',firmware:'V2.2_260815'}});
 ui.choices.channelCount.value='2';ui.choices.channelCount.dispatchEvent(new Event('change',{bubbles:true}));input(ui.fields.channelSetup,'owner-selected setup');ui.scan.click();await settle();ui.prepare.click();await settle();
 expect(calls(invoke,'prepare_review').at(-1)![1]).toMatchObject({labels:{model:'A329T',channelCount:2,channelSetup:'owner-selected setup',firmware:'V2.2_260815'}});
});
test('observed channel count can prefill without an exact model',async()=>{const {ui,invoke,report}=setup();const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='scan_source'?{...report,cameraRecognition:{manufacturer:'Viofo',channelCount:2,channelSetup:'front + rear'}}:base(cmd,args));await scan(ui);expect(ui.fields.model.value).toBe('');expect(ui.fields.channelSetup.value).toBe('front + rear');expect(ui.choices.channelCount.value).toBe('2');});
test('sidebar Scanner returns from Settings with the report, fields and main scroll intact',async()=>{const {ui,invoke}=setup();await scan(ui);input(ui.fields.model,'Saved camera draft');ui.prepare.click();await settle();Object.defineProperty(window,'scrollY',{value:420,configurable:true});expect(ui.scannerButton.getAttribute('aria-current')).toBe('page');ui.settingsButton.click();await settle();expect(ui.settingsPanel.hidden).toBe(false);expect(ui.settingsButton.getAttribute('aria-current')).toBe('page');expect(ui.scannerButton.hasAttribute('aria-current')).toBe(false);ui.settingsButton.click();ui.scannerButton.click();expect(ui.settingsPanel.hidden).toBe(true);expect(ui.fields.model.value).toBe('Saved camera draft');expect(ui.reviewPanel.hidden).toBe(false);expect(ui.scannerButton.getAttribute('aria-current')).toBe('page');expect(ui.settingsButton.hasAttribute('aria-current')).toBe(false);expect(window.scrollTo).toHaveBeenLastCalledWith(0,420);expect(calls(invoke,'scan_source')).toHaveLength(1);expect(calls(invoke,'submit_review')).toHaveLength(0);});
test('preview/navigation never uploads; Submit prepares fresh bytes',async()=>{
 const {ui,invoke}=setup();await preview(ui);ui.settingsButton.click();await settle();(ui.settingsPanel.lastElementChild as HTMLButtonElement).click();expect(ui.reviewPanel.hidden).toBe(false);expect(calls(invoke,'submit_review')).toHaveLength(0);await submit(ui);expect(calls(invoke,'prepare_review')).toHaveLength(2);expect(calls(invoke,'submit_review')).toHaveLength(1);
});
test.each(['model','firmware','username','quality','assignment'])('editing %s permits comparison, never automatic upload or duplicate hash',async(key)=>{
 const {ui,invoke}=setup();const assign=(...ids:string[])=>ids.forEach((id,i)=>{const pick=ui.sampleList.querySelector<HTMLSelectElement>(`[data-sample="${i}"]`)!;pick.value=id;pick.dispatchEvent(new Event('change'));});await scan(ui);if(key==='assignment'){ui.addGroup.click();ui.addGroup.click();for(const [i,c] of Array.from(ui.groupForms.querySelectorAll<HTMLSelectElement>('[data-setting="channelCount"]')).entries()){c.value=String(i+2);c.dispatchEvent(new Event('change'));}assign('1','2');}await submit(ui);
 if(key==='quality'){ui.choices.quality.value='high';ui.choices.quality.dispatchEvent(new Event('change'));}else if(key==='assignment')assign('2','1');else input(key==='username'?ui.username:ui.fields[key],'Changed');
 expect(ui.reviewPanel.hidden).toBe(true);expect(ui.submit.disabled).toBe(false);expect(calls(invoke,'submit_review')).toHaveLength(1);await submit(ui);expect(calls(invoke,'submit_review')).toHaveLength(1);expect(ui.submitResult.textContent).toContain('Report submitted');
});
test.each(['rescan','replacement'])('same data after %s cannot repost',async(action)=>{
 const {ui,invoke}=setup();await scan(ui);await submit(ui);if(action==='rescan'){ui.scan.click();await settle();}else await scan(ui);expect(ui.submit.disabled).toBe(false);await submit(ui);expect(calls(invoke,'prepare_review')).toHaveLength(2);expect(calls(invoke,'submit_review')).toHaveLength(1);expect(ui.submit.disabled).toBe(true);expect(ui.submitResult.textContent).toBe('Report submitted. Thank you!');
});
test('double click is serialized; Sending remains until a valid receipt',async()=>{
 const {ui,invoke}=setup();let resolve!:(v:string)=>void;const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='submit_review'?new Promise<string>(r=>resolve=r):base(cmd,args));await scan(ui);ui.submit.click();ui.submit.click();await settle();ui.submit.click();expect(calls(invoke,'prepare_review')).toHaveLength(1);expect(calls(invoke,'submit_review')).toHaveLength(1);expect(ui.submit.textContent).toBe('Sending…');expect(ui.submitResult.textContent).toBe('Sending…');expect(ui.select.disabled).toBe(true);resolve(hash);await settle();expect(ui.submitResult.textContent).toBe('Report submitted. Thank you!');ui.submit.click();expect(calls(invoke,'submit_review')).toHaveLength(1);
});
test.each([null,undefined,'','wrong','b'.repeat(64)])('invalid receipt %s cannot succeed or automatically retry',async(receipt)=>{
 const {ui,invoke}=setup();const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='submit_review'?receipt:base(cmd,args));await scan(ui);await submit(ui);expect(ui.submitResult.textContent).toContain('Unable to confirm submission');expect(ui.submitResult.textContent).not.toMatch(/[a-f0-9]{64}/);expect(ui.submit.disabled).toBe(false);await settle();expect(calls(invoke,'submit_review')).toHaveLength(1);await submit(ui);expect(calls(invoke,'submit_review')).toHaveLength(2);expect(calls(invoke,'prepare_review')).toHaveLength(2);
});
test.each(['submit_review','prepare_review'])('%s errors stay local and sanitized with explicit retry',async(command)=>{
 const {ui,invoke}=setup();const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>{if(cmd===command)throw Error('upstream secret '+hash);return base(cmd,args);});await scan(ui);await submit(ui);expect(ui.submitResult.textContent).toContain(command==='prepare_review'?'Could not prepare this report':'Unable to confirm submission');expect(ui.submission.textContent).not.toContain(hash);expect(ui.status.textContent).not.toContain(hash);expect(ui.submit.disabled).toBe(false);await settle();expect(calls(invoke,command)).toHaveLength(1);await submit(ui);expect(calls(invoke,command)).toHaveLength(2);
});
test('sample modes use only native hints, not global owner parking; display rounded measurements',async()=>{
 const {ui}=setup();await scan(ui);ui.choices.parkingMode.value='time-lapse';ui.choices.parkingMode.dispatchEvent(new Event('change'));ui.prepare.click();await settle();const detail=ui.humanReview.querySelector('details')!;expect(detail.open).toBe(false);expect(detail.textContent).toContain('owner-reported context');expect(detail.textContent).toContain('Recording mode: normal · Channel role: front');expect(detail.textContent).toContain('Recording mode: unknown · Channel role: unknown');expect(detail.textContent).toContain('12.12 Mbps');expect(detail.textContent).toContain('29.97 playback fps');expect(detail.textContent).toContain('60 seconds');expect(detail.textContent).not.toContain('Recording mode: time-lapse');
});
test.each([true,false])('stale preparation rejects edits (input event %s)',async(event)=>{
 const {ui,invoke}=setup();let resolve!:(v:unknown)=>void;const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='prepare_review'?new Promise(r=>resolve=r):base(cmd,args));await scan(ui);ui.submit.click();await settle();if(event)input(ui.fields.model,'Changed');else ui.fields.model.value='Changed';resolve({token:'stale',publicJson:'{}',submissionJson:'{}',privateJson:'{}',payloadHash:hash,warning:''});await settle();expect(calls(invoke,'submit_review')).toHaveLength(0);expect(ui.reviewPanel.hidden).toBe(true);expect(ui.submit.disabled).toBe(false);expect(ui.submitResult.textContent).toContain('Report changed');
});
test('Settings and preview after success preserve submitted state',async()=>{
 const {ui,invoke}=setup();await scan(ui);await submit(ui);ui.settingsButton.click();await settle();(ui.settingsPanel.lastElementChild as HTMLButtonElement).click();ui.prepare.click();await settle();expect(ui.submit.disabled).toBe(true);expect(ui.submit.textContent).toBe('Submitted ✓');expect(ui.submitResult.textContent).toContain('Report submitted');expect(calls(invoke,'submit_review')).toHaveLength(1);
});
test.each(['settings','content','source'])('changed %s permits explicit new-hash submission',async(change)=>{
 const {ui,invoke,report}=setup();await scan(ui);await submit(ui);const nextHash='b'.repeat(64);const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='prepare_review'?{...await base(cmd,args),payloadHash:nextHash}:cmd==='submit_review'?nextHash:base(cmd,args));if(change==='settings')input(ui.fields.firmware,'New');else{report.scannedFiles++;if(change==='source')await scan(ui);else{ui.scan.click();await settle();}}expect(calls(invoke,'submit_review')).toHaveLength(1);expect(ui.submit.disabled).toBe(false);await submit(ui);expect(calls(invoke,'submit_review')).toHaveLength(2);expect(ui.submit.textContent).toBe('Submitted ✓');expect(JSON.stringify(localStorage)).not.toContain('/local/');expect(JSON.stringify(localStorage)).not.toContain(hash);
});
test('reverting to a previously submitted payload cannot resend it',async()=>{
 const {ui,invoke}=setup();await scan(ui);await submit(ui);input(ui.fields.model,'Changed');await submit(ui);input(ui.fields.model,'');ui.submit.click();await settle();expect(calls(invoke,'submit_review')).toHaveLength(1);expect(ui.submitResult.textContent).toContain('Report submitted');
});
test('local exports stay optional and use prepared native tokens without uploading',async()=>{
 const {ui,invoke}=setup();await preview(ui);const save=ui.more.querySelector('button')!;save.click();await settle();expect(invoke).toHaveBeenCalledWith('export_review',{token:'review-1',kind:'public'});expect(calls(invoke,'submit_review')).toHaveLength(0);expect(calls(invoke,'begin_verification')).toHaveLength(0);
});
test('body/report CSS enables selection and limits opt-outs to chrome',()=>{
 const css=readFileSync('src/style.css','utf8');expect(css).toContain('body{user-select:text;-webkit-user-select:text}');expect(css).toContain('input,textarea,pre{user-select:text;-webkit-user-select:text}');expect(css).toContain('button,summary,select,.brand-icon{user-select:none;-webkit-user-select:none}');
});
test('shared-model suggestions explain ambiguity without auto-selecting a camera',async()=>{const {ui,invoke,root,report}=setup();const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='scan_source'?{...report,cameraRecognition:{manufacturer:'Viofo',candidates:[{model:'A119 Mini 2'},{model:'A119M Pro'}]}}:base(cmd,args));await scan(ui);expect(root.textContent).toContain('shared by A119 Mini 2, A119M Pro');expect(ui.fields.manufacturer.value).toBe('Viofo');expect(ui.fields.model.value).toBe('');expect(ui.fields.channelSetup.value).toBe('');});
test('each sample shows owner parking context without making it a measured mode',async()=>{const {ui}=setup();await scan(ui);input(ui.fields.manufacturer,'Viofo');ui.choices.parkingMode.value='buffered';ui.choices.parkingMode.dispatchEvent(new Event('change'));ui.prepare.click();await settle();const rows=ui.humanReview.querySelectorAll('li');expect(rows).toHaveLength(2);for(const row of rows)expect(row.textContent).toContain('Owner-reported parking setting: Auto Event Detection');expect(rows[0].textContent).toContain('Recording mode: normal');});
test('in-memory history blocks the first payload after a different payload succeeds',async()=>{
 const {ui,invoke}=setup();await scan(ui);await submit(ui);let digest='b'.repeat(64);const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='prepare_review'?{...await base(cmd,args),payloadHash:digest}:cmd==='submit_review'?digest:base(cmd,args));input(ui.fields.firmware,'New');await submit(ui);expect(calls(invoke,'submit_review')).toHaveLength(2);digest=hash;input(ui.fields.firmware,'Original again');await submit(ui);expect(calls(invoke,'prepare_review')).toHaveLength(3);expect(calls(invoke,'submit_review')).toHaveLength(2);expect(ui.submitResult.textContent).toBe('Report submitted. Thank you!');
});
test('late scan progress never replaces authoritative adjacent submission success',async()=>{
 const {ui,emit}=setup();await scan(ui);await submit(ui);emit('scan-progress',{phase:'late progress',entries:3,files:2,probed:2});expect(ui.status.textContent).not.toContain('late progress');expect(ui.submitResult.textContent).toBe('Report submitted. Thank you!');expect(ui.submit.textContent).toBe('Submitted ✓');
});
test.each([false,true])('unavailable or missing outgoing submission (unavailable=%s) never posts',async(unavailable)=>{
 const {ui,invoke}=setup();const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='prepare_review'?{...await base(cmd,args),submissionAvailable:!unavailable,submissionJson:unavailable?'{}':''}:base(cmd,args));await scan(ui);await submit(ui);expect(calls(invoke,'submit_review')).toHaveLength(0);expect(ui.submitResult.textContent).toMatch(/not ready|unavailable/);expect(ui.submitResult.textContent).not.toContain(hash);
});
test('invalid prepared hash does not become a valid receipt merely because IPC would echo it',async()=>{
 const {ui,invoke}=setup();const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='prepare_review'?{...await base(cmd,args),payloadHash:'not-a-hash'}:cmd==='submit_review'?'not-a-hash':base(cmd,args));await scan(ui);await submit(ui);expect(calls(invoke,'submit_review')).toHaveLength(0);expect(ui.submit.disabled).toBe(false);expect(ui.submitResult.textContent).toContain('Could not prepare this report');
});
test('late receipt records original hash but cannot mark edited outgoing report as submitted',async()=>{
 const {ui,invoke}=setup();let resolve!:(v:string)=>void;const base=invoke.getMockImplementation()!;invoke.mockImplementation(async(cmd,args)=>cmd==='submit_review'?new Promise<string>(r=>resolve=r):base(cmd,args));await scan(ui);ui.submit.click();await settle();input(ui.fields.firmware,'Edited during upload');resolve(hash);await settle();expect(ui.submitResult.textContent).toContain('Current settings have changed');expect(ui.submit.disabled).toBe(false);await submit(ui);expect(calls(invoke,'submit_review')).toHaveLength(1);expect(ui.submitResult.textContent).toBe('Report submitted. Thank you!');
});
test('incomplete Other setting explains the problem beside Submit without posting',async()=>{
 const {ui,invoke}=setup();await scan(ui);input(ui.fields.manufacturer,'Viofo');ui.choices.quality.value='other';ui.choices.quality.dispatchEvent(new Event('change'));await submit(ui);expect(ui.submitResult.textContent).toContain('Describe the Other setting');expect(calls(invoke,'submit_review')).toHaveLength(0);expect(ui.submit.disabled).toBe(false);
});
test('cancel scan remains a dedicated backend command',async()=>{const {ui,invoke}=setup();ui.cancel.disabled=false;ui.cancel.click();await settle();expect(invoke).toHaveBeenCalledWith('cancel_scan');});
