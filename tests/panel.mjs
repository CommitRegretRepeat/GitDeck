// Render the built plugin against a minimal Loader bridge, without Steam.
import assert from "node:assert/strict";
const tick = () => new Promise(resolve => setImmediate(resolve));
const states = [];
let cursor, mounted = false, nativeCall;
const jsx = (type, props) => ({type, props});
globalThis.SP_JSX = {jsx, jsxs:jsx, Fragment:"fragment"};
globalThis.DFL = new Proxy({}, {get:(_,key)=>key});
globalThis.SP_REACT = {
  useState(initial) {
    const i = cursor++;
    if (!(i in states)) states[i] = initial;
    return [states[i], value => states[i] = value];
  },
  useEffect(fn) { if (!mounted) { mounted = true; fn(); } }
};
const repo = "Demo/Decky";
const args = ["file:///test.zip", "Demo", "2", "hash", 2];
const replies = {
  inventory: [{name:"Demo",version:"1",repo}],
  check: [{name:"Demo",version:"1",repo,status:"Update available"}],
  release: {repo,tag:"v2",files:[{id:1,file:"Demo.zip",size:10}]},
  prepare: {repo,name:"Demo",version:"2",current:"1",digest:"hash"},
  install: args, search:[repo]
};
globalThis.window = {
  __DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit:{
    connect: (_version,name) => {
      assert.equal(name,"GitDeck");
      return {_version, callable: route => async action => {
        assert.equal(route,"request");
        assert.ok(action in replies);
        return {value:replies[action]};
      }};
    }
  },
  DeckyBackend:{callable:route=>async(...data)=>{nativeCall=[route,...data];}}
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
async function click(label) {
  const button=render().find(n=>n.type==="ButtonItem" && n.props.children===label);
  assert.ok(button && !button.props.disabled, label);
  button.props.onClick();
  await tick();
}
render();
await tick();
await click("Review update");
assert.equal(nativeCall,undefined);
await click("Review replacement in Decky");
assert.deepEqual(nativeCall,["utilities/install_plugin",...args]);
nativeCall=undefined;
await click("Uninstall…");
await click("Cancel");
assert.equal(nativeCall,undefined);
render().find(n=>n.type==="TextField").props.onChange({target:{value:"Demo"}});
await click("Search GitHub");
await click(repo);
await click("Back to GitDeck");
assert.equal(nativeCall,undefined);
console.log("Panel smoke test passed: search, ZIP review, update handoff and removal cancellation.");
