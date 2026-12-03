import {Modal,Notice,requestUrl,type App,type Plugin} from 'obsidian';
import {checkUpdate,type UpdateRelease,type UpdateHttp} from './core';
const http:UpdateHttp={async get(url){const r=await requestUrl({url,throw:false});return {status:r.status,text:r.text}}};
/** No startup requests and no program writes: the command only reports a newer release and opens its page. */
export function registerUpdateCommand(plugin:Plugin):void{
 let busy=false;plugin.addCommand({id:'check-plugin-update',name:'检查更新',callback:()=>{if(busy){new Notice('正在检查更新。');return}busy=true;void (async()=>{try{const release=await checkUpdate(http,plugin.manifest.version);if(!release){new Notice('当前已是最新版本。');return}new UpdateModal(plugin.app,release,plugin.manifest.version).open();}catch(e){new Notice('检查更新失败：'+String(e),10000)}finally{busy=false}})();}});
}
class UpdateModal extends Modal {
 constructor(app:App,private release:UpdateRelease,private current:string){super(app)}
 onOpen():void{this.setTitle('待办清单发现新版本');this.contentEl.createEl('p',{text:this.current+' → '+this.release.version});this.contentEl.createEl('p',{text:this.release.notes||'作者未提供更新说明。'});this.contentEl.createEl('p',{text:'插件不会自行替换程序文件。请在打开的页面下载新版，或通过 Obsidian 的社区插件更新；data.json 会保留。'});const actions=this.contentEl.createDiv({cls:'modal-button-container'}),cancel=actions.createEl('button',{text:'暂不更新'}),open=actions.createEl('button',{text:'打开下载页面',cls:'mod-cta'});cancel.onclick=()=>this.close();open.onclick=()=>{window.open(this.release.url);this.close()};}
 onClose():void{this.contentEl.empty()}
}
