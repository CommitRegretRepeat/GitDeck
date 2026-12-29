// Run against the built reader with Steam's modal and focusable replaced by divs.
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";

function setup() {
  const effects = [];
  globalThis.SP_REACT = {useRef:initial=>({current:initial}), useEffect:fn=>effects.push(fn)};
  globalThis.DFL = {PanelSectionRow:"div",ButtonItem:"button",ModalRoot:"div",Focusable:"div",GamepadButton:{DIR_UP:9,DIR_DOWN:10}};
  function element(tag, props) {
    const node = ["svg","rect","path"].includes(tag)
      ? document.createElementNS("http://www.w3.org/2000/svg",tag)
      : document.createElement(tag);
    for (const [key,value] of Object.entries(props)){
      if(key==="children") node.append(...[value].flat(Infinity).filter(v=>v!=null && typeof v!=="boolean"));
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
  function checkSearch() {
    const host=document.createElement("div");
    const styles=document.createElement("style");
    styles.textContent="button {width:100%;height:40px;white-space:nowrap;overflow:hidden;padding:4px 12px}"+searchStyles;
    const owner="W".repeat(39), name="M".repeat(100), repo=owner+"/"+name;
    const cases=[[repo,"repo","123,456 stars • Latest stable • 28 Sept 2026"],["Saved searches","saved"],["+ Save search","save",repo],
      ["Remove saved searches","remove"],["Remove • "+repo,"remove"],[repo,"text"],[name+".zip","text"]];
    host.append(styles,...cases.map(([label,kind,caption])=>searchRow(label,kind,()=>{},false,caption,kind==="repo"?{archived:true}:undefined)));
    document.body.append(host);
    const buttons=[...host.querySelectorAll("button")];
    if(buttons.length!==cases.length || !buttons[0].textContent.includes(name)
      || !buttons[0].textContent.includes(owner)) throw Error("Missing search text");
    for(const width of [200,260,320]){
      host.style.width=width+"px";
      for(const button of buttons){
        if(button.scrollWidth>button.clientWidth+1 || button.scrollHeight>button.clientHeight+1)
          throw Error("Clipped button at "+width);
        const box=button.getBoundingClientRect();
        const range=document.createRange();
        range.selectNodeContents(button.querySelector(".gitdeck-search-copy"));
        for(const r of range.getClientRects()){
          if(r.left<box.left-1 || r.right>box.right+1 || r.bottom>box.bottom+1)
            throw Error("Overflow at "+width);
        }
      }
    }
    host.remove();
  }
  function check(mode) {
    const notesMode = mode.startsWith("notes-");
    mode = mode.replace(/^notes-/, "");
    if(mode==="screen") checkSearch();
    const fallback=mode==="fallback";
    // Model a Steam dialog that clips fixed children to its own small box.
    const host=document.createElement("div");
    host.style.cssText="position:absolute;left:15vw;top:40vh;width:70vw;height:16vh;transform:translateZ(0);overflow:hidden";
    const changelog=notesMode ? {
      repo:"owner/example", tag:"v2.0.0",
      notes:"## Fixes\n- **Updated** plugin\n\n"+"<img src=x>\n"+"W".repeat(180)+"\n\n"+
        "More release notes\n\n".repeat(100)+"Final change"
    } : undefined;
    const modal=DocumentReader({changelog,closeModal:()=>document.body.replaceChildren()});
    if(notesMode && (modal.querySelector("img") || !modal.textContent.includes("Final change")
      || modal.textContent.includes("Uninstalling GitDeck"))) return;
    if(fallback){
      host.style.cssText="width:75vw;transform:translateZ(0);overflow:hidden";
      modal.querySelector(".gitdeck-reader").showPopover=undefined;
    }
    host.append(modal);
    document.body.append(host);
    let input,raw;
    let detached = false;
    if (!fallback) window.SteamClient={Input:{
      RegisterForControllerStateChanges(fn){
        if(mode==="messages") throw Error("Older client");
        raw=fn;
        return {unregister(){detached=true;raw=undefined;}};
      },
      RegisterForControllerInputMessages(fn){
        input=fn;
        return {unregister(){detached=true;input=undefined;}};
      }
    }};
    const cleanup=effects.map(fn=>fn());
    const box=document.querySelector(".gitdeck-document");
    const footer=document.querySelector("footer");
    const visible=el=>{
      const rect=el.getBoundingClientRect();
      const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
      return rect.top>=0 && rect.bottom<=innerHeight+1 && rect.height>0 && el.contains(hit);
    };
    const surface=document.querySelector(".gitdeck-reader");
    if(!fallback && (surface.clientWidth<innerWidth-1 || surface.clientHeight<innerHeight-1)) return;
    if(box.clientHeight<innerHeight*(fallback?0.35:0.55) || !visible(box) ||
       !visible(document.querySelector("aside")) || !visible(document.querySelector("header"))) return;
    if(document.activeElement!==box || !visible(footer) || box.scrollHeight<=box.clientHeight) return;
    const virtual=button=>box.dispatchEvent(new CustomEvent("vgp_onbuttondown",
      {detail:{button},bubbles:true,cancelable:true}));
    if(fallback){
      if(virtual(10) || box.scrollTop<=0) return;
      if(virtual(9) || box.scrollTop!==0) return;
    } else {
      if(!input && !raw) return;
      let pending;
      let time=0;
      Object.defineProperty(performance,"now",{value:()=>time});
      window.setTimeout=(fn,delay)=>{ pending=()=>{time+=delay;fn();}; return 1; };
      window.clearTimeout=()=>{pending=undefined;};
      if(raw){
        if(input) return;
        host.tabIndex=0;
        host.focus();
        const send=(ulButtons=0,sLeftStickY=0,unControllerIndex=0)=>
          raw([{ulButtons,sLeftStickY,unControllerIndex}]);
        send(0,4000);
        if(box.scrollTop!==0 || pending) return;
        for(const [down,up] of [[[2048,0],[256,0]],[[0,-24000],[0,24000]]]){
          send(...down);
          const position=box.scrollTop;
          if(position<=0 || !pending) return;
          send(0,0,1);
          if(!pending) return;
          pending();
          if(box.scrollTop<=position) return;
          send();
          if(pending) return;
          box.scrollTop=position;
          send(...up);
          send();
          if(box.scrollTop!==0) return;
        }
        send(0,-23000);
        send(0,-11000);
        if(!pending) return;
        send(0,-6000);
        if(pending) return;
        send(256);
        window.dispatchEvent(new Event("blur"));
        if(pending) return;
      }else{
        for(const [down,up] of [[6,4],[21,20]]){
          input(0,down,true);
          const position=box.scrollTop;
          virtual(10);
          if(position<=0 || box.scrollTop!==position) return;
          pending();
          if(box.scrollTop<=position) return;
          input(0,down,false);
          if(pending) return;
          box.scrollTop=position;
          input(0,up,true);
          input(0,up,false);
          if(box.scrollTop!==0) return;
        }
      }
    }
    if(!virtual(2)) return;
    box.scrollTop=box.scrollHeight;
    box.dispatchEvent(new Event("scroll"));
    const bottom=el=>document.querySelector(el).getBoundingClientRect().bottom;
    if(!visible(document.querySelector("article p:last-child"))) return;
    if(Math.abs(bottom(".rail div")-bottom(".rail"))>1 ||
       bottom("article p:last-child")>footer.getBoundingClientRect().top+1 || !visible(footer)) return;
    footer.querySelector("button").click();
    cleanup.forEach(fn=>fn());
    if(!fallback && !detached) return;
    if(!document.querySelector(".gitdeck-reader")) document.body.textContent="Reader layout passed";
  }
  return check;
}
const folder=mkdtempSync(join(tmpdir(),"gitdeck-reader-"));
try {
  const file=join(folder,"reader.html");
  const bundle=readFileSync("dist/index.js","utf8");
  const harness = `const check = (${setup.toString()})();`;
  writeFileSync(file,`<!doctype html><meta charset="utf-8"><body style="margin:0;font-family:sans-serif"><script type="module">${harness}\n${bundle}\ncheck(location.hash.slice(1));</script>`);
  for(const size of ["1280,800","960,600","854,534"]){
    for(const mode of ["screen","messages","fallback","notes-screen","notes-messages","notes-fallback"]){
      const html=execFileSync("google-chrome",["--headless","--disable-gpu","--window-size="+size,
        "--user-data-dir="+join(folder,"profile"),"--dump-dom",pathToFileURL(file).href+"#"+mode],{encoding:"utf8"});
      assert.ok(html.includes(">Reader layout passed</body>"),"Reader layout failed in "+mode+" at "+size);
      console.log("Reader layout passed in "+mode+" at "+size);
    }
  }
} finally {rmSync(folder,{recursive:true,force:true});}
