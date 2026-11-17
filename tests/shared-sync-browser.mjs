import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createDevServer} from '../tools/dev-server.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE_PATH||'playwright');
const copy=v=>v===undefined?null:JSON.parse(JSON.stringify(v));
const now=Date.now();
let database={boss_timeline_servers_list:[{id:'s1',name:'Shared server',icon:'🌐'}],boss_timeline_state:{version:1,data:{version:1,syncProtocol:2,syncEpoch:'shared-test-epoch',bosses:[
 {id:'a',name:'ALPHA',map:'Test',respawnMinutes:60,spawnMode:'interval',revision:1,diedAt:now-60000,respawnsAt:now+3540000,updatedAt:now,updatedBy:'test'},
 {id:'b',name:'BETA',map:'Test',respawnMinutes:60,spawnMode:'interval',revision:1,diedAt:now-60000,respawnsAt:now+3540000,updatedAt:now,updatedBy:'test'}],history:[]}},boss_timeline_discord_config:{enabled:false}};
const read=path=>path==='.info/connected'?true:path==='.info/serverTimeOffset'?0:path.split('/').filter(Boolean).reduce((v,k)=>v?.[k],database)??null;
const put=(path,value)=>{const keys=path.split('/').filter(Boolean);let node=database;for(const key of keys.slice(0,-1))node=node[key]??={};node[keys.at(-1)]=copy(value)};
database.boss_timeline_attendance_global={version:1,activeWeekId:'w',weeks:[{id:'w',name:'Shared',activities:[],members:[],diasPool:0,usdtPool:0}]};
const photo='data:image/png;base64,'+'A'.repeat(450000);
const attendanceWeek=database.boss_timeline_attendance_global.weeks[0];
attendanceWeek.activities=Array.from({length:12},(_,i)=>({id:'act_'+i,name:'Boss '+i,date:'T3 17/11',points:1,attendanceImage:photo}));
attendanceWeek.members=[{id:'m1',name:'Member 1',records:{}},{id:'m2',name:'Member 2',records:{}},{id:'m3',name:'Member 2',records:{}}];
database.boss_timeline_attendance_global.weeks.push({id:'previous',name:'Previous',activities:[],members:[{id:'m2',name:'Member 2',records:{}}],diasPool:0,usdtPool:0});
Object.assign(database.boss_timeline_attendance_global,{activities:attendanceWeek.activities,members:attendanceWeek.members});
database.recovery_settings={enabled:true,epoch:'test-epoch',startedAt:now};
let writes=0;
const pages=[];
const notify=async paths=>{await Promise.all(pages.map(page=>page.evaluate(paths=>window.__emitDatabase?.(paths),paths).catch(()=>{})))};
const mockSdk=`(() => {
 const listeners=new Map();
 const completePaths=new Set();
 const snapshot=value=>({val:()=>structuredClone(value),exists:()=>value!==null});
 function ref(path='') {path=path.replace(/^\\/+|\\/+$/g,'');return {
  child:key=>ref(path+'/'+key),
  on(event,callback){if(!listeners.has(path))listeners.set(path,new Set());listeners.get(path).add(callback);window.__dbRead(path).then(value=>{if(listeners.get(path)?.has(callback))callback(snapshot(value))});},
  off(){listeners.delete(path)},
  once:async()=>{const value=await window.__dbRead(path);completePaths.add(path);return snapshot(value)},
  async transaction(update,_completion,applyLocally){
   if(window.__rejectAttendanceWrites&&path==='boss_timeline_attendance_global')throw Error('Simulated attendance delivery failure');
   // Firebase may first invoke a transaction with an empty local cache even
   // when this account already exists remotely. Returning undefined aborts it.
   if(path.startsWith('admin_access/')) {
    const first=update(null);
    if(first===undefined)return {committed:false,snapshot:snapshot(null)};
   }
   for(let attempt=0;attempt<20;attempt++){
    const current=await window.__dbRead(path);const next=update(structuredClone(current));
    if(next===undefined)return {committed:false,snapshot:snapshot(current)};
    const result=await window.__dbCAS({path,expected:JSON.stringify(current),next});
    if(result.ok)return {committed:true,snapshot:snapshot(result.value)};
   } throw Error('Mock transaction retries exceeded');
  },
  async update(patch){
   if(window.__rejectPermissionWrites&&path.startsWith('admin_access/'))throw Object.assign(new Error('Firebase rejected permission save'),{code:'PERMISSION_DENIED'});
   await window.__dbSet({path,value:{...await window.__dbRead(path),...patch}})
  },async set(value){await window.__dbSet({path,value})},remove:async()=>{throw Error('Unexpected automatic deletion')}
 }}
 window.__emitDatabase=async paths=>{for(const [path,callbacks] of [...listeners])if(paths.some(changed=>!changed||path===changed||path.startsWith(changed+'/')||changed.startsWith(path+'/'))){const value=await window.__dbRead(path);for(const callback of [...callbacks])if(listeners.get(path)?.has(callback))await callback(snapshot(value));}};
 const user={uid:'test-admin',email:'admin@example.invalid',displayName:'Test Admin',getIdTokenResult:async()=>({claims:{admin:true}}),getIdToken:async()=> 'offline-test-token'};
 const auth={currentUser:user,onAuthStateChanged(callback){window.__repeatAuth=()=>callback(user);queueMicrotask(()=>callback(user));}};
 window.firebase={apps:[],initializeApp:()=>({}),app:()=>({}),auth:()=>auth,database:()=>({ref})};
 window.firebase.database.ServerValue={TIMESTAMP:Date.now()};
})();`;
const server=createDevServer({offline:false});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
const errors=[];
try {
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
 for(let i=0;i<4;i++) {
  const context=await browser.newContext({timezoneId:i%2?'America/New_York':'Asia/Bangkok'});
  const page=await context.newPage();pages.push(page);
  page.on('pageerror',error=>errors.push(error.message));
  await page.exposeFunction('__dbRead',path=>copy(read(path)));
  await page.exposeFunction('__dbCAS',async({path,expected,next})=>{
   if(path.startsWith('recovery_snapshots/')&&Buffer.byteLength(next.payload||'','utf8')>10*1024*1024)throw Error('Firebase string exceeds 10 MB');
   if(JSON.stringify(read(path))!==expected)return {ok:false};
   put(path,next);writes++;await notify([path]);return {ok:true,value:copy(next)};
  });
  await page.exposeFunction('__dbSet',async({path,value})=>{put(path,value);writes++;await notify([path]);});
  await context.route('**/*',route=>{
   const url=route.request().url();
   if(url.includes('firebase-app-compat.js'))return route.fulfill({contentType:'application/javascript',body:mockSdk.replace("uid:'test-admin'",`uid:'admin-${i}'`)});
   if(url.includes('gstatic.com/firebasejs'))return route.fulfill({contentType:'application/javascript',body:''});
   if(url.endsWith('/firebase-config.js'))return route.fulfill({contentType:'application/javascript',body:'window.BOSS_TIMELINE_FIREBASE={databaseURL:"https://firebase.invalid"};'});
   if(/firebaseio|firebasedatabase|identitytoolkit|securetoken|discord\.com|\/api\/discord/.test(url))return route.abort();
   return route.continue();
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/?sv=s1`,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>remoteStateReady&&isAdmin()&&state.bosses.some(b=>b.id==='a')&&attendanceRemoteStateReady);
 }
 const checks=[];
 await pages[0].evaluate(async()=>{
  const boss=state.bosses.find(b=>b.id==='a');
  Object.assign(boss,{points:8,notes:'Shared note',map:'Shared map',level:99});
  touchBossRevision(boss);return saveState();
 });
 for(const page of pages)await page.waitForFunction(()=>{
  const b=state.bosses.find(b=>b.id==='a');
  return b.points===8&&b.notes==='Shared note'&&b.map==='Shared map'&&b.level===99;
 });
 checks.push('Points, notes, level and map propagate to four independent admin browsers');
 await Promise.all(pages.slice(0,2).map((page,i)=>page.evaluate(async i=>{
  const boss=state.bosses.find(b=>b.id==='a');
  if(i===0)boss.points=12;else boss.notes='Concurrent note';
  touchBossRevision(boss);return saveState();
 },i)));
 for(const page of pages)await page.waitForFunction(()=>state.bosses.find(b=>b.id==='a').points===12&&state.bosses.find(b=>b.id==='a').notes==='Concurrent note');
 checks.push('Simultaneous independent edits of one boss converge');
 await pages[1].evaluate(async()=>{await killBoss('a',Date.now()-120000)});
 for(const page of pages)await page.waitForFunction(()=>state.history.some(h=>h.bossId==='a'));
 assert.deepEqual(await pages[0].evaluate(()=>state.history),await pages[3].evaluate(()=>state.history));
 checks.push('Timer transitions and history propagate');
 await pages[2].evaluate(()=>renameServer('s1','Guild shared'));
 for(const page of pages)await page.waitForFunction(()=>serverList.find(s=>s.id==='s1').name==='Guild shared');
 checks.push('Server rename propagates');
 await pages[0].evaluate(()=>saveDiscordConfigLocal({...discordConfig,tagEveryone:true}));
 for(const page of pages)await page.waitForFunction(()=>discordConfig.tagEveryone===true);
 checks.push('Shared Discord settings propagate');
 await pages[0].evaluate(async()=>{getActiveWeek().diasPool=12345;saveAttendanceState(attendanceState);});
 for(const page of pages)await page.waitForFunction(()=>getActiveWeek().diasPool===12345);
 await pages[3].evaluate(async()=>{getActiveWeek().usdtPool=456;saveAttendanceState(attendanceState);});
 for(const page of pages)await page.waitForFunction(()=>getActiveWeek().diasPool===12345&&getActiveWeek().usdtPool===456);
 checks.push('Attendance changes from different admins propagate');
 // Rapid clicks, edits from another admin and a whole-column check share one database.
 await Promise.all([
  pages[0].evaluate(()=>{toggleAttendanceCheck('m1','act_0',true);toggleAttendanceCheck('m1','act_1',true);toggleAttendanceCheck('m1','act_2',true);}),
  pages[1].evaluate(()=>toggleAttendanceCheck('m1','act_3',true)),
  pages[2].evaluate(()=>toggleAllAttendanceForActivity('act_4',true))
 ]);
 const allAttendanceChecks=()=>{
  const week=getActiveWeek(), member=week.members.find(m=>m.id==='m1');
  return ['act_0','act_1','act_2','act_3','act_4'].every(id=>member?.records[id])&&week.members.find(m=>m.id==='m2')?.records.act_4;
 };
 for(const page of pages)await page.waitForFunction(allAttendanceChecks);
 await pages[0].waitForFunction(()=>!attendanceRemoteSaveInFlight);
 assert.equal(read('boss_timeline_attendance_global').activities,undefined);
 for(const page of [pages[0],pages[3]]){
  await page.reload({waitUntil:'networkidle'});
  await page.waitForFunction(()=>isAdmin('attendance')&&attendanceRemoteStateReady);
  await page.waitForFunction(allAttendanceChecks);
 }
 checks.push('Large photo attendance: rapid and concurrent checkboxes, whole-column check and reload converge across four sessions');
 await pages[0].evaluate(()=>{window.__rejectAttendanceWrites=true;toggleAttendanceCheck('m1','act_10',true);});
 await pages[0].waitForFunction(()=>!attendanceRemoteSaveInFlight&&document.getElementById('attSyncStatus').textContent.includes('Chưa lưu'));
 assert.equal(read('boss_timeline_attendance_global').weeks[0].members[0].records.act_10,undefined);
 await pages[0].reload({waitUntil:'networkidle'});
 for(const page of pages)await page.waitForFunction(()=>getActiveWeek().members.find(m=>m.id==='m1')?.records.act_10);
 checks.push('Failed attendance save is visible and pending checkbox survives refresh then reaches every session');
 await pages[0].evaluate(()=>{window.__rejectAttendanceWrites=true;deleteAttendanceMember('m2');});
 await pages[0].waitForFunction(()=>!attendanceRemoteSaveInFlight&&document.getElementById('attSyncStatus').textContent.includes('Chưa lưu'));
 assert.ok(read('boss_timeline_attendance_global').weeks[0].members.some(m=>m.id==='m2'));
 await pages[0].reload({waitUntil:'networkidle'});
 for(const page of pages)await page.waitForFunction(()=>{
  const current=attendanceState?.weeks.find(w=>w.id==='w');
  return attendanceRemoteStateReady&&isAdmin('attendance')&&current&&!current.members.some(m=>m.id==='m2');
 });
 for(const page of pages){
  assert.equal(await page.evaluate(()=>getActiveWeek().members.some(m=>m.id==='m3')),true);
  assert.equal(await page.evaluate(()=>attendanceState.weeks.find(w=>w.id==='previous').members.some(m=>m.id==='m2')),true);
 }
 assert.equal(read('boss_timeline_attendance_global').weeks[0].members.some(m=>m.id==='m2'),false);
 await pages[3].reload({waitUntil:'networkidle'});
 await pages[3].waitForFunction(()=>attendanceRemoteStateReady&&isAdmin('attendance')&&!getActiveWeek().members.some(m=>m.id==='m2'));
 checks.push('Member deletion survives a failed save and refresh, reaches four sessions and preserves same-name members and earlier weeks');
 await pages[0].evaluate(async()=>{state.bosses=state.bosses.filter(b=>b.id!=='b');return saveState();});
 for(const page of pages)await page.waitForFunction(()=>!state.bosses.some(b=>b.id==='b'));
 await pages[3].reload({waitUntil:'networkidle'});
 await pages[3].waitForFunction(()=>remoteStateReady&&isAdmin()&&state.bosses.find(b=>b.id==='a')?.points===12&&!state.bosses.some(b=>b.id==='b'));
 checks.push('Deletion and persisted changes survive reopening a browser');
 await pages[0].evaluate(()=>createNewServer('Shared new server',true));
 const newId=await pages[0].evaluate(()=>currentServerId);
 assert.notEqual(newId,'s1');
 for(const page of pages)await page.waitForFunction(id=>serverList.some(s=>s.id===id),newId);
 await pages[0].evaluate(id=>deleteServer(id),newId);
 for(const page of pages)await page.waitForFunction(id=>!serverList.some(s=>s.id===id),newId);
 checks.push('Server creation and deletion propagate');
 // Switch one independent session from owner to an approved secondary account.
 put('admin_access/admin-1',{active:true,email:'secondary@example.invalid',name:'Admin phụ thử nghiệm',
  approvedAt:now,approvedBy:'admin-0',permissions:{bosses:'view',attendance:'view',servers:'view',discord:'none'}});
 await pages[1].evaluate(async()=>{
  firebaseAuth.currentUser.getIdTokenResult=async()=>({claims:{}});
  await window.__repeatAuth();
 });
 await pages[1].waitForFunction(()=>isAdmin()&&!currentUserIsSuperAdmin&&!isAdmin('bosses'));
 assert.equal(await pages[1].locator('#addBossBtn').isVisible(),false);
 const beforeWrites=writes;
 await pages[1].evaluate(async()=>{await killBoss('a');await renameServer('s1','Unauthorized rename');saveDiscordConfigLocal({...discordConfig,tagEveryone:false});});
 assert.equal(writes,beforeWrites,'read-only admin cannot use direct action handlers to write');
 checks.push('Read-only secondary admin has no edit controls or direct-handler writes');
 await pages[0].evaluate(()=>openAdminAccModal());
 await pages[0].locator('[data-permission-uid="admin-1"]').click();
 const form=pages[0].locator('#adminPermissionsForm');
 await form.locator('[name=bosses]').waitFor();
 await form.locator('[name=bosses]').selectOption('none');
 await form.locator('[name=attendance]').selectOption('edit');
 await form.locator('button[type=submit]').click();
 await pages[1].waitForFunction(()=>!canViewAdminArea('bosses')&&isAdmin('attendance'));
 assert.equal(await pages[1].locator('#bossGrid').isVisible(),false);
 assert.equal(await pages[1].evaluate(()=>state.bosses.length),0);
 await pages[1].evaluate(()=>{getActiveWeek().diasPool=999;saveAttendanceState(attendanceState);});
 await pages[2].waitForFunction(()=>getActiveWeek().diasPool===999);
 checks.push('Owner permission form saves and changes another active session immediately');
 await form.locator('[name=attendance]').selectOption('none');
 await form.locator('[name=bosses]').selectOption('view');
 await form.locator('button[type=submit]').click();
 await pages[1].waitForFunction(()=>canViewAdminArea('bosses')&&!canViewAdminArea('attendance'));
 await pages[1].waitForFunction(()=>state.bosses.some(b=>b.id==='a'));
 await pages[1].evaluate(()=>switchPageView('attendance'));
 assert.equal(await pages[1].locator('#attendanceContent').isVisible(),false);
 checks.push('Restored Boss viewing reconnects while denied attendance stays hidden');
 await pages[0].locator('#closeAdminPermissionsModal').click();
 put('admin_access/admin-2',{active:true,email:'second@example.invalid',name:'Admin thứ hai',approvedAt:now,approvedBy:'admin-0',permissions:{bosses:'view',attendance:'view',servers:'view',discord:'none'}});
 await pages[0].evaluate(()=>renderAdminAccList());
 await pages[0].locator('[data-permission-uid="admin-2"]').click();
 await form.locator('[name=bosses]').waitFor();
 assert.ok(await pages[0].locator('#adminPermissionsTarget').textContent().then(text=>text.includes('second@example.invalid')));
 await form.locator('[name=discord]').selectOption('edit');
 await pages[0].evaluate(()=>{window.__rejectPermissionWrites=true});
 await form.locator('button[type=submit]').click();
 await form.locator('[role=status]').filter({hasText:'PERMISSION_DENIED'}).waitFor();
 assert.equal(read('admin_access/admin-2').permissions.discord,'none');
 await pages[0].evaluate(()=>{window.__rejectPermissionWrites=false});
 await form.locator('button[type=submit]').click();
 await form.locator('[role=status]').filter({hasText:'Đã lưu quyền'}).waitFor();
 assert.equal(read('admin_access/admin-2').permissions.discord,'edit');
 assert.equal(read('admin_access/admin-1').permissions.discord,'none');
 checks.push('Each account has its own permission dialog; failed saves show a visible error and can be retried');
 if(process.env.BOSS_TIMELINE_TEST_OUTPUT) {
  const {mkdir}=await import('node:fs/promises');
  await mkdir(process.env.BOSS_TIMELINE_TEST_OUTPUT,{recursive:true});
  await pages[0].locator('#adminPermissionsModal .modal').screenshot({path:process.env.BOSS_TIMELINE_TEST_OUTPUT+'/admin-permissions.png'});
 }
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:checks.length,checks,writes,errors},null,2));
} finally {await browser?.close();await new Promise(r=>server.close(r));}
