# Executa SelecaoStrikes.mqh traduzido mecanicamente para C# e compara com plataforma/selecao.py.
# Nao substitui o SSTests nativo, que roda no OnInit do scanner dentro do MT5.
$ErrorActionPreference = 'Stop'
$raiz = Split-Path $PSScriptRoot -Parent
$s = [IO.File]::ReadAllText("$raiz\SelecaoStrikes.mqh") -replace '(?m)^#.*$', ''
$s = $s -replace 'struct SSCandidate', 'public class SSCandidate' -replace '(?m)^   (int target;|long expiry;|double distance;|double strike;|string putSymbol|int put,call;)', '   public $1'
$s = $s -replace '\bout\b', 'saida' -replace 'const SSCandidate &items\[\]', 'SSCandidate[] items' -replace 'const SSCandidate &', 'SSCandidate ' -replace 'const string &names\[\]', 'string[] names'
$s = $s -replace '(?<=[(,])SSCandidate &items\[\]', 'ref SSCandidate[] items' -replace 'int &(\w+)\[\]', 'ref int[] $1'
$s = $s -replace 'SSCandidate x\[\]; int saida\[\];', 'SSCandidate[] x=new SSCandidate[0]; int[] saida=new int[0];' -replace 'int (order|used)\[\];', 'int[] $1=new int[0];' -replace 'string names\[\];', 'string[] names=new string[0];'
$s = $s -replace 'double (refs|nearest)\[3\]=', 'double[] $1=' -replace 'double strikes\[3\]\[6\]=\{\{(.*?)\},\{(.*?)\},\{(.*?)\}\}', 'double[][] strikes={new double[]{$1},new double[]{$2},new double[]{$3}}'
$s = $s -replace 'ArrayResize\((\w+),([^;]+?)(,256|,64)?\);', 'ArrayResize(ref $1,$2);' -replace 'SSSortRange\(items,order', 'SSSortRange(items,ref order' -replace 'SSOrder\(items,order\)', 'SSOrder(items,ref order)'
$s = $s -replace 'SSAdd\(x,', 'SSAdd(ref x,' -replace ',(saida)\)', ',ref $1)' -replace 'Print\(.*\);', 'Console.WriteLine("SSTests (.NET): falhas="+failures);'
$s = $s -replace '(?m)^(bool|double|int|void) (SS\w+)\(', 'public static $1 $2('
$i = $s.IndexOf('public static double SSDistance')
$apoio = @'
static double MathAbs(double a){return Math.Abs(a);}
static bool MathIsValidNumber(double a){return !double.IsNaN(a)&&!double.IsInfinity(a);}
static int ArraySize<T>(T[] a){return a.Length;}
static void ArrayResize<T>(ref T[] a,int n){int o=a.Length;Array.Resize(ref a,n);if(typeof(T)==typeof(SSCandidate))for(int i=o;i<n;i++)a[i]=(T)(object)new SSCandidate();}
static void ArrayInitialize(int[] a,int v){for(int i=0;i<a.Length;i++)a[i]=v;}
static int StringCompare(string a,string b){return Math.Sign(string.CompareOrdinal(a,b));}
static string IntegerToString(long v){return v.ToString();}
static string DoubleToString(double v,int d){return v.ToString("F"+d,System.Globalization.CultureInfo.InvariantCulture);}
public static string Rodar(string[] linhas,int ativos,int porAtivo,double faixa){
 var x=new SSCandidate[linhas.Length]; var ci=System.Globalization.CultureInfo.InvariantCulture;
 for(int i=0;i<x.Length;i++){var c=linhas[i].Split('|');x[i]=new SSCandidate{target=int.Parse(c[0]),expiry=long.Parse(c[1]),strike=double.Parse(c[2],ci),putSymbol=c[4],callSymbol=c[5]};x[i].distance=SSDistance(x[i].strike,double.Parse(c[3],ci));}
 int[] r=new int[0]; SSSelect(x,ativos,porAtivo,faixa,ref r); var s=new string[r.Length];
 for(int i=0;i<r.Length;i++)s[i]=x[r[i]].putSymbol+"/"+x[r[i]].callSymbol; return string.Join(",",s);}
'@
Add-Type -Language CSharp -TypeDefinition ("using System;`n" + $s.Substring(0, $i) + "`npublic static class Sel {`n" + $apoio + $s.Substring($i) + "`n}")
if (-not [Sel]::SSTests()) { throw 'SSTests falhou' }
Push-Location $raiz
try {
   foreach ($caso in @(@(33, 10, 14), @(48, 10, 14), @(166, 10, 60), @(20, 0, 14))) {
      $py = "import sys;sys.path.insert(0,'testes');from test_selecao import *;a=formar_pares(CONTRATOS,PRECOS,AGORA,1,$($caso[2]))`nfor p in a: print(ATIVOS.index(p.ativo),p.vencimento,repr(p.strike),repr(PRECOS[p.ativo]),p.put,p.call,sep='|')`nprint('#'+','.join(p.put+'/'+p.call for p in selecionar(a,ATIVOS,$($caso[0]),$($caso[1]))))"
      $saida = $py | python -
      $linhas = [string[]]($saida | Where-Object { $_ -notlike '#*' }); $esperado = ($saida | Where-Object { $_ -like '#*' }).Substring(1)
      $obtido = [Sel]::Rodar($linhas, 3, $caso[0], $caso[1])
      if ($obtido -cne $esperado) { throw "Divergencia no caso $caso" }
      "limite=$($caso[0]) faixa=$($caso[1]) candidatos=$($linhas.Count) escolhidos=$($obtido.Split(',').Count): identico ao Python"
   }
} finally { Pop-Location }
