export const MIN = 60_000, DAY = 1440 * MIN, PERIOD = 3 * MIN;
export const labels = {reply:'Sem resposta', promise:'Entrega combinada', follow:'Aguardando retorno'};
export const norm = (s='') => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const professional=/\b(agencia|cliente|briefing|brief|campanha|criativos?|midia|relatorio|contrato|proposta|orcamento|aprovacao|pauta|layout|trafego|equipe|producao|branding|performance|fatura|financeiro|entrega|orcamentos|comercial|negocio|conteudo|reuniao|ads)\b/g;
const personal=/\b(familia|mamae|papai|vovo|vozinha|irmao|irma|mae|pai|churrasco|aniversario|futebol|primos|almoco de domingo|amor|jantar em casa)\b/g;
export function classify(name, texts) {
  const score=(rx)=>new Set(norm(name).match(rx)||[]).size*3+new Set(norm(texts.join(' ')).match(rx)||[]).size;
  const p=score(personal), w=score(professional);
  return w>=2 && w>=p+2 ? 'work' : p>=2 && p>=w+2 ? 'personal' : 'review';
}
export const wantReply = s=>/\?|\b(pode[m]?|consegue[m]?|precis[oa]|aguardo|por favor|confirma|me (?:mande|envie|avise)|me (?:retorna|responde)|estou esperando|fico no aguardo)\b/.test(norm(s));
const promise = s=>!/\b(nao|nunca|talvez)\s+(?:te |lhe |vou |consigo )*(?:envi|mand|entreg|retorn|consegu|promet|pass|sub)/.test(s) && /\b(vou (?:te |lhe |lhes )?(?:enviar|mandar|entregar|retornar|confirmar|subir|publicar|passar|revisar|atualizar|agendar|encaminhar|fazer|finalizar|preparar)|(?:te |lhe )?(?:envio|entrego|encaminho|retorno|te mando)\b|fica (?:combinado|marcado)|me comprometo)\b/.test(s);
const delivered = s=>!/\b(nao|ainda nao)\s+(?:te )?(enviei|mandei|entreguei|publiquei|finalizei|segue)/.test(s) && /\b(enviei|mandei|entreguei|publiquei|finalizei|segue (?:o |a |em anexo)|aqui esta)\b/.test(s);
const tokenStop = new Set('para pela pelo hoje amanha sobre ainda assim segue segue envio mandei enviei cliente enviar mandar entreguei entregue anexo arquivo retorno combinado final depois ate vou documentos voce voces midia transcricao essa esse aquela seguem anexado assunto mesmo mesma estao como sobreja'.split(' '));
const terms=s=>norm(s).match(/[a-z0-9]{4,}/g)?.filter(w=>!tokenStop.has(w))||[];
const overlaps=(a,b)=>terms(a).some(w=>terms(b).includes(w));
const fmt = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'});
export function dueAt(text, at) {
  const s=norm(text), time=s.match(/\b(?:as\s+|ate\s+(?:as\s+)?)([01]?\d|2[0-3])(?:h(?:(\d\d))?|:(\d\d))?\b|\b([01]?\d|2[0-3])h(\d\d)?\b/);
  const calendar=s.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
  const weekdays=['domingo','segunda','terca','quarta','quinta','sexta','sabado'];
  const weekday=weekdays.findIndex(k=>new RegExp('\\b'+k+'\\b').test(s));
  if (!time&&!calendar&&weekday<0&&!/\b(hoje|amanha)\b/.test(s)) return null;
  const [yr,mo,dy]=fmt.format(new Date(at)).split('-').map(Number);
  let base=Date.UTC(yr,mo-1,dy,3);
  if (calendar) {
    const date=+calendar[1],month=+calendar[2],year=+calendar[3]||yr;
    if(month<1||month>12||date<1||date>31||new Date(Date.UTC(year,month-1,date)).getUTCMonth()!==month-1) return null;
    base=Date.UTC(year,month-1,date,3);
  } else if(/\bamanha\b/.test(s)) base+=DAY;
  else if(weekday>=0) base+=((weekday-new Date(base).getUTCDay()+7)%7)*DAY;
  const hour=time?Number(time[1]??time[4]):18, minute=time?Number(time[2]??time[3]??time[5]??0):0;
  return minute<60 ? base+(hour*60+minute)*MIN : null;
}
// Rebuild signals deterministically from evidence, not from read/unread ticks.
export function derive(chat,messages,delay=15*MIN) {
  const pending=new Map(), promises=new Map(), waits=new Map();
  for (const m of messages) {
    const s=norm(m.body), own=!!m.mine, isGroup=chat.kind==='group', thread=m.sender||m.chat;
    if (!own) {
      for (const [k,f] of waits) if(!isGroup||m.quoted===f.m.id) waits.delete(k);
      if (/\b(ja resolvi|questao resolvida|pode desconsiderar|nao precisa mais responder)\b|\bnao precisa responder[.!]?$/.test(s.trim())) {pending.delete(thread);continue;}
      if ((!isGroup||m.directed||!!chat.watch) && (wantReply(s)||m.ai==='reply')) pending.set(thread,{m,type:'reply',at:m.at+delay});
    } else {
      if (!isGroup) pending.clear();
      else for(const [k,p] of pending) if(m.quoted===p.m.id||(m.target&&m.target===k)) pending.delete(k);
      if (delivered(s)||m.media) for(const [k,p] of promises) {
        if (m.quoted===p.m.id || overlaps(p.m.body,m.body)) promises.delete(k);
      }
      if (promise(s)||m.ai==='promise') {
        const due=dueAt(s,m.at);
        promises.set(m.id,{m,type:'promise',due,at:due?Math.max(m.at,due-30*MIN):m.at+2*60*MIN});
      } else if (/\b(aguardo|aguardando|fico no aguardo|me avise|me confirme|pode (?:me )?(?:confirmar|retornar|aprovar))\b/.test(s)||m.ai==='follow') {
        waits.set(thread,{m,type:'follow',at:m.at+DAY});
      }
    }
  }
  return [...pending.values(),...promises.values(),...waits.values()];
}
