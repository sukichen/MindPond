/** Exercise the shipped controller and full-volume routes, using synthetic geometry only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const intervals=new Map(),animations=[];let serial=0;
class Element{
 constructor(){this.children=[];this.dataset={};this.style={};this.className='';this.hidden=false;const classes=new Set();this.classList={add:(...v)=>v.forEach(c=>classes.add(c)),remove:(...v)=>v.forEach(c=>classes.delete(c)),contains:c=>classes.has(c),toggle:(c,on)=>on?classes.add(c):classes.delete(c)};}
 append(...nodes){for(const n of nodes){n.parent=this;this.children.push(n);}}replaceChildren(...nodes){this.children=[];this.append(...nodes);}setAttribute(){}remove(){this.parent.children=this.parent.children.filter(n=>n!==this);}
}
const document={createElement:()=>new Element()},window={},source=await fs.readFile(new URL('../web/office-meetings.js',import.meta.url),'utf8');
vm.runInNewContext(await fs.readFile(new URL('../web/office-navigation.js',import.meta.url),'utf8'),{window});
window.MindPondOfficeScene={drawAction(){},sampleAction(){return {};}};
vm.runInNewContext(source,{window,document,Date,setInterval(fn){const id=++serial;intervals.set(id,fn);return id;},clearInterval:id=>intervals.delete(id)});
const nav=window.MindPondOfficeNavigation,{geometry,Meetings}=window.MindPondOfficeMeetings;
const room=geometry(80,400),other=geometry(1000,400),bounds={left:0,top:0,right:1880,bottom:1260};
for(const [i,inbox] of room.inboxes.entries()){
 assert(inbox.left>=room.table.left&&inbox.right<=room.table.right&&inbox.top>=room.table.top&&inbox.bottom<=room.table.bottom,'all eight message trays fit on the tabletop');
 for(const other of room.inboxes.slice(i+1))assert(inbox.right<=other.left||inbox.left>=other.right||inbox.bottom<=other.top||inbox.top>=other.bottom,'message trays never overlap');
}
assert.equal(room.slots[0].x,room.slots[1].x);assert.notEqual(room.slots[0].facing,room.slots[1].facing,'two attendees face one another');
for(let index=0;index<8;index++){
 const occupied=room.slots.filter((_,i)=>i!==index).map(p=>({left:p.x-33,top:p.y-47,right:p.x+33,bottom:p.y+47}));
 const obstacles=[...room.walls,room.table,...room.chairs.filter((_,i)=>i!==index),...occupied,...other.walls,other.table,...other.chairs];
 const options={bounds,obstacles,halfWidth:33,halfHeight:47,clearance:12};
 const route=nav.planRoute({x:460,y:220},room.slots[index],options);assert(route,`seat ${index} has a safe entry through the door`);
 const expanded=obstacles.map(r=>nav.inflate(r,45,59));for(let i=1;i<route.length;i++)assert(nav.clearSegment(route[i-1],route[i],expanded),'no wall/table/chair/person corner cutting');
 assert(nav.planRoute(room.slots[index],{x:460,y:220},options),'all eight occupied layouts allow a return');
 const blocked={...options,obstacles:[...obstacles,{left:room.door.x-110,top:room.y-10,right:room.door.x+110,bottom:room.y+20}]};assert.equal(nav.planRoute({x:460,y:220},room.slots[index],blocked),null,'a sealed doorway cannot be bypassed through walls');
}
console.log('PASS meeting geometry: eight seats, two rooms, real door entry/exit, full body clearance and sealed-door refusal');

const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
const root=new Element(),desks=new Element();desks.offsetTop=150;desks.offsetHeight=440;root.clientWidth=1200;root.clientLeft=8;root.clientTop=20;root.getBoundingClientRect=()=>rect(0,0,1200,1600);root.querySelector=()=>desks;
const makeSeat=(role,left)=>{
 const node=new Element(),person=new Element(),chair=new Element(),table=new Element(),station=new Element();node.dataset={role,seat:role};person.dataset.name=role;
 station.getBoundingClientRect=()=>rect(left,150,280,300);Object.assign(person,{offsetParent:station,offsetLeft:107,offsetTop:70,offsetWidth:66,offsetHeight:94});
 person.getBoundingClientRect=()=>{let x=0,y=0;if(person.animation&&!person.animation.cancelled){const a=person.animation,p=a.currentTime/a.duration;const next=a.frames.findIndex(f=>f.offset>=p),b=a.frames[next<0?a.frames.length-1:next],first=a.frames[Math.max(0,next-1)];const t=b.offset===first.offset?0:(p-first.offset)/(b.offset-first.offset),xy=f=>f.translate.split(' ').map(Number.parseFloat);const from=xy(first),to=xy(b);x=from[0]+(to[0]-from[0])*t;y=from[1]+(to[1]-from[1])*t;}else [x,y]=(person.style.translate||'0 0').split(' ').map(Number.parseFloat);return rect(left+107+x,220+y,66,94);};
 chair.getBoundingClientRect=()=>rect(left+104,person.dataset.posture==='standing'?253:283,72,76);table.getBoundingClientRect=()=>rect(left+49,226,182,74);
 node.querySelector=s=>s==='.office-person'?person:s==='.office-chair'?chair:null;
 person.animate=(frames,{duration})=>{let resolve,reject;const finished=new Promise((r,j)=>{resolve=r;reject=j;});const a={frames,duration,currentTime:0,finished,resolve,reject,cancel(){this.cancelled=true;reject(Error('cancelled'));}};person.animation=a;animations.push(a);return a;};
 return {node,person,chair,table};
};
let seats=[makeSeat('a',30),makeSeat('b',380)];
root.querySelectorAll=s=>s==='.office-desk'?seats.map(r=>r.node):s.startsWith('.office-table')?seats.flatMap(r=>[r.chair,r.table]):[];
const scene={root,scale:()=>1,active:false,enabled:()=>true,status:{},running:false,queue:[],drain(){}},meetingNavigation=new Element(),controller=new Meetings(scene,{navigation:meetingNavigation});
const record={id:'meeting',title:'One focused question',members:[{roleId:'a',state:'joined'},{roleId:'b',state:'joined'}]};
controller.sync('office',[]);scene.active=true;controller.sync('office',[{...record,members:[{roleId:'a',name:'角色甲',state:'joined',unreadPosts:2,unprocessedPosts:3},{roleId:'b',name:'角色乙',state:'joined',unreadPosts:0,unprocessedPosts:1}]}]);
const all=n=>[n,...n.children.flatMap(all)],countValues=n=>all(n).filter(n=>n.className?.startsWith('office-meeting-message-count ')).map(n=>n.children.at(-1).textContent);
controller.sync('office',[{...record,locked:true}]);
assert(controller.rooms.get('meeting').title.textContent.includes('🔒'));
assert(controller.rooms.get('meeting').door.textContent.includes('已锁定'));
assert(controller.rooms.get('meeting').navigationButton.textContent.includes('已锁定'));
controller.sync('office',[{...record,members:[{roleId:'a',name:'角色甲',state:'joined',unreadPosts:2,unprocessedPosts:3},{roleId:'b',name:'角色乙',state:'joined',unreadPosts:0,unprocessedPosts:1}]}]);
assert(!controller.rooms.get('meeting').title.textContent.includes('🔒'));
const meetingRoom=controller.rooms.get('meeting');assert.equal(meetingRoom.progress.parent.className,'office-meeting-table','messages must live on the actual tabletop');
assert.equal(meetingRoom.progress.children.length,2);assert.equal(meetingRoom.progress.children[0].dataset.unread,'true');assert.deepEqual(countValues(meetingRoom.progress.children[0]),['2','3']);assert(meetingRoom.label.textContent.includes('未读 2 · 未处理 4'));
controller.select({roomId:'meeting'});
assert.equal(controller.summary.children[0].children[1].children.map(n=>n.textContent).join(''),'未读 2');
assert.equal(controller.summary.children[0].children[2].children.map(n=>n.textContent).join(''),'未处理 3');
assert(controller.bounds({roomId:'meeting'}).top<meetingRoom.geometry.y);
const originalNavigation=meetingNavigation.children[1],originalInbox=meetingRoom.progress.children[0];controller.sync('office',[JSON.parse(JSON.stringify(meetingRoom.record))]);assert.equal(meetingRoom.progress.children[0],originalInbox,'unchanged live refreshes preserve tabletop focus and click targets');
assert.deepEqual(countValues(seats[0].person),['2','3'],'the real moving avatar must carry its own counts');assert.equal(seats[0].person.dataset.meetingUnread,'2','an unread mail badge belongs to the sprite itself');
controller.sync('office',[{...record,members:[{roleId:'a',state:'joined',unreadPosts:0,unprocessedPosts:1},{roleId:'b',state:'joined',unreadPosts:0,unprocessedPosts:0}]}]);assert.deepEqual(countValues(meetingRoom.progress.children[0]),['0','1'],'live count changes update the tabletop');assert.deepEqual(countValues(seats[0].person),['0','1'],'live count changes update the avatar bubble');assert.equal(seats[0].person.dataset.meetingUnread,undefined,'retrieved mail removes the unread notification badge');assert.equal(meetingRoom.progress.children[1].dataset.unprocessed,'false','confirmed work clears the paper stack');assert.equal(meetingRoom.progress.children[0],originalInbox,'changed counts must preserve the actual button and keyboard focus');assert.equal(meetingNavigation.children[1],originalNavigation,'count updates must preserve the room navigation button');assert.equal(controller.summary.children[0].children[1].children.map(n=>n.textContent).join(''),'未读 0');assert.equal(animations.length,1,'one moving character reserves the corridors');
assert.equal(controller.moving.role,'a');assert.equal(seats[0].person.dataset.posture,'standing');assert.equal(seats[0].node.classList.contains('is-walking'),true);
animations[0].resolve();await new Promise(r=>setImmediate(r));assert.equal(animations.length,2,'second character starts after the first takes a seat: '+scene.status.textContent+' '+JSON.stringify([...controller.positions]));assert.equal(controller.positions.get('a').roomId,'meeting');
animations[1].resolve();await new Promise(r=>setImmediate(r));assert.equal(controller.moving,null);assert.equal(seats[0].person.dataset.posture,'seated');assert.equal(seats[0].person.dataset.facing,'down');assert.equal(seats[0].person.dataset.meetingSide,'above');assert.equal(seats[1].person.dataset.meetingSide,'below','south-side speech bubble must clear the tabletop');
const peerInbox=meetingRoom.progress.children[1];controller.sync('office',[{...record,members:[{roleId:'a',state:'left'},{roleId:'b',state:'joined'}]}]);assert.equal(meetingRoom.progress.children[0],peerInbox,'one member leaving must not rebuild another member’s tray');assert.equal(controller.moving.role,'a','leave schedules a real return route');animations.at(-1).resolve();await new Promise(r=>setImmediate(r));assert.equal(controller.positions.get('a').roomId,null);assert.equal(seats[0].person.dataset.meeting,undefined);assert.equal(countValues(seats[0].person).length,0,'leaving removes stale meeting counts');
controller.sync('office',[]);assert(controller.rooms.has('meeting'),'ended room remains while somebody is walking out');assert.equal(controller.moving.role,'b');animations.at(-1).resolve();await new Promise(r=>setImmediate(r));assert.equal(controller.rooms.size,0,'walls disappear only after the room is empty');assert.equal(meetingNavigation.children.length,1,'the deleted room leaves no stale location button');assert.equal(meetingNavigation.hidden,true);
controller.sync('office',[record]);const first=controller.moving.animation;first.currentTime=first.duration*.4;const before=controller.point(seats[0].person);controller.prepareRebuild();seats=[makeSeat('a',30),makeSeat('b',380)];controller.sync('office',[record]);assert.equal(countValues(seats[0].person).length,2,'sprite rebuilds recreate the attached bubble');assert(Math.hypot(controller.positions.get('a').point.x-before.x,controller.positions.get('a').point.y-before.y)<.01,'snapshot rebuild preserves the current path position');
const movingPoint=controller.point(seats[0].person);controller.prepareRebuild();seats=[makeSeat('a',30),makeSeat('b',380)];controller.sync('office',[{...record,members:[{roleId:'a',state:'joined'},{roleId:'b',state:'left'}]}]);assert(Math.hypot(controller.positions.get('a').point.x-movingPoint.x,controller.positions.get('a').point.y-movingPoint.y)<.01,'membership changes and DOM rebuild together must not sample new avatars at their desks');
scene.enabled=()=>false;controller.suspend();assert.equal(controller.moving,null);assert.equal(controller.positions.get('a').roomId,'meeting','reduced motion shows actual membership without walking');
controller.setReplay(true);assert.equal(controller.layer.hidden,true);assert.equal(seats[0].person.dataset.meeting,undefined,'current meeting membership must not contaminate historical playback');assert.equal(countValues(seats[0].person).length,0,'historical playback must not show live meeting bubbles');assert.equal(controller.furniture().length,0,'hidden live rooms must not become invisible collision walls in historical playback');controller.setReplay(false);assert.equal(seats[0].person.dataset.meeting,'meeting');assert.equal(countValues(seats[0].person).length,2,'leaving replay restores the actual role’s live bubble');
scene.enabled=()=>true;root.clientWidth=1900;root.getBoundingClientRect=()=>rect(0,0,1900,1600);
controller.sync('office',[{...record,members:[{roleId:'a',state:'joined'},{roleId:'b',state:'left'}]}]);
controller.sync('office',[{...record,members:[{roleId:'a',state:'left'},{roleId:'b',state:'joined'}]},{...record,id:'another-meeting',members:[{roleId:'a',state:'joined'}]}]);
assert.equal(controller.moving.role,'a');assert.equal(controller.moving.target.roomId,'another-meeting','changing discussion moves to the correct physical room');animations.at(-1).resolve();await new Promise(r=>setImmediate(r));if(controller.moving){animations.at(-1).resolve();await new Promise(r=>setImmediate(r));}assert.equal(controller.positions.get('a').roomId,'another-meeting');assert.equal(controller.positions.get('b').roomId,'meeting');
const retainedGeometry={...controller.rooms.get('another-meeting').geometry};controller.sync('office',[{...record,id:'another-meeting',members:[{roleId:'a',state:'joined'}]}]);assert.equal(controller.rooms.get('another-meeting').geometry.x,retainedGeometry.x,'closing another room must not relocate an occupied room');controller.suspend();
controller.reset();assert.equal(intervals.size,0);assert.equal(controller.positions.size,0);assert.equal(controller.rooms.size,0);
scene.list=true;seats[0].person.offsetParent=null;assert.doesNotThrow(()=>controller.sync('office',[record]),'list-view hidden sprites must never be measured');assert.equal(controller.initialized,false);
scene.list=false;root.getClientRects=()=>[];assert.doesNotThrow(()=>controller.sync('office',[record]),'an unopened office panel must never be measured');assert.equal(controller.initialized,false);
console.log('PASS real meeting controller: serialized entry, persistent seats, leave/close returns, snapshot continuity, reduced motion, replay isolation and teardown');

function resetCase(width=1200){controller.reset();root.getClientRects=()=>[{}];root.clientWidth=width;root.getBoundingClientRect=()=>rect(0,0,width,1600);seats=[makeSeat('a',30),makeSeat('b',380)];scene.active=false;scene.list=false;scene.enabled=()=>true;controller.sync('case',[]);scene.active=true;}
// Expanding the canvas can rearrange desks without a discussion taking place.
resetCase();
seats[0].person.offsetParent.getBoundingClientRect=()=>rect(80,150,280,300);
controller.sync('case',[]);
assert.equal(controller.positions.get('a').point.x,220);
assert.equal(controller.moving,null,'a responsive layout change must not start a phantom return from a meeting');
resetCase();seats[0].node.classList.add('is-walking');seats[0].person.dataset.posture='standing';seats[0].person.dataset.pose='letter';controller.sync('case',[]);
assert(seats[0].node.classList.contains('is-walking'),'meeting refresh must preserve a normal office handoff animation it does not own');assert.equal(seats[0].person.dataset.pose,'letter');controller.reset();
resetCase();
const planner=nav.planRoute;let blockedGoal;
nav.planRoute=(start,goal,options)=>{blockedGoal??={...goal};return goal.x===blockedGoal.x&&goal.y===blockedGoal.y&&controller.positions.get('b').roomId!=='meeting'?null:planner(start,goal,options);};
try{
 controller.sync('case',[record]);assert.equal(controller.moving?.role,'b','one blocked entrant must not prevent another person from clearing a route');
 animations.at(-1).resolve();await new Promise(r=>setImmediate(r));assert.equal(controller.moving?.role,'a','a completed move should retry routes whose occupancy changed');animations.at(-1).resolve();await new Promise(r=>setImmediate(r));
}finally{nav.planRoute=planner;controller.reset();}

resetCase();controller.sync('case',[{...record,members:[{roleId:'a',state:'joined'},{roleId:'b',state:'invited'}]}]);
const interrupted=controller.moving.animation,attempts=animations.length;interrupted.reject(Error('Renderer interrupted'));
await new Promise(r=>setImmediate(r));assert.equal(controller.moving,null,'an unexpected renderer cancellation must back off, not restart immediately');assert.equal(intervals.size,0);controller.tick(Date.now());assert.equal(animations.length,attempts,'render failures cannot create an unbounded retry loop');controller.reset();

resetCase(1900);scene.active=false;
const secondRoom={...record,id:'transfer-destination',members:[{roleId:'a',state:'invited'}]};controller.sync('case',[{...record,members:[{roleId:'a',state:'joined'}]},secondRoom]);scene.active=true;
controller.sync('case',[{...record,members:[{roleId:'a',state:'left'}]},{...secondRoom,members:[{roleId:'a',state:'joined'}]}]);
const transfer=controller.moving;assert(transfer);transfer.animation.currentTime=transfer.animation.duration*.01;
const sourcePoint=controller.point(seats[0].person),sourceRoom=controller.rooms.get('meeting').geometry;assert(sourcePoint.x>sourceRoom.x&&sourcePoint.x<sourceRoom.x+sourceRoom.width&&sourcePoint.y>sourceRoom.y&&sourcePoint.y<sourceRoom.y+sourceRoom.height);
controller.prepareRebuild();seats=[makeSeat('a',30),makeSeat('b',380)];controller.sync('case',[{...secondRoom,members:[{roleId:'a',state:'joined'}]}]);
assert(controller.rooms.has('meeting'),'closing a source room during a refreshed transfer must retain its walls until the physical occupant exits');assert.equal(controller.positions.get('a').roomId,'meeting','physical source and membership destination must remain separate');assert(controller.moving,'the source chair must not block a resumed transfer');
const actualPlanner=nav.planRoute;nav.planRoute=()=>null;try{controller.capture();controller.apply();controller.pump();assert.equal(seats[0].person.dataset.posture,'standing','a blocked character waits standing in the corridor instead of sitting in midair');}finally{nav.planRoute=actualPlanner;}
controller.setReplay(true);controller.reset();assert.equal(controller.replay,false,'office reset releases replay ownership');assert.equal(intervals.size,0);
resetCase();scene.active=false;controller.sync('case',[record]);
assert.equal(controller.rooms.get('meeting').progress.children[0].dataset.unprocessed,'unknown','missing counts must not display the completed paper-tray style');assert.deepEqual(countValues(seats[0].person),['—','—']);controller.reset();
console.log('PASS adversarial transitions: blocked-entrant fairness, live occupancy retry and closed source-room retention during refreshed transfers');

// Ordinary activity at a third desk must never be interpreted as a room closing.
resetCase(1900);seats.push(makeSeat('outside',730));scene.active=false;
const concurrent=[{...record,members:[{roleId:'a',state:'joined'}]},{...record,id:'second',members:[{roleId:'b',state:'joined'}]}];
controller.sync('case',concurrent);scene.active=true;
const concurrentGeometry=controller.rooms.get('second').geometry,firstElement=controller.rooms.get('meeting').element;
seats[2].node.classList.add('is-walking');seats[2].person.dataset.pose='letter';
controller.sync('case',concurrent);
assert.equal(controller.rooms.size,2);assert([...controller.rooms.values()].every(r=>!r.closed));assert.equal(controller.rooms.get('meeting').element,firstElement);
assert(seats[2].node.classList.contains('is-walking'));assert.equal(seats[2].person.dataset.pose,'letter','outside activity retains its own animation');
controller.prepareRebuild();seats=[makeSeat('a',30),makeSeat('b',380),makeSeat('outside',730)];controller.sync('case',concurrent);
assert.equal(controller.targets.get('a'),'meeting');assert.equal(controller.targets.get('b'),'second');assert.equal(controller.targets.has('outside'),false);assert([...controller.rooms.values()].every(r=>!r.closed),'outside-triggered desk rebuild preserves both rooms');
assert.equal(controller.rooms.get('second').geometry.x,concurrentGeometry.x);assert.equal(controller.rooms.get('second').geometry.y,concurrentGeometry.y);
controller.sync('case',[concurrent[1]]);assert.equal(controller.rooms.get('second').closed,false);assert.equal(controller.targets.get('b'),'second','closing one room never returns the other attendee to its desk');controller.reset();
assert.equal(intervals.size,0);
console.log('PASS outside desk animations and desk rebuilds preserve two concurrent rooms; closing one leaves the other active');
