#property strict
#property version "1.12"
#property description "POC informativa B3. Nao executa negociacao."
#include "CapitalProtegidoMath.mqh"
#include "SelecaoStrikes.mqh"
input string Ativos="BOVA11,PETR4,VALE3,ITUB4,BBAS3";
input int IntervaloVarreduraSeg=15;
input int AtualizarCatalogoSeg=1800;
input double UnidadesAtivo=1000;
input double RetornoMinimoPct=0;
input double ParticipacaoMinimaPct=10;
input double CustosEstimados=50;
input int PrazoMinDias=1;
input int PrazoMaxDias=120;
input int IdadeMaxCotacaoSeg=30;
input int DiferencaMaxPernasSeg=5;
input bool AceitarAmericanas=false;
input double CDIAnualPct=0; // manual reference; zero disables comparison
input bool ColetaHistorica=false; // request manifest; run isolated historical diagnostic separately
input bool RegistrarCotacoes=true;
input bool ConsultarBookCandidatos=false; // optional, max three simultaneous subscriptions
input double ProximidadeEquilibrioPct=1;
input int LimiteParesPorTimer=25;
input int PeriodoTrabalhoMs=500;
input int OrcamentoTimerMs=5;
input int MaxLacunaObservacaoSeg=30;
input int RepetirRegistroSeg=60;
input int LimiteArquivoMB=20;
input int LimiteDiarioDetalhesMB=512;
input bool TestesAoIniciar=true;
input int LimiteSimbolosMonitorados=500; // includes underlying symbols; nearest expiries first
input int NovasSelecoesPorSegundo=2;
input double DistanciaMaxStrikePct=10; // strike distance from spot; zero disables the band
const string SCBuild="E0-20261215-1.12";

struct Option
{
   string symbol,basis,key,currency;
   int underlying,right,style;
   datetime expiry;
   double strike;
   bool metadata;
   CPContract contract;
};
struct Quote
{
   MqlTick tick;
   bool read;
   string state;
   ulong generation,logged;
   ulong fetched;
   long lastLoggedTick;
   string lastLoggedState;
};
struct Pair
{
   int put,call;
   bool active;
   double m;
   datetime start,last;
   ulong lastmono;
   double duration;
   datetime lastlog;
};
struct Stream
{
   int handle,part;
   string name,header;
};
Option options[]; Pair pairs[]; Quote oq[],uq[];
CPContract assetContracts[];
string assetCurrencies[],monitorNames[];
int monitorOptions[],monitorCursor=0,monitorPerTarget[];
ulong lastSubscription=0,selectCalls=0,selectFailures=0,maxSelectUs=0,maxTickUs=0,maxWriteUs=0;
ulong timerCalls=0,timerTotalUs=0,maxTimerUs=0,cycleTotalMs=0,maxCycleMs=0;
int effectiveInterval=0;
bool subscribing=false;
bool awaitingSpot=false;
ulong spotWaitStart=0,spotLastTry=0;
double spots[];
string targets[],runid,day,root="ScannerCapitalProtegido";
Stream streams[5];
int catalogCursor=0,catalogTotal=0,pairCursor=0;
bool building=false,scanning=false,connected=false,ioFailed=false;
datetime lastCatalog=0,nextScan=0,lastSummary=0,firstCollect=0,lastCollect=0;
datetime cycleLocalStart=0;
ulong generation=0,cycleStart=0;
ulong lastFlush=0;
long bytesDay=0,analyzed=0,validPairs=0,cycles=0,disconnects=0,nearCount=0,observations=0;
long rejects[15];
string rejectNames[15]={"DESCONECTADO","SEM_TICK","SEM_OFERTA","DESATUALIZADA","DESSINCRONIZADA","PRAZO","AMERICANA","METADADOS","CONTRATOS","RETORNO","CUSTO","IDENTIDADE","RELOGIO","ARQUIVO","OUTRO"};
string uniqueIds[];
double bestReturn=-1e100,bestUp=0,maxDuration=0;
int totalCalls=0,totalPuts=0,activeOptions=0;
bool quotaNotified=false;
int historyCounts[];
string bookNames[3]; bool bookSubscriptions[3];
double bookBids[3],bookAsks[3],bookBidVolumes[3],bookAskVolumes[3];
ulong bookStart=0,bookCaptured=0;
bool bookWaiting=false;

string D(double v,int digits=8) { return DoubleToString(v,digits); }
string I(long v) { return IntegerToString(v); }
string Stamp(datetime t) { return TimeToString(t,TIME_DATE|TIME_SECONDS); }
datetime Now() { return TimeTradeServer(); }
void ReleaseBooks()
{
   for(int i=0;i<3;i++) if(bookSubscriptions[i]) { MarketBookRelease(bookNames[i]); bookSubscriptions[i]=false; }
   bookWaiting=false;
}
void PollBooks()
{
   if(!bookWaiting || GetTickCount64()-bookStart<1000) return;
   for(int i=0;i<3;i++)
   {
      bookBids[i]=0; bookAsks[i]=0; bookBidVolumes[i]=0; bookAskVolumes[i]=0;
      MqlBookInfo levels[];
      if(bookSubscriptions[i] && MarketBookGet(bookNames[i],levels))
         for(int j=0;j<ArraySize(levels);j++)
         {
            double volume=levels[j].volume_real>0 ? levels[j].volume_real : (double)levels[j].volume;
            if(levels[j].type==BOOK_TYPE_BUY && levels[j].price>=bookBids[i])
            {
               if(levels[j].price>bookBids[i]) bookBidVolumes[i]=0;
               bookBids[i]=levels[j].price; bookBidVolumes[i]+=volume;
            }
            if(levels[j].type==BOOK_TYPE_SELL && (bookAsks[i]==0 || levels[j].price<=bookAsks[i]))
            {
               if(bookAsks[i]==0 || levels[j].price<bookAsks[i]) bookAskVolumes[i]=0;
               bookAsks[i]=levels[j].price; bookAskVolumes[i]+=volume;
            }
         }
      WriteRow(1,Stamp(TimeLocal())+";"+I((long)Now())+";"+bookNames[i]+";0;"+D(bookBids[i])+";"+D(bookAsks[i])+";0;0;bid_reportado="+D(bookBidVolumes[i])+",ask_reportado="+D(bookAskVolumes[i])+";BOOK_AMOSTRA_UNIDADE_REPORTADA");
   }
   bookCaptured=GetTickCount64(); ReleaseBooks();
}
void RequestBooks(string a,string p,string c)
{
   if(!ConsultarBookCandidatos || bookWaiting || (bookStart>0 && GetTickCount64()-bookStart<10000)) return;
   bookNames[0]=a; bookNames[1]=p; bookNames[2]=c;
   bookCaptured=0; bookStart=GetTickCount64(); bookWaiting=true;
   for(int i=0;i<3;i++) bookSubscriptions[i]=MarketBookAdd(bookNames[i]);
}
string Liquidity(string a,string p,string c,double askA,double askP,double bidC)
{
   if(bookCaptured==0 || GetTickCount64()-bookCaptured>(ulong)IdadeMaxCotacaoSeg*1000 || bookNames[0]!=a || bookNames[1]!=p || bookNames[2]!=c) return "DESCONHECIDO";
   if(MathAbs(bookAsks[0]-askA)>1e-8 || MathAbs(bookAsks[1]-askP)>1e-8 || MathAbs(bookBids[2]-bidC)>1e-8 || bookAskVolumes[0]<=0 || bookAskVolumes[1]<=0 || bookBidVolumes[2]<=0) return "SEM_BOOK_COMPATIVEL";
   return "BOOK_OBSERVADO_VOLUME_REPORTADO_ativo="+D(bookAskVolumes[0])+",put="+D(bookAskVolumes[1])+",call="+D(bookBidVolumes[2])+",idade_ms="+I((long)(GetTickCount64()-bookCaptured));
}
void CloseStreams()
{
   for(int i=0;i<5;i++) if(streams[i].handle!=INVALID_HANDLE)
   { FileFlush(streams[i].handle); FileClose(streams[i].handle); streams[i].handle=INVALID_HANDLE; }
}
bool OpenStream(int i)
{
   string file=root+"\\"+day+"_"+runid+"_"+streams[i].name+"_"+I(streams[i].part)+".csv";
   int h=FileOpen(file,FILE_WRITE|FILE_READ|FILE_CSV|FILE_ANSI|FILE_SHARE_READ,';',CP_UTF8);
   if(h==INVALID_HANDLE) { ioFailed=true; rejects[13]++; Print("Falha arquivo ",file," erro=",GetLastError()); return false; }
   streams[i].handle=h;
   FileSeek(h,0,SEEK_END);
   if(FileTell(h)==0) FileWriteString(h,streams[i].header+"\r\n");
   return true;
}
bool WriteRow(int i,string line)
{
   ulong ioStart=GetMicrosecondCount();
   if(i!=3 && bytesDay>=(long)LimiteDiarioDetalhesMB*1024*1024)
   {
      if(!quotaNotified) { quotaNotified=true; Event("COTA_ATINGIDA","Detalhes suspensos; resumo e eventos continuam."); }
      return false;
   }
   if(streams[i].handle==INVALID_HANDLE && !OpenStream(i)) return false;
   int h=streams[i].handle;
   if(FileSize(h)>=(ulong)LimiteArquivoMB*1024*1024)
   {
      FileFlush(h); FileClose(h); streams[i].handle=INVALID_HANDLE;
      streams[i].part++;
      if(!OpenStream(i)) return false; h=streams[i].handle;
   }
   // Event log is additionally bounded to prevent unlimited failure spam.
   if(i==3 && streams[i].part>=2) return false;
   uint written=FileWriteString(h,line+"\r\n");
   maxWriteUs=MathMax(maxWriteUs,GetMicrosecondCount()-ioStart);
   if(written==0) { ioFailed=true; Print("Falha gravacao ",streams[i].name," erro=",GetLastError()); return false; }
   if(i!=3) bytesDay+=(long)written;
   return true;
}
void Event(string type,string message)
{
   StringReplace(message,"\"","\"\"");
   WriteRow(3,Stamp(TimeLocal())+";"+type+";\""+message+"\"");
}
void Summary()
{
   string file=root+"\\"+day+"_"+runid+"_resumo.txt";
   int h=FileOpen(file,FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_SHARE_READ,0,CP_UTF8);
   if(h==INVALID_HANDLE) { ioFailed=true; return; }
   string s="SCANNER CAPITAL PROTEGIDO - POC INFORMATIVA\r\n";
   s+="Build: "+SCBuild+"; compilado: "+Stamp(__DATETIME__)+"\r\n";
   s+="Simbolos planejados: "+I(ArraySize(monitorNames))+"; preparados: "+I(monitorCursor)+"; selecoes novas: "+I((long)selectCalls)+"; falhas selecao: "+I((long)selectFailures)+"\r\n";
   s+="Timer medio_us="+D(timerCalls>0 ? (double)timerTotalUs/timerCalls : 0,2)+"; max_us="+I((long)maxTimerUs)+"; selecao_max_us="+I((long)maxSelectUs)+"; tick_max_us="+I((long)maxTickUs)+"; gravacao_max_us="+I((long)maxWriteUs)+"\r\n";
   s+="Ciclo medio_ms="+D(cycles>0 ? (double)cycleTotalMs/cycles : 0,2)+"; max_ms="+I((long)maxCycleMs)+"; intervalo_efetivo_s="+I(effectiveInterval)+"; selecionados_terminal="+I(SymbolsTotal(true))+"\r\n";
   s+="Data local: "+day+" | execucao: "+runid+" | atualizado: "+Stamp(TimeLocal())+"\r\n";
   s+="Opcoes catalogadas: "+I(ArraySize(options))+"; Calls: "+I(totalCalls)+"; Puts: "+I(totalPuts)+"; nao vencidas: "+I(activeOptions)+"\r\n";
   s+="Pares compativeis no prazo: "+I(ArraySize(pairs))+"; catalogo em construcao: "+(building ? "sim" : "nao")+"\r\n";
   s+="Avaliacoes com tres cotacoes validas (repeticoes incluidas): "+I(validPairs)+"\r\n";
   s+="Estruturas analisadas (repeticoes incluidas): "+I(analyzed)+"; ciclos completos: "+I(cycles)+"\r\n";
   s+="Oportunidades unicas nesta execucao/dia (par + quantidade Call): "+I(ArraySize(uniqueIds))+"; observacoes: "+I(observations)+"\r\n";
   s+="Melhor retorno minimo entre estruturas validas: "+(bestReturn>-1e90 ? D(bestReturn*100,6)+"%" : "nao observado")+"\r\n";
   s+="Maior participacao entre estruturas validas: "+D(bestUp*100,4)+"%\r\n";
   s+="Maior intervalo de observacoes consecutivas: "+D(maxDuration,1)+" segundos; nao comprova permanencia entre amostras.\r\n";
   s+="Observacoes proximas do equilibrio: "+I(nearCount)+"; desconexoes detectadas: "+I(disconnects)+"\r\n";
   s+="Primeira coleta: "+(firstCollect>0 ? Stamp(firstCollect) : "nenhuma")+"; ultima: "+(lastCollect>0 ? Stamp(lastCollect) : "nenhuma")+" (relogio local)\r\n";
   s+="Cobertura e amostral, com lacunas possiveis; veja eventos e timestamps das pernas.\r\n";
   s+="Bytes de detalhes: "+I(bytesDay)+"; cota atingida: "+(quotaNotified ? "sim" : "nao")+"; falha IO: "+(ioFailed ? "sim" : "nao")+"\r\n";
   for(int i=0;i<15;i++) s+="Rejeicao "+rejectNames[i]+": "+I(rejects[i])+"\r\n";
   s+="Book amostral opcional: "+(ConsultarBookCandidatos ? "ativo" : "desativado")+". Volume desconhecido se nao observado no preco da perna; volume reportado nao comprova quantidade executavel.\r\n";
   s+="CDI anual configurado: "+D(CDIAnualPct,4)+"%; zero desativa comparacao. Estimativa em dias corridos/365, sem replicar CDI por dias uteis.\r\n";
   FileWriteString(h,s); FileFlush(h); FileClose(h); lastSummary=TimeLocal();
}
void LoadContract(string s,CPContract &c)
{
   c.size=SymbolInfoDouble(s,SYMBOL_TRADE_CONTRACT_SIZE); c.minlot=SymbolInfoDouble(s,SYMBOL_VOLUME_MIN);
   c.step=SymbolInfoDouble(s,SYMBOL_VOLUME_STEP); c.maxlot=SymbolInfoDouble(s,SYMBOL_VOLUME_MAX);
}
int Target(string basis)
{
   for(int i=0;i<ArraySize(targets);i++) if(targets[i]==basis) return i;
   return -1;
}
void SortOptions(int lo,int hi)
{
   int i=lo,j=hi; string pivot=options[(lo+hi)/2].key;
   while(i<=j)
   {
      while(StringCompare(options[i].key,pivot)<0) i++;
      while(StringCompare(options[j].key,pivot)>0) j--;
      if(i<=j) { Option temp=options[i]; options[i]=options[j]; options[j]=temp; i++; j--; }
   }
   if(lo<j) SortOptions(lo,j); if(i<hi) SortOptions(i,hi);
}
void Finish(Pair &p,string reason)
{
   if(!p.active) return;
   string id=options[p.put].symbol+"|"+options[p.call].symbol+"|"+D(p.m);
   Event("FIM_OBSERVACAO",id+";inicio="+Stamp(p.start)+";ultima="+Stamp(p.last)+";detectado="+Stamp(TimeLocal())+";intervalo_observado_s="+D(p.duration,1)+";motivo="+reason);
   p.active=false;
}
void BreakAll(string why)
{
   for(int i=0;i<ArraySize(pairs);i++) Finish(pairs[i],why);
}
void StartCatalog()
{
   BreakAll("ATUALIZACAO_CATALOGO_LACUNA");
   ArrayResize(options,0); ArrayResize(pairs,0); ArrayResize(oq,0);
   totalCalls=0; totalPuts=0; activeOptions=0;
   catalogTotal=SymbolsTotal(false); catalogCursor=0; building=true; scanning=false;
   subscribing=false; awaitingSpot=false; ArrayResize(monitorNames,0); ArrayResize(monitorOptions,0); monitorCursor=0;
   ArrayResize(historyCounts,ArraySize(targets)); ArrayInitialize(historyCounts,0);
   Event("CATALOGO_INICIO","simbolos="+I(catalogTotal));
}
double ReferencePrice(string s)
{
   MqlTick q;
   if(SymbolInfoTick(s,q))
   {
      if(q.last>0) return q.last;
      if(q.bid>0 && q.ask>=q.bid) return (q.bid+q.ask)/2;
   }
   double close=SymbolInfoDouble(s,SYMBOL_SESSION_CLOSE);
   return close>0 ? close : 0;
}
// Strikes are ranked around the spot, so pairs wait (bounded) for underlying prices.
void SpotStep()
{
   if(spotLastTry>0 && GetTickCount64()-spotLastTry<1000) return;
   spotLastTry=GetTickCount64();
   int nt=ArraySize(targets),missing=0; ArrayResize(spots,nt);
   for(int u=0;u<nt;u++)
   {
      if(!SymbolInfoInteger(targets[u],SYMBOL_SELECT)) SymbolSelect(targets[u],true);
      spots[u]=ReferencePrice(targets[u]); if(spots[u]<=0) missing++;
   }
   if(missing>0 && GetTickCount64()-spotWaitStart<60000) return;
   awaitingSpot=false; string text="";
   for(int u=0;u<nt;u++)
   {
      text+=(u>0 ? ";" : "")+targets[u]+"="+D(spots[u],4);
      if(spots[u]<=0) Event("SEM_PRECO_REFERENCIA",targets[u]+";sem selecao de strikes ate o proximo catalogo");
   }
   Event("PRECO_REFERENCIA",text);
   BuildPairs();
}
void BuildPairs()
{
   // Text order only groups identical contracts; priority is numeric (SelecaoStrikes.mqh).
   int n=ArraySize(options); if(n>1) SortOptions(0,n-1);
   int nt=ArraySize(targets);
   ArrayResize(monitorPerTarget,nt); ArrayInitialize(monitorPerTarget,0);
   for(int u=0;u<nt;u++)
   {
      int k=ArraySize(monitorNames); ArrayResize(monitorNames,k+1); ArrayResize(monitorOptions,k+1);
      monitorNames[k]=targets[u]; monitorOptions[k]=-u-1;
   }
   int perTarget=(LimiteSimbolosMonitorados-nt)/nt;
   SSCandidate candidates[];
   for(int begin=0;begin<n;)
   {
      int end=begin+1; while(end<n && options[end].key==options[begin].key) end++;
      double days=(double)(options[begin].expiry-Now())/86400.0;
      if(days>=PrazoMinDias && days<=PrazoMaxDias && options[begin].expiry>Now())
         for(int a=begin;a<end;a++) if(options[a].right==SYMBOL_OPTION_RIGHT_PUT)
            for(int b=begin;b<end;b++) if(options[b].right==SYMBOL_OPTION_RIGHT_CALL)
            {
               int k=ArraySize(candidates); ArrayResize(candidates,k+1,1024);
               candidates[k].target=options[a].underlying; candidates[k].expiry=(long)options[a].expiry;
               candidates[k].strike=options[a].strike; candidates[k].distance=SSDistance(options[a].strike,spots[options[a].underlying]);
               candidates[k].putSymbol=options[a].symbol; candidates[k].callSymbol=options[b].symbol;
               candidates[k].put=a; candidates[k].call=b;
            }
      begin=end;
   }
   int chosen[]; SSSelect(candidates,nt,perTarget,DistanciaMaxStrikePct,chosen);
   double farthest=0;
   for(int i=0;i<ArraySize(chosen);i++)
   {
      SSCandidate c=candidates[chosen[i]]; farthest=MathMax(farthest,c.distance);
      int legs[2]; legs[0]=c.put; legs[1]=c.call;
      for(int j=0;j<2;j++)
      {
         bool have=false; for(int m=nt;m<ArraySize(monitorOptions);m++) if(monitorOptions[m]==legs[j]) have=true;
         if(have) continue;
         int m=ArraySize(monitorNames); ArrayResize(monitorNames,m+1); ArrayResize(monitorOptions,m+1);
         monitorNames[m]=options[legs[j]].symbol; monitorOptions[m]=legs[j]; monitorPerTarget[c.target]++;
      }
      int k=ArraySize(pairs); ArrayResize(pairs,k+1,1024); ZeroMemory(pairs[k]); pairs[k].put=c.put; pairs[k].call=c.call;
   }
   Event("SELECAO_STRIKES","candidatos="+I(ArraySize(candidates))+";pares="+I(ArraySize(chosen))+";faixa_pct="+D(DistanciaMaxStrikePct,2)+";maior_distancia_pct="+D(farthest,4));
   ArrayResize(oq,n); for(int i=0;i<n;i++) ZeroMemory(oq[i]);
   building=false; subscribing=true; monitorCursor=0; lastSubscription=0; lastCatalog=TimeLocal(); nextScan=0;
   Event("CATALOGO_FIM","opcoes="+I(n)+";calls="+I(totalCalls)+";puts="+I(totalPuts)+";pares="+I(ArraySize(pairs)));
   Summary();
}
void SubscriptionStep()
{
   if(lastSubscription>0 && GetTickCount64()-lastSubscription<1000) return;
   lastSubscription=GetTickCount64();
   ulong began=GetMicrosecondCount(); int processed=0;
   while(monitorCursor<ArraySize(monitorNames) && processed<NovasSelecoesPorSegundo && GetMicrosecondCount()-began<(ulong)OrcamentoTimerMs*1000)
   {
      string s=monitorNames[monitorCursor]; int oi=monitorOptions[monitorCursor];
      bool selected=(bool)SymbolInfoInteger(s,SYMBOL_SELECT);
      if(!selected)
      {
         ulong t=GetMicrosecondCount(); selectCalls++; ResetLastError(); selected=SymbolSelect(s,true);
         maxSelectUs=MathMax(maxSelectUs,GetMicrosecondCount()-t);
         if(!selected) { selectFailures++; Event("SELECAO_FALHOU",s+";erro="+I(GetLastError())); }
      }
      if(selected)
      {
         if(oi>=0) LoadContract(s,options[oi].contract);
         else { int u=-oi-1; LoadContract(s,assetContracts[u]); assetCurrencies[u]=SymbolInfoString(s,SYMBOL_CURRENCY_PROFIT); }
      }
      monitorCursor++; processed++;
   }
   if(monitorCursor>=ArraySize(monitorNames))
   { subscribing=false; Event("ASSINATURAS_FIM","monitorados="+I(monitorCursor)+";selecoes_novas="+I((long)selectCalls)+";falhas="+I((long)selectFailures)); Summary(); }
}
void CatalogStep()
{
   ulong began=GetTickCount64(); int processed=0;
   while(catalogCursor<catalogTotal && processed<500 && GetTickCount64()-began<(ulong)OrcamentoTimerMs)
   {
      string s=SymbolName(catalogCursor++,false),basis=""; processed++;
      if(!SymbolInfoString(s,SYMBOL_BASIS,basis)) continue;
      int target=Target(basis); if(target<0) continue;
      double strike=0; long right=0,style=0,expiry=0;
      if(!SymbolInfoDouble(s,SYMBOL_OPTION_STRIKE,strike)||strike<=0) continue;
      bool ok=SymbolInfoInteger(s,SYMBOL_OPTION_RIGHT,right);
      ok=SymbolInfoInteger(s,SYMBOL_OPTION_MODE,style)&&ok;
      ok=SymbolInfoInteger(s,SYMBOL_EXPIRATION_TIME,expiry)&&ok;
      if(right!=SYMBOL_OPTION_RIGHT_CALL && right!=SYMBOL_OPTION_RIGHT_PUT) continue;
      int k=ArraySize(options); ArrayResize(options,k+1,1024); ZeroMemory(options[k]);
      options[k].symbol=s; options[k].basis=basis; options[k].underlying=target; options[k].strike=strike;
      options[k].expiry=(datetime)expiry; options[k].right=(int)right; options[k].style=(int)style;
      options[k].metadata=ok && expiry>0 && (style==SYMBOL_OPTION_MODE_EUROPEAN || style==SYMBOL_OPTION_MODE_AMERICAN);
      options[k].key=I(expiry)+"|"+basis+"|"+D(strike,10);
      options[k].currency=SymbolInfoString(s,SYMBOL_CURRENCY_PROFIT); LoadContract(s,options[k].contract);
      if(right==SYMBOL_OPTION_RIGHT_CALL) totalCalls++; else totalPuts++;
      if(expiry>(long)Now()) activeOptions++;
      if(ColetaHistorica && expiry>0 && expiry<=(long)Now() && historyCounts[target]==0)
      {
         string request=root+"\\"+day+"_"+runid+"_historico_pedidos.csv";
         int h=FileOpen(request,FILE_READ|FILE_WRITE|FILE_CSV|FILE_ANSI|FILE_SHARE_READ,';',CP_UTF8);
         if(h!=INVALID_HANDLE)
         {
            FileSeek(h,0,SEEK_END); if(FileTell(h)==0) FileWrite(h,"subjacente","simbolo","vencimento_epoch","status");
            FileWrite(h,basis,s,expiry,"PENDENTE_SONDA_ISOLADA"); FileFlush(h); FileClose(h);
         }
         historyCounts[target]++;
      }
      CPContract c=options[k].contract;
      WriteRow(0,Stamp(TimeLocal())+";"+s+";"+basis+";"+I(right)+";"+D(strike)+";"+I(expiry)+";"+I(style)+";"+D(c.size)+";"+D(c.minlot)+";"+D(c.step)+";"+D(c.maxlot)+";"+options[k].currency+";"+(ok ? "OK" : "INCOMPLETO"));
   }
   if(catalogCursor>=catalogTotal)
   { building=false; awaitingSpot=true; spotWaitStart=GetTickCount64(); spotLastTry=0; }
}
void ReadQuote(string s,Quote &q)
{
   if(q.generation==generation && GetTickCount64()-q.fetched<1000) return;
   q.generation=generation; q.fetched=GetTickCount64(); ZeroMemory(q.tick); q.read=false; q.state="SEM_TICK";
   // Subscription is a separate, rate-limited phase, never a quote side effect.
   ResetLastError();
   if(!SymbolInfoInteger(s,SYMBOL_SELECT)) return;
   ulong tickStart=GetMicrosecondCount();
   q.read=SymbolInfoTick(s,q.tick);
   maxTickUs=MathMax(maxTickUs,GetMicrosecondCount()-tickStart);
   if(!q.read || q.tick.time_msc<=0) q.state="SEM_TICK";
   else if(!connected) q.state="DESCONECTADO";
   else if(q.tick.time_msc>(long)Now()*1000+999) q.state="RELOGIO";
   else if((long)Now()*1000-q.tick.time_msc>(long)IdadeMaxCotacaoSeg*1000) q.state="DESATUALIZADA";
   else if(q.tick.bid<=0 || q.tick.ask<=0 || q.tick.ask<q.tick.bid) q.state="SEM_OFERTA";
   else q.state="OK";
   bool changed=(q.lastLoggedTick!=q.tick.time_msc || q.lastLoggedState!=q.state);
   if(RegistrarCotacoes && (q.logged==0 || (changed && GetTickCount64()-q.logged>=(ulong)RepetirRegistroSeg*1000) || GetTickCount64()-q.logged>=300000))
   {
      MqlTick t=q.tick;
      WriteRow(1,Stamp(TimeLocal())+";"+I((long)Now())+";"+s+";"+I(t.time_msc)+";"+D(t.bid)+";"+D(t.ask)+";"+D(t.last)+";"+D(t.volume_real)+";DESCONHECIDO;"+q.state);
      q.logged=GetTickCount64();
      q.lastLoggedTick=q.tick.time_msc; q.lastLoggedState=q.state;
   }
}
bool Seen(string id)
{
   for(int i=0;i<ArraySize(uniqueIds);i++) if(uniqueIds[i]==id) return true;
   int k=ArraySize(uniqueIds); ArrayResize(uniqueIds,k+1,128); uniqueIds[k]=id; return false;
}
void Reject(Pair &p,int why)
{
   rejects[why]++; Finish(p,rejectNames[why]);
}
void Record(Pair &p,CPResult &r,string status,Quote &s,Quote &put,Quote &call,bool force=false)
{
   datetime local=TimeLocal();
   if(!force && p.lastlog>0 && local-p.lastlog<RepetirRegistroSeg) return;
   p.lastlog=local;
   Option op=options[p.put],oc=options[p.call];
   double years=(double)(op.expiry-Now())/(365.0*86400);
   double annual=(years>0 ? MathPow(1+r.rmin,1/years)-1 : 0);
   double cdi=MathPow(1+CDIAnualPct/100,years)-1;
   string cdiText=CDIAnualPct==0 ? "NAO_CONFIGURADO" : D(cdi*100);
   string excessText=CDIAnualPct==0 ? "NAO_CONFIGURADO" : D((r.rmin-cdi)*100);
   long oldest=MathMin(s.tick.time_msc,MathMin(put.tick.time_msc,call.tick.time_msc));
   long newest=MathMax(s.tick.time_msc,MathMax(put.tick.time_msc,call.tick.time_msc));
   string id=op.symbol+"|"+oc.symbol+"|"+D(r.m);
   string caution=(op.style==SYMBOL_OPTION_MODE_AMERICAN || oc.style==SYMBOL_OPTION_MODE_AMERICAN) ? "EXERCICIO_ANTECIPADO;" : "EUROPEIAS;";
   string liquidity=Liquidity(op.basis,op.symbol,oc.symbol,s.tick.ask,put.tick.ask,call.tick.bid);
   bool near=(status=="PROXIMO_EQUILIBRIO");
   string startText=near ? "" : Stamp(p.start),lastText=near ? "" : Stamp(p.last);
   string observed=near ? "0" : D(p.duration,1);
   string row=Stamp(local)+";"+id+";"+status+";"+op.basis+";"+op.symbol+";"+oc.symbol+";"+D(op.strike)+";"+I((long)op.expiry)+";"+D(r.n)+";"+D(r.m)+";"+D(r.assetLots)+";"+D(r.putLots)+";"+D(r.callLots)+";"+D(s.tick.ask)+";"+D(put.tick.ask)+";"+D(call.tick.bid)+";"+D(r.cost)+";"+D(CustosEstimados)+";"+D(r.lmin)+";"+D(r.rmin*100)+";"+(CPFinite(annual) ? D(annual*100) : "INDEFINIDO")+";"+D(r.up*100)+";"+cdiText+";"+excessText+";"+I(s.tick.time_msc)+";"+I(put.tick.time_msc)+";"+I(call.tick.time_msc)+";"+D(((long)Now()*1000-oldest)/1000.0)+";"+D((newest-oldest)/1000.0)+";"+liquidity+";"+startText+";"+lastText+";"+observed+";"+caution+"SEM_EXECUCAO_GARANTIDA";
   WriteRow(status=="PROXIMO_EQUILIBRIO" ? 4 : 2,row);
}
void Evaluate(Pair &pair)
{
   analyzed++;
   Option put=options[pair.put],call=options[pair.call]; int u=put.underlying;
   if(!connected) { Reject(pair,0); return; }
   if(!CPCompatible(targets[u],put.basis,call.basis,put.strike,call.strike,(long)put.expiry,(long)call.expiry)) { Reject(pair,11); return; }
   double days=(double)(put.expiry-Now())/86400;
   if(put.expiry<=Now() || days<PrazoMinDias || days>PrazoMaxDias) { Reject(pair,5); return; }
   ReadQuote(targets[u],uq[u]); ReadQuote(put.symbol,oq[pair.put]); ReadQuote(call.symbol,oq[pair.call]);
   if(!put.metadata || !call.metadata || put.currency!="BRL" || call.currency!="BRL" || assetCurrencies[u]!="BRL") { Reject(pair,7); return; }
   Quote qs=uq[u],qp=oq[pair.put],qc=oq[pair.call];
   if(!qs.read||!qp.read||!qc.read||qs.tick.time_msc<=0||qp.tick.time_msc<=0||qc.tick.time_msc<=0) { Reject(pair,1); return; }
   if(qs.tick.ask<=0 || qp.tick.ask<=0 || qc.tick.bid<=0 || (qs.tick.bid>qs.tick.ask) || (qp.tick.bid>qp.tick.ask) || (qc.tick.ask>0 && qc.tick.bid>qc.tick.ask)) { Reject(pair,2); return; }
   long nowms=(long)Now()*1000+999;
   long oldest=MathMin(qs.tick.time_msc,MathMin(qp.tick.time_msc,qc.tick.time_msc));
   long newest=MathMax(qs.tick.time_msc,MathMax(qp.tick.time_msc,qc.tick.time_msc));
   if(newest>nowms) { Reject(pair,12); return; }
   if(nowms-oldest>(long)IdadeMaxCotacaoSeg*1000) { Reject(pair,3); return; }
   if(newest-oldest>(long)DiferencaMaxPernasSeg*1000) { Reject(pair,4); return; }
   validPairs++; if(firstCollect==0) firstCollect=TimeLocal(); lastCollect=TimeLocal();
   if(!AceitarAmericanas && (put.style==SYMBOL_OPTION_MODE_AMERICAN || call.style==SYMBOL_OPTION_MODE_AMERICAN)) { Reject(pair,6); return; }
   CPContract asset=assetContracts[u];
   CPResult result;
   bool ok=CPSolve(qs.tick.ask,qp.tick.ask,qc.tick.bid,put.strike,UnidadesAtivo,CustosEstimados,RetornoMinimoPct/100,ParticipacaoMinimaPct/100,asset,put.contract,call.contract,result);
   if(!ok)
   {
      int why=9; if(result.reason=="QUANTIDADES_INCOMPATIVEIS") why=8; else if(result.reason=="CUSTO_INVALIDO") why=10;
      Reject(pair,why);
      // Maximum allowed Call sale gives the best possible floor within residual upside limit.
      if(asset.size>0 && put.contract.size>0 && CPGrid(UnidadesAtivo/asset.size,asset) && CPGrid(UnidadesAtivo/put.contract.size,put.contract) && CPGrid(call.contract.minlot,call.contract))
      {
         double maxlots=MathMin(call.contract.maxlot,UnidadesAtivo*(1-ParticipacaoMinimaPct/100)/call.contract.size);
         double lots=call.contract.minlot+MathFloor((maxlots-call.contract.minlot)/call.contract.step+1e-9)*call.contract.step;
         if(CPGrid(lots,call.contract))
         {
            ZeroMemory(result); result.n=UnidadesAtivo; result.m=lots*call.contract.size;
            result.cost=UnidadesAtivo*(qs.tick.ask+qp.tick.ask)-result.m*qc.tick.bid+CustosEstimados;
            result.assetLots=UnidadesAtivo/asset.size; result.putLots=UnidadesAtivo/put.contract.size; result.callLots=lots;
            result.vmin=UnidadesAtivo*put.strike; result.lmin=result.vmin-result.cost;
            if(result.cost>0 && result.m>0 && result.m<UnidadesAtivo)
            {
               result.rmin=result.lmin/result.cost; result.up=(UnidadesAtivo-result.m)/UnidadesAtivo;
               if(result.rmin<0 && result.rmin>=-ProximidadeEquilibrioPct/100)
               { nearCount++; Record(pair,result,"PROXIMO_EQUILIBRIO",qs,qp,qc); }
            }
         }
      }
      return;
   }
   observations++; bestReturn=MathMax(bestReturn,result.rmin); bestUp=MathMax(bestUp,result.up);
   ulong mono=GetTickCount64(); datetime local=TimeLocal(); bool initial=!pair.active;
   if(pair.active && (MathAbs(pair.m-result.m)>1e-8 || mono-pair.lastmono>(ulong)MaxLacunaObservacaoSeg*1000))
   { Finish(pair,"QUANTIDADE_ALTERADA_OU_LACUNA"); initial=true; }
   if(!pair.active)
   {
      pair.active=true; pair.start=local; pair.duration=0; pair.m=result.m; pair.lastlog=0;
      string id=put.symbol+"|"+call.symbol+"|"+D(result.m); Seen(id);
      Event("INICIO_OBSERVACAO",id);
   }
   else pair.duration+=(mono-pair.lastmono)/1000.0;
   pair.last=local; pair.lastmono=mono; maxDuration=MathMax(maxDuration,pair.duration);
   string liquidity=Liquidity(put.basis,put.symbol,call.symbol,qs.tick.ask,qp.tick.ask,qc.tick.bid);
   string classification=StringFind(liquidity,"BOOK_OBSERVADO")==0 ? "CANDIDATO_TEORICO_COM_BOOK_OBSERVADO" : "CANDIDATO_TEORICO_SEM_BOOK";
   Record(pair,result,classification,qs,qp,qc,initial);
   RequestBooks(put.basis,put.symbol,call.symbol);
}
void ResetDay()
{
   BreakAll("VIRADA_DIA"); CloseStreams();
   day=TimeToString(TimeLocal(),TIME_DATE); StringReplace(day,".","");
   for(int i=0;i<5;i++) streams[i].part=0;
   bytesDay=0; analyzed=0; validPairs=0; cycles=0; disconnects=0; nearCount=0; observations=0;
   cycleTotalMs=0; maxCycleMs=0;
   string found=""; long search=FileFindFirst(root+"\\"+day+"_*.csv",found);
   if(search!=INVALID_HANDLE)
   {
      do
      {
         if(StringFind(found,"eventos")<0)
         {
            long size=FileGetInteger(root+"\\"+found,FILE_SIZE,false);
            if(size>0) bytesDay+=size;
         }
      } while(FileFindNext(search,found));
      FileFindClose(search);
   }
   ArrayInitialize(rejects,0); ArrayResize(uniqueIds,0); bestReturn=-1e100; bestUp=0; maxDuration=0;
   firstCollect=0; lastCollect=0; quotaNotified=false; ioFailed=false; lastSummary=0;
   Event("DIA_INICIO","relogio_local; run="+runid);
}
int OnInit()
{
   timerCalls=0; timerTotalUs=0; maxTimerUs=0;
   selectCalls=0; selectFailures=0; maxSelectUs=0; maxTickUs=0; maxWriteUs=0;
   bookCaptured=0; bookStart=0; lastFlush=0;
   for(int i=0;i<5;i++) streams[i].handle=INVALID_HANDLE;
   if(IntervaloVarreduraSeg<1||AtualizarCatalogoSeg<60||UnidadesAtivo<=0||RetornoMinimoPct<0||ParticipacaoMinimaPct<=0||ParticipacaoMinimaPct>100||CustosEstimados<0||PrazoMinDias<0||PrazoMaxDias<PrazoMinDias||IdadeMaxCotacaoSeg<1||DiferencaMaxPernasSeg<0||CDIAnualPct<=-100||ProximidadeEquilibrioPct<0||LimiteParesPorTimer<1||PeriodoTrabalhoMs<100||PeriodoTrabalhoMs>1000||OrcamentoTimerMs<1||OrcamentoTimerMs>=PeriodoTrabalhoMs||MaxLacunaObservacaoSeg<1||RepetirRegistroSeg<1||LimiteArquivoMB<1||LimiteDiarioDetalhesMB<1) return INIT_PARAMETERS_INCORRECT;
   if(TestesAoIniciar && (!CPTests() || !SSTests())) return INIT_FAILED;
   int n=StringSplit(Ativos,',',targets); if(n<1||n>20) return INIT_PARAMETERS_INCORRECT;
   if(LimiteSimbolosMonitorados<n*3 || LimiteSimbolosMonitorados>2000 || NovasSelecoesPorSegundo<1 || NovasSelecoesPorSegundo>10 || DistanciaMaxStrikePct<0) return INIT_PARAMETERS_INCORRECT;
   for(int i=0;i<n;i++) { StringTrimLeft(targets[i]); StringTrimRight(targets[i]); if(targets[i]=="") return INIT_PARAMETERS_INCORRECT; }
   ArrayResize(uq,n); for(int i=0;i<n;i++) ZeroMemory(uq[i]);
   ArrayResize(assetContracts,n); ArrayResize(assetCurrencies,n);
   effectiveInterval=IntervaloVarreduraSeg;
   runid=I((long)TimeLocal())+"_"+I(ChartID()); FolderCreate(root);
   streams[0].name="catalogo_opcoes"; streams[0].header="coleta_local;opcao;subjacente;right_0_call_1_put;strike;vencimento_servidor_epoch;style_0_eur_1_amer;unidades_por_lote;min_lotes;step_lotes;max_lotes;moeda;metadados";
   streams[1].name="cotacoes"; streams[1].header="coleta_local;servidor_epoch;simbolo;tick_ms;bid;ask;last;volume_ultimo_negocio;volume_oferta;estado";
   streams[2].name="oportunidades";
   streams[2].header="coleta_local;id;classificacao;subjacente;put;call;strike;vencimento_epoch;unidades_ativo_put;unidades_call;lotes_ativo;lotes_put;lotes_call;ask_ativo;ask_put;bid_call;custo;custos_estimados;resultado_min;retorno_min_pct;retorno_anual_pct;participacao_pct;cdi_periodo_pct;excesso_cdi_pp;tick_ativo_ms;tick_put_ms;tick_call_ms;idade_max_s;diferenca_s;volume_oferta;inicio_local;ultima_local;intervalo_observado_s;estilo;ressalva";
   streams[3].name="eventos"; streams[3].header="coleta_local;evento;detalhes";
   streams[4].name="proximas_equilibrio"; streams[4].header=streams[2].header;
   connected=(bool)TerminalInfoInteger(TERMINAL_CONNECTED); ResetDay();
   Event("INICIALIZACAO","build="+SCBuild+";compilado="+Stamp(__DATETIME__)+";ativos="+Ativos+";limite_simbolos="+I(LimiteSimbolosMonitorados)+";instalacao="+TerminalInfoString(TERMINAL_PATH)+";conectado="+I((long)connected));
   Print("SC_BUILD=",SCBuild,"; compilado=",Stamp(__DATETIME__),"; ativos=",Ativos,"; limite=",LimiteSimbolosMonitorados);
   if(ColetaHistorica) Event("HISTORICO","Executar DiagnosticoHistoricoSC01 em grafico separado; nao ha consultas sincronas neste EA.");
   Print("Scanner informativo: ",TerminalInfoString(TERMINAL_DATA_PATH),"\\MQL5\\Files\\",root,"; run=",runid);
   if(ioFailed) return INIT_FAILED;
   StartCatalog(); if(!EventSetMillisecondTimer(PeriodoTrabalhoMs)) return INIT_FAILED;
   return INIT_SUCCEEDED;
}
void TimerWork()
{
   PollBooks();
   string today=TimeToString(TimeLocal(),TIME_DATE); StringReplace(today,".","");
   if(today!=day) { Summary(); ResetDay(); StartCatalog(); }
   bool conn=(bool)TerminalInfoInteger(TERMINAL_CONNECTED);
   if(conn!=connected)
   {
      connected=conn;
      if(!conn) { disconnects++; BreakAll("DESCONECTADO"); ReleaseBooks(); bookCaptured=0; }
      Event(conn ? "RECONECTADO" : "DESCONECTADO","coleta retomada somente apos novas validacoes");
      scanning=false; nextScan=0;
   }
   if(building) CatalogStep();
   else if(awaitingSpot) { if(connected) SpotStep(); else spotWaitStart=GetTickCount64(); }
   else if(subscribing && connected) SubscriptionStep();
   else if(!scanning && TimeLocal()-lastCatalog>=AtualizarCatalogoSeg) StartCatalog();
   else if(connected)
   {
      if(!scanning && TimeLocal()>=nextScan)
      {
         generation++; pairCursor=0; scanning=true; cycleStart=GetTickCount64(); cycleLocalStart=TimeLocal();
         if(firstCollect==0) firstCollect=TimeLocal(); lastCollect=TimeLocal();
         for(int u=0;u<ArraySize(targets);u++) ReadQuote(targets[u],uq[u]);
      }
      if(scanning)
      {
         ulong began=GetTickCount64(); int processed=0;
         while(pairCursor<ArraySize(pairs) && processed<LimiteParesPorTimer && GetTickCount64()-began<(ulong)OrcamentoTimerMs)
         { Evaluate(pairs[pairCursor++]); processed++; }
         if(pairCursor>=ArraySize(pairs))
         {
            ulong elapsed=GetTickCount64()-cycleStart;
            scanning=false; cycles++; cycleTotalMs+=elapsed; maxCycleMs=MathMax(maxCycleMs,elapsed);
            effectiveInterval=MathMax(IntervaloVarreduraSeg,(int)MathMin(300,MathCeil(elapsed/1000.0)*2));
            nextScan=cycleLocalStart+effectiveInterval;
            Event("CICLO","pares="+I(pairCursor)+";duracao_ms="+I((long)elapsed)+";total_analisadas="+I(analyzed)+";monitorados="+I(ArraySize(monitorNames))+";intervalo_s="+I(effectiveInterval));
         }
      }
   }
   if(TimeLocal()-lastSummary>=60) Summary();
   if(GetTickCount64()-lastFlush>=5000)
   {
      for(int i=0;i<5;i++) if(streams[i].handle!=INVALID_HANDLE) FileFlush(streams[i].handle);
      lastFlush=GetTickCount64();
   }
}
void OnTimer()
{
   ulong start=GetMicrosecondCount(); TimerWork(); ulong elapsed=GetMicrosecondCount()-start;
   timerCalls++; timerTotalUs+=elapsed; maxTimerUs=MathMax(maxTimerUs,elapsed);
   if(elapsed>100000) Print("SC05 TIMER_LENTO us=",elapsed,"; catalogo=",building,"; assinaturas=",subscribing);
}
void OnDeinit(const int reason)
{
   EventKillTimer(); ReleaseBooks(); BreakAll("ENCERRAMENTO_LACUNA"); Event("ENCERRAMENTO",I(reason)); Summary(); CloseStreams();
}
