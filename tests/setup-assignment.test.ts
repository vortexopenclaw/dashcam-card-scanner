// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import {test,expect,vi,beforeEach} from 'vitest';
import {mount,type Bridge} from '../src/ui';
import {suggestSetup} from '../src/setup-assignment';
const settle=()=>new Promise(r=>setTimeout(r,0));
beforeEach(()=>{vi.spyOn(window,'scrollTo').mockImplementation(()=>{});localStorage.clear();document.body.replaceChildren();});
function change(el:HTMLSelectElement,value:string){el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));}
function setup(recorded:(number|undefined)[]){
 const root=document.createElement('main');document.body.append(root);
 const video={codec:'hevc',width:2560,height:1440,nominalFrameRate:30,videoBitrate:28000000};
 const report={scannedFiles:recorded.length,entriesSeen:9,skipped:0,sampledFiles:4,probeAttempts:4,probeFailures:0,limited:false,cancelled:false,folders:[{path:'DCIM/Movie',fileCount:4,videos:[video]}],reviewSamples:recorded.map((recordedChannels,index)=>({index,folderIndex:0,folder:'DCIM/Movie',localName:`clip-${index}.MP4`,filenameTemplate:'SEQUENCEF.MP4',recordedChannels,video}))};
 const hash='a'.repeat(64);
 const invoke=vi.fn(async(cmd:string):Promise<unknown>=>cmd==='choose_source'?'/card':cmd==='scan_source'?report:cmd==='prepare_review'?{token:'t',publicJson:'{}',privateJson:'{}',submissionJson:'{}',payloadHash:hash,warning:''}:cmd==='submit_review'?hash:null);
 const ui=mount(root,{invoke,listen:async()=>()=>{}} as Bridge);
 const count=(i:number,value:string)=>change(ui.groupForms.querySelectorAll<HTMLSelectElement>('[data-setting="channelCount"]')[i],value);
 const pick=(i:number)=>ui.sampleList.querySelector<HTMLSelectElement>(`[data-sample="${i}"]`)!;
 const cohorts=()=>(invoke.mock.calls as unknown as [string,any][]).filter(c=>c[0]==='prepare_review').at(-1)![1].annotations.cohorts.map((c:any)=>c.evidenceIndices);
 return {ui,invoke,count,pick,cohorts};
}
test('setup suggestions need a distinguishing channel count',()=>{
 const one={id:'1',channelCount:1},three={id:'2',channelCount:3};
 expect(suggestSetup(1,[one,three])).toBe('1');expect(suggestSetup(3,[one,three])).toBe('2');
 expect(suggestSetup(2,[one,three])).toBe('2');
 expect(suggestSetup(1,[{id:'1',channelCount:2},three])).toBeNull();
 expect(suggestSetup(3,[three,{id:'3',channelCount:3}])).toBeNull();
 expect(suggestSetup(5,[one,three])).toBeNull();expect(suggestSetup(undefined,[one,three])).toBeNull();
 expect(suggestSetup(1,[one,{id:'2',channelCount:0}])).toBeNull();
});
test('1CH and 3CH setups on one card submit without manual assignment',async()=>{
 const {ui,invoke,count,cohorts}=setup([1,3,3,1]);ui.select.click();await settle();
 ui.addGroup.click();count(0,'1');count(1,'3');
 expect(ui.sampleList.textContent).toContain('0 unassigned');expect(ui.sampleList.textContent).toContain('matched to setups');
 ui.submit.click();await settle();await settle();
 expect(cohorts()).toEqual([[0,3],[1,2]]);expect(invoke.mock.calls.filter(c=>c[0]==='submit_review')).toHaveLength(1);
 expect(ui.submitResult.textContent).toContain('Report submitted');
});
test('owner choices survive later suggestions, and rescans match again',async()=>{
 const {ui,count,pick}=setup([1,3,3,1]);ui.select.click();await settle();
 ui.addGroup.click();count(0,'1');count(1,'3');change(pick(0),'2');change(pick(1),'');count(0,'1');
 expect(pick(0).value).toBe('2');expect(pick(1).value).toBe('');expect(pick(2).value).toBe('2');
 ui.scan.click();await settle();expect(pick(0).value).toBe('1');expect(pick(1).value).toBe('2');expect(ui.status.textContent).not.toContain('Reassign');
});
test('Submit names the unfinished setup instead of a generic failure',async()=>{
 const {ui,invoke,count,pick}=setup([undefined,undefined]);ui.select.click();await settle();
 ui.addGroup.click();ui.submit.click();await settle();expect(ui.submitResult.textContent).toBe('Choose the channel count for Setup 1.');
 count(0,'1');count(1,'3');ui.submit.click();await settle();expect(ui.submitResult.textContent).toContain('2 of 2 sampled clips have no recording setup');
 expect(ui.sampleList.closest('details')!.open).toBe(true);
 change(pick(0),'1');change(pick(1),'1');ui.submit.click();await settle();expect(ui.submitResult.textContent).toContain('No sampled clips are assigned to Setup 2');
 expect(invoke.mock.calls.filter(c=>c[0]==='prepare_review')).toHaveLength(0);expect(ui.submit.disabled).toBe(false);
});
test('first click opens two setups that reuse entered settings; later clicks add one',async()=>{
 const {ui,invoke}=setup([1,3]);ui.select.click();await settle();
 change(ui.manufacturerPick,'Viofo');ui.fields.firmware.value='1.5 260813';change(ui.choices.channelCount,'1');change(ui.choices.quality,'maximum');change(ui.choices.parkingMode,'buffered');
 const values=()=>Array.from(ui.groupForms.querySelectorAll('fieldset')).map(f=>[...['channelCount','quality','parkingMode'].map(k=>f.querySelector<HTMLSelectElement>(`[data-setting="${k}"]`)!.value),f.querySelector<HTMLInputElement>('input[maxlength="32"]')!.value]);
 ui.addGroup.click();expect(values()).toEqual([['1','maximum','buffered','1.5 260813'],['unknown','maximum','buffered','1.5 260813']]);
 // Copies are independent, and a third setup starts from the second.
 change(ui.groupForms.querySelectorAll<HTMLSelectElement>('[data-setting="quality"]')[1],'high');ui.addGroup.click();
 expect(values().map(v=>v[1])).toEqual(['maximum','high','high']);expect(values()[2][0]).toBe('unknown');
 ui.submit.click();await settle();expect(ui.submitResult.textContent).toBe('Choose the channel count for Setup 2.');expect(invoke).not.toHaveBeenCalledWith('prepare_review',expect.anything());
});
