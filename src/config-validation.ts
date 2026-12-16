/** Preferences do not change provider credentials or connection validation. */
export function connectionSettings(config:object):string {
 const values=config as Record<string,unknown>;
 const preferences=new Set(['filterHearingImpaired','convertAss','dualLanguage','secondaryLanguage','aiArabicDialect','aiShowCard','aiThinking','dualLayout','hideProviderAi','streamWrapper','maxResults','preferSynced','resultFormat','resultLocale','arabicPunctuation','arabicDiacritics','arabicNumerals','fixOcr','fixUppercase','demoteForced','verify','autoShift','removeHearingImpaired','removeCredits','relabel','dropMismatches','fixOverlaps']);
 return JSON.stringify(Object.fromEntries(Object.keys(config).filter(key=>{
  const value=values[key];return !preferences.has(key)&&value!==undefined&&value!==''&&!(Array.isArray(value)&&value.length===0);
 }).sort().map(key=>[key,values[key]])));
}

/** Saving removals or disabling AI makes no new connection to validate. */
export function requiresConnectionValidation(previous:object,next:object):boolean {
 const before=JSON.parse(connectionSettings(previous)) as Record<string,unknown>;
 const after=JSON.parse(connectionSettings(next)) as Record<string,unknown>;
 for(const [key,value]of Object.entries(after)) {
  // Inactive AI details are stored for later. Enabling AI validates them then.
  if(key.startsWith('ai')&&!after.aiEnabled)continue;
  const old=before[key];
  if(Array.isArray(value)&&Array.isArray(old)) {
   if(value.some(item=>!old.includes(item)))return true;
  }else if(JSON.stringify(value)!==JSON.stringify(old))return true;
 }
 return false;
}
