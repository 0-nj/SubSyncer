import {describe,it,expect} from 'vitest';
import {problemOf,nextPacificMidnight,saudiTime,providerProblemSubtitle} from '../src/ai/provider-problem.js';

describe('AI key problems shown to the viewer',()=>{
 it('names the problem from the provider status',()=>{
  expect([problemOf(429,true),problemOf(429),problemOf(503),problemOf(402),problemOf(401),problemOf(400)]).toEqual(['quota-day','quota','busy','credit','key',undefined]);
 });
 it('finds Google\'s next daily reset and tells it in Saudi time',()=>{
  // 30 Oct 2026 22:30 UTC = 15:30 in Los Angeles (PDT): the reset is 31 Oct 00:00 PDT = 07:00 UTC = 10:00 in Riyadh
  const reset=nextPacificMidnight(Date.UTC(2026,9,30,22,30));
  expect(new Date(reset).toISOString()).toBe('2026-10-31T07:00:00.000Z');
  expect(saudiTime(reset,'en')).toBe('10:00 AM');
  // in winter (PST) the same reset is 08:00 UTC = 11:00 in Riyadh
  expect(new Date(nextPacificMidnight(Date.UTC(2026,11,15,12))).toISOString()).toBe('2026-12-16T08:00:00.000Z');
 });
 it('writes one full-length cue in the install\'s language',()=>{
  const reset=Date.now()+3600_000;
  const ar=providerProblemSubtitle('ar','quota-day','gemini',reset),en=providerProblemSubtitle('en','busy','gemini');
  expect(ar).toMatch(/^1\n00:00:00,000 --> 04:00:00,000\nمفتاح Gemini وصل إلى حدّه اليومي لدى Google\n.*بتوقيت السعودية/);
  expect(en).toContain("Google's AI servers are busy right now");
  expect(providerProblemSubtitle('en','credit','openrouter')).toContain('Your OpenRouter account has no credit left');
 });
});
