import {test,expect} from 'vitest';
import {configureAssets} from '../src/configure.js';
test('add-on links in any layout',()=>{
 const js=configureAssets({} as any).js;
 const src=js.slice(js.indexOf('function addonLinks'),js.indexOf('// On leaving the box'));
 const addonLinks=new Function(src+'return addonLinks;')();
 const A='https://aio.example/stremio/abc/eyJ9/manifest.json',B='https://torrentio.strem.fun/qualityfilter=4k/manifest.json',C='stremio://comet.example/xyz/manifest.json';
 const want=[A,B,'https://comet.example/xyz/manifest.json'];
 for(const pasted of [[A,B,C].join('\n'),[A,B,C].join(' '),[A,B,C].join(', '),A+B+C,A+'  \n\n '+B+C,'  '+A+' '+B+'\n'+C+'\n'])expect(addonLinks(pasted)).toEqual(want);
 expect(addonLinks(A+A)).toEqual([A]);
 expect(addonLinks('')).toEqual([]);
});
test('the setup page script still parses',()=>{expect(()=>new Function(configureAssets({} as any).js)).not.toThrow();});
