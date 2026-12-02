import {afterEach,expect,it,vi} from 'vitest';
import {PlaybackHints} from '../src/video-sync/context.js';
afterEach(()=>vi.useRealTimers());
it('uses late filename and size even when the player never supplies a hash',async()=>{
 const hints=new PlaybackHints(),key='one|movie|tt1',first=hints.observe(key,{},100);
 await hints.observe(key,{filename:'Theatrical.mkv',videoSize:123},0);
 expect(await first).toEqual({filename:'Theatrical.mkv',videoSize:123});
});
it('keeps conflicting file hints out of waiting requests and other installations',async()=>{
 vi.useFakeTimers();const hints=new PlaybackHints();
 const first=hints.observe('one|movie|tt1',{videoSize:123},100);
 await hints.observe('one|movie|tt1',{filename:'Other.mkv',videoSize:456,videoHash:'0123456789abcdef'},0);
 await hints.observe('two|movie|tt1',{filename:'Wanted.mkv',videoSize:123},0);
 await vi.advanceTimersByTimeAsync(100);expect(await first).toEqual({videoSize:123});
 expect(await hints.observe('one|movie|tt1',{filename:'Wanted.mkv',videoSize:123},0)).not.toHaveProperty('videoHash');
});
it('expires filename-only hints instead of attaching an earlier playback indefinitely',async()=>{
 vi.useFakeTimers();const hints=new PlaybackHints();await hints.observe('one',{filename:'Old.mkv',videoSize:123},0);
 vi.advanceTimersByTime(10001);expect(await hints.observe('one',{},0)).toEqual({});
});
