import {z} from 'zod';
import {CurrencySchema,PositiveNumberSchema,PositiveSafeIntegerSchema,UnderlyingSymbolSchema,UuidSchema,available,unavailable} from '../../common/index.js';
import {ExerciseStyleSchema,OptionTypeSchema} from '../../quant/index.js';
import type {NormalizedOption} from '../quotes.js';
import {buildPremium,buildQuoteFields,PremiumSelectionSchema,readQuote,type Envelope} from './envelope.js';
import type {IssueLog} from './issues.js';
import {field,instant,join,measure,parse,record} from './reader.js';
import {readGreeks,readIv} from './units.js';
export const OPTION_KEYS=['contractId','underlyingSymbol','currency','optionType','exerciseStyle','strike','expirationAt','multiplier','nativeSymbol','quote','premiumSelection','iv','greeks'] as const;
const NativeSymbolSchema=z.string().min(1).max(255);
// Reads one option payload into NormalizedOption. Any present-but-invalid field is logged and the caller rejects the whole contract.
export function readOption(log:IssueLog,value:unknown,path:string,env:Envelope):NormalizedOption|undefined{
const r=record(log,value,path,OPTION_KEYS);
if(!r)return undefined;
const contractId=parse(log,UuidSchema,field(log,r,path,'contractId',true),join(path,'contractId'));
const symbol=parse(log,UnderlyingSymbolSchema,field(log,r,path,'underlyingSymbol',true),join(path,'underlyingSymbol'));
if(symbol!==undefined&&symbol!==env.underlyingSymbol)log.add(join(path,'underlyingSymbol'),'INCONSISTENT_UNDERLYING');
const rawCurrency=field(log,r,path,'currency',true);
let currency:z.infer<typeof CurrencySchema>|undefined;
if(typeof rawCurrency==='string'&&rawCurrency!==env.currency)log.add(join(path,'currency'),'INCONSISTENT_CURRENCY');
else currency=parse(log,CurrencySchema,rawCurrency,join(path,'currency'));
const optionType=parse(log,OptionTypeSchema,field(log,r,path,'optionType',true),join(path,'optionType'));
const exerciseStyle=parse(log,ExerciseStyleSchema,field(log,r,path,'exerciseStyle',true),join(path,'exerciseStyle'));
const rawStrike=field(log,r,path,'strike',true);
const strike=rawStrike===undefined?undefined:measure(log,rawStrike,join(path,'strike'),['USD'],PositiveNumberSchema)?.value;
const expirationAt=instant(log,field(log,r,path,'expirationAt',true),join(path,'expirationAt'));
const multiplier=parse(log,PositiveSafeIntegerSchema,field(log,r,path,'multiplier',true),join(path,'multiplier'));
const rawNative=field(log,r,path,'nativeSymbol',false);
const nativeSymbol=rawNative===undefined?undefined:parse(log,NativeSymbolSchema,rawNative,join(path,'nativeSymbol'));
const rawQuote=field(log,r,path,'quote',true);
const quote=rawQuote===undefined?undefined:readQuote(log,rawQuote,join(path,'quote'),env);
const rawSelection=field(log,r,path,'premiumSelection',false);
const selection=rawSelection===undefined?undefined:parse(log,PremiumSelectionSchema,rawSelection,join(path,'premiumSelection'));
const rawIv=field(log,r,path,'iv',false);
const iv=rawIv===undefined?undefined:readIv(log,rawIv,join(path,'iv'));
const rawGreeks=field(log,r,path,'greeks',false);
const greeks=rawGreeks===undefined?undefined:readGreeks(log,rawGreeks,join(path,'greeks'));
if(!log.ok||contractId===undefined||symbol===undefined||currency===undefined||optionType===undefined||exerciseStyle===undefined||strike===undefined||expirationAt===undefined||multiplier===undefined||quote===undefined)return undefined;
const fields=buildQuoteFields(env,quote);
return {
contract:{contractId,underlyingSymbol:symbol,optionType,exerciseStyle,strike,expirationAt,multiplier,currency},
nativeReference:nativeSymbol===undefined?unavailable('NOT_PROVIDED'):available({brokerId:env.provider,providerSymbol:nativeSymbol}),
quote:{...fields,marketPremiumPerUnit:buildPremium(env,quote,selection,fields)},
volatilityAnnual:iv===undefined?unavailable('NOT_PROVIDED'):available(iv),
greeks:greeks===undefined?unavailable('NOT_PROVIDED'):available(greeks)
};
}
