import {afterEach,expect,it} from 'vitest';
import {buildManifest} from '../src/manifest.js';

afterEach(()=>{delete process.env.STREMIO_ADDONS_SIGNATURE;});
it('adds the stremio-addons.net claim to the main manifest only, when configured',()=>{
 expect(buildManifest({name:'SubSyncer'})).not.toHaveProperty('stremioAddonsConfig');
 process.env.STREMIO_ADDONS_SIGNATURE='eyJhbGciOiJkaXIiLCJlbmMiOiJBMTI4Q0JDLUhTMjU2In0..abc.def-ghi_jkl.mno';
 expect(buildManifest({name:'SubSyncer'}).stremioAddonsConfig).toEqual({issuer:'https://stremio-addons.net',signature:process.env.STREMIO_ADDONS_SIGNATURE});
 expect(buildManifest({name:'SubSyncer',rank:1})).not.toHaveProperty('stremioAddonsConfig');
 process.env.STREMIO_ADDONS_SIGNATURE='not valid <script>';
 expect(buildManifest({name:'SubSyncer'})).not.toHaveProperty('stremioAddonsConfig');
});
