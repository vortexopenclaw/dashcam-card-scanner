// SPDX-License-Identifier: AGPL-3.0-only
type Clip={folder:string;localName?:string;recordedAt?:number|null;savedAt?:number|null;video?:{durationSeconds?:number}|null};
/**
 * Vantrue Always On Video (AOV) plays at 30 fps and shares its filename letter
 * with collision clips. It is recognizable because recording it takes much
 * longer than playing it, even when an impact adds a normal-speed ending.
 * `recordedAt` is camera wall-clock time from the filename; `savedAt` is Unix
 * time. The upper limit is 2 seconds per frame, so changed file dates and
 * time-zone mismatches stay unrecognized.
 */
export function isAlwaysOnVideo(clip:Clip):boolean {
  const playback=clip.video?.durationSeconds;
  if(clip.folder!=='Parking'||!/^\d{8}_\d{6}_\d{5}_[ET]_A\.mp4$/i.test(clip.localName||'')||clip.recordedAt==null||clip.savedAt==null||!playback||!(playback>0))return false;
  const w=new Date(clip.recordedAt*1000);
  const started=new Date(w.getUTCFullYear(),w.getUTCMonth(),w.getUTCDate(),w.getUTCHours(),w.getUTCMinutes(),w.getUTCSeconds()).getTime()/1000;
  const recorded=clip.savedAt-started;
  return recorded>=playback+30&&recorded<=playback*60+10;
}
