export interface UiState{scrollTop:number;selector?:string;start?:number|null;end?:number|null}
const attrs=['data-task','data-module-id','data-group','data-filter','data-view','data-action'];
const quote=(value:string)=>value.replace(/["\\]/g,'\\$&');
function selectorFor(el:Element):string|undefined{
  if(el.id)return '#'+globalThis.CSS.escape(el.id);
  for(const name of attrs){const value=el.getAttribute(name);if(value!==null)return `[${name}="${quote(value)}"]`;}
  return undefined;
}
/** Keep keyboard focus, caret and scroll stable across the full innerHTML redraw. */
export function captureUi(root:HTMLElement):UiState{
  const active=root.ownerDocument.activeElement,inside=active instanceof HTMLElement&&root.contains(active);
  return {scrollTop:root.scrollTop,selector:inside?selectorFor(active):undefined,start:inside&&(active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement)?active.selectionStart:undefined,end:inside&&(active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement)?active.selectionEnd:undefined};
}
export function restoreUi(root:HTMLElement,state:UiState):void{
  const target=state.selector?root.querySelector<HTMLElement>(state.selector):undefined;
  if(target){target.focus({preventScroll:true});if(state.start!==undefined&&state.start!==null&&(target instanceof HTMLInputElement||target instanceof HTMLTextAreaElement)){try{target.setSelectionRange(state.start,state.end??state.start);}catch{/* input type may not support selection */}}}
  root.scrollTop=state.scrollTop;
}