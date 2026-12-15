#ifndef CAPITAL_PROTEGIDO_MATH
#define CAPITAL_PROTEGIDO_MATH
struct CPContract
{
   double size,minlot,step,maxlot;
};
struct CPResult
{
   bool ok;
   string reason;
   double n,m,assetLots,putLots,callLots,cost,vmin,lmin,rmin,up;
};
bool CPFinite(double x) { return MathIsValidNumber(x); }
bool CPGrid(double lots,CPContract &c)
{
   if(!CPFinite(c.size) || !CPFinite(c.step) || !CPFinite(c.minlot) || !CPFinite(c.maxlot) || c.size<=0 || c.step<=0 || c.minlot<=0 || c.maxlot<c.minlot) return false;
   if(!CPFinite(lots) || lots<c.minlot-1e-8 || lots>c.maxlot+1e-8) return false;
   double steps=(lots-c.minlot)/c.step;
   return MathAbs(steps-MathRound(steps))<1e-7;
}
double CPPayoff(double st,double n,double m,double k,double d)
{
   return n*st+n*MathMax(k-st,0)-m*MathMax(st-k,0)-d;
}
// All prices are per equivalent underlying unit; lot sizes are broker metadata.
// Caller validates identity, expirations, quote times and settlement semantics.
bool CPSolve(double s,double p,double c,double k,double n,double fees,double target,double minup,
             CPContract &asset,CPContract &put,CPContract &call,CPResult &r)
{
   ZeroMemory(r); r.reason="ENTRADA_INVALIDA";
   if(!CPFinite(s)||!CPFinite(p)||!CPFinite(c)||!CPFinite(k)||!CPFinite(n)||!CPFinite(fees)||!CPFinite(target)||!CPFinite(minup)) return false;
   if(s<=0 || p<=0 || c<=0 || k<=0 || n<=0 || fees<0 || target<=-1 || minup<=0 || minup>1) return false;
   r.n=n; r.assetLots=(asset.size>0 ? n/asset.size : 0); r.putLots=(put.size>0 ? n/put.size : 0);
   r.reason="QUANTIDADES_INCOMPATIVEIS";
   if(!CPGrid(r.assetLots,asset) || !CPGrid(r.putLots,put) || !CPGrid(call.minlot,call)) return false;
   double base=n*(s+p)+fees;
   double needed=(base-n*k/(1+target))/c;
   double lots=MathMax(call.minlot,needed/call.size);
   double steps=MathMax(0,MathCeil((lots-call.minlot)/call.step-1e-9));
   r.callLots=call.minlot+steps*call.step;
   r.m=r.callLots*call.size;
   r.reason="PARTICIPACAO_OU_LIMITE_DE_CALLS";
   if(!CPGrid(r.callLots,call) || r.m>=n || r.m>n*(1-minup)+1e-7) return false;
   r.cost=base-r.m*c; r.vmin=n*k;
   r.reason="CUSTO_INVALIDO";
   if(!CPFinite(r.cost)||r.cost<=0) return false;
   r.lmin=r.vmin-r.cost; r.rmin=r.lmin/r.cost; r.up=(n-r.m)/n;
   // Ceil tolerance must never admit a structure below the configured target.
   if(r.rmin+1e-12<target)
   {
      r.callLots+=call.step; r.m=r.callLots*call.size;
      if(!CPGrid(r.callLots,call)||r.m>=n||r.m>n*(1-minup)+1e-7) return false;
      r.cost=base-r.m*c; if(r.cost<=0) { r.reason="CUSTO_INVALIDO"; return false; }
      r.lmin=r.vmin-r.cost; r.rmin=r.lmin/r.cost; r.up=(n-r.m)/n;
   }
   r.reason="RETORNO_ABAIXO_LIMITE";
   if(r.rmin+1e-12<target) return false;
   r.ok=true; r.reason="OK"; return true;
}
bool CPQuoteTimes(long nowms,long assetms,long putms,long callms,int maxage,int maxskew)
{
   long oldest=MathMin(assetms,MathMin(putms,callms));
   long newest=MathMax(assetms,MathMax(putms,callms));
   return oldest>0 && newest<=nowms && nowms-oldest<=(long)maxage*1000 && newest-oldest<=(long)maxskew*1000;
}
bool CPCompatible(string a,string p,string c,double kp,double kc,long ep,long ec)
{
   return a!="" && a==p && a==c && kp>0 && kp==kc && ep>0 && ep==ec;
}
bool CPTests()
{
   int failures=0; CPContract unit; unit.size=1; unit.minlot=1; unit.step=1; unit.maxlot=100000;
   CPContract hundred=unit; hundred.size=100;
   CPResult r;
   double d=1000*30+1000*1-400*3+50;
   if(MathAbs(d-29850)>1e-8 || MathAbs(30000-d-150)>1e-8 || MathAbs((1000.0-400)/1000-0.6)>1e-8) failures++;
   if(MathAbs(CPPayoff(0,1000,400,30,d)-150)>1e-8) failures++;
   if(MathAbs(CPPayoff(30,1000,400,30,d)-150)>1e-8) failures++;
   if(MathAbs(CPPayoff(40,1000,400,30,d)-6150)>1e-8) failures++;
   if(MathAbs(CPPayoff(50,1000,400,30,d)-12150)>1e-8) failures++;
   if(!CPSolve(30,1,3,30,1000,50,0,0.1,unit,unit,unit,r) || MathAbs(r.m-350)>1e-8) failures++;
   if(!CPSolve(30,1,3,30,1000,50,0,0.1,unit,hundred,hundred,r) || MathAbs(r.m-400)>1e-8) failures++;
   if(CPSolve(30,-1,3,30,1000,50,0,0.1,unit,unit,unit,r)) failures++;
   if(CPSolve(30,0,3,30,1000,50,0,0.1,unit,unit,unit,r)) failures++;
   if(CPSolve(30,1,0,30,1000,50,0,0.1,unit,unit,unit,r)) failures++;
   if(CPSolve(30,1,0.01,30,1000,50,0,0.1,unit,unit,unit,r)) failures++;
   if(CPSolve(30,1,3,30,1000,50000,0,0.1,unit,unit,unit,r)) failures++;
   if(CPSolve(30,1,3,30,1050,50,0,0.1,unit,hundred,hundred,r)) failures++;
   if(CPCompatible("PETR4","PETR4","VALE3",30,30,100,100)) failures++;
   if(CPCompatible("PETR4","PETR4","PETR4",30,31,100,100)) failures++;
   if(CPCompatible("PETR4","PETR4","PETR4",30,30,100,101)) failures++;
   if(CPQuoteTimes(100000,1000,99000,99000,30,5)) failures++;
   if(CPQuoteTimes(100000,90000,99000,99000,30,5)) failures++;
   if(CPQuoteTimes(100000,101000,99000,99000,30,5)) failures++;
   if(!CPQuoteTimes(100000,99000,99000,99000,30,5)) failures++;
   Print("CPTests: ",failures==0 ? "PASS" : "FAIL","; falhas=",failures,"; testes sinteticos, nao oportunidades.");
   return failures==0;
}
#endif
