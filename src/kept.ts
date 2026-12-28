/**
 * A pure function of one short line, with its answers kept: a subtitle is cleaned two or three times per request (check,
 * list, pick) and every rule asks the same questions of the same lines. Long texts are not kept; a full store starts over.
 */
export function kept<T>(make:(text:string)=>T,max=20_000,longest=300):(text:string)=>T {
  const store=new Map<string,T>();
  return text=>{
    if(text.length>longest)return make(text);
    if(store.has(text))return store.get(text)!;
    const value=make(text);
    if(store.size>=max)store.clear();
    store.set(text,value);
    return value;
  };
}
