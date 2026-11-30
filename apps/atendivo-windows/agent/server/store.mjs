import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {classify,derive,DAY,MIN,PERIOD,labels} from './rules.mjs';
export const key=s=>createHash('sha256').update(String(s)).digest('hex').slice(0,32);
export class Store {
  constructor(file=':memory:') {
    this.db=new DatabaseSync(file);this.db.exec(`
    PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth(k TEXT PRIMARY KEY,v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,category TEXT DEFAULT 'review',manual INTEGER DEFAULT 0,watch INTEGER DEFAULT 0,ai INTEGER DEFAULT 0,dirty INTEGER DEFAULT 1,last INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS msgs(chat TEXT REFERENCES chats ON DELETE CASCADE,id TEXT,mine INTEGER,body TEXT,at INTEGER,sender TEXT,quoted TEXT,target TEXT,directed INTEGER,media INTEGER,ai TEXT,PRIMARY KEY(chat,id));
    CREATE INDEX IF NOT EXISTS msgtime ON msgs(chat,at);
    CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY,chat TEXT REFERENCES chats ON DELETE CASCADE,mid TEXT,type TEXT,opened INTEGER,ready INTEGER,due INTEGER,active INTEGER DEFAULT 1,done INTEGER DEFAULT 0,notified INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS bycase ON cases(active,done,ready);
    CREATE TABLE IF NOT EXISTS deliveries(id INTEGER PRIMARY KEY,at INTEGER,state TEXT,count INTEGER);
    CREATE TABLE IF NOT EXISTS local_decisions(case_id TEXT PRIMARY KEY,mode TEXT NOT NULL CHECK(mode IN ('adiado','resolvido')),until INTEGER NOT NULL);
    `);
  }
  tx(fn){this.db.exec('BEGIN IMMEDIATE');try{const v=fn();this.db.exec('COMMIT');return v;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  meta(k,v){ if (v===undefined) return this.db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v; this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k,String(v)); }
  chat(id,name,kind='direct') {
    this.db.prepare(`INSERT INTO chats(id,name,kind) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=coalesce(nullif(excluded.name,''),chats.name),dirty=CASE WHEN excluded.name!='' AND excluded.name!=chats.name THEN 1 ELSE chats.dirty END`).run(id,(name||'').slice(0,110),kind);
  }
  ingest(m) {
    if(!m.id||!m.chat||!Number.isSafeInteger(m.at)||m.at<=0) return false;
    const result=this.db.prepare('INSERT OR IGNORE INTO msgs(chat,id,mine,body,at,sender,quoted,target,directed,media) VALUES(?,?,?,?,?,?,?,?,?,?)').run(m.chat,String(m.id),+!!m.mine,String(m.body||'').slice(0,2400),m.at,m.sender||'',m.quoted||'',m.target||'',+!!m.directed,+!!m.media);
    if(result.changes) this.db.prepare('UPDATE chats SET dirty=1,last=max(last,?) WHERE id=?').run(m.at,m.chat);
    return !!result.changes;
  }
  forget(chat,id) {
    this.db.prepare('DELETE FROM msgs WHERE chat=? AND id=?').run(chat,id);
    this.db.prepare('DELETE FROM cases WHERE chat=? AND mid=?').run(chat,id);
    this.db.prepare('UPDATE chats SET dirty=1 WHERE id=?').run(chat);
  }
  setCategory(id,cat) {
    if (!['work','personal','review','auto'].includes(cat)) throw Error('Categoria inválida.');
    return this.db.prepare('UPDATE chats SET category=?,manual=?,ai=CASE WHEN ?=\'work\' THEN ai ELSE 0 END,dirty=1 WHERE id=?').run(cat==='auto'?'review':cat,+(cat!=='auto'),cat,id).changes;
  }
  watch(id,flag){return this.db.prepare("UPDATE chats SET watch=?,dirty=1 WHERE id=? AND kind='group' AND category='work'").run(+flag,id).changes;}
  allowAI(id,flag){return this.db.prepare("UPDATE chats SET ai=? WHERE id=? AND category='work' AND manual=1").run(+flag,id).changes;}
  resolve(id){return this.tx(()=>{this.db.prepare('DELETE FROM local_decisions WHERE case_id=?').run(id);return this.db.prepare('UPDATE cases SET done=1 WHERE id=? AND active=1 AND done=0').run(id).changes;});}
  decide(id,mode,until=Date.now()+60*MIN){
    if(mode==='limpar')return this.db.prepare('DELETE FROM local_decisions WHERE case_id=?').run(id).changes>0;
    if(mode==='resolvido')until=0;
    else if(mode!=='adiado')return false;
    if(mode==='adiado'&&(!Number.isSafeInteger(until)||until<=Date.now()||until>Date.now()+30*DAY))return false;
    const open=this.db.prepare('SELECT 1 FROM cases WHERE id=? AND active=1 AND done=0').get(id);if(!open)return false;
    this.db.prepare('INSERT OR REPLACE INTO local_decisions(case_id,mode,until) VALUES(?,?,?)').run(id,mode,until);return true;
  }
  snooze(id,until=Date.now()+60*MIN){
    if(!Number.isSafeInteger(until)||until<=Date.now()||until>Date.now()+30*DAY)return false;
    const open=this.db.prepare('SELECT 1 FROM cases WHERE id=? AND active=1 AND done=0').get(id);if(!open)return false;
    this.db.prepare("INSERT OR REPLACE INTO local_decisions(case_id,mode,until) VALUES(?,'adiado',?)").run(id,until);return true;
  }
  unsnooze(id){return this.db.prepare('DELETE FROM local_decisions WHERE case_id=?').run(id).changes>0;}
  scan(now=Date.now()) {
    return this.tx(()=>{
      const expiry=now-30*DAY;
      this.db.prepare('UPDATE chats SET dirty=1 WHERE id IN (SELECT DISTINCT chat FROM msgs WHERE at<?)').run(expiry);
      this.db.prepare('DELETE FROM msgs WHERE at<?').run(expiry);
      this.db.prepare('DELETE FROM cases WHERE opened<?').run(expiry);
      this.db.prepare('DELETE FROM deliveries WHERE at<?').run(expiry);
      for (const c of this.db.prepare('SELECT * FROM chats WHERE dirty=1').all()) {
        const msgs=this.db.prepare('SELECT * FROM msgs WHERE chat=? ORDER BY at,rowid').all(c.id);
        const category=c.manual?c.category:classify(c.name,msgs.slice(-15).map(m=>m.body));
        this.db.prepare('UPDATE chats SET category=?,dirty=0 WHERE id=?').run(category,c.id);
        this.db.prepare('UPDATE cases SET active=0 WHERE chat=?').run(c.id);
        for (const {m,type,at,due} of derive(c,msgs)) {
          this.db.prepare(`INSERT INTO cases(id,chat,mid,type,opened,ready,due) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET active=1,ready=excluded.ready,due=excluded.due`).run(key(JSON.stringify([c.id,m.id,type])),c.id,m.id,type,m.at,at,due??null);
        }
      }
      this.meta('lastScan',now);
    });
  }
  detail(id) {
    return this.db.prepare('SELECT id,body,mine,at FROM (SELECT rowid AS seq,id,body,mine,at FROM msgs WHERE chat=? ORDER BY at DESC,rowid DESC LIMIT 40) ORDER BY at,seq').all(id);
  }
  cases(){return this.db.prepare(`SELECT x.id,x.chat,x.type,x.opened,x.ready,x.due,x.notified,m.body,d.mode AS decision,d.until AS decisionUntil FROM cases x JOIN msgs m ON m.chat=x.chat AND m.id=x.mid LEFT JOIN local_decisions d ON d.case_id=x.id WHERE x.active=1 AND x.done=0 ORDER BY x.ready, x.id`).all();}
  snapshot(now=Date.now()) {
    return {chats:this.db.prepare("SELECT id,coalesce(nullif(name,''),'Conversa sem nome') name,kind,category,manual,watch,ai,last FROM chats ORDER BY last DESC,name COLLATE NOCASE").all(),items:this.cases(),lastScan:Number(this.meta('lastScan'))||null,period:PERIOD,serverTime:now,lastDelivery:this.db.prepare('SELECT at,state,count FROM deliveries ORDER BY id DESC LIMIT 1').get()||null};
  }
  fresh(now) {
    return this.db.prepare(`SELECT x.id,x.type,c.name,x.due FROM cases x JOIN chats c ON c.id=x.chat LEFT JOIN local_decisions d ON d.case_id=x.id
    WHERE c.category='work' AND x.active=1 AND x.done=0 AND x.notified=0 AND x.ready<=? AND coalesce(d.mode,'')!='resolvido' AND coalesce(d.until,0)<=? ORDER BY x.ready,x.id`).all(now,now);
  }
  async digest(send,now=Date.now()) {
    const fresh=this.fresh(now); if(!fresh.length) return 0;
    const counts={};for(const f of fresh) counts[f.type]=(counts[f.type]||0)+1;
    const clean=s=>(s||'Conversa sem nome').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,56);
    const msg=['Atendivo · Radar da agência',...Object.entries(counts).map(([t,n])=>labels[t]+': '+n),'',...fresh.slice(0,5).map(x=>'• '+clean(x.name)+' — '+labels[x.type]),...(fresh.length>5?['Outras pendências no painel.']:[]),'Abra a extensão para conferir a evidência.'].join('\n');
    // Reserva antes da chamada; em caso de confirmação ambígua, não duplica o alerta.
    const batch=this.tx(()=>{for(const f of fresh)this.db.prepare('UPDATE cases SET notified=1 WHERE id=?').run(f.id);
      return this.db.prepare("INSERT INTO deliveries(at,state,count) VALUES(?,'uncertain',?)").run(now,fresh.length).lastInsertRowid;});
    try {await send(msg);this.db.prepare("UPDATE deliveries SET state='sent' WHERE id=?").run(batch);} catch {return 0;}
    return fresh.length;
  }
  close(){this.db.close();}
}
