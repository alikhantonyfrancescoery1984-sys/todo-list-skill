import type {State} from '../core/model';
import type {TaskGroup,TaskGroupQuestion} from '../core/task-groups';
import type {PlannedTask,TaskOptions} from '../core/planning';
import type {ManualModule} from '../core/modules';
import type {Clock} from '../ports';

export interface SourceFile {path:string;extension:string;stat:{size:number}}
export interface SourceReader {read(file:SourceFile):Promise<{text:string;indexed:boolean}>}
/** Optional host bridges; preview and Obsidian provide different implementations. */
export interface WorkspaceHooks {
  deleteSource?:(task:LedgerTask,path:string)=>Promise<void>;
  confirmGroup?:(question:TaskGroupQuestion)=>Promise<boolean>;
  writeSourceCheck?:(task:LedgerTask,path:string,done:boolean)=>Promise<void>;
}
export interface LedgerTask extends PlannedTask {collectedAt:string;completedAt?:string;sourceUnavailable?:boolean;missingFromSource?:boolean;origin?:'manual';label?:string;deletedAt?:string}
export interface WorkspaceData {schemaVersion:7;taskGroups:TaskGroup[];groupDecisions:Record<string,'allow'|'skip'>;manualModules:ManualModule[];hiddenModules:string[];sourceModuleNames:Record<string,string>;state:State;tasks:LedgerTask[];decisions:Record<string,'allow'|'skip'>;deletedNotes:string[]}
export interface WorkspaceStore {save(data:WorkspaceData):Promise<void>}
export interface ImportQuestion {noteId:string;path:string;count:number}
export interface TrackedNote {id:string;path:string;text:string;version:number;indexed:boolean;dirty:boolean;error?:string}
export const emptyWorkspace=():WorkspaceData=>({schemaVersion:7,taskGroups:[],groupDecisions:{},manualModules:[],hiddenModules:[],sourceModuleNames:{},state:{schemaVersion:3,notes:[],observations:[],receipts:[],completions:[]},tasks:[],decisions:{},deletedNotes:[]});
export type {Clock,TaskOptions,TaskGroupQuestion};