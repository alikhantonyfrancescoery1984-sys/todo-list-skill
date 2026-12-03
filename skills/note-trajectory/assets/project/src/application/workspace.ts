import {folderCandidates,groupNameKey,type TaskGroup} from '../core/task-groups';
import {type PlannedTask,type TaskOptions,validReminder,parseTags,tagKey} from '../core/planning';
import {moduleCatalog,moduleForTask,INBOX_MODULE,type ManualModule,type ModuleRef} from '../core/modules';
import type {AnalyticsContext} from '../core/analytics';
import {id,type State} from '../core/model';
import type {Clock} from '../ports';
import {emptyWorkspace,type ImportQuestion,type LedgerTask,type SourceFile,type SourceReader,type TrackedNote,type WorkspaceData,type WorkspaceHooks,type WorkspaceStore} from './workspace-types';
import {validateWorkspace} from './workspace-schema';
import {SourceCollector,type CollectorHost} from './source-collector';

const validDate=(s:unknown):s is string=>typeof s==='string'&&Number.isFinite(Date.parse(s));

export {validateWorkspace} from './workspace-schema';
export {emptyWorkspace} from './workspace-types';
export type {SourceFile,SourceReader,LedgerTask,WorkspaceData,WorkspaceStore,ImportQuestion,TrackedNote,WorkspaceHooks} from './workspace-types';

export class WorkspaceController implements CollectorHost {
  readonly data:WorkspaceData;
  storageError='';
  private listeners=new Set<()=>void>();
  private saveTail:Promise<void>=Promise.resolve();
  private saveLoop:Promise<void>|undefined;
  private saveRequested=false;
  private disposed=false;
  private deletedSourceTasks=new Set<string>();
  private groupPrompt:Promise<void>|undefined;
  private moduleCache:ModuleRef[]|undefined;
  private collector:SourceCollector;
  constructor(source:SourceReader,private clock:Clock,private store:WorkspaceStore,confirm:(question:ImportQuestion)=>Promise<boolean>,raw:unknown=null,private hooks:WorkspaceHooks={}){
    this.data=raw===null?emptyWorkspace():validateWorkspace(raw);
    this.collector=new SourceCollector(this,source,clock,confirm);
  }
  get observed():Map<string,TrackedNote>{return this.collector.observed;}
  get groups():TaskGroup[]{return this.data.taskGroups.filter(g=>!g.deletedAt);}
  get state():State{return this.data.state;}
  get tasks():LedgerTask[]{return this.data.tasks.filter(t=>!t.deletedAt);}
  now():Date{return this.clock.now();}
  isDisposed():boolean{return this.disposed;}
  get analyticsContext():AnalyticsContext{return {tasks:this.data.tasks,manualModules:this.data.manualModules,hiddenModules:this.data.hiddenModules,sourceModuleNames:this.data.sourceModuleNames};}
  get modules():ModuleRef[]{return this.moduleCache??=moduleCatalog(this.state,this.data.manualModules,this.data.hiddenModules,undefined,this.data.sourceModuleNames);}
  taskModule(task:LedgerTask):ModuleRef{return moduleForTask(task,task.noteId,this.state,this.modules,this.data.manualModules);}
  taskInModule(task:LedgerTask,moduleId:string):boolean{return task.origin==='manual'?(task.moduleIds?.length?task.moduleIds.includes(moduleId):moduleId===INBOX_MODULE):this.taskModule(task).id===moduleId;}
  get pending():LedgerTask[]{return this.tasks.filter(t=>!t.done);}
  title(noteId:string):string{return this.state.notes.find(n=>n.id===noteId)?.path.split('/').at(-1)?.replace(/\.md$/,'')??'来源不可用';}
  /** Nearest folder of the source note at any depth, shown as the task's #tag. */
  folderTag(noteId:string):string|undefined{const path=this.state.notes.find(n=>n.id===noteId)?.path;if(!path)return;const parts=path.split('/');return parts.length>1?parts.at(-2):undefined;}
  subscribe(fn:()=>void):()=>void{this.listeners.add(fn);return()=>this.listeners.delete(fn);}
  emit():void{this.moduleCache=undefined;if(!this.disposed)for(const fn of this.listeners)fn();}
  snapshot():WorkspaceData{
    const result=structuredClone(this.data);
    // Persist accepted task snippets and metadata, never complete source-note bodies.
    for(const note of result.state.notes)note.text='';
    return result;
  }
  persist():Promise<void>{
    // Coalesce same-tick bursts, but always schedule a follow-up write when state changes mid-flight.
    this.saveRequested=true;
    if(!this.saveLoop){
      const previous=this.saveTail;
      const loop=Promise.resolve().then(()=>this.flushSaves(previous));
      this.saveLoop=loop;this.saveTail=loop.catch(()=>{});
      void loop.finally(()=>{if(this.saveLoop===loop)this.saveLoop=undefined;}).catch(()=>{});
    }
    return this.saveLoop;
  }
  private async flushSaves(previous:Promise<void>):Promise<void>{
    await previous.catch(()=>{});
    while(this.saveRequested){
      this.saveRequested=false;
      const snapshot=this.snapshot();
      try{await this.store.save(snapshot);this.storageError='';this.emit();}
      catch(error){this.saveRequested=false;this.storageError='保存失败，待办尚未写入磁盘：'+(error instanceof Error?error.message:String(error));this.emit();throw error;}
    }
  }
  save():void{void this.persist().catch(()=>{});}
  async ready():Promise<void>{await this.saveTail;}
  async open(file:SourceFile):Promise<void>{await this.collector.open(file);}
  async refresh(file:SourceFile):Promise<void>{await this.collector.refresh(file);}
  edit(file:SourceFile,text:string):void{this.collector.edit(file,text);}
  indexed(file:SourceFile,text:string):void{this.collector.indexed(file,text);}
  collect(noteId:string,force=false):Promise<void>{return this.collector.collect(noteId,force);}
  renamed(file:SourceFile,oldPath?:string):void{this.collector.renamed(file,oldPath);}
  deleted(file:SourceFile):void{this.collector.deleted(file);}
  async createTask(text:string,taskId=id('task-manual'),options:TaskOptions={}):Promise<string>{
    if(this.disposed)throw new Error('插件已关闭。');const value=this.taskText(text),details=this.taskDetails(options),noteId='note-manual-tasks';if(!parseTags(value).body)throw new Error('标签以外还需要填写待办名称。');
    const existing=this.data.tasks.find(t=>t.id===taskId);
    if(existing){if(existing.origin!=='manual'||existing.deletedAt)throw new Error('待办身份不可复用。');await this.updateTask(taskId,value,options);return taskId;}
    if(options.moduleId&&!this.modules.some(m=>m.id===options.moduleId&&!m.hidden))throw new Error('所选模块不存在。');const moduleIds=options.moduleId?[options.moduleId]:this.assignTags(value);
    if(!this.state.notes.some(n=>n.id===noteId))this.state.notes.push({id:noteId,path:'手动待办',text:'',version:0});
    const at=this.clock.now().toISOString();
    this.data.tasks.push({id:taskId,noteId,text:value,line:0,done:false,ambiguous:false,collectedAt:at,origin:'manual',...details,moduleIds,groupId:options.newGroupName?this.ensureTaskGroup(options.newGroupName).id:details.groupId});
    this.state.receipts.push({id:id('receipt'),noteId,taskIds:[taskId],at});this.emit();await this.persist();return taskId;
  }
  private taskText(text:string):string{const value=text.trim();if(!value)throw new Error('请输入待办名称。');if(value.length>2000)throw new Error('待办名称最多 2000 个字符。');return value;}
  private taskDetails(options:TaskOptions,task?:LedgerTask):Pick<LedgerTask,'dueAt'|'reminder'|'groupId'|'groupExcluded'|'horizon'>{
    const dueAt=options.dueAt===undefined?task?.dueAt:options.dueAt??undefined;
    const reminder=options.reminder===undefined?(options.dueAt===null?undefined:task?.reminder):options.reminder??undefined;
    if(dueAt!==undefined&&(!validDate(dueAt)||!/[Tt].*(?:Z|[+-]\d{2}:\d{2})$/.test(dueAt)))throw new Error('截止时间需要完整日期、时间和时区。');
    if(reminder&&(!dueAt||!validReminder(reminder)))throw new Error('先设置截止时间，再填写非负的天或小时提醒。');
    if(options.newGroupName!==undefined)this.validGroupName(options.newGroupName);
    if(options.newGroupName&&options.groupId)throw new Error('请选择已有分组或创建新分组。');
    const groupId=options.groupId===null?undefined:options.groupId??task?.groupId;
    if(groupId&&!this.groups.some(g=>g.id===groupId))throw new Error('待办分组已删除，请重新选择。');
    const horizon=options.horizon??task?.horizon;if(horizon&&!['today','next','later'].includes(horizon))throw new Error('待办时间范围无效。');
    return {dueAt,reminder:reminder?{...reminder}:undefined,groupId,groupExcluded:options.newGroupName||options.groupId?undefined:options.groupId===null?true:task?.groupExcluded,horizon};
  }
  previewTags(text:string):{tag:string;module:ModuleRef|undefined}[]{return parseTags(text).tags.map(tag=>({tag,module:this.modules.find(m=>[m.name,...m.aliases].some(name=>tagKey(name)===tagKey(tag)))}));}
  private assignTags(text:string):string[]{
    const tags=parseTags(text).tags;if(tags.some(tag=>!tagKey(tag)||tag.length>80))throw new Error('标签需要有效名称，且最多 80 个字符。');
    if(!tags.length){let inbox=this.data.manualModules.find(m=>m.id===INBOX_MODULE);if(!inbox){inbox={id:INBOX_MODULE,name:'手动待办',aliases:[],createdAt:this.clock.now().toISOString()};this.data.manualModules.push(inbox);}else delete inbox.deletedAt;this.moduleCache=undefined;return [INBOX_MODULE];}
    return tags.map(tag=>{let module=this.modules.find(m=>[m.name,...m.aliases].some(name=>tagKey(name)===tagKey(tag)));if(!module){const m:ManualModule={id:tagKey(tag)===tagKey('手动待办')?INBOX_MODULE:id('module'),name:tag,aliases:[],createdAt:this.clock.now().toISOString()};const old=this.data.manualModules.findIndex(v=>v.id===m.id);if(old>=0)this.data.manualModules[old]=m;else this.data.manualModules.push(m);this.moduleCache=undefined;module={...m,kind:'manual',hidden:false};}this.data.hiddenModules=this.data.hiddenModules.filter(k=>k!==module!.id);return module.id;});
  }
  async renameTask(taskId:string,text:string):Promise<void>{return this.updateTask(taskId,text);}
  async updateTask(taskId:string,text:string,options:TaskOptions={}):Promise<void>{
    if(this.disposed)return;const value=this.taskText(text),task=this.tasks.find(t=>t.id===taskId);if(!task)throw new Error('待办已删除。');const details=this.taskDetails(options,task);
    if(options.moduleId&&!this.modules.some(m=>m.id===options.moduleId&&!m.hidden))throw new Error('所选模块不存在。');if(task.origin==='manual'){if(!parseTags(value).body)throw new Error('标签以外还需要填写待办名称。');const moduleIds=options.moduleId?[options.moduleId]:this.assignTags(value);task.text=value;task.moduleIds=moduleIds;}else{task.label=value;if(options.moduleId)task.moduleIds=[options.moduleId];}
    if(options.newGroupName)details.groupId=this.ensureTaskGroup(options.newGroupName).id;Object.assign(task,details);this.emit();await this.persist();
  }
  private validGroupName(name:string):string{const value=name.trim();if(!value||value.length>80)throw new Error('分组名称需要 1–80 个字符。');return value;}
  private ensureTaskGroup(name:string,folder?:string):TaskGroup{const value=this.validGroupName(name),existing=this.groups.find(g=>groupNameKey(g.name)===groupNameKey(value));if(existing)return existing;const group:TaskGroup={id:id('task-group'),name:value,createdAt:this.clock.now().toISOString(),...(folder?{folder}:{})};this.data.taskGroups.push(group);return group;}
  async createGroup(name:string):Promise<string>{const group=this.ensureTaskGroup(name);this.emit();await this.persist();return group.id;}
  async renameGroup(groupId:string,name:string):Promise<void>{const group=this.groups.find(g=>g.id===groupId);if(!group)throw new Error('分组已删除。');const value=this.validGroupName(name);if(this.groups.some(g=>g.id!==groupId&&groupNameKey(g.name)===groupNameKey(value)))throw new Error('已有同名分组。');group.name=value;this.emit();await this.persist();}
  async removeGroup(groupId:string):Promise<void>{const group=this.data.taskGroups.find(g=>g.id===groupId);if(!group)return;group.deletedAt??=this.clock.now().toISOString();if(group.folder)this.data.groupDecisions[group.folder]='skip';for(const task of this.data.tasks)if(task.groupId===groupId){delete task.groupId;task.groupExcluded=true;}this.emit();await this.persist();}
  suggestTaskGroups():Promise<void>{
    if(this.groupPrompt)return this.groupPrompt;if(!this.hooks.confirmGroup||this.disposed)return Promise.resolve();
    const work=Promise.resolve().then(async()=>{
      for(const [folder] of folderCandidates(this.tasks,this.state.notes)){
        if(this.disposed)return;let members=folderCandidates(this.tasks,this.state.notes).get(folder)??[];members=members.filter(t=>!t.sourceUnavailable);
        const existing=this.groups.find(g=>g.folder===folder);
        if(existing){for(const t of members)t.groupId=existing.id;if(members.length){this.emit();await this.persist();}continue;}
        if(members.length<=3||this.data.groupDecisions[folder]==='skip')continue;
        const allow=await this.hooks.confirmGroup!({folder,count:members.length});if(this.disposed)return;
        this.data.groupDecisions[folder]=allow?'allow':'skip';
        members=(folderCandidates(this.tasks,this.state.notes).get(folder)??[]).filter(t=>!t.sourceUnavailable);
        if(allow&&members.length>3){const base=folder.split('/').at(-1)!.slice(0,60);let name=base,index=2;while(this.groups.some(g=>groupNameKey(g.name)===groupNameKey(name)))name=base+' ('+index+++')';const group=this.ensureTaskGroup(name,folder);for(const t of members)t.groupId=group.id;}
        this.emit();await this.persist();
      }
    }).finally(()=>{this.groupPrompt=undefined;});this.groupPrompt=work;return work;
  }
  moduleTaskCount(moduleId:string):number{return this.tasks.filter(t=>this.taskInModule(t,moduleId)).length;}
  async createModule(name:string):Promise<string>{
    const value=name.trim();if(!value||!tagKey(value)||value.length>80)throw new Error('模块名称需要 1–80 个字符。');if(this.modules.some(m=>tagKey(m.name)===tagKey(value)))throw new Error('已有同名模块。');
    const module:ManualModule={id:id('module'),name:value,aliases:[],createdAt:this.clock.now().toISOString()};this.data.manualModules.push(module);this.emit();await this.persist();return module.id;
  }
  async assignTaskModule(taskId:string,moduleId:string):Promise<void>{
    const task=this.tasks.find(t=>t.id===taskId),module=this.modules.find(m=>m.id===moduleId&&!m.hidden);if(!task)throw new Error('待办已删除。');if(!module)throw new Error('目标模块不存在。');task.moduleIds=[moduleId];this.emit();await this.persist();
  }
  async assignTaskHorizon(taskId:string,horizon:'today'):Promise<void>{
    const task=this.tasks.find(t=>t.id===taskId);if(!task)throw new Error('待办已删除。');task.horizon=horizon;this.emit();await this.persist();
  }
  async renameModule(moduleId:string,name:string):Promise<void>{
    if(this.disposed)return;const module=this.data.manualModules.find(m=>m.id===moduleId&&!m.deletedAt),source=this.modules.find(m=>m.id===moduleId&&m.kind==='source');const value=name.trim();if(!module&&!source)throw new Error('模块不存在。');if(!value||!tagKey(value)||value.length>80)throw new Error('模块名称需要 1–80 个字符。');
    const collision=this.modules.find(m=>m.id!==moduleId&&[m.name,...m.aliases].some(n=>tagKey(n)===tagKey(value)));if(collision)throw new Error('已有同名模块，请使用其它名称。');
    if(source)this.data.sourceModuleNames[moduleId]=value;else{if(tagKey(module!.name)!==tagKey(value)&&!module!.aliases.some(a=>tagKey(a)===tagKey(module!.name)))module!.aliases.push(module!.name);module!.name=value;}this.emit();await this.persist();
  }
  async removeModule(moduleId:string):Promise<void>{
    if(this.disposed)return;
    if(moduleId===INBOX_MODULE)throw new Error('「手动待办」是未分类收件箱，不能删除；请把任务拖到其它模块。');
    const deleted=this.data.manualModules.find(m=>m.id===moduleId);const module=this.modules.find(m=>m.id===moduleId)??(deleted?{...deleted,kind:'manual' as const,hidden:true}:undefined);if(!module)throw new Error('模块已不存在。');const at=this.clock.now().toISOString();
    const inbox=this.data.manualModules.find(m=>m.id===INBOX_MODULE);
    if(!inbox)this.data.manualModules.push({id:INBOX_MODULE,name:'手动待办',aliases:[],createdAt:at});else delete inbox.deletedAt;
    for(const t of this.tasks)if(this.taskInModule(t,moduleId))t.moduleIds=[INBOX_MODULE];
    if(module.kind==='manual')this.data.manualModules.find(m=>m.id===moduleId)!.deletedAt??=at;else if(!this.data.hiddenModules.includes(moduleId))this.data.hiddenModules.push(moduleId);
    this.emit();await this.persist();
  }
  async showModule(moduleId:string):Promise<void>{if(this.disposed)return;this.data.hiddenModules=this.data.hiddenModules.filter(k=>k!==moduleId);this.emit();await this.persist();}
  async removeTask(taskId:string):Promise<void>{
    if(this.disposed)return;const task=this.data.tasks.find(t=>t.id===taskId);if(!task)return;
    if(task.origin!=='manual'&&!task.sourceUnavailable){const path=this.state.notes.find(n=>n.id===task.noteId)?.path;if(path&&this.hooks.deleteSource&&!this.deletedSourceTasks.has(taskId)){await this.hooks.deleteSource(task,path);this.deletedSourceTasks.add(taskId);}}
    task.deletedAt??=this.clock.now().toISOString();this.emit();await this.persist();
  }
  async restoreTask(taskId:string):Promise<void>{
    if(this.disposed)return;const task=this.data.tasks.find(t=>t.id===taskId);if(!task)return;
    delete task.deletedAt;this.emit();await this.persist();
  }
  async complete(taskId:string,done:boolean):Promise<void>{
    if(this.disposed)return;const task=this.tasks.find(t=>t.id===taskId);if(!task||task.done===done)return;
    this.setCompletion(task,done,this.clock.now().toISOString());
    this.emit();await this.persist();
    // Local completion of an imported task is mirrored into the note checkbox; failures stay local and are reported by the host.
    if(task.origin!=='manual'&&!task.sourceUnavailable&&!task.missingFromSource&&this.hooks.writeSourceCheck){
      const path=this.state.notes.find(n=>n.id===task.noteId)?.path;
      if(path){try{await this.hooks.writeSourceCheck(task,path,done);}catch{/* the host reports the failure */}}
    }
  }
  setCompletion(task:LedgerTask,done:boolean,at:string):void{
    if(task.done===done)return;task.done=done;
    if(done){task.completedAt=at;this.state.completions.push({taskId:task.id,noteId:task.noteId,at});}else delete task.completedAt;
  }
  async dispose():Promise<void>{
    if(this.disposed)return;this.disposed=true;this.listeners.clear();
    await this.persist();this.collector.dispose(); // durable tasks remain untouched
  }
}