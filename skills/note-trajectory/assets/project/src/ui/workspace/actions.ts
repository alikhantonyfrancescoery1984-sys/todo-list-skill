import type {TaskViewMode} from './tasks';

/** Host-specific behaviour behind the shared, identical workspace actions. */
export interface WorkspaceActionHost {
  openTask(taskId?:string):void;
  openModule(moduleId?:string):void;
  openGroup(groupId:string):void;
  openSource(noteId:string,line:number):void;
  toggleTasks():void;
  selectView(view:TaskViewMode):void;
  setFilter(filter:'pending'|'done'):void;
  clearModule():void;
  setStatsDate(date:string):void;
  toggleStats():void;
  recheck(noteId:string):void;
  retrySave():void;
  restoreModule?(moduleId:string):void;
}

/** Returns true when the click was a shared workspace action. */
export function handleWorkspaceAction(action:string|undefined,el:HTMLElement,event:Event,host:WorkspaceActionHost):boolean{
  switch(action){
    case 'task-group-menu':{event.preventDefault();event.stopPropagation();const group=el.dataset.group;if(group)host.openGroup(group);return true;}
    case 'module-menu':host.openModule(el.dataset.moduleId);return true;
    case 'new-module':host.openModule();return true;
    case 'clear-module':host.clearModule();return true;
    case 'restore-module':if(host.restoreModule&&el.dataset.moduleId){host.restoreModule(el.dataset.moduleId);return true;}return false;
    case 'task-view':host.selectView(el.dataset.view==='today'?'today':'project');return true;
    case 'new-task':case 'edit-task':host.openTask(el.dataset.task);return true;
    case 'filter':host.setFilter(el.dataset.filter==='done'?'done':'pending');return true;
    case 'retry-save':host.retrySave();return true;
    case 'recheck':host.recheck(el.dataset.note??'');return true;
    case 'source-note':{
      event.preventDefault();event.stopPropagation();
      const note=el.dataset.note;if(note)host.openSource(note,Number(el.dataset.line??0));return true;
    }
    case 'day':if(el.dataset.date)host.setStatsDate(el.dataset.date);return true;
    case 'stats':host.toggleStats();return true;
    case 'tasks':host.toggleTasks();return true;
    default:return false;
  }
}