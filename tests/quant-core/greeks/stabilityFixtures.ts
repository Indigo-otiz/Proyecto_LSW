import type { Parameters } from './fixtures.js';

/** D7.1: independent Decimal(150), exact binary64 inputs, Machin pi and integral CDF.
 * Regular Theta also uses the independent PDE; deterministic carry is evaluated
 * at high precision. Literals are fixed before the correction, never regenerated
 * by the implementation or during tests. abs=0/rel=1e-10; subnormal final literal exact.
 */
export function neighbor(value: number, direction: 1 | -1): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  view.setBigUint64(0, view.getBigUint64(0) + BigInt(direction));
  return view.getFloat64(0);
}

export const regularStability = [
  {id:'C1-UP',type:'CALL',S:100+2**-46,K:100,T:1,r:0,q:0,sigma:1e-16,expected:{delta:0.92235404344991929426336250359354,gamma:14533984912350.787330436050329709,thetaPerDay:-1.9909568373083275141997405481602e-18,vegaPerPercentagePoint:0.14533984912350791157450558389189,rhoPerPercentagePoint:0.92235404344991927972937759124275}},
  {id:'C1-UP',type:'PUT',S:100+2**-46,K:100,T:1,r:0,q:0,sigma:1e-16,expected:{delta:-0.077645956550080705736637496406459,gamma:14533984912350.787330436050329709,thetaPerDay:-1.9909568373083275141997405481602e-18,vegaPerPercentagePoint:0.14533984912350791157450558389189,rhoPerPercentagePoint:-0.077645956550080720270622408757248}},
  {id:'C1-DOWN',type:'CALL',S:100-2**-46,K:100,T:1,r:0,q:0,sigma:1e-16,expected:{delta:0.077645956550080690919473623027785,gamma:14533984912350.789355597379817567,thetaPerDay:-1.9909568373083266598911663829081e-18,vegaPerPercentagePoint:0.14533984912350784920997966982848,rhoPerPercentagePoint:0.077645956550080676385488710676999}},
  {id:'C1-DOWN',type:'PUT',S:100-2**-46,K:100,T:1,r:0,q:0,sigma:1e-16,expected:{delta:-0.92235404344991930908052637697221,gamma:14533984912350.789355597379817567,thetaPerDay:-1.9909568373083266598911663829081e-18,vegaPerPercentagePoint:0.14533984912350784920997966982848,rhoPerPercentagePoint:-0.92235404344991932361451128932300}},
  {id:'C1-LARGE-UP',type:'CALL',S:neighbor(1e300,1),K:1e+300,T:1,r:0,q:0,sigma:1e-16,expected:{delta:0.93149482737818191591389637519576,gamma:1.3205349461544806390945531900578e-285,thetaPerDay:-1.8089519810335357743707495489148e+280,vegaPerPercentagePoint:1.3205349461544811428927502535943e+297,rhoPerPercentagePoint:9.3149482737818195161645950410542e+297}},
  {id:'C1-LARGE-UP',type:'PUT',S:neighbor(1e300,1),K:1e+300,T:1,r:0,q:0,sigma:1e-16,expected:{delta:-0.068505172621818084086103624804239,gamma:1.3205349461544806390945531900578e-285,thetaPerDay:-1.8089519810335357743707495489148e+280,vegaPerPercentagePoint:1.3205349461544811428927502535943e+297,rhoPerPercentagePoint:-6.8505172621818100888300751099001e+296}},
  {id:'C1-LARGE-DOWN',type:'CALL',S:neighbor(1e300,-1),K:1e+300,T:1,r:0,q:0,sigma:1e-16,expected:{delta:0.068505172621818068091529677306457,gamma:1.3205349461544807939840927852857e-285,thetaPerDay:-1.8089519810335349105713280807275e+280,vegaPerPercentagePoint:1.3205349461544805123191725818175e+297,rhoPerPercentagePoint:6.8505172621818058483027880511602e+296}},
  {id:'C1-LARGE-DOWN',type:'PUT',S:neighbor(1e300,-1),K:1e+300,T:1,r:0,q:0,sigma:1e-16,expected:{delta:-0.93149482737818193190847032269354,gamma:1.3205349461544807939840927852857e-285,thetaPerDay:-1.8089519810335349105713280807275e+280,vegaPerPercentagePoint:1.3205349461544805123191725818175e+297,rhoPerPercentagePoint:-9.3149482737818199402173237469282e+297}},
 ] as const;

export const deterministicStability = [
  {id:'W1-R-CANCEL-UP',type:'CALL',S:1e300,K:1e300,T:1,r:neighbor(1,1),q:1,sigma:0,theta:2.4846379193039719324863929106362e265},
  {id:'W1-R-CANCEL-DOWN',type:'PUT',S:1e300,K:1e300,T:1,r:neighbor(1,-1),q:1,sigma:0,theta:-6.2115947982599312104670952105963e264},
  {id:'W1-UP',type:'CALL',S:neighbor(1e+300,1),K:1e+300,T:1,r:0.02,q:0.02,sigma:0,theta:7.9866958952034836111730175552451e+279},
  {id:'W1-DOWN',type:'PUT',S:neighbor(1e+300,-1),K:1e+300,T:1,r:0.02,q:0.02,sigma:0,theta:7.9866958952034836111730175552451e+279},
  {id:'W1-E200',type:'CALL',S:neighbor(1e+200,1),K:1e+200,T:1,r:0.02,q:0.02,sigma:0,theta:9.1286927062234835886273405872507e+179},
  {id:'W1-R-UP',type:'CALL',S:neighbor(1e+300,1),K:1e+300,T:1,r:neighbor(.02,1),q:0.02,sigma:0,theta:-1.1440776758234665848555876906081e+279},
  {id:'W1-R-DOWN',type:'PUT',S:neighbor(1e+300,-1),K:1e+300,T:1,r:neighbor(.02,-1),q:0.02,sigma:0,theta:-1.1440776758234666488595615469924e+279},
  {id:'W1-TINY-RATE',type:'CALL',S:neighbor(1e+300,1),K:1e+300,T:1,r:5e-324,q:5e-324,sigma:0,theta:2.0128327925039169656998913308600e-42},
  {id:'W1-TINY-RESULT',type:'CALL',S:neighbor(1e-300,1),K:1e-300,T:1,r:0.02,q:0.02,sigma:0,theta:8.9040130953196867078635549348397e-321},
  {id:'W1-FAR',type:'CALL',S:2e300,K:1e+300,T:1,r:0.04,q:0.02,sigma:0,theta:2.1270393593898185859336647147248e+294},
 ] as const satisfies readonly (Parameters & {id:string;type:'CALL'|'PUT';theta:number})[];
