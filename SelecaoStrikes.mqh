#ifndef SELECAO_STRIKES_MQH
#define SELECAO_STRIKES_MQH
// Selecao deterministica de pares PUT/CALL. Sem acesso a mercado nem a arquivos.
// Ordem numerica: ativo, vencimento, distancia % ao preco, strike, codigos.
// Espelhada em plataforma/selecao.py; mudar uma exige mudar a outra.
struct SSCandidate
{
   int target;       // posicao do ativo na lista configurada
   long expiry;
   double distance;  // percentual absoluto entre strike e preco do ativo
   double strike;
   string putSymbol,callSymbol;
   int put,call;     // indices de origem, devolvidos ao chamador
};
double SSDistance(double strike,double spot)
{
   if(!MathIsValidNumber(strike) || !MathIsValidNumber(spot) || strike<=0 || spot<=0) return -1;
   return MathAbs(strike-spot)/spot*100;
}
int SSCompare(const SSCandidate &a,const SSCandidate &b)
{
   if(a.target!=b.target) return a.target<b.target ? -1 : 1;
   if(a.expiry!=b.expiry) return a.expiry<b.expiry ? -1 : 1;
   if(MathAbs(a.distance-b.distance)>1e-9) return a.distance<b.distance ? -1 : 1;
   if(MathAbs(a.strike-b.strike)>1e-9) return a.strike<b.strike ? -1 : 1;
   int c=StringCompare(a.putSymbol,b.putSymbol);
   return c!=0 ? c : StringCompare(a.callSymbol,b.callSymbol);
}
void SSSortRange(const SSCandidate &items[],int &order[],int lo,int hi)
{
   int i=lo,j=hi,pivot=order[(lo+hi)/2];
   while(i<=j)
   {
      while(SSCompare(items[order[i]],items[pivot])<0) i++;
      while(SSCompare(items[order[j]],items[pivot])>0) j--;
      if(i<=j) { int t=order[i]; order[i]=order[j]; order[j]=t; i++; j--; }
   }
   if(lo<j) SSSortRange(items,order,lo,j);
   if(i<hi) SSSortRange(items,order,i,hi);
}
void SSOrder(const SSCandidate &items[],int &order[])
{
   int n=ArraySize(items); ArrayResize(order,n);
   for(int i=0;i<n;i++) order[i]=i;
   if(n>1) SSSortRange(items,order,0,n-1);
}
bool SSHas(const string &names[],string s)
{
   for(int i=0;i<ArraySize(names);i++) if(names[i]==s) return true;
   return false;
}
// Escolhe pares completos ate perTarget simbolos de opcao por ativo.
// maxDistance<=0 desativa a faixa. Devolve indices de items em ordem de prioridade.
int SSSelect(const SSCandidate &items[],int targetCount,int perTarget,double maxDistance,int &chosen[])
{
   ArrayResize(chosen,0); int order[]; SSOrder(items,order);
   int used[]; ArrayResize(used,targetCount); ArrayInitialize(used,0);
   string names[];
   for(int i=0;i<ArraySize(order);i++)
   {
      int c=order[i],t=items[c].target;
      if(t<0 || t>=targetCount || items[c].distance<0) continue;
      if(maxDistance>0 && items[c].distance>maxDistance+1e-9) continue;
      bool haveP=SSHas(names,items[c].putSymbol),haveC=SSHas(names,items[c].callSymbol);
      int added=(haveP ? 0 : 1)+(haveC ? 0 : 1);
      if(used[t]+added>perTarget) continue;
      int k=ArraySize(names); ArrayResize(names,k+added,256);
      if(!haveP) names[k++]=items[c].putSymbol;
      if(!haveC) names[k++]=items[c].callSymbol;
      used[t]+=added;
      k=ArraySize(chosen); ArrayResize(chosen,k+1,256); chosen[k]=c;
   }
   return ArraySize(chosen);
}
void SSAdd(SSCandidate &items[],int target,long expiry,double strike,double spot,string tag)
{
   int k=ArraySize(items); ArrayResize(items,k+1,64);
   items[k].target=target; items[k].expiry=expiry; items[k].strike=strike;
   items[k].distance=SSDistance(strike,spot);
   items[k].putSymbol="P"+tag; items[k].callSymbol="C"+tag;
   items[k].put=k; items[k].call=k;
}
// Reproduz a chave textual antiga apenas para provar a regressao.
int SSLegacyFirst(const SSCandidate &items[],int target)
{
   int best=-1; string key="";
   for(int i=0;i<ArraySize(items);i++) if(items[i].target==target)
   {
      string k=IntegerToString(items[i].expiry)+"|"+DoubleToString(items[i].strike,10);
      if(best<0 || StringCompare(k,key)<0) { best=i; key=k; }
   }
   return best;
}
bool SSTests()
{
   int failures=0; SSCandidate x[]; int out[];
   // PETR4 39,04; BOVA11 160,30; VALE3 57,21: strikes distantes e proximos.
   double refs[3]={39.04,160.30,57.21};
   double strikes[3][6]={{10.20,19.20,38.95,39.20,153.20,162.20},{10.0,100.0,124.0,160.0,161.0,200.0},{100.0,30.0,57.30,57.0,9.0,62.0}};
   double nearest[3]={38.95,160.0,57.30};
   for(int t=0;t<3;t++) for(int s=0;s<6;s++)
      SSAdd(x,t,1000,strikes[t][s],refs[t],IntegerToString(t)+"_"+IntegerToString(s));
   for(int t=0;t<3;t++)
   {
      int old=SSLegacyFirst(x,t);
      if(old<0 || x[old].distance<50) failures++;           // defeito antigo reproduzido
   }
   if(SSSelect(x,3,4,10,out)!=6) failures++;                // dois pares por ativo
   for(int i=0;i<ArraySize(out);i++) if(x[out[i]].distance>10) failures++;
   for(int t=0;t<3;t++)
   {
      int first=-1; for(int i=ArraySize(out)-1;i>=0;i--) if(x[out[i]].target==t) first=out[i];
      if(first<0 || MathAbs(x[first].strike-nearest[t])>1e-8) failures++;
   }
   // Vencimento e comparado como numero: 999 vem antes de 1000.
   ArrayResize(x,0); SSAdd(x,0,1000,100,100,"B"); SSAdd(x,0,999,105,100,"A");
   if(SSSelect(x,1,2,10,out)!=1 || x[out[0]].expiry!=999) failures++;
   // Empate de distancia: menor strike; depois codigo.
   ArrayResize(x,0); SSAdd(x,0,1000,101,100,"H"); SSAdd(x,0,1000,99,100,"Z"); SSAdd(x,0,1000,99,100,"L");
   if(SSSelect(x,1,2,10,out)!=1 || x[out[0]].putSymbol!="PL") failures++;
   // Limite impar nunca produz par incompleto; preco ausente nunca e selecionado.
   if(SSSelect(x,1,3,10,out)!=1) failures++;
   ArrayResize(x,0); SSAdd(x,0,1000,100,0,"N");
   if(SSSelect(x,1,10,10,out)!=0) failures++;
   Print("SSTests: ",failures==0 ? "PASS" : "FAIL","; falhas=",failures,"; selecao numerica de strikes.");
   return failures==0;
}
#endif
