import {describe,expect,it} from 'vitest';
import {buildRules,scoreStreams,rankOrder,parseExpression,languageName} from '../src/stream-rank.js';
import type {StreamFacts} from '../src/stream-format.js';

const facts=(p:Partial<StreamFacts>):StreamFacts=>({visualTags:[],audioTags:[],audioChannels:[],languages:[],subtitles:[],subtitleTracks:[],...p});
const regexes=[
 {name:'Remux T1',pattern:'/^(?=.*remux)(?=.*\\b(FraMeSToR|BMF)\\b).*/i',score:0},
 {name:'LQ',pattern:'/\\b(YTS|RARBG)\\b/i',score:0},
 {name:'BW',pattern:'/\\bB&W\\b/i',score:0},
];
const expressions=[
 {expression:"/*#Radarr*/ /*Remux T1*/ queryType=='movie' ? regexMatched(streams, 'Remux T1') : []",score:1950,enabled:true},
 {expression:"/*4K*/ isAnime ? [] : resolution(streams, '2160p')",score:100,enabled:true},
 {expression:"/*DD+ ATMOS*/ isAnime ? [] : negate(audioTag(streams, 'TrueHD'), audioTag(audioTag(streams, 'DD+'), 'Atmos'))",score:3000,enabled:true},
 {expression:"/*ATMOS*/ negate(rseMatched(streams, 'DD+ ATMOS'), audioTag(streams, 'Atmos'))",score:300,enabled:true},
 {expression:"/*Web*/ quality(streams, 'WEBDL')",score:10,enabled:true},
 {expression:"/*LQ*/ merge(regexMatched(streams, 'LQ'), releaseGroup(streams, 'E'))",score:-10000,enabled:true},
 {expression:"/*No group*/ negate(releaseGroup(streams), streams)",score:-1,enabled:true},
 {expression:"/*B&W*/ queryType=='series' and not (title == 'Game of Thrones' and season == 5 and episode == 2) ? regexMatched(streams, 'BW') : []",score:-10000,enabled:true},
 {expression:"/*Off*/ streams",score:99999,enabled:false},
 {expression:"/*Unknown*/ futureThing(streams)",score:5000,enabled:true},
];

describe('stream ranking (Vidhin05 expressions)',()=>{
 const rules=buildRules(expressions,regexes)!;
 it('reads the expression syntax and skips disabled rules',()=>{
  expect(rules.rules.map(r=>r.name)).not.toContain('Off');
  expect(()=>parseExpression("queryType=='series' and not (title == 'X' or season == 5) ? regexMatched(streams, 'A', 'B') : []")).not.toThrow();
  expect(languageName('en')).toBe('English');
 });
 it('adds every matching rule, applies negate/rseMatched, and an unknown function counts for nothing',()=>{
  const list=[
   facts({filename:'Film.2024.1080p.WEBRip.x265-RARBG.mkv',resolution:'1080p',releaseGroup:'RARBG'}),
   facts({filename:'Film.2024.2160p.BluRay.REMUX.TrueHD.Atmos-FraMeSToR.mkv',resolution:'2160p',quality:'BluRay REMUX',audioTags:['TrueHD','Atmos'],releaseGroup:'FraMeSToR'}),
   facts({filename:'Film.2024.2160p.WEB-DL.DDP5.1.Atmos-FLUX.mkv',resolution:'2160p',quality:'WEB-DL',audioTags:['DD+','Atmos'],releaseGroup:'FLUX'}),
   facts({filename:'Film 2024 720p',resolution:'720p'}),
  ];
  const s=scoreStreams(rules,list,{queryType:'movie',isAnime:false});
  expect(s).toEqual([-10000,1950+100+300,100+3000+10,-1]);
  expect(rankOrder(s,30)).toEqual([2,1,3,0]);
  expect(rankOrder(s,2)).toEqual([2,1]);
 });
 it('keeps the addon order between equal scores; title/season/episode conditions apply',()=>{
  expect(rankOrder([0,5,0,5],0)).toEqual([1,3,0,2]);
  const bw=[facts({filename:'Show.S05E02.B&W.1080p-GRP',releaseGroup:'GRP'})];
  expect(scoreStreams(rules,bw,{queryType:'series',isAnime:false,title:'Game of Thrones',season:5,episode:2})).toEqual([0]);
  expect(scoreStreams(rules,bw,{queryType:'series',isAnime:false,title:'Game of Thrones',season:5,episode:3})).toEqual([-10000]);
 });
 it('refuses files that are not rule lists',()=>{
  expect(buildRules({},[])).toBeNull();
  expect(buildRules([{expression:'((',score:1,enabled:true}],[])).toBeNull();
 });
});
