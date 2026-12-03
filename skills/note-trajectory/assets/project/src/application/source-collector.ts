import {id,type State,type Task} from '../core/model';
import {extractTaskRevision} from '../core/task-revisions';
import {observeNote} from '../core/observations';
import {localDate} from '../core/scheduler';
import type {Clock} from '../ports';
import type {ImportQuestion,LedgerTask,SourceFile,SourceReader,TrackedNote,WorkspaceData} from './workspace-types';

export interface CollectorHost {
  readonly data:WorkspaceData;
  readonly state:State;
  readonly tasks:LedgerTask[];
  isDisposed():boolean;
  now():Date;
  persist():Promise<void>;
  save():void;
  emit():void;
  setCompletion(task:LedgerTask,done:boolean,at:string):void;
  suggestTaskGroups():Promise<void>;
}

/** Owns source-note identity, draft tracking, import consent and collection. */
export class SourceCollector {
  readonly observed=new Map<string,TrackedNote>();
  private identities=new WeakMap<SourceFile,string>();
  private generations=new WeakMap<SourceFile,number>();
  private candidates=new Map<string,Task[]>();
  private imports=new Map<string,Promise<void>>();
  constructor(private host:CollectorHost,private source:SourceReader,private clock:Clock,private confirm:(question:ImportQuestion)=>Promise<boolean>){}
  private get data(){return this.host.data;}
  private get state(){return this.host.state;}
  private get tasks(){return this.host.tasks;}
  private allowed(file:SourceFile):boolean{return file.extension==='md'&&file.stat.size<=1_000_000&&!['.obsidian/','.trash/','kanban/'].some(p=>file.path.startsWith(p));}
  private known(file:SourceFile):TrackedNote|undefined{const key=this.identities.get(file);return key?this.observed.get(key):undefined;}
  private register(file:SourceFile):TrackedNote{
    let key=this.identities.get(file);
    if(!key){key=this.state.notes.find(n=>n.path===file.path&&!this.data.deletedNotes.includes(n.id))?.id??id('note');this.identities.set(file,key);}
    let n=this.observed.get(key);
    if(!n){const stored=this.state.notes.find(n=>n.id===key);n={id:key,path:file.path,text:'',version:stored?.version??0,indexed:false,dirty:false};this.observed.set(key,n);if(!stored)this.state.notes.push({id:key,path:file.path,text:'',version:0});}
    return n;
  }
  private receive(n:TrackedNote,text:string,indexed:boolean,dirty=false):void{
    const previous=this.candidates.get(n.id),oldText=previous?n.text:undefined;
    n.text=text;n.indexed=indexed;n.dirty=dirty;n.version++;delete n.error;
    const stored=this.state.notes.find(s=>s.id===n.id)!;stored.path=n.path;stored.version=n.version;stored.text=text;
    this.candidates.set(n.id,extractTaskRevision(stored,previous??this.data.tasks.filter(t=>t.noteId===n.id&&t.origin!=='manual'),oldText));
    this.host.emit();
    if(indexed&&!dirty)void this.collect(n.id).catch(error=>{n.error=error instanceof Error?error.message:String(error);this.host.emit();});
  }
  private async ingest(file:SourceFile,recordVisit:boolean):Promise<void>{
    if(this.host.isDisposed()||!this.allowed(file))return;
    const n=this.register(file),generation=(this.generations.get(file)??0)+1;this.generations.set(file,generation);
    if(recordVisit){observeNote(this.state,n.id,localDate(this.clock.now()));this.host.save();this.host.emit();}
    try{const packet=await this.source.read(file);if(this.host.isDisposed()||this.generations.get(file)!==generation)return;if(packet.text.length>1_000_000)throw new Error('文件超过 1MB 导入上限。');if(!n.dirty||n.text===packet.text)this.receive(n,packet.text,packet.indexed);}
    catch(error){if(!this.host.isDisposed()&&this.generations.get(file)===generation){n.error=error instanceof Error?error.message:String(error);this.host.emit();}}
    await this.imports.get(n.id);
  }
  async open(file:SourceFile):Promise<void>{await this.ingest(file,true);}
  async refresh(file:SourceFile):Promise<void>{await this.ingest(file,false);}
  edit(file:SourceFile,text:string):void{
    if(this.host.isDisposed()||!this.allowed(file)||text.length>1_000_000)return;
    const n=this.register(file),confirmed=n.indexed&&n.text===text;this.generations.set(file,(this.generations.get(file)??0)+1);
    this.receive(n,text,confirmed,!confirmed);observeNote(this.state,n.id,localDate(this.clock.now()));this.host.save();this.host.emit();
  }
  indexed(file:SourceFile,text:string):void{
    if(this.host.isDisposed()||!this.allowed(file)||text.length>1_000_000)return;const n=this.known(file);if(!n)return;
    this.generations.set(file,(this.generations.get(file)??0)+1);
    if(n.dirty&&n.text!==text){n.indexed=false;this.host.emit();return;}this.receive(n,text,true);
  }
  collect(noteId:string,force=false):Promise<void>{
    const running=this.imports.get(noteId);if(running)return running;
    const work=Promise.resolve().then(async()=>{
      const n=this.observed.get(noteId);if(this.host.isDisposed()||!n||!n.indexed||n.dirty)return;
      let candidates=this.candidates.get(noteId)??[],pending=candidates.filter(t=>!t.done&&t.text.trim()&&!this.data.tasks.some(old=>old.id===t.id&&old.deletedAt));
      // Existing accepted work still follows checked sources when permission for new work is skipped.
      let completed=false;const detectedAt=this.clock.now().toISOString();
      for(const candidate of candidates){const existing=this.tasks.find(t=>t.id===candidate.id);if(existing&&!existing.done&&candidate.done&&!candidate.ambiguous){this.host.setCompletion(existing,true,detectedAt);completed=true;}}
      if(completed){await this.host.persist();this.host.emit();}
      if(this.data.decisions[noteId]==='skip'&&!force)return;
      const hasNew=pending.some(t=>!this.tasks.some(existing=>existing.id===t.id));
      if(pending.length>5&&hasNew&&this.data.decisions[noteId]!=='allow'){
        const allow=await this.confirm({noteId,path:n.path,count:pending.length});
        if(this.host.isDisposed()||this.data.deletedNotes.includes(noteId))return;
        this.data.decisions[noteId]=allow?'allow':'skip';this.host.save();this.host.emit();if(!allow)return;
      }
      if(this.host.isDisposed())return;
      // Permission applies to this file, including later additions, as stated in the dialog.
      candidates=this.candidates.get(noteId)??[];const at=this.clock.now().toISOString(),added:string[]=[];
      for(const candidate of candidates){
        const existing=this.data.tasks.find(t=>t.id===candidate.id);
        if(existing?.deletedAt)continue;
        if(!candidate.text.trim()){if(existing)existing.line=candidate.line;continue;}
        if(existing){existing.text=candidate.text;existing.line=candidate.line;existing.ambiguous=candidate.ambiguous;existing.sourceUnavailable=false;existing.missingFromSource=false;if(candidate.done&&!candidate.ambiguous)this.host.setCompletion(existing,true,at);continue;}
        if(candidate.done||candidate.ambiguous)continue;
        // A repeated read used to mint a new block ID for the same line; drop the older ghost instead of stacking duplicates.
        const ghost=this.data.tasks.find(t=>t.noteId===noteId&&t.origin!=='manual'&&!t.deletedAt&&!t.done&&t.id!==candidate.id&&t.text.trim()===candidate.text.trim()&&!candidates.some(c=>c.id===t.id));
        if(ghost){this.data.tasks=this.data.tasks.filter(t=>t!==ghost);this.state.receipts=this.state.receipts.filter(r=>!r.taskIds.includes(ghost.id));}
        this.data.tasks.push({...candidate,done:false,collectedAt:at});added.push(candidate.id);
      }
      for(const task of this.tasks.filter(t=>t.noteId===noteId))if(!candidates.some(c=>c.id===task.id))task.missingFromSource=true;
      if(added.length)this.state.receipts.push({id:id('receipt'),noteId,taskIds:added,at});
      await this.host.persist();this.host.emit();void this.host.suggestTaskGroups().catch(error=>{n.error=String(error);this.host.emit();});
    }).finally(()=>{this.imports.delete(noteId);});
    this.imports.set(noteId,work);void work.catch(()=>{});return work;
  }
  renamed(file:SourceFile,oldPath?:string):void{
    if(this.host.isDisposed())return;
    const stored=this.state.notes.find(n=>n.id===this.identities.get(file)||n.path===oldPath);
    if(!stored)return;this.identities.set(file,stored.id);stored.path=file.path;
    const n=this.observed.get(stored.id);if(n)n.path=file.path;this.host.save();this.host.emit();
  }
  deleted(file:SourceFile):void{
    if(this.host.isDisposed())return;const key=this.identities.get(file)??this.state.notes.find(n=>n.path===file.path)?.id;if(!key)return;
    this.generations.set(file,(this.generations.get(file)??0)+1);this.observed.delete(key);this.candidates.delete(key);this.identities.delete(file);
    if(!this.data.deletedNotes.includes(key))this.data.deletedNotes.push(key);
    for(const task of this.tasks.filter(t=>t.noteId===key))task.sourceUnavailable=true;
    this.host.save();this.host.emit();
  }
  dispose():void{this.observed.clear();this.candidates.clear();}
}