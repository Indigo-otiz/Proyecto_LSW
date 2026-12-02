import {inspect,types} from 'node:util';
import {createHmac,createSecretKey,hkdfSync,timingSafeEqual,type KeyObject} from 'node:crypto';

// Canonical lossless framing for the admitted JS-string domain. Each field is
// uint32-BE byte length followed by UTF-16LE code units, with no trim,
// normalization, terminator or fixed padding. Order is key ID, then secret.
function framedCredential(value:string):Buffer{
 const bytes=Buffer.from(value,'utf16le'),length=Buffer.alloc(4);
 length.writeUInt32BE(bytes.length);return Buffer.concat([length,bytes]);
}

// Private infrastructure container: the public configuration carries no keys.
export class AlpacaCredentials {
 readonly #keyId:string;
 readonly #secret:string;
 readonly #cursorKey:KeyObject;
 constructor(keyId:string,secret:string){
  this.#keyId=keyId;this.#secret=secret;
  // Both identities are IKM, not a short HMAC salt key: trailing zero bytes
  // cannot alias through HMAC's key-padding operation.
  const material=Buffer.concat([framedCredential(keyId),framedCredential(secret)]);
  this.#cursorKey=createSecretKey(Buffer.from(hkdfSync('sha256',material,Buffer.from('SIXSEVEN/alpaca-market-data/rest/cursor-key/2/salt','utf8'),Buffer.from('SIXSEVEN/alpaca-market-data/rest/cursor-key/2/framed-utf16le','utf8'),32)));
  material.fill(0);
  Object.freeze(this);
 }
 authenticate<T>(send:(headers:Readonly<Record<string,string>>)=>T):T{
  return send(Object.freeze({'APCA-API-KEY-ID':this.#keyId,'APCA-API-SECRET-KEY':this.#secret,'Accept':'application/json'}));
 }
 containsSensitiveText(value:unknown):boolean{
  const fragments=[this.#keyId,this.#secret,...[this.#keyId,this.#secret].filter(x=>x.length>=8).map(x=>x.slice(0,8))].filter(x=>x.length>0);
  const pending:unknown[]=[value],seen=new WeakSet<object>();
  try{
   while(pending.length){
    const item=pending.pop();
    // Only actual text can echo private textual material. Numeric/boolean/
    // null/undefined leaves never acquire text through coercion or JSON.
    if(typeof item==='string'){if(fragments.some(fragment=>item.includes(fragment)))return true;continue;}
    if(item===null||typeof item!=='object')continue;
    if(types.isProxy(item))return true;
    if(seen.has(item))continue;seen.add(item);
    const array=Array.isArray(item),prototype=Object.getPrototypeOf(item);
    if(!array&&prototype!==Object.prototype&&prototype!==null)return true;
    const descriptors=Object.getOwnPropertyDescriptors(item);
    for(const key of Reflect.ownKeys(descriptors)){
     if(typeof key!=='string')return true;
     const descriptor=descriptors[key]!;
     if(!Object.hasOwn(descriptor,'value'))return true;// Never invoke accessors.
     // Array indices/length are structural, not consumer/provider text keys.
     // Other keys here are unknown/dynamic; egress projects schema-owned keys
     // separately before delegating free values to this scanner.
     const structural=array&&(key==='length'||/^(?:0|[1-9]\d{0,9})$/.test(key)&&Number(key)<4294967295);
     if(!structural&&fragments.some(fragment=>key.includes(fragment)))return true;
     pending.push(descriptor.value);
    }
   }
   return false;
  }catch{return true;}// No message/cause/toString/serialization of thrown values.
 }
 containsSensitiveSerialization(value:unknown):boolean{
  // Historical private entry point retained for existing callers. Inspection
  // is structural, including safe query arrays and the owned public snapshot;
  // no JSON text, toJSON or toString participates in secret matching.
  return this.containsSensitiveText(value);
 }
 cursorMac(domain:'SCOPE'|'ENVELOPE',value:string):string{
  return createHmac('sha256',this.#cursorKey).update('SIXSEVEN/alpaca-market-data/cursor/2/'+domain+'\0','utf8').update(value,'utf8').digest('base64url');
 }
 matchesCursorMac(domain:'SCOPE'|'ENVELOPE',value:string,tag:string):boolean{
  if(!/^[A-Za-z0-9_-]{43}$/.test(tag))return false;
  const bytes=Buffer.from(tag,'base64url');
  if(bytes.length!==32||bytes.toString('base64url')!==tag)return false;
  return timingSafeEqual(bytes,Buffer.from(this.cursorMac(domain,value),'base64url'));
 }
 toJSON():string{return '[REDACTED]';}
 toString():string{return '[REDACTED]';}
 [inspect.custom]():string{return '[REDACTED]';}
}
