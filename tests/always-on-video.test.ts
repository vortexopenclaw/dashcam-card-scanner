// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import {test,expect,vi,beforeEach} from 'vitest';
import {isAlwaysOnVideo} from '../src/always-on-video';
import {mount,type Bridge} from '../src/ui';
const settle=()=>new Promise(r=>setTimeout(r,0));
const change=(el:HTMLSelectElement,value:string)=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));};
beforeEach(()=>{vi.spyOn(window,'scrollTo').mockImplementation(()=>{});localStorage.clear();document.body.replaceChildren();});
// Playback and recording times match owner-labeled E1 Pro S clips.
const clip=(token:string,durationSeconds:number,recorded:number,folder='Parking')=>({index:0,folderIndex:0,folder,localName:`20300115_211528_00001_${token}_A.MP4`,filenameTemplate:'x',recordedAt:Date.UTC(2030,0,15,21,15,28)/1000,savedAt:new Date(2030,0,15,21,15,28).getTime()/1000+recorded,video:{codec:'h264',width:3840,height:2160,nominalFrameRate:30,videoBitrate:20500000,durationSeconds}});
test('AOV clips take much longer to record than to play',()=>{
 for(const c of [clip('E',30,900.5),clip('E',25.8,171),clip('E',30,1800),clip('T',30,900)])expect(isAlwaysOnVideo(c)).toBe(true);
 // Collision, motion, ordinary, changed-date, wrong-zone and non-parking clips.
 for(const c of [clip('E',30,25),clip('P',36,31),clip('E',30,30.2),clip('P',36,900),clip('E',30,86400),clip('E',30,3625),clip('E',30,-27900),clip('E',60,900,'Event'),clip('N',60,900)])expect(isAlwaysOnVideo(c)).toBe(false);
 expect(isAlwaysOnVideo({...clip('E',30,900),savedAt:null})).toBe(false);expect(isAlwaysOnVideo({...clip('E',30,900),video:null})).toBe(false);
});
test('AOV is a Vantrue parking choice reported as time-lapse, and AOV clips are labeled',async()=>{
 const root=document.createElement('main');document.body.append(root);
 const report={scannedFiles:2,entriesSeen:2,skipped:0,sampledFiles:2,probeAttempts:2,probeFailures:0,limited:false,cancelled:false,folders:[{path:'Parking',fileCount:2,videos:[]}],reviewSamples:[clip('E',30,900),{...clip('E',30,25),index:1}]};
 const invoke=vi.fn(async(cmd:string):Promise<unknown>=>cmd==='choose_source'?'/card':cmd==='scan_source'?report:cmd==='prepare_review'?{token:'t',publicJson:'{}',privateJson:'{}',submissionJson:'{}',payloadHash:'a'.repeat(64),warning:''}:null);
 const last=()=>(invoke.mock.calls as unknown as [string,any][]).filter(c=>c[0]==='prepare_review').at(-1)![1];
 const ui=mount(root,{invoke,listen:async()=>()=>{}} as Bridge);ui.select.click();await settle();
 expect(root.querySelector('[data-parking-suggestion]')!.textContent).toContain('1 sampled clip looks like Always On Video');
 change(ui.manufacturerPick,'Vantrue');change(ui.choices.parkingMode,'vantrue-aov');
 const rate=root.querySelector<HTMLSelectElement>('select[data-frame-rate]')!;expect(rate.parentElement!.hidden).toBe(false);change(rate,'0.5');ui.prepare.click();await settle();
 expect(last().labels).toMatchObject({parkingMode:'time-lapse',parkingModeLabel:'AOV (Always On Video)',timeLapseFps:0.5});
 expect(ui.humanReview.textContent).toContain('Recording mode: time-lapse (AOV)');
 ui.addGroup.click();ui.prepare.click();await settle();
 expect(last().annotations.cohorts[0].owner).toMatchObject({parkingMode:'time-lapse',parkingModeLabel:'AOV (Always On Video)',timeLapseFps:0.5});
 // A kept choice still maps to a valid category after changing brands.
 for(let i=0;i<2;i++)Array.from(ui.groupForms.querySelectorAll('button')).find(b=>b.textContent==='Remove setup')!.click();
 change(ui.manufacturerPick,'Viofo');ui.prepare.click();await settle();expect(last().labels.parkingMode).not.toBe('vantrue-aov');
});
