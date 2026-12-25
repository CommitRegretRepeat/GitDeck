// Render the built plugin against a minimal Loader bridge, without Steam.
import assert from "node:assert/strict";
const tick = () => new Promise(resolve => setImmediate(resolve));
const states = [];
let cursor, mounted = false, nativeCall;
const jsx = (type, props) => ({type, props});
globalThis.SP_JSX = {jsx, jsxs:jsx, Fragment:"fragment"};
import {afterPatch} from "../node_modules/@decky/ui/dist/utils/patcher.js";
globalThis.DFL = new Proxy({}, {get:(_,key)=>key==="afterPatch"?afterPatch:key});
globalThis.SP_REACT = {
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
const replies = {
  self_channel:"stable",
  self_check: {version:"0.1.3",status:"Update available",tag:"v0.1.4",asset:{digest:"sha256:hash"}},
  self_install: selfArgs,
  inventory: [{name:"Demo",version:"1",repo}],
  check: [{name:"Demo",version:"1",repo,status:"Update available"}],
  release: {repo,tag:"v2",files:[{id:1,file:"Demo.zip",size:10}]},
  prepare: {repo,name:"Demo",version:"2",current:"1",digest:"hash"},
  install: args, search:[repo]
};
let poll, cleared=false, queued=[], acknowledged=[];
const notices=[];
const settlements=[];
const cache={count:2,size:1024,protected:0,policy:{install:true,update:true,cancel:true,backup:false}};
let promptHandler,complete;
const settings={hours:6,notify:true,last:1700000000,retry:0};
globalThis.window = {
  setInterval(fn,ms) { assert.equal(ms,60000); poll=fn; return 99; },
  clearInterval(id) { assert.equal(id,99); cleared=true; },
  __DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit:{
    connect: (_version,name) => {
      assert.equal(name,"GitDeck");
      return {_version, toaster:{toast:data=>notices.push(data)}, callable: route => async (action,args) => {
        if(action==="downloads"){Object.assign(cache.policy,args);return {value:cache};}
        if(action==="clear_cache"){cache.count=0;return {value:cache};}
        if(action==="settle"){settlements.push(args);return {value:true};}
        if(action==="abandon")return {value:true};
        if(action==="preferences") return {value:Object.assign(settings,args)};
        if(action==="ack") { acknowledged=args.keys; return {value:true}; }
        if(action==="scan") {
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
    addEventListener:(_,fn)=>promptHandler=fn,
    removeEventListener:()=>promptHandler=undefined,
    call:()=>new Promise(resolve=>complete=resolve),
    callable:route=>async(...data)=>{
      nativeCall=[route,...data];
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
  walk(plugin.content.type());
  return nodes;
}
function assertDisclaimerBefore(label) {
  const nodes = render();
  const notice = nodes.findIndex(n => n.props.role === "note");
  const action = nodes.findIndex(n => n.type === "ButtonItem" && n.props.children === label);
  assert.ok(notice >= 0 && notice < action, "Missing disclaimer before " + label);
  const content = JSON.stringify(nodes[notice]);
  for (const text of ["at your own risk", "does not endorse", "does not prove safety",
    "data loss", "malware", "private data", "conflict with other software"]) {
    assert.ok(content.includes(text), text);
  }
}
async function click(label) {
  const button=render().find(n=>n.type==="ButtonItem" && n.props.children===label);
  assert.ok(button && !button.props.disabled, label);
  button.props.onClick();
  await tick();
}
queued=[{key:"one",name:"Demo",tag:"v2"},{key:"two",name:"GitDeck",tag:"v0.1.4"}];
await poll();
assert.equal(notices.length,1);
assert.deepEqual(acknowledged,["one","two"]);
assert.equal(notices[0].playSound,false);
queued=[];
render();
await tick();
assert.ok(JSON.stringify(render()).includes("Last successful check"));
await click("Download settings");
await click("Keep previous version • Off");
assert.ok(cache.policy.backup);
await click("Clear download cache");
await click("Keep downloads");
assert.equal(cache.count,2);
await click("Clear download cache");
await click("Confirm clear cache");
assert.equal(cache.count,0);
await click("Hide download settings");
await click("Update settings");
await click("Every 6 hours");
assert.equal(settings.hours,12);
await click("Test notification");
assert.match(notices.pop().body,/Test notification/);
await click("Notifications on");
assert.ok(!render().some(n=>n.props.children==="Test notification"));
assert.equal(settings.notify,false);
await click("Hide update settings");
assert.equal(nativeCall,undefined);
replies.self_check.preview=true;
await click("Include prereleases");
assert.equal(replies.self_channel,"preview");
assert.ok(JSON.stringify(render()).includes("Prerelease"));
assert.equal(nativeCall,undefined);
await click("Update GitDeck");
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
await click("Use stable only");
assert.equal(replies.self_channel,"stable");
assert.equal(nativeCall,undefined);
await click("Check for updates");
assert.ok(!render().some(n=>n.props.children==="Update GitDeck"));
replies.self_check = new Error("Offline");
await click("Check for updates");
const {readFileSync} = await import("node:fs");
const version = JSON.parse(readFileSync("package.json","utf8")).version;
assert.ok(render().some(n=>n.props.title==="GitDeck "+version));
assert.ok(!render().some(n=>n.props.children==="Update GitDeck"));
assertDisclaimerBefore("Review update");
await click("Read full disclaimer");
const fullText = render().map(n=>n.props.children).filter(s=>typeof s==="string").join(" ");
for (const clause of ["developers, maintainers and contributors", "elevated permissions",
    "To the extent permitted by law", "Australian Consumer Law"]) {
  assert.ok(fullText.includes(clause), clause);
}
assert.equal(nativeCall,undefined);
await click("Hide full disclaimer");
assert.ok(!JSON.stringify(render()).includes("Australian Consumer Law"));
await click("Review update");
assertDisclaimerBefore("Review replacement in Decky");
assert.equal(nativeCall,undefined);
await click("Review replacement in Decky");
assert.deepEqual(nativeCall,["utilities/install_plugin",...args]);
window.DeckyBackend.call("utilities/confirm_plugin_install","request1");
await tick();
assert.equal(settlements.length,0);
complete();
await tick();
assert.deepEqual(settlements.pop(),{digest:"hash",outcome:"confirmed"});
assert.equal(promptHandler,undefined);
nativeCall=undefined;
await click("Uninstall…");
assertDisclaimerBefore("Confirm uninstall");
await click("Cancel");
assert.equal(nativeCall,undefined);
render().find(n=>n.type==="TextField").props.onChange({target:{value:"Demo"}});
await click("Search GitHub");
assertDisclaimerBefore(repo);
replies.release.files.push({id:2,file:"Alternate.zip",size:12});
replies.prepare.current = "";
await click(repo);
assertDisclaimerBefore("Demo.zip");
await click("Demo.zip");
assertDisclaimerBefore("Install with Decky");
await click("Back to GitDeck");
assert.equal(nativeCall,undefined);
console.log("Panel smoke test passed: search, ZIP review, update handoff and removal cancellation.");

plugin.onDismount();
assert.ok(cleared);
await poll();
assert.equal(notices.length,1);
console.log("Background toast, acknowledgement, settings and unload passed.");
