// Run against the built reader with Steam's modal and focusable replaced by divs.
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";

function setup() {
  const effects = [];
  globalThis.SP_REACT = {useRef:()=>({current:null}), useEffect:fn=>effects.push(fn)};
  globalThis.DFL = {ModalRoot:"div",Focusable:"div",GamepadButton:{DIR_UP:9,DIR_DOWN:10}};
  function element(tag, props) {
    const node = document.createElement(tag);
    for (const [key,value] of Object.entries(props)){
      if(key==="children") node.append(...[value].flat(Infinity));
      else if(key==="ref") value.current=node;
      else if(key==="style") Object.assign(node.style,value);
      else if(key.startsWith("on")) node.addEventListener(key.slice(2).toLowerCase(),value);
      else if(typeof value!=="boolean") node.setAttribute(key==="className"?"class":key,value);
    }
    return node;
  }
  globalThis.SP_JSX = {jsx:element,jsxs:element};
  window.__DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit = {
    connect:_version=>({_version,callable:()=>()=>{}})
  };
  function check() {
    document.body.append(TermsReader({closeModal:()=>document.body.replaceChildren()}));
    effects.forEach(fn=>fn());
    const box=document.querySelector(".document");
    const footer=document.querySelector("footer");
    const visible=el=>el.getBoundingClientRect().bottom<=innerHeight+1;
    if(document.activeElement!==box || !visible(footer) || box.scrollHeight<=box.clientHeight) return;
    box.dispatchEvent(new CustomEvent("gamepaddirection",{detail:{button:10}}));
    if(box.scrollTop<=0) return;
    box.scrollTop=box.scrollHeight;
    box.dispatchEvent(new Event("scroll"));
    const bottom=el=>document.querySelector(el).getBoundingClientRect().bottom;
    if(Math.abs(bottom(".rail div")-bottom(".rail"))>1 ||
       bottom("article p:last-child")>footer.getBoundingClientRect().top+1 || !visible(footer)) return;
    footer.querySelector("button").click();
    if(!document.querySelector(".gitdeck-reader")) document.body.textContent="Reader layout passed";
  }
  return check;
}
const folder=mkdtempSync(join(tmpdir(),"gitdeck-reader-"));
try {
  const file=join(folder,"reader.html");
  const bundle=readFileSync("dist/index.js","utf8");
  const harness = `const check = (${setup.toString()})();`;
  writeFileSync(file,`<!doctype html><meta charset="utf-8"><body style="margin:0;font-family:sans-serif"><script type="module">${harness}\n${bundle}\ncheck();</script>`);
  for(const size of ["1280,800","960,600","854,534"]){
    const html=execFileSync("google-chrome",["--headless","--disable-gpu","--window-size="+size,
      "--user-data-dir="+join(folder,"profile"),"--dump-dom",pathToFileURL(file).href],{encoding:"utf8"});
    assert.ok(html.includes(">Reader layout passed</body>"),"Reader layout failed at "+size);
    console.log("Reader layout passed at "+size);
  }
} finally {rmSync(folder,{recursive:true,force:true});}
