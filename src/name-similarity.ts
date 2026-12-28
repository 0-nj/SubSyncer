const norm=(s:string)=>s.toLowerCase().replace(/&amp;/g,'&').replace(/[^a-z0-9]+/g,' ').trim();
/** Dice coefficient over letter pairs, as SubSense matches show names. */
export function nameSimilarity(a:string,b:string):number {
 a=norm(a);b=norm(b);if(a===b)return 1;if(a.length<2||b.length<2)return 0;
 const pairs=(s:string)=>{const out=new Set<string>();for(let i=0;i<s.length-1;i++)out.add(s.slice(i,i+2));return out;};
 const x=pairs(a),y=pairs(b);let both=0;for(const p of x)if(y.has(p))both++;
 return 2*both/(x.size+y.size);
}
