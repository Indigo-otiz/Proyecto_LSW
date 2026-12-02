import { PricingRequestSchema, type PricingRequest } from '@sixseven/contracts/quant';

/** V-BSG-1.1: literal constants transferred from approved design D7/D8.
 * Oracle: Python 3.12.14 Decimal(110), integral-series normal and independent
 * high-precision price differences. Rescued products use Decimal(110/120),
 * phi40 and a 76-term Mills-tail series fixed in the audit.
 * Tests never run Python or obtain expected values from the implementation.
 */
export const metricNames = ['delta','gamma','thetaPerDay','vegaPerPercentagePoint','rhoPerPercentagePoint'] as const;
export type Metric = typeof metricNames[number];
export type Parameters = {S:number;K:number;T:number;r:number;q:number;sigma:number};
export const greekReferences = [
 {id:'G-ATM',type:'CALL',S:100,K:100,T:1,r:.05,q:0,sigma:.20,expected:{delta:.6368306511756190712232600,gamma:.01876201734584689391870849,thetaPerDay:-.01757267820941971452267243,vegaPerPercentagePoint:.3752403469169378783741699,rhoPerPercentagePoint:.5323248154537634034067476}},
 {id:'G-ATM',type:'PUT',S:100,K:100,T:1,r:.05,q:0,sigma:.20,expected:{delta:-.3631693488243809287767400,gamma:.01876201734584689391870849,thetaPerDay:-.004542138147766097959776193,vegaPerPercentagePoint:.3752403469169378783741699,rhoPerPercentagePoint:-.4189046090469506056846777}},
 {id:'G-Q',type:'CALL',S:100,K:100,T:1,r:.05,q:.02,sigma:.20,expected:{delta:.5868511461347639931374812,gamma:.01895057875500871451459515,thetaPerDay:-.01394333949040639042498745,vegaPerPercentagePoint:.3790115751001742902919029,rhoPerPercentagePoint:.4945810910532235176952706}},
 {id:'G-Q',type:'PUT',S:100,K:100,T:1,r:.05,q:.02,sigma:.20,expected:{delta:-.3933475271719913090833329,gamma:.01895057875500871451459515,thetaPerDay:-.006283751063310337161931292,vegaPerPercentagePoint:.3790115751001742902919029,rhoPerPercentagePoint:-.4566483334474904913961547}},
 {id:'G-ITM',type:'CALL',S:120,K:100,T:1,r:.05,q:.02,sigma:.20,expected:{delta:.8599308353960126526226400,gamma:.008298681058326991907571118,thetaPerDay:-.01173346293217747308758209,vegaPerPercentagePoint:.2390020144798173669380482,rhoPerPercentagePoint:.7913055660794068747762637}},
 {id:'G-ITM',type:'PUT',S:120,K:100,T:1,r:.05,q:.02,sigma:.20,expected:{delta:-.1202678379107426495981741,gamma:.008298681058326991907571118,thetaPerDay:-.005148064831992932484493949,vegaPerPercentagePoint:.2390020144798173669380482,rhoPerPercentagePoint:-.1599238584213071343151616}},
 {id:'G-OTM',type:'CALL',S:80,K:100,T:1,r:.05,q:.02,sigma:.20,expected:{delta:.1894944384438026285224468,gamma:.01680194084990348808658210,thetaPerDay:-.006928485684824861984491305,vegaPerPercentagePoint:.2150648428787646475082509,rhoPerPercentagePoint:.1362879895367024709785464}},
 {id:'G-OTM',type:'PUT',S:80,K:100,T:1,r:.05,q:.02,sigma:.20,expected:{delta:-.7907042348629526736983673,gamma:.01680194084990348808658210,thetaPerDay:.001805293069182703938532871,vegaPerPercentagePoint:.2150648428787646475082509,rhoPerPercentagePoint:-.8149414349640115381128789}},
 {id:'G-NEG-R',type:'CALL',S:100,K:100,T:1,r:-.01,q:.02,sigma:.20,expected:{delta:.4705553456232839773630772,gamma:.01952770979914192259257928,thetaPerDay:-.007011245276131599866948524,vegaPerPercentagePoint:.3905541959828384518515856,rhoPerPercentagePoint:.4053267427937826123534904}},
 {id:'G-NEG-R',type:'PUT',S:100,K:100,T:1,r:-.01,q:.02,sigma:.20,expected:{delta:-.5096433276834713248577369,gamma:.01952770979914192259257928,thetaPerDay:-.01514945764242660989978084,vegaPerPercentagePoint:.3905541959828384518515856,rhoPerPercentagePoint:-.6047234242903854451886751}},
 {id:'G-DEEP',type:'CALL',S:20,K:100,T:1,r:.05,q:.02,sigma:.20,expected:{delta:3.102383487440599809335014e-15,gamma:6.143907659632935457002654e-15,thetaPerDay:-1.395544823423671011641391e-16,vegaPerPercentagePoint:4.915126127706348365602123e-15,rhoPerPercentagePoint:6.054156345753496385247078e-16}},
 {id:'G-DEEP',type:'PUT',S:20,K:100,T:1,r:.05,q:.02,sigma:.20,expected:{delta:-.9801986733067521998373267,gamma:6.143907659632935457002654e-15,thetaPerDay:.01195634973474196434844588,vegaPerPercentagePoint:4.915126127706348365602123e-15,rhoPerPercentagePoint:-.9512294245007134036757907}},
 {id:'G-SMALL-SIGMA',type:'CALL',S:100,K:100,T:1,r:0,q:0,sigma:1e-6,expected:{delta:.5000001994711402007080277,gamma:3989.422804013828101548959,thetaPerDay:-5.464962745224422056916382e-8,vegaPerPercentagePoint:.3989422804013828101548959,rhoPerPercentagePoint:.4999998005288597992919723}},
 {id:'G-SMALL-SIGMA',type:'PUT',S:100,K:100,T:1,r:0,q:0,sigma:1e-6,expected:{delta:-.4999998005288597992919723,gamma:3989.422804013828101548959,thetaPerDay:-5.464962745224422056916382e-8,vegaPerPercentagePoint:.3989422804013828101548959,rhoPerPercentagePoint:-.5000001994711402007080277}},
 {id:'G-SECOND',type:'CALL',S:100,K:100,T:1/31_536_000,r:0,q:0,sigma:.20,expected:{delta:.5000071040623153928285117,gamma:112.0168545772740161141598,thetaPerDay:-61.37909839850631019953961,vegaPerPercentagePoint:.00007104062314641934050872640,rhoPerPercentagePoint:1.585467072354403244455506e-8}},
 {id:'G-SECOND',type:'PUT',S:100,K:100,T:1/31_536_000,r:0,q:0,sigma:.20,expected:{delta:-.4999928959376846071714883,gamma:112.0168545772740161141598,thetaPerDay:-61.37909839850631019953961,vegaPerPercentagePoint:.00007104062314641934050872640,rhoPerPercentagePoint:-1.585512126022055405975747e-8}},
 {id:'G-POS-THETA',type:'CALL',S:50,K:100,T:1,r:.05,q:0,sigma:.20,expected:{delta:.0009174326039451516300735863,gamma:.0003110898644849086664965206,thetaPerDay:-.00004857014755189815472211383,vegaPerPercentagePoint:.001555449322424543332482603,rhoPerPercentagePoint:.0004347221264394786297491029}},
 {id:'G-POS-THETA',type:'PUT',S:50,K:100,T:1,r:.05,q:0,sigma:.20,expected:{delta:-.9990825673960548483699264,gamma:.0003110898644849086664965206,thetaPerDay:.01298196991410171840817412,vegaPerPercentagePoint:.001555449322424543332482603,rhoPerPercentagePoint:-.9507947023742745304616762}}
] as const;
export const base:Parameters = {S:100,K:100,T:1,r:.05,q:0,sigma:.20};
export const units = {delta:'PER_UNIT_SPOT',gamma:'PER_CURRENCY',thetaPerDay:'CURRENCY_PER_CALENDAR_DAY',vegaPerPercentagePoint:'CURRENCY_PER_0_01_IV',rhoPerPercentagePoint:'CURRENCY_PER_0_01_RATE'} as const;
export const pdfReferences = [
 {x:0,expected:.3989422804014326779399461,abs:2e-15,rel:0},
 {x:1,expected:.2419707245191433497978302,abs:2e-15,rel:0},
 {x:-1,expected:.2419707245191433497978302,abs:2e-15,rel:0},
 {x:8,expected:5.052271083536892287950184e-15,abs:0,rel:1e-12},
 {x:-8,expected:5.052271083536892287950184e-15,abs:0,rel:1e-12},
 {x:40,expected:0,abs:0,rel:0},{x:-40,expected:0,abs:0,rel:0},
] as const;
export const logPdf40 = -800.9189385332046727417803297364044428431;
export const logCdfMinus40 = -804.6084420137537881666068329186099361906;
export const zeroCall = {S:100,K:100,T:1,r:.05,q:.02,sigma:0} as const;
export const zeroPut = {...zeroCall,S:80};
export const zeroCallExpected = {delta:.9801986733067553022208141,gamma:0,thetaPerDay:-.007659588427096053263056160,vegaPerPercentagePoint:0,rhoPerPercentagePoint:.9512294245007140090914253};
export const zeroPutExpected = {delta:-.9801986733067553022208141,gamma:0,thetaPerDay:.008733778754007565923024175,vegaPerPercentagePoint:0,rhoPerPercentagePoint:-.9512294245007140090914253};
export const ties = [
 {id:'Z-ATM',S:100,K:100,T:1,r:0,q:0,sigma:0,callTheta:0,putTheta:0,vega:.3989422804014326779399461},
 {id:'Z-ATM-CARRY-HIGH',S:1,K:Math.E,T:1,r:1,q:0,sigma:0,callTheta:0,putTheta:.0027397260273972602739726027397260274,vega:.003989422804014326779399461},
 {id:'Z-ATM-CARRY-LOW',S:Math.E,K:1,T:1,r:0,q:1,sigma:0,callTheta:.0027397260273972602739726027397260274,putTheta:0,vega:.003989422804014326779399461},
 {id:'Z-ATM-RATE',S:100,K:100,T:1,r:.02,q:.02,sigma:0,callTheta:0,putTheta:0},
] as const;
export const classificationReferences = [
 {S:1+2**-52,K:1,r:0,q:0,sign:1},{S:1-2**-53,K:1,r:0,q:0,sign:-1},
 {S:100+2**-46,K:100,r:0,q:0,sign:1},{S:100-2**-46,K:100,r:0,q:0,sign:-1},
 {S:2,K:1,r:1000,q:1000,sign:1},{S:1,K:1,r:0,q:0,sign:0},
] as const;
export const rescued = [
 {id:'U-GAMMA',S:1e-300,K:1e-300,T:1,r:0,q:0,sigma:80,gamma:1.82908781354787897342137150042e-50,theta:0,vega:0,rhoCall:0,rhoPut:-1e-302},
 {id:'U-BIG',S:1e300,K:1e300,T:1,r:0,q:0,sigma:80,gamma:0,theta:-1.60358383653512677121873665790e-49,vega:1.46327025083830317873709720034e-50,rhoCall:3.6558935409150297037489858026882837e-52,rhoPut:-1e298},
] as const;
export const individualOverflow = {S:1e-300,K:1e-300,T:1,r:0,q:0,sigma:1e-100};
export const overflowExpected = {delta:.5,vega:3.989422804014326779399461e-303,rho:5e-303};
export const commonRanges = [
 {id:'X-EXP',...base,r:-1000,q:0},{id:'X-EXP-ZERO',...base,r:-1000,q:0,sigma:0},
 {id:'X-W',...base,T:1/31_536_000,r:0,q:0,sigma:Number.MIN_VALUE},
] as const;
export const tailUnderflow = {...base,S:1e-10,r:0,q:0};
export const propertyGrid = {spots:[50,80,100,120,150],rates:[-.01,0,.05],yields:[0,.02],sigmas:[.20,.60],times:[1/365,1],strike:100} as const;
export const finiteDifferenceSteps = {spot:.01,sigma:1e-4,rate:1e-4,timeSeconds:864,timeYears:1/36500} as const;
export const privateExceptionText = 'PRIVATE_GREEKS_TEST';
// Date construction only, never calculation of financial expected values.
export function rawRequest(p:Parameters=base,type:'CALL'|'PUT'='CALL') {
 const expirationAt=p.T===0?'2026-01-01T00:00:00Z':p.T===1?'2027-01-01T00:00:00Z'
  :p.T===1/365?'2026-01-02T00:00:00Z':'2026-01-01T00:00:01Z';
 return {modelId:'BLACK_SCHOLES',contractVersion:'1.0.0',valuation:{
  inputId:'10000000-0000-4000-8000-000000000001',
  contract:{contractId:type==='CALL'?'10000000-0000-4000-8000-000000000002':'10000000-0000-4000-8000-000000000003',underlyingSymbol:'SPY',optionType:type,exerciseStyle:'EUROPEAN',strike:p.K,expirationAt,multiplier:10,currency:'USD'},
  spot:p.S,valuationAt:'2026-01-01T00:00:00Z',timeToExpiryYears:p.T,volatilityAnnual:p.sigma,riskFreeRateAnnual:p.r,dividendYieldAnnual:p.q,
 }};
}
export function requestFor(p:Parameters=base,type:'CALL'|'PUT'='CALL'):PricingRequest {
 return PricingRequestSchema.parse(rawRequest(p,type));
}
