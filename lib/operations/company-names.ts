// Name normalization shared by the client rules and the organization list. Pure and client-safe.
export function normalizeClient(value:string=''){
  const result=value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/&/g,' and ').replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
  return /^(?:na|none|unknown|notprovided|notsupplied|unconfirmed)$/.test(result.replaceAll(' ',''))?'':result;
}
/** Company key: normalized, with the usual suffix spellings unified (corp, inc, co). */
export function companyName(value:string=''){return normalizeClient(value).replace(/\bcorp\b/g,'corporation').replace(/\binc\b/g,'incorporated').replace(/\bco\b/g,'company');}
