import {expect,it} from 'vitest';
import {videoTimingDeadline} from '../src/playback-budget.js';

it('gives video analysis unused search time while reserving enough verification time',()=>{
 const start=100000,responseDeadline=start+22000;
 expect(videoTimingDeadline(responseDeadline,4,start+1000)).toBe(start+16500);
 expect(videoTimingDeadline(responseDeadline,8,start+1000)).toBe(start+14500);
 expect(videoTimingDeadline(responseDeadline,12,start+1000)).toBe(start+12500);
 // An early search leaves more time to wait for video than a slow one.
 expect(videoTimingDeadline(responseDeadline,8,start+1000)-(start+1000)).toBe(13500);
 expect(videoTimingDeadline(responseDeadline,8,start+7000)-(start+7000)).toBe(7500);
 expect(videoTimingDeadline(responseDeadline,8,start+17000)).toBe(start+17000);
});
