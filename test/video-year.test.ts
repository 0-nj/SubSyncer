import {expect,it} from 'vitest';
import {filenameYearConflict,yearNote} from '../src/video-year.js';

it('flags a movie file named with another year, never a missing or nearby year',()=>{
 expect(filenameYearConflict('Digger.2020.1080p.WEB-DL.mkv','2026')).toBe(2020);
 expect(filenameYearConflict('Digger.2026.1080p.WEB-DL.mkv','2026')).toBeUndefined();
 expect(filenameYearConflict('Digger.2025.1080p.mkv','2026')).toBeUndefined();
 expect(filenameYearConflict('Digger.1080p.WEB.mkv','2026')).toBeUndefined();
 expect(filenameYearConflict('video_8823.mkv','2026')).toBeUndefined();
 expect(filenameYearConflict('1917.2019.2160p.mkv','2019')).toBeUndefined();
 expect(filenameYearConflict('Blade.Runner.2049.2017.1080p.mkv','2017')).toBeUndefined();
 expect(filenameYearConflict('Movie.2160p.x265.mkv','2001')).toBeUndefined();
 expect(filenameYearConflict(undefined,'2026')).toBeUndefined();
 expect(filenameYearConflict('Digger.2020.mkv',undefined)).toBeUndefined();
 expect(yearNote(2020,'en')).toContain('2020');expect(yearNote(2020,'ar')).toContain('2020');
});
