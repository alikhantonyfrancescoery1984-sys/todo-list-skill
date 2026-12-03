export const UPDATE_REPO='alikhantonyfrancescoery1984-sys/todo-list-skill';
export interface UpdateRelease {version:string;url:string;notes:string}
export interface UpdateHttp {get(url:string):Promise<{status:number;text:string}>}
export function versionCompare(a:string,b:string):number{const parse=(s:string)=>{if(!/^\d+\.\d+\.\d+$/.test(s))throw new Error('版本格式需要 x.y.z。');const n=s.split('.').map(Number);if(n.some(v=>!Number.isSafeInteger(v)))throw new Error('版本数字过大。');return n};const x=parse(a),y=parse(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]!>y[i]!?1:-1;return 0}
const get=async(http:UpdateHttp,url:string,max=8_000_000)=>{const r=await http.get(url);if(r.status!==200)throw new Error(r.status===403||r.status===429?'GitHub请求受限，请稍后重试。':'更新检查失败，HTTP '+r.status);if(new TextEncoder().encode(r.text).length>max)throw new Error('更新信息超过大小上限。');return r.text};
/** Read-only check: the plugin never downloads or replaces its own program files. */
export async function checkUpdate(http:UpdateHttp,current:string):Promise<UpdateRelease|null>{
 const raw=await get(http,'https://api.github.com/repos/'+UPDATE_REPO+'/releases/latest',500_000),r=JSON.parse(raw);if(r.draft||r.prerelease)throw new Error('只支持正式版本更新。');const version=String(r.tag_name??'').replace(/^v/,'');if(versionCompare(version,current)<=0)return null;
 const prefix='https://github.com/'+UPDATE_REPO+'/releases/tag/',url=String(r.html_url??'');
 // The command only opens this page, but never hand out a link outside the project repository.
 if(!url.startsWith(prefix))throw new Error('更新页面来源不符合本项目仓库。');
 return {version,url,notes:typeof r.body==='string'?r.body.slice(0,4000):''};
}
