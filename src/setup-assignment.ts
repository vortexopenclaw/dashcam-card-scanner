// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Suggest the recording setup for a clip from how many channels were recorded
 * together. Returns null whenever setups cannot be told apart by channel count,
 * so clips from two same-size setups always need the owner's choice.
 */
export function suggestSetup(recordedChannels:number|null|undefined,setups:{id:string;channelCount:number}[]):string|null {
  if(!recordedChannels||setups.some(s=>!s.channelCount))return null;
  const only=(count:number)=>{const same=setups.filter(s=>s.channelCount===count);return same.length===1?same[0].id:null;};
  if(setups.some(s=>s.channelCount===recordedChannels))return only(recordedChannels);
  // One channel can start late or be missing from a multichannel recording. A
  // lone clip matching no 1CH setup is not evidence of any particular setup.
  const larger=setups.map(s=>s.channelCount).filter(n=>n>recordedChannels);
  return recordedChannels>1&&larger.length?only(Math.min(...larger)):null;
}
