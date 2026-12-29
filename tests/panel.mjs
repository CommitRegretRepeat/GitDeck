// Render the built plugin against a minimal Loader bridge, without Steam.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const version = JSON.parse(readFileSync("package.json","utf8")).version;
const tick = () => new Promise(resolve => setImmediate(resolve));
const states = [];
let modal;
function showModal(element, parent, options){
  assert.ok(options.bNeverPopOut);
  assert.equal(modal,undefined);
  let resolve;
  const ClosedPromise=new Promise(done=>resolve=done);
  function Close(){modal=undefined;resolve();}
  modal={element,Close,refs:[]};
  return {Close,ClosedPromise};
}
const directions={DIR_UP:9,DIR_DOWN:10};
let cursor, mounted = false, nativeCall;
const jsx = (type, props) => ({type, props});
globalThis.SP_JSX = {jsx, jsxs:jsx, Fragment:"fragment"};
import {afterPatch} from "../node_modules/@decky/ui/dist/utils/patcher.js";
let external, accepted=false, scans=0, inventoryReads=0;
const navigation={NavigateToExternalWeb:url=>external=url};
globalThis.DFL = new Proxy({}, {get:(_,key)=>key==="showModal"?showModal:key==="GamepadButton"?directions:key==="Navigation"?navigation:key==="afterPatch"?afterPatch:key});
globalThis.SP_REACT = {
  useRef(initial) {
    const i = cursor++;
    return (modal?.refs ?? states)[i] ??= {current:initial};
  },
  useState(initial) {
    const i = cursor++;
    if (!(i in states)) states[i] = initial;
    return [states[i], value => states[i] = typeof value==="function"?value(states[i]):value];
  },
  useEffect(fn) { if (!mounted) { mounted = true; fn(); } }
};
const repo = "Demo/Decky";
const args = ["file:///test.zip", "Demo", "2", "hash", 2];
const selfArgs = ["file:///gitdeck.zip", "GitDeck", "0.1.4", "hash", 2];
const result={repo,stars:1234,archived:true};
const published="2026-12-06T22:00:00Z";
let dateCallback, dateRequests=0;
const replies = {
  self_channel:"stable",
  self_check: {notes:"New reader controls",version:"0.1.3",status:"Update available",tag:"v0.1.4",asset:{digest:"sha256:hash"}},
  self_install: selfArgs,
  inventory: [{name:"Demo",version:"1",repo}],
  check: [{name:"Demo",version:"1",repo,tag:"v2",status:"Update available"},
    {name:"Second",version:"2",repo:"Second/Plugin",tag:"v2",status:"Current"}],
  release: {repo,published,tag:"v2",files:[{id:1,file:"Demo.zip",size:10}]},
  prepare: {repo,tag:"v2",notes:"## Changes\n- **Fixed** scrolling",name:"Demo",version:"2",current:"1",digest:"hash"},
  install: args, search:[result]
};
let poll, cleared=false, queued=[], acknowledged=[], finishScan;
const notices=[];
const searches=[];
let bookmarks=[];
const settlements=[];
const cache={count:2,size:1024,protected:0,policy:{install:true,update:true,cancel:true,backup:false}};
let promptHandler,batchHandler,complete;
const settings={hours:6,notify:true,last:1700000000,retry:0};
globalThis.window = {
  setTimeout(fn,ms){assert.equal(ms,450);dateCallback=fn;return 50;},
  clearTimeout(id){if(id===50) dateCallback=undefined;},
  setInterval(fn,ms) { assert.equal(ms,60000); poll=fn; return 99; },
  clearInterval(id) { assert.equal(id,99); cleared=true; },
  __DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit:{
    connect: (_version,name) => {
      assert.equal(name,"GitDeck");
      return {_version, toaster:{toast:data=>notices.push(data)}, callable: route => async (action,args) => {
        if(action==="release_date"){dateRequests++;assert.equal(args.repo,repo);return {value:published};}
        if(action==="search")searches.push(args.query);
        if(action==="inventory")inventoryReads++;
        if(action==="panel")return {value:accepted?{bookmarks,channel:replies.self_channel,settings}:null};
        if(action==="terms")return {value:accepted};
        if(action==="accept_terms"){
          assert.match(args.document,/^[a-f0-9]{64}$/);
          assert.equal(args.agree,true);
          return {value:accepted=true};
        }
        if(!accepted && action==="scan" && args.scheduled)return {value:null};
        assert.ok(accepted,action);
        if(["install","self_install"].includes(action)) assert.equal(args.confirmed,true);
        if(action==="prepare_update"){
          if(args.name==="Ambiguous")return {error:"Select a ZIP individually."};
          return {value:{...replies.prepare,notes:args.name==="Extra"?"":"Demo changes",name:args.name,digest:args.name}};
        }
        if(action==="update_all"){
          assert.equal(args.confirmed,true);
          return {value:args.digests.map(hash=>({hash,name:hash,artifact:"file:///"+hash,version:"2",install_type:2}))};
        }
        if(action==="save_search")return {value:bookmarks=[args.query,...bookmarks]};
        if(action==="remove_search")return {value:bookmarks=bookmarks.filter(q=>q!==args.query)};
        if(action==="downloads"){Object.assign(cache.policy,args);return {value:cache};}
        if(action==="clear_cache"){cache.count=0;return {value:cache};}
        if(action==="settle"){settlements.push(args);return {value:true};}
        if(action==="abandon")return {value:true};
        if(action==="plugin_preferences"){
          Object.assign(replies.check.find(row=>row.name===args.name),args);
          return {value:true};
        }
        if(action==="preferences") return {value:Object.assign(settings,args)};
        if(action==="ack") { acknowledged=args.keys; return {value:true}; }
        if(action==="scan") {
          scans++;
          if(scans===1)await new Promise(resolve=>finishScan=resolve);
          const failed=replies.self_check instanceof Error;
          return {value:{rows:replies.check, own:failed?{status:"Offline"}:replies.self_check,
            complete:!failed, settings, alerts:args.scheduled?queued:[], channel:replies.self_channel}};
        }
        if(action==="self_channel" && args.channel) replies.self_channel=args.channel;
        if(action==="self_check" && replies.self_check instanceof Error) throw replies.self_check;
        assert.equal(route,"request");
        assert.ok(action in replies);
        return {value:replies[action]};
      }};
    }
  },
  DeckyBackend:{
    addEventListener:(event,fn)=>event.includes("multiple")?batchHandler=fn:promptHandler=fn,
    removeEventListener:event=>event.includes("multiple")?batchHandler=undefined:promptHandler=undefined,
    call:()=>new Promise(resolve=>complete=resolve),
    callable:route=>async(...data)=>{
      nativeCall=[route,...data];
      if(route==="utilities/install_plugins")batchHandler("batch1",data[0]);
      if (route==="utilities/install_plugin") promptHandler(data[1],data[2],"request1",data[3]);
    }
  }
};
const plugin = (await import("../dist/index.js")).default();
function render() {
  cursor=0;
  const nodes=[];
  function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    nodes.push(node);
    walk(node.props.children);
  }
  walk(modal ? modal.element.type({...modal.element.props,closeModal:modal.Close}) : plugin.content.type());
  for (const n of nodes.filter(n=>n.type==="ButtonItem" && labelOf(n)==="Back")) {
    assert.equal(n.props.bottomSeparator,"thick");
    assert.equal(n.props.children.props.children[0].type,"svg");
  }
  return nodes;
}
function labelOf(n){
  const child=n.props.children;
  if(child?.props?.className==="gitdeck-search-label")return child.props["aria-label"];
  return child?.type==="span" ? child.props.children.at(-1) : child;
}
function buttons(){
  return render().filter(n=>n.type==="ButtonItem").map(labelOf);
}
function assertNoFooter(){
  assert.ok(!render().some(n=>n.type==="ButtonItem" && labelOf(n)==="Disclaimer & Terms"));
}
function assertFooter(){
  const nodes=render();
  assert.equal(buttons().at(-1),"Disclaimer & Terms");
  assert.equal(nodes.find(n=>n.type==="PanelSection").props.title,undefined);
  const termsIndex=nodes.findIndex(n=>n.type==="ButtonItem" && labelOf(n)==="Disclaimer & Terms");
  assert.ok(termsIndex>=0 && nodes.findIndex(n=>n.props.children==="GITDECK "+version)>termsIndex);
  assert.ok(nodes.some(n=>n.type==="svg" && n.props["aria-hidden"]));
  assert.ok(!JSON.stringify(nodes).includes("at your own risk"));
}
async function click(label) {
  const button=render().find(n=>n.props.onClick && labelOf(n)===label);
  assert.ok(button && !button.props.disabled, label);
  button.props.onClick();
  await tick();
}
async function flipSwitch(label,checked){
  const field=()=>render().find(n=>n.type==="ToggleField" && n.props.label===label)?.props;
  assert.ok(field() && !field().disabled,label);
  assert.equal(field().checked,!checked,label);
  field().onChange(checked);
  await tick();
  assert.equal(field().checked,checked,label);
}
async function chooseOption(label,data){
  const menu=render().find(n=>n.type==="DropdownItem" && n.props.label===label);
  assert.ok(menu,label);
  const entry=menu.props.rgOptions.find(o=>o.data===data);
  assert.ok(entry);
  menu.props.onChange(entry);
  await tick();
}
render();
await tick();
await poll();
assert.equal(scans,0);
assert.equal(notices.length,0);
const toggle=()=>render().find(n=>n.type==="ToggleField").props;
const accept=()=>render().find(n=>n.props.children==="Accept and Continue").props;
assert.equal(toggle().checked,false);
assert.ok(accept().disabled);
await click("Read Disclaimer & Terms");
const uninstallNote = "Uninstalling GitDeck leaves the plugins you installed through it in place.";
assert.ok(JSON.stringify(render()).includes(uninstallNote));
assert.ok(JSON.stringify(render()).includes("GitDeck software licence"));
render().find(n=>n.props.role==="region").props.onCancel({stopPropagation(){},preventDefault(){}});
await tick();
assert.equal(toggle().checked,false);
assert.ok(accept().disabled);
toggle().onChange(true);
await click("Decline");
assert.deepEqual(buttons(),["Review terms"]);
await click("Review terms");
assert.ok(accept().disabled);
assert.equal(scans,0);
toggle().onChange(true);
await click("Accept and Continue");
assert.equal(scans,1);
assert.equal(inventoryReads,0);
assert.ok(!JSON.stringify(render()).includes("Checking terms"));
await click("Settings");
assert.ok(buttons().includes("Download settings"));
await click("Back");
await click("Updates");
assert.ok(JSON.stringify(render()).includes("Checking for updates"));
assert.ok(!JSON.stringify(render()).includes("No pending updates"));
await click("Back");
finishScan();
await tick();
queued=[{key:"one",name:"Demo",tag:"v2"},{key:"two",name:"GitDeck",tag:"v0.1.4"}];
await poll();
assert.equal(notices.length,1);
assert.deepEqual(acknowledged,["one","two"]);
assert.equal(notices[0].playSound,false);
queued=[];
render();
await tick();
assert.deepEqual(buttons(),["Discover","Plugin Library","Updates","Settings","Disclaimer & Terms"]);
assertFooter();
await click("Disclaimer & Terms");
assert.ok(render().some(n=>n.type==="span" && n.props.children==="Version "+version));
assertNoFooter();
const region=render().find(n=>n.props.role==="region");
assert.ok(render().some(n=>n.props.children==="D-pad or left stick to scroll"));
assert.equal(region.props.className,"gitdeck-document");
assert.ok(render().some(n=>n.type==="ModalRoot" && n.props.bAllowFullSize));
assert.ok(render().some(n=>n.type==="h2" && n.props.children==="Third-party software"));
assert.ok(!buttons().includes("Scroll down") && !buttons().includes("Scroll up"));
const box={clientHeight:420,scrollHeight:1680,scrollTop:0};
region.props.ref.current=box;
const thumb=render().find(n=>n.props.className==="rail").props.children.props.ref;
thumb.current={style:{}};
const move=button=>region.props.onButtonDown({detail:{button},stopPropagation(){},preventDefault(){}});
move(directions.DIR_DOWN);
assert.equal(box.scrollTop,84);
region.props.onScroll();
assert.equal(thumb.current.style.height,"25%");
assert.equal(thumb.current.style.top,"5%");
move(directions.DIR_UP);
assert.equal(box.scrollTop,0);
box.scrollTop=1260;
region.props.onScroll();
assert.equal(thumb.current.style.top,"75%");
const fullText = render().flatMap(n=>n.props.children).filter(s=>typeof s==="string").join(" ");
for (const clause of [uninstallNote, "uninstall them individually in Decky Loader", "developers, maintainers and contributors", "elevated permissions",
    "applicable law", "mandatory protections"]) {
  assert.ok(fullText.includes(clause), clause);
}
assert.equal(nativeCall,undefined);
render().find(n=>n.type==="button").props.onClick();
await tick();
assert.ok(!JSON.stringify(render()).includes("mandatory protections"));
assertFooter();
await click("Settings");
assertNoFooter();
assert.equal(render().filter(n=>["ButtonItem","DropdownItem"].includes(n.type))[1].props.children,"Download settings");
await click("Download settings");
assertNoFooter();
for(const [key,label] of [["install","Delete after install"],["update","Delete after update"],["cancel","Delete on cancel"]]){
  await flipSwitch(label,false);
  assert.equal(cache.policy[key],false);
  await flipSwitch(label,true);
  assert.equal(cache.policy[key],true);
}
await flipSwitch("Keep previous version",true);
assert.ok(cache.policy.backup);
await click("Clear download cache");
await click("Keep downloads");
assert.equal(cache.count,2);
await click("Clear download cache");
await click("Confirm clear cache");
assert.equal(cache.count,0);
await click("Back");
await chooseOption("Background checks",0);
assert.equal(settings.hours,0);
await chooseOption("Background checks",12);
assert.equal(settings.hours,12);
await click("Test notification");
assert.match(notices.pop().body,/Test notification/);
await flipSwitch("Notifications",false);
assert.ok(!render().some(n=>n.props.children==="Test notification"));
assert.equal(settings.notify,false);

assert.equal(nativeCall,undefined);
replies.self_check.preview=true;
await chooseOption("GitDeck update channel","preview");
assert.equal(replies.self_channel,"preview");
await click("Back");
await click("Updates");
assertNoFooter();
assert.ok(JSON.stringify(render()).includes("Last successful check"));
assert.ok(JSON.stringify(render()).includes("GitDeck • Self-update"));
assert.ok(JSON.stringify(render()).includes("Prerelease"));
assert.ok(buttons().includes("Demo") && !buttons().includes("Second"));
assert.equal(nativeCall,undefined);
replies.check.push(...["Extra","Ambiguous","Paused"].map(name=>({
  name,version:"1",repo:"owner/"+name,status:"Update available",paused:name==="Paused"
})));
await click("Check for updates");
await click("Update all");
assert.ok(JSON.stringify(render()).includes("Select a ZIP individually."));
assert.ok(buttons().includes("Confirm updates (2)"));
assert.ok(JSON.stringify(render()).includes("Demo changes"));
async function checkReader(expected){
  await click("Read full changelog");
  const nodes=render();
  assert.ok(nodes.some(n=>n.props["aria-label"]==="Release notes"));
  assert.ok(JSON.stringify(nodes).includes(expected));
  assert.ok(!JSON.stringify(nodes).includes("Uninstalling GitDeck"));
  nodes.find(n=>n.props.role==="region").props.onCancel({stopPropagation(){},preventDefault(){}});
  await tick();
  assert.equal(modal,undefined);
}
assert.equal(buttons().filter(b=>b==="Read full changelog").length,1);
await checkReader("Demo changes");
assert.ok(buttons().includes("Confirm updates (2)"));
assert.ok(JSON.stringify(render()).includes("No release notes provided."));
await click("Cancel");
assert.equal(nativeCall,undefined);
for (const outcome of ["cancel","confirmed"]){
  await click("Update all");
  await click("Confirm updates (2)");
  assert.equal(nativeCall[0],"utilities/install_plugins");
  assert.deepEqual(nativeCall[1].map(x=>x.name),["Demo","Extra"]);
  window.DeckyBackend.call("utilities/"+(outcome==="cancel"?"cancel":"confirm")+"_plugin_install","batch1");
  assert.equal(settlements.length,0);
  complete();
  await tick();
  assert.deepEqual(settlements.splice(0),["Demo","Extra"].map(digest=>({digest,outcome})));
  assert.equal(batchHandler,undefined);
  assert.ok(JSON.stringify(render()).includes(outcome==="cancel"?"Plugin updates cancelled":"Verified 2 of 2"));
  nativeCall=undefined;
}
replies.check.splice(2);
await click("Check for updates");
await click("Update GitDeck");
assert.ok(JSON.stringify(render()).includes("New reader controls"));
await checkReader("New reader controls");
assert.ok(buttons().includes("Confirm GitDeck update"));
assert.equal(nativeCall,undefined);
assert.ok(JSON.stringify(render()).includes("incomplete, experimental"));
await click("Cancel");
assert.equal(nativeCall,undefined);
await click("Update GitDeck");
await click("Confirm GitDeck update");
assert.deepEqual(nativeCall,["utilities/install_plugin",...selfArgs]);
assert.equal(settlements.length,0);
window.DeckyBackend.call("utilities/cancel_plugin_install","other");
complete();
await tick();
assert.equal(settlements.length,0);
window.DeckyBackend.call("utilities/cancel_plugin_install","request1");
assert.equal(settlements.length,0);
complete();
await tick();
assert.deepEqual(settlements.pop(),{digest:"hash",outcome:"cancel"});
nativeCall=undefined;
replies.self_check={version:"0.1.4",status:"Current"};
await click("Back");
await click("Settings");
await chooseOption("GitDeck update channel","stable");
await click("Back");
await click("Updates");
assert.equal(replies.self_channel,"stable");
assert.equal(nativeCall,undefined);
await click("Check for updates");
assert.ok(!render().some(n=>n.props.children==="Update GitDeck"));
replies.self_check = new Error("Offline");
await click("Check for updates");
assert.ok(JSON.stringify(render()).includes("GitDeck "+version));
assert.ok(!render().some(n=>n.props.children==="Update GitDeck"));
assertNoFooter();
replies.prepare.notes+="\n"+"x".repeat(750)+"\n\nFinal change";
await click("Demo");
assertNoFooter();
assert.equal(nativeCall,undefined);
assert.ok(JSON.stringify(render()).includes("new security or compatibility risks"));
assert.ok(JSON.stringify(render()).includes("• Fixed scrolling"));
assert.ok(!JSON.stringify(render()).includes("Final change"));
await checkReader("Final change");
assert.ok(buttons().includes("Confirm replacement"));
assert.ok(!buttons().includes("View Repository"));
await click("View release on GitHub");
assert.equal(external,"https://github.com/"+repo+"/releases/tag/v2");
assert.equal(nativeCall,undefined);
await click("Confirm replacement");
assert.deepEqual(nativeCall,["utilities/install_plugin",...args]);
window.DeckyBackend.call("utilities/confirm_plugin_install","request1");
await tick();
assert.equal(settlements.length,0);
complete();
await tick();
assert.deepEqual(settlements.pop(),{digest:"hash",outcome:"confirmed"});
assert.equal(promptHandler,undefined);
nativeCall=undefined;
await click("Back");
await click("Plugin Library");
assertNoFooter();
const library=["Back","Link installed plugin","Demo","Second"];
assert.deepEqual(buttons(),library);
assert.ok(render().some(n=>n.type==="PanelSection" && n.props.title==="Plugin Library"));
const linkButton=render().find(n=>n.type==="ButtonItem" && labelOf(n)==="Link installed plugin");
assert.equal(linkButton.props.children.props.children[0].type,"svg");
await click("Link installed plugin");
assert.ok(render().some(n=>n.type==="PanelSection" && n.props.title==="Link plugin"));
await click("Back");
assert.deepEqual(buttons(),library);
await click("Second");
assertNoFooter();
assert.ok(render().some(n=>n.type==="PanelSection" && n.props.title==="Second"));
assert.ok(!buttons().includes("Demo"));
await chooseOption("Plugin update channel","preview");
assert.equal(replies.check[1].channel,"preview");
assert.equal(replies.self_channel,"stable");
await flipSwitch("Track updates",false);
assert.ok(replies.check[1].paused);
await flipSwitch("Track updates",true);
assert.ok(!replies.check[1].paused);
render().find(n=>n.props.onCancel).props.onCancel({stopPropagation(){},preventDefault(){}});
assert.deepEqual(buttons(),library);
await click("Demo");
assert.ok(buttons().includes("View release"));
await click("View release");
await click("Back");
await click("Uninstall…");
assertNoFooter();
await click("Cancel");
assert.equal(nativeCall,undefined);
await click("Back");
assert.deepEqual(buttons(),library);
await click("Back");
await click("Discover");
assertNoFooter();
render().find(n=>n.type==="TextField").props.onChange({target:{value:"Demo"}});
const searchInput = {tagName:"INPUT",value:"Demo"};
const form=render().find(n=>n.props.role==="search").props;
const enter={
  key:"Enter",target:searchInput,nativeEvent:{},
  preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;}
};
form.onKeyDownCapture({...enter,key:"a"});
form.onKeyDownCapture({...enter,repeat:true});
form.onKeyDownCapture({...enter,nativeEvent:{isComposing:true}});
form.onKeyDownCapture({...enter,target:{value:""}});
form.onKeyDownCapture({...enter,target:{...searchInput,value:"  "}});
assert.deepEqual(searches,[]);
form.onKeyDownCapture(enter);
assert.ok(enter.prevented && enter.stopped);
form.onSubmit(enter);
await tick();
assert.deepEqual(searches,["Demo"]);
assert.ok(JSON.stringify(render()).includes("1,234 stars"));
assert.ok(JSON.stringify(render()).includes("Archived"));
const row=render().find(n=>n.props.onFocusCapture).props;
row.onFocusCapture();
row.onBlurCapture();
assert.equal(dateCallback,undefined);
assert.equal(dateRequests,0);
row.onMouseEnter();
dateCallback();
await tick();
assert.equal(dateRequests,1);
assert.ok(JSON.stringify(render()).includes("6 Dec 2026"));
assert.ok(buttons().includes(repo));
form.onSubmit(enter);
await tick();
await click("Search GitHub");
assert.deepEqual(searches,["Demo","Demo","Demo"]);
assert.equal(buttons().at(-1),"+ Save search");
const iconFor=label=>render().find(n=>n.props["aria-label"]===label).props.children[0].props.children[0].props.fill;
assert.notEqual(iconFor("+ Save search"),iconFor("Saved searches"));
render().find(n=>n.type==="TextField").props.onChange({target:{value:"Draft"}});
await click("+ Save search");
assert.deepEqual(bookmarks,["Demo"]);
assert.ok(!buttons().includes("+ Save search"));
await click("Saved searches");
await click("Back");
assert.equal(render().find(n=>n.type==="TextField").props.value,"Draft");
await click("Saved searches");
assert.equal(searches.length,3);
await click("Demo");
assert.deepEqual(searches,["Demo","Demo","Demo","Demo"]);
assert.equal(render().find(n=>n.type==="TextField").props.value,"Demo");
assert.ok(buttons().includes(repo));
await click("Saved searches");
assert.equal(iconFor("Remove saved searches"),"#ff9898");
await click("Remove saved searches");
await click("Remove • Demo");
assert.ok(JSON.stringify(render()).includes("No saved searches yet"));
await click("Back");
assert.equal(buttons().at(-1),"+ Save search");
assert.equal(searches.length,4);
assertNoFooter();
replies.release.files.push({id:2,file:"Alternate.zip",size:12});
replies.prepare.current = "";
await click(repo);
assertNoFooter();
assert.ok(JSON.stringify(render()).includes("Archived repository"));
await click("Demo.zip");
assert.ok(JSON.stringify(render()).includes("6 Dec 2026"));
assertNoFooter();
assert.ok(buttons().includes("Install Anyway"));
assert.ok(buttons().includes("View Repository"));
assert.ok(!buttons().includes("View release on GitHub"));
assert.ok(JSON.stringify(render()).includes("Unverified third-party software"));
await click("Cancel");
assert.equal(nativeCall,undefined);
await click("Back"); // Leave the multi-ZIP release picker.
replies.search=[];
render().find(n=>n.type==="TextField").props.onChange({target:{value:"Future plugin"}});
await click("Search GitHub");
await click("+ Save search");
assert.deepEqual(bookmarks,["Future plugin"]);
assert.ok(JSON.stringify(render()).includes("No results."));
await click("Saved searches");
replies.search=[result];
await click("Future plugin");
assert.equal(searches.at(-1),"Future plugin");
assert.ok(buttons().includes(repo));
console.log("Panel smoke test passed: search, ZIP review, update handoff and removal cancellation.");

plugin.onDismount();
assert.ok(cleared);
await poll();
assert.equal(notices.length,1);
console.log("Background toast, acknowledgement, settings and unload passed.");
