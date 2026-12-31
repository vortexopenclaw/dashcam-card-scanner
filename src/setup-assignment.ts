// SPDX-License-Identifier: AGPL-3.0-only
/** `start` is camera wall-clock seconds without a time zone; null means from the beginning. */
export type SetupHint={id:string;channelCount:number;start:number|null};
export type ClipHint={recordedChannels?:number|null;recordedAt?:number|null};

/** Parse a datetime-local value as camera wall-clock time, never the computer's time zone. */
export function cameraTime(value:string):number|null {
  const ms=Date.parse(`${value}Z`);
  return Number.isFinite(ms)?ms/1000:null;
}
/** Setups whose channel count does not tell them apart from another setup. */
export function needsSwitchTime(setup:SetupHint,setups:SetupHint[]):boolean {
  return setup.channelCount>0&&setups.some(s=>s.id!==setup.id&&s.channelCount===setup.channelCount);
}
/**
 * Suggest the recording setup for a clip: first by how many channels were
 * recorded together, then by when the owner says each setup started. Returns
 * null whenever that leaves more than one possible setup.
 */
export function suggestSetup(clip:ClipHint,setups:SetupHint[]):string|null {
  const n=clip.recordedChannels;
  if(setups.some(s=>!s.channelCount))return null;
  // Equal channel counts cannot separate setups, so unrecognized filenames do not matter.
  const sameCount=setups.length>1&&setups.every(s=>s.channelCount===setups[0].channelCount);
  if(!n&&!sameCount)return null;
  let matches=sameCount?setups:setups.filter(s=>s.channelCount===n);
  // One channel can start late or be missing from a multichannel recording. A
  // lone clip matching no 1CH setup is not evidence of any particular setup.
  if(!matches.length&&n&&n>1){const larger=setups.map(s=>s.channelCount).filter(c=>c>n);const count=Math.min(...larger);matches=setups.filter(s=>s.channelCount===count);}
  if(matches.length<2)return matches[0]?.id??null;
  // Without a switch time at most one setup can be the earliest one.
  if(clip.recordedAt==null||matches.filter(s=>s.start===null).length>1)return null;
  const begun=matches.filter(s=>(s.start??-Infinity)<=clip.recordedAt!);
  const latest=Math.max(...begun.map(s=>s.start??-Infinity));
  const current=begun.filter(s=>(s.start??-Infinity)===latest);
  return current.length===1?current[0].id:null;
}
