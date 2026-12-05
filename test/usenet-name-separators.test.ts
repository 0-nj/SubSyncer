import {describe,expect,it} from 'vitest';
import {sameName} from '../src/video-sync/sources.js';

describe('Usenet names with different word separators',()=>{
 it('matches the app\'s spaced name with AIOStreams\' dotted row (The Rainmaker S01E10)',()=>{
  expect(sameName('The.Rainmaker.S01E10.2160p.AMZN.WEB-DL.DDP5.1.H.265-NTb','The Rainmaker S01E10 2160p AMZN WEB-DL DDP5 1 H 265-NTb')).toBe(true);
  expect(sameName('The_Show_S01E01_1080p-GRP.mkv','The Show S01E01 1080p-GRP')).toBe(true);
 });
 it('still tells different releases apart',()=>{
  expect(sameName('The.Rainmaker.S01E10.2160p.AMZN.WEB-DL.DDP5.1.H.265-FLUX','The Rainmaker S01E10 2160p AMZN WEB-DL DDP5 1 H 265-NTb')).toBe(false);
  expect(sameName('The.Rainmaker.S01E10.2160p.AMZN.WEB-DL.DD+5.1.H.265-playWEB','The Rainmaker S01E10 2160p AMZN WEB-DL DD 5 1 H 265-playWEB')).toBe(false);
 });
 it('keeps exact names for two files with extensions',()=>{
  expect(sameName('The.Show.S01E01.mkv','The Show S01E01.mkv')).toBe(false);
  expect(sameName('The.Show.S01E01.mkv','The.Show.S01E01.mp4')).toBe(false);
  expect(sameName('dir/The.Show.S01E01.mkv','The.Show.S01E01.MKV')).toBe(true);
 });
});
