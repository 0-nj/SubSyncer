import {vi,afterEach} from 'vitest';
import * as outbound from '../src/public-fetch.js';
/** Mock the application's outbound boundary as well as fixed provider fetches. */
export function mockNetwork(implementation:unknown){
 vi.stubGlobal('fetch',implementation);
 vi.spyOn(outbound,'remoteFetch').mockImplementation((url,init)=>globalThis.fetch(url,init));
}
afterEach(()=>vi.restoreAllMocks());
