import {mockNetwork} from './mock-network.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchUpstreams } from '../src/upstream/fetch.js';

function mockFetch(responses: Record<string, unknown | Error>) {
  return vi.fn(async (url: string | URL) => {
    const key = String(url);
    const match = Object.keys(responses).find((k) => key.startsWith(k));
    const value = match ? responses[match] : undefined;
    if (value instanceof Error) throw value;
    if (value === undefined) return { ok: false, status: 404 } as Response;
    return { ok: true, status: 200, json: async () => value } as unknown as Response;
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const PATH = '/subtitles/movie/tt1.json';

describe('fetchUpstreams', () => {
  it('ignores malformed entries and bounds a large provider response',async()=>{
    mockNetwork(async()=>new Response(JSON.stringify({subtitles:[null,{id:'bad',url:'javascript:alert(1)',lang:'eng'},...Array.from({length:800},(_,i)=>({id:String(i),url:'https://cdn.example/'+i+'.srt',lang:'eng',movieReleaseName:'A'.repeat(4000)}))]})));
    const result=await fetchUpstreams(['https://bounded-provider.example'],PATH);
    expect(result.subtitles).toHaveLength(500);expect(result.failed).toEqual([]);expect(result.subtitles[0]!.releaseName!.length).toBeLessThanOrEqual(2048);
  });
  it('waits beyond six seconds and returns slow upstream rows in the first response', async () => {
    vi.useFakeTimers();
    mockNetwork( vi.fn(async (url: string) => {
      if (url.includes('slow')) await new Promise(r => setTimeout(r, 7000));
      return { ok: true, json: async () => ({ subtitles: [{id: url, url: url + '.srt', lang: 'eng'}] }) };
    }));
    let finished=false;
    const first=fetchUpstreams(['https://fast.example','https://slow.example'],PATH).then(r=>{finished=true;return r;});
    const concurrent=fetchUpstreams(['https://fast.example','https://slow.example'],PATH);
    await vi.advanceTimersByTimeAsync(6500);expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect((await first).subtitles).toHaveLength(2);expect((await concurrent).failed).toEqual([]);expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('bounds a stalled upstream while retaining completed results', async () => {
    vi.useFakeTimers();
    mockNetwork( async (url: string) => url.includes('slow') ? new Promise(() => {}) : {ok: true, json: async () => ({subtitles: [{id:'1',url:'https://cdn/1.srt',lang:'eng'}]})});
    const pending=fetchUpstreams(['https://fast.example','https://slow.example'],PATH,100);
    await vi.advanceTimersByTimeAsync(100);const result=await pending;
    expect(result.subtitles).toHaveLength(1);expect(result.failed).toEqual([{base:'https://slow.example',error:'Search timed out'}]);
  });

  it('merges results from several upstreams', async () => {
    mockNetwork( mockFetch({
      'https://a.example': { subtitles: [{ id: '1', url: 'https://cdn/a.srt', lang: 'eng' }] },
      'https://b.example': { subtitles: [{ id: '1', url: 'https://cdn/b.srt', lang: 'eng' }] },
    }));
    const r = await fetchUpstreams(['https://a.example', 'https://b.example'], PATH);
    expect(r.subtitles).toHaveLength(2);
    expect(r.ok).toHaveLength(2);
    expect(r.failed).toHaveLength(0);
  });

  it('namespaces ids so identical upstream ids do not collide', async () => {
    mockNetwork( mockFetch({
      'https://a.example': { subtitles: [{ id: 'x', url: 'https://cdn/a.srt', lang: 'eng' }] },
      'https://b.example': { subtitles: [{ id: 'x', url: 'https://cdn/b.srt', lang: 'eng' }] },
    }));
    const r = await fetchUpstreams(['https://a.example', 'https://b.example'], PATH);
    expect(new Set(r.subtitles.map((s) => s.id)).size).toBe(2);
    expect(r.subtitles.map((s) => s.upstream)).toEqual(['a', 'b']);
  });

  it('deduplicates the same file offered by both upstreams', async () => {
    mockNetwork( mockFetch({
      'https://a.example': { subtitles: [{ id: '1', url: 'https://cdn/same.srt', lang: 'eng' }] },
      'https://b.example': { subtitles: [{ id: '2', url: 'https://cdn/same.srt', lang: 'eng' }] },
    }));
    const r = await fetchUpstreams(['https://a.example', 'https://b.example'], PATH);
    expect(r.subtitles).toHaveLength(1);
  });

  it('degrades rather than empties when one upstream fails', async () => {
    mockNetwork( mockFetch({
      'https://a.example': { subtitles: [{ id: '1', url: 'https://cdn/a.srt', lang: 'eng' }] },
      'https://b.example': new Error('boom'),
    }));
    const r = await fetchUpstreams(['https://a.example', 'https://b.example'], PATH);
    expect(r.subtitles).toHaveLength(1);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]!.base).toBe('https://b.example');
  });

  it('reports an upstream that answers with an error status', async () => {
    mockNetwork( mockFetch({ 'https://a.example': undefined }));
    const r = await fetchUpstreams(['https://a.example'], PATH);
    expect(r.subtitles).toHaveLength(0);
    expect(r.failed[0]!.error).toBe('HTTP 404');
  });
});

describe('verification timeout guard', () => {
  it('falls back to the default when the timeout is missing or invalid', async () => {
    const { fetchAndInspect, DEFAULT_FETCH_OPTIONS } = await import('../src/verify/fetch.js');
    mockNetwork( vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => new TextEncoder().encode('1\n00:00:01,000 --> 00:00:02,000\nhi\n').buffer,
    })));
    // setTimeout(fn, undefined) fires immediately, which would abort every
    // request and make verification look instantaneous while doing nothing.
    const r = await fetchAndInspect('https://example.com/a.srt', {
      ...DEFAULT_FETCH_OPTIONS,
      timeoutMs: undefined as unknown as number,
    });
    expect(r.verification.ok).toBe(true);
  });
});

describe('OpenSubtitles field mapping', () => {
  it('maps subtitleFileName/movieReleaseName onto the standard fields', async () => {
    mockNetwork( mockFetch({
      'https://os.example': { subtitles: [{
        id: '42', url: 'https://cdn/os.srt', lang: 'fre',
        subtitleFileName: '[Crunchyroll] Demon Slayer S03E01 Sound Hashira Tengen Uzui.srt',
        movieReleaseName: 'Demon Slayer S03E01',
      }] },
    }));
    const r = await fetchUpstreams(['https://os.example'], PATH);
    expect(r.subtitles[0]?.fileName).toContain('Sound Hashira Tengen Uzui');
    expect(r.subtitles[0]?.releaseName).toBe('Demon Slayer S03E01');
  });

  it('does not overwrite a release name the upstream already provided', async () => {
    mockNetwork( mockFetch({
      'https://a.example': { subtitles: [{
        id: '1', url: 'https://cdn/a.srt', lang: 'eng',
        fileName: 'Real.Name.mkv', subtitleFileName: 'Ignored.srt',
      }] },
    }));
    const r = await fetchUpstreams(['https://a.example'], PATH);
    expect(r.subtitles[0]?.fileName).toBe('Real.Name.mkv');
  });
});
