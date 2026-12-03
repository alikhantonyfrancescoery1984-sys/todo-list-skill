import test from 'node:test';import assert from 'node:assert/strict';
import {WorkspaceController} from '../src/application/workspace';
import {validateWorkspace} from '../src/application/workspace-schema';
import {renderTasks} from '../src/ui/workspace/tasks';
import {SimulatedClock} from '../src/adapters/browser/memory';

const file={path:'Inbox.md',extension:'md',stat:{size:32}};
const setup=(text='- [ ] A #x #y')=>{
  const clock=new SimulatedClock(new Date('2026-11-20T10:00:00+08:00'));
  return new WorkspaceController({async read(){return {text,indexed:true};}},clock,{async save(){}},async()=>true);
};
test('legacy board fields are dropped without mutating the loaded object',async()=>{
  const c=setup('- [ ] A');await c.open(file);const raw=c.snapshot() as unknown as {schemaVersion:number;state:Record<string,unknown>};
  raw.schemaVersion=7;raw.state.operations=[];raw.state.successfulRuns=0;raw.state.taskRegistry=[];
  const out=validateWorkspace(raw);
  for(const key of ['operations','successfulRuns','taskRegistry'])assert(!(key in out.state),key+' must be dropped');
  assert.equal((raw.state.operations as unknown[]).length,0,'input object must stay untouched');
});
test('a task with several tags is rendered in exactly one lane but stays in every tag filter',async()=>{
  const c=setup('- [ ] source');await c.open(file);const taskId=await c.createTask('B #x #y'),task=c.tasks.find(t=>t.id===taskId)!,modules=c.modules.filter(m=>['x','y'].includes(m.name));
  assert.equal(modules.length,2);
  assert(modules.every(m=>c.taskInModule(task,m.id)));
  const html=renderTasks(c,'pending',()=>'#',new Set(),'project');
  assert.equal(html.split(`data-task-item="${task.id}"`).length-1,1);
});
test('burst persistence is coalesced into one ordered write',async()=>{
  let writes=0;
  const c=new WorkspaceController({async read(){return {text:'',indexed:true};}},new SimulatedClock(new Date()),{async save(){writes++;await new Promise(r=>setTimeout(r,5));}},async()=>true);
  await Promise.all([c.persist(),c.persist(),c.persist()]);
  assert.equal(writes,1);
});