import {INBOX_MODULE,moduleCatalog,type ManualModule} from '../core/modules';
import {validReminder,tagKey} from '../core/planning';
import {groupNameKey,type TaskGroup} from '../core/task-groups';
import {localDate} from '../core/scheduler';
import type {State} from '../core/model';
import type {WorkspaceData} from './workspace-types';

const validDate=(s:unknown):s is string=>typeof s==='string'&&Number.isFinite(Date.parse(s));
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);

/** Reject corrupt/unknown data; migrate old versions; never mutate the caller's object. */
export function validateWorkspace(rawInput:unknown):WorkspaceData{
  const raw=structuredClone(rawInput) as Record<string,any>;
  if(!object(raw)||(typeof raw.schemaVersion!=='number'||![2,3,4,5,6,7].includes(raw.schemaVersion))||!object(raw.state)||raw.state.schemaVersion!==(raw.schemaVersion===2?1:raw.schemaVersion===7?3:2)||!Array.isArray(raw.tasks)||!object(raw.decisions)||!Array.isArray(raw.deletedNotes))throw new Error('任务数据格式不受支持；原数据未覆盖。');
  const s=raw.state as Record<string,any>;
  // Older builds could append a second 「手动待办」 row; keep one row per module ID instead of refusing to load.
  if(Array.isArray(raw.manualModules)){
    const unique=new Map<string,unknown>();
    for(const m of raw.manualModules as unknown[]){if(!object(m)||typeof m.id!=='string')continue;const prev=unique.get(m.id);if(!prev||(object(prev)&&prev.deletedAt&&!m.deletedAt))unique.set(m.id,m);}
    if(unique.size!==raw.manualModules.length)raw.manualModules=[...unique.values()];
  }
  if(raw.schemaVersion!==2&&'activities' in s)throw new Error('当前任务格式不接受已移除的节点数据。');
  for(const k of ['notes',raw.schemaVersion===2?'activities':'observations','receipts','completions'])if(!Array.isArray(s[k]))throw new Error('任务数据不完整；原数据未覆盖。');
  const notes=s.notes as unknown[],ids=new Set<string>(),paths=new Set<string>();
  for(const n of notes){if(!object(n)||typeof n.id!=='string'||typeof n.path!=='string'||typeof n.text!=='string'||!Number.isInteger(n.version)||ids.has(n.id))throw new Error('笔记身份数据损坏。');ids.add(n.id);paths.add(n.path);}
  const taskIds=new Set<string>();
  for(const t of raw.tasks){if(!object(t)||typeof t.id!=='string'||typeof t.noteId!=='string'||!ids.has(t.noteId)||typeof t.text!=='string'||typeof t.done!=='boolean'||typeof t.ambiguous!=='boolean'||!Number.isInteger(t.line)||Number(t.line)<0||!validDate(t.collectedAt)||taskIds.has(t.id)||(t.completedAt!==undefined&&!validDate(t.completedAt))||(t.deletedAt!==undefined&&!validDate(t.deletedAt))||(t.origin!==undefined&&t.origin!=='manual')||(t.dueAt!==undefined&&(!validDate(t.dueAt)||!/[Tt].*(?:Z|[+-]\d{2}:\d{2})$/.test(String(t.dueAt))))||(t.reminder!==undefined&&(!t.dueAt||!validReminder(t.reminder)))||(t.horizon!==undefined&&!['today','next','later'].includes(String(t.horizon)))||(t.moduleIds!==undefined&&(!Array.isArray(t.moduleIds)||t.moduleIds.some(k=>typeof k!=='string')||new Set(t.moduleIds).size!==t.moduleIds.length))||(t.label!==undefined&&(typeof t.label!=='string'||!t.label.trim()||t.label.length>2000)))throw new Error('任务条目损坏。');taskIds.add(t.id);}
  if(raw.schemaVersion===2){
    for(const a of s.activities as unknown[])if(!object(a)||typeof a.id!=='string'||typeof a.noteId!=='string'||!ids.has(a.noteId)||!validDate(a.at)||!['user','external'].includes(String(a.source))||!['visit','edit'].includes(String(a.kind)))throw new Error('旧活动记录损坏。');
  }else{
    const seen=new Set<string>();
    for(const o of s.observations as unknown[]){
      if(!object(o)||typeof o.noteId!=='string'||!ids.has(o.noteId)||typeof o.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(o.date)||!validDate(o.date)||seen.has(o.noteId+'@'+o.date))throw new Error('笔记统计记录损坏。');
      seen.add(o.noteId+'@'+o.date);
    }
  }
  // History rows may outlive a removed task; keep the rows that still resolve instead of refusing to load.
  s.receipts=(s.receipts as {at:string;taskIds:string[]}[]).filter(r=>{
    if(!object(r)||!validDate(r.at)||!Array.isArray(r.taskIds)||r.taskIds.some(t=>typeof t!=='string'))throw new Error('收录记录损坏。');
    r.taskIds=r.taskIds.filter(taskId=>taskIds.has(taskId));
    return r.taskIds.length>0;
  });
  s.completions=(s.completions as {taskId:string;at:string}[]).filter(c=>{
    if(!object(c)||typeof c.taskId!=='string'||!validDate(c.at))throw new Error('完成记录损坏。');
    return taskIds.has(c.taskId);
  });
  for(const [key,value] of Object.entries(raw.decisions))if(!ids.has(key)||!['allow','skip'].includes(String(value)))throw new Error('导入选择损坏。');
  if(raw.deletedNotes.some((n:unknown)=>typeof n!=='string'||!ids.has(n)))throw new Error('来源状态损坏。');
  const result=raw as unknown as WorkspaceData;
  if(!object(result.sourceModuleNames))result.sourceModuleNames={};
  if(raw.schemaVersion===2){
    const state=result.state as unknown as Record<string,unknown>,seen=new Set<string>();
    state.observations=(s.activities as {noteId:string;at:string;source:string}[]).filter(a=>a.source==='user').flatMap(a=>{
      const date=localDate(a.at),key=a.noteId+'@'+date;if(seen.has(key))return [];seen.add(key);return [{noteId:a.noteId,date}];
    });
    delete state.activities;state.schemaVersion=2;
  }
  if(raw.schemaVersion>=5){
    if(!Array.isArray(raw.manualModules)||!Array.isArray(raw.hiddenModules))throw new Error('模块数据不完整。');
    const moduleIds=new Set<string>(),names=new Map<string,string>();
    for(const m of raw.manualModules){
      if(!object(m)||typeof m.id!=='string'||typeof m.name!=='string'||!m.name.trim()||m.name.length>80||!Array.isArray(m.aliases)||m.aliases.some((a:unknown)=>typeof a!=='string'||!tagKey(a)||a.length>80)||!validDate(m.createdAt)||(m.deletedAt!==undefined&&!validDate(m.deletedAt))||(!m.id.trim()||moduleIds.has(m.id)))throw new Error('模块数据损坏。');
      if(m.id.startsWith('source:')||!tagKey(m.name))throw new Error('模块身份或名称损坏。');
      moduleIds.add(m.id);if(!m.deletedAt){for(const name of [m.name,...m.aliases as string[]]){const key=tagKey(name);if(names.has(key)&&names.get(key)!==m.id)throw new Error('模块名称冲突。');names.set(key,m.id);}}
    }
    if(raw.hiddenModules.some((k:unknown)=>typeof k!=='string'||!k.startsWith('source:'))||new Set(raw.hiddenModules).size!==raw.hiddenModules.length)throw new Error('模块显示状态损坏。');
    const catalog=moduleCatalog(result.state,raw.manualModules as ManualModule[],raw.hiddenModules as string[]),known=new Set([...catalog.map(m=>m.id),...moduleIds,INBOX_MODULE]);
    for(const source of catalog.filter(m=>m.kind==='source'))if(names.has(tagKey(source.name)))throw new Error('手动模块与笔记模块名称冲突。');
    if(raw.tasks.some((t:{moduleIds?:string[]})=>t.moduleIds?.some(k=>!known.has(k))))throw new Error('任务模块引用损坏。');
  }else{
    result.manualModules=[];result.hiddenModules=[];
    const manual=raw.tasks.filter((t:{origin?:string})=>t.origin==='manual');
    if(manual.length)result.manualModules.push({id:INBOX_MODULE,name:'手动待办',aliases:[],createdAt:String(manual[0].collectedAt)});
  }
  if(raw.schemaVersion>=6){
    if(!Array.isArray(raw.taskGroups)||!object(raw.groupDecisions))throw new Error('待办分组数据不完整。');
    const ids=new Set<string>(),names=new Set<string>();
    for(const g of raw.taskGroups as TaskGroup[]){if(!object(g)||typeof g.id!=='string'||!g.id||ids.has(g.id)||typeof g.name!=='string'||!g.name.trim()||g.name.length>80||!validDate(g.createdAt)||(g.folder!==undefined&&(typeof g.folder!=='string'||!g.folder))||(g.deletedAt!==undefined&&!validDate(g.deletedAt)))throw new Error('待办分组数据损坏。');ids.add(g.id);if(!g.deletedAt){const name=groupNameKey(g.name);if(names.has(name))throw new Error('待办分组名称重复。');names.add(name);}}
    for(const value of Object.values(raw.groupDecisions))if(!['allow','skip'].includes(String(value)))throw new Error('文件夹分组选择损坏。');
    for(const t of raw.tasks as Record<string,unknown>[]){if(t.groupExcluded!==undefined&&typeof t.groupExcluded!=='boolean')throw new Error('待办分组选择损坏。');if(t.groupId!==undefined&&(typeof t.groupId!=='string'||!ids.has(t.groupId)))throw new Error('待办分组引用损坏。');}
  }else{result.taskGroups=[];result.groupDecisions={};}
  if(raw.schemaVersion===7&&'sessions' in s)throw new Error('当前数据格式不接受已移除的时长字段。');
  const legacy=result.state as unknown as Record<string,unknown>;
  delete legacy.sessions;delete legacy.activities;delete legacy.operations;delete legacy.successfulRuns;delete legacy.taskRegistry;legacy.schemaVersion=3;
  result.schemaVersion=7;
  return result;
}