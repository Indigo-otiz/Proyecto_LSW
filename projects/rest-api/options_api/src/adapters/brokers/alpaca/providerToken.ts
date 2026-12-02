// Validates transport representability only. Never inspects the provider token's structure.
export function isProviderToken(value:unknown):value is string{
 if(typeof value!=='string'||value.length===0||value.length>2048)return false;
 for(let i=0;i<value.length;i++){
  const code=value.charCodeAt(i);
  if(code>=0xd800&&code<=0xdbff){const low=value.charCodeAt(++i);if(!(low>=0xdc00&&low<=0xdfff))return false;}
  else if(code>=0xdc00&&code<=0xdfff)return false;
 }
 return true;
}
