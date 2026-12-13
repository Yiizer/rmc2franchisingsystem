// Pure helper (no imports) so the MOA importer script can load it on its own.
const unescapeXml=(s:string)=>s.replace(/&(?:amp|lt|gt|quot|apos);/g,t=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"}[t]||t));
// Same XML-1.0 invalid-character strip as stripInvalidXml in documents.ts (kept inline because this file has no imports).
const escapeXml=(s:string)=>s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
/** Paragraph text, joined across runs. */
export function paragraphText(xml:string):string { return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m=>unescapeXml(m[1])).join(''); }
/**
 * Replaces the first match of `pattern` in one paragraph's text, even when Word split it across runs. The replacement goes
 * into the run where the match starts; the rest of the match is cut from the other runs. Formatting is never touched.
 * Returns the paragraph unchanged when nothing matches.
 */
export function replaceInParagraph(xml:string,pattern:RegExp,replacement:string):string {
  const matches=[...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)];
  const texts=matches.map(m=>unescapeXml(m[1]));
  const found=new RegExp(pattern.source,pattern.flags.replace(/[gy]/g,'')).exec(texts.join(''));
  if(!found)return xml;
  const start=found.index,end=start+found[0].length;let offset=0;
  for(let i=0;i<texts.length;i++){const length=texts[i].length,lo=Math.max(0,start-offset),hi=Math.min(length,end-offset);if(hi>lo)texts[i]=texts[i].slice(0,lo)+(start>=offset&&start<offset+length?replacement:'')+texts[i].slice(hi);offset+=length;}
  let index=0;return xml.replace(/(<w:t(?:\s[^>]*)?>)([\s\S]*?)(<\/w:t>)/g,(_whole,open,_text,close)=>{const text=escapeXml(texts[index++]);return (/xml:space=/.test(open)?open:open.replace(/<w:t/,'<w:t xml:space="preserve"')) + text + close;});
}
