import test from 'node:test';import assert from 'node:assert/strict';
import {extractTasks,classify} from '../src/core/tasks';import {FOLDER_CONFIG} from '../src/core/model';import {moduleForPath} from '../src/core/modules';
test('ignores fences, YAML, comments; duplicate unanchored tasks need confirmation',()=>{const tasks=extractTasks({id:'n',path:'x.md',version:1,text:'---\na: true\n---\n```md\n- [ ] 代码\n```\n%%\n- [ ] 注释\n%%\n- [x] 完成\n- [ ] 重复\n- [ ] 重复\n- [ ] 明确 ^anchor'});assert.equal(tasks.length,4);assert.equal(tasks.filter(t=>t.ambiguous).length,2);assert.equal(tasks.at(-1)?.blockId,'anchor');});
test('folder classification is a pure folder-to-module mapping',()=>{
 assert.equal(moduleForPath('AI learning/示例.md'),'AI');
 assert.equal(moduleForPath('lessons/research/示例.md'),'research');
 assert.equal(moduleForPath('Unmapped/示例.md'),FOLDER_CONFIG.fallback);
 assert.equal(classify('English/review/示例.md',[...new Set([...Object.values(FOLDER_CONFIG.columnMap),FOLDER_CONFIG.fallback])],FOLDER_CONFIG),'english');
});