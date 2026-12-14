import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {VideoTimingService} from '../src/video-sync/service.js';
import {loadConfig} from '../src/config.js';

const dirs:string[]=[];
afterEach(()=>{delete process.env.VOICE_GENDER;for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});

// 2026-12-14 (From S04E10): an AI job keeps the config of the list that offered it, whose answer deadline had long
// passed when the job ran; the voice read then searched for no file at all and the translation got no voice pitch.
it('searches for the video for voice pitch even when the offering list\'s deadline has passed',async()=>{
 process.env.VOICE_GENDER='true';
 const dir=mkdtempSync(join(tmpdir(),'voice-deadline-'));dirs.push(dir);
 const findFiles=vi.fn(async()=>[]);
 const service=new VideoTimingService({cacheDir:dir,waitMs:1000,backgroundSampling:false,findFiles});
 const config={...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'voice-key',playbackDeadlineAt:Date.now()-60_000};
 expect(await service.voiceTrack(config,{filename:'Show.S01E10.mkv',videoSize:5_000_000,videoHash:'0123456789abcdef'},'series','tt1:1:10')).toBeNull();
 expect(findFiles).toHaveBeenCalled();
 expect((findFiles.mock.calls[0] as unknown[])[0]).not.toHaveProperty('playbackDeadlineAt');
});
