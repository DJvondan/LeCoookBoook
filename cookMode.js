const CookMode = (() => {
  let timer=null, remaining=0, state=null;
  function open(recipe,onExit) {
    close();
    const steps=Array.isArray(recipe.steps)?recipe.steps.filter(Boolean):[];
    const session={recipe,steps,components:Forms.preparedComponents(steps),index:0,prepared:new Set(),onExit,wakeLock:null,wakeRequest:null,wakeRelease:null,wakeStatus:wakeLockSupported()?"off":"unavailable",fullscreen:false,audioContext:null,alarmSource:null,alarm:false};
    state=session;
    remaining=0;
    render();
    enterFullscreen(session);
    requestWakeLock(session);
  }
  async function enterFullscreen(session) {
    if(document.fullscreenElement||navigator.userActivation?.isActive===false) return;
    if(!document.documentElement.requestFullscreen) return;
    try {
      await document.documentElement.requestFullscreen();
      if(state===session) session.fullscreen=true;
      else if(!state) await document.exitFullscreen();
    } catch {}
  }
  function wakeLockSupported() { return typeof navigator.wakeLock?.request==="function"; }
  function updateWakeLock(session) {
    if(state!==session) return;
    const button=document.getElementById("screen-toggle");
    if(!button) return;
    const status=session.wakeStatus;
    const label={on:"On",off:"Off",pending:"Starting…",stopping:"Stopping…",unavailable:"Unavailable",error:"Off"}[status];
    const help={
      on:"Screen awake is on. Keep the screen from locking while cooking. Click to turn off.",
      off:"Screen awake is off. Your screen may lock. Click to keep it awake while cooking.",
      pending:"Requesting screen awake. Click to cancel.",
      stopping:"Turning screen awake off.",
      unavailable:"This browser cannot keep the screen awake. Your screen may lock while cooking.",
      error:"Could not keep the screen awake. Your screen may lock. Click to try again."
    }[status];
    const description=session.wakeReleaseError&&status==="on"?"Could not turn screen awake off. It is still on. Click to try again.":help;
    button.dataset.state=status;
    button.disabled=status==="unavailable"||status==="stopping";
    button.setAttribute("aria-pressed",String(Boolean(session.wakeLock)));
    button.setAttribute("title",description);
    button.setAttribute("aria-label",`Keep screen awake: ${label}. ${description}`);
    document.getElementById("screen-status").textContent=`Screen awake: ${label}`;
  }
  async function requestWakeLock(session) {
    if(state!==session||!wakeLockSupported()||session.wakeLock||session.wakeRequest||session.wakeRelease) return;
    const request={};
    session.wakeRequest=request;
    session.wakeReleaseError=false;
    session.wakeStatus="pending";
    updateWakeLock(session);
    try {
      const lock=await navigator.wakeLock.request("screen");
      if(state!==session||session.wakeRequest!==request) {
        try { await lock.release(); } catch {}
        return;
      }
      session.wakeRequest=null;
      session.wakeLock=lock.released?null:lock;
      session.wakeStatus=session.wakeLock?"on":"off";
      lock.addEventListener("release",()=>{
        if(session.wakeLock!==lock) return;
        session.wakeLock=null;
        session.wakeRelease=null;
        session.wakeStatus="off";
        updateWakeLock(session);
      },{once:true});
      updateWakeLock(session);
    } catch {
      if(session.wakeRequest!==request) return;
      session.wakeRequest=null;
      session.wakeStatus="error";
      updateWakeLock(session);
    }
  }
  async function releaseWakeLock(session) {
    if(session.wakeRelease) return;
    const lock=session.wakeLock;
    session.wakeRequest=null;
    session.wakeReleaseError=false;
    session.wakeStatus=lock?"stopping":wakeLockSupported()?"off":"unavailable";
    updateWakeLock(session);
    if(!lock) return;
    const release={};
    session.wakeRelease=release;
    try {
      await lock.release();
      if(session.wakeLock===lock) {
        session.wakeLock=null;
        session.wakeStatus="off";
      }
    } catch {
      if(session.wakeLock===lock) {
        session.wakeLock=lock.released?null:lock;
        session.wakeStatus=session.wakeLock?"on":"off";
        session.wakeReleaseError=Boolean(session.wakeLock);
      }
    } finally {
      if(session.wakeRelease===release) session.wakeRelease=null;
      updateWakeLock(session);
    }
  }
  function format(seconds) {
    const m=Math.floor(seconds/60), s=seconds%60;
    return `${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`;
  }
  function stepDuration() {
    return Forms.stepDurationSeconds(state.steps[state.index-1]);
  }
  function ingredientPrepNote(ingredient) {
    return typeof ingredient?.prep==="string"?ingredient.prep.trim():"";
  }
  function prepChecklist() {
    const ingredients=Array.isArray(state.recipe.ingredients)?state.recipe.ingredients:[];
    const system=RecipeUnits.recipeSystem(state.recipe);
    const scale=RecipeUnits.servingScale(state.recipe);
    const groups=Forms.sectionGroups(ingredients);
    const hasSections=groups.some(group=>group.title&&group.items.some(({item})=>ingredientPrepNote(item)));
    const rows=groups.map(group=>{
      const items=group.items.map(({item:ingredient,index})=>{
        const prep=ingredientPrepNote(ingredient);
        if(!prep) return "";
        const quantity=RecipeUnits.formatRecipeQuantity(ingredient.quantity,system,scale,ingredient);
        return `<li><label class="prep-ingredient">
          <input type="checkbox" data-prep-item="${index}" ${state.prepared.has(index)?"checked":""}>
          <span><strong>${Forms.escapeHtml(ingredient.name)}</strong>${quantity?` <span class="prep-quantity">${Forms.escapeHtml(quantity)}</span>`:""}<span class="prep-note">${Forms.highlightRecipeText(prep)}</span></span>
        </label></li>`;
      }).join("");
      if(!items) return "";
      const heading=hasSections?`<li class="prep-section-heading"><h3>${Forms.escapeHtml(group.title||"Other ingredients")}</h3></li>`:"";
      return heading+items;
    }).join("");
    const note=typeof state.recipe.advance_prep_note==="string"?state.recipe.advance_prep_note.trim():"";
    const advance=state.recipe.advance_prep===true?`<div class="advance-prep-notice" role="note"><strong><span aria-hidden="true">◷</span> Advance prep required</strong><p>${Forms.highlightRecipeText(note||"Some steps need to be done hours or a day before cooking. Check the step sections before starting.")}</p></div>`:"";
    return `<section class="step-card"><p class="eyebrow">Prep</p><h2 id="cook-step-heading" tabindex="-1">Prepare ingredients</h2>
      ${advance}
      ${rows?`<ul class="prep-checklist" id="prep-checklist" role="list">${rows}</ul>`:`<p>${state.steps.length?"No ingredients need prep. Continue to the cooking steps.":"No ingredient prep notes."}</p>`}
    </section>`;
  }
  function ingredientPanel(ingredients) {
    if(!ingredients.length) return "";
    const system=RecipeUnits.recipeSystem(state.recipe);
    const scale=RecipeUnits.servingScale(state.recipe);
    return `<section class="step-ingredient-panel" aria-label="Ingredients for this step" tabindex="0">
      <ul class="step-ingredient-list" role="list">${ingredients.map(({name,ingredient,stepNumber})=>{
        const quantity=ingredient?RecipeUnits.formatRecipeQuantity(ingredient.quantity,system,scale,ingredient):"";
        const prep=ingredientPrepNote(ingredient);
        const note=stepNumber?`Prepared in step ${stepNumber} of the recipe`:Forms.highlightRecipeText(prep);
        return `<li><span>${Forms.escapeHtml(name)}</span>${quantity?`<strong class="step-ingredient-quantity">${Forms.escapeHtml(quantity)}</strong>`:""}${note?`<small class="step-ingredient-prep">${note}</small>`:""}</li>`;
      }).join("")}</ul></section>`;
  }
  function instruction(step,ingredients,output) {
    const stage=Forms.stepStageLabel(step.stage);
    const title=Forms.stepInstruction(step,ingredients);
    const recipeIngredients=Array.isArray(state.recipe.ingredients)?state.recipe.ingredients:[];
    const mentions=[...recipeIngredients,...ingredients.filter(({ingredient})=>!ingredient),...(output?[output]:[])];
    const section=Forms.sectionName(step.section);
    const makes=output?`<p class="step-component-note">Makes <strong>${Forms.escapeHtml(output.name)}</strong></p>`:"";
    return `<section class="step-card">${section?`<p class="cook-section-title">${Forms.escapeHtml(section)}</p>`:""}${stage?`<p class="eyebrow">${Forms.escapeHtml(stage)}</p>`:""}<h2 class="cook-step-instruction" id="cook-step-heading" tabindex="-1">${Forms.highlightIngredients(title,mentions)}</h2>${makes}</section>`;
  }
  function render() {
    const prep=state.index===0;
    const timed=stepDuration()>0;
    const step=state.steps[state.index-1];
    const ingredients=prep?[]:[
      ...Forms.stepIngredients(step,state.recipe.ingredients),
      ...Forms.stepPreparedInputs(step,state.components,state.index-1)
    ];
    const output=prep?undefined:Forms.stepOutput(step,state.components,state.index-1);
    const count=state.steps.length+1;
    document.getElementById("app").insertAdjacentHTML("beforeend",`
      <div class="cooking-overlay" id="cooking-overlay" role="dialog" aria-modal="true" aria-label="Cooking mode">
        <header class="cooking-header"><button class="icon-button" id="cook-close" aria-label="Exit cooking mode">←</button>
          <div class="progress-wrap"><div class="progress-text">Step ${state.index+1} of ${count}</div><div class="progress-track"><div class="progress-bar" style="width:${((state.index+1)/count)*100}%"></div></div></div>
          <button type="button" class="screen-awake-toggle" id="screen-toggle" aria-pressed="false"><span aria-hidden="true">☀</span><span id="screen-status" aria-live="polite">Screen awake: Off</span></button>
        </header>
        <div class="cooking-body${prep?" prep-step":""}">
          ${prep?prepChecklist():instruction(step,ingredients,output)}
          ${timed?`<section class="timer-zone" aria-label="Cooking timer">
            <button type="button" class="timer-circle" id="timer-toggle" aria-label="Start timer" aria-describedby="timer-text" aria-pressed="false"><span id="timer-text">${format(remaining)}</span><span class="timer-action" id="timer-action">Start</span></button>
            <div class="timer-controls">
              <button type="button" id="timer-minus" aria-label="Subtract one minute">−1 min</button>
              <button type="button" id="timer-plus" aria-label="Add one minute">+1 min</button>
              <button type="button" id="timer-minus-seconds" aria-label="Subtract ten seconds">−10 sec</button>
              <button type="button" id="timer-plus-seconds" aria-label="Add ten seconds">+10 sec</button>
            </div>
            <p class="sr-only" id="timer-status" role="status"></p>
            <button type="button" class="button button-ghost timer-alarm-stop" id="timer-alarm-stop" hidden>Stop alarm</button>
          </section>`:""}
          ${ingredientPanel(ingredients)}
        </div>
        <footer class="cooking-footer"><button class="button button-ghost" id="cook-back">← Back</button><button class="button button-primary" id="cook-next">${state.index===state.steps.length?"Finish":"Next →"}</button></footer>
      </div>`);
    bind();
    updateWakeLock(state);
    document.getElementById("cook-step-heading").focus();
  }
  function goToStep(index) {
    stopTimer();
    state.index=index;
    remaining=stepDuration();
    document.getElementById("cooking-overlay").remove();
    render();
  }
  function bind() {
    document.getElementById("cook-close").addEventListener("click",leave);
    document.getElementById("screen-toggle").addEventListener("click",()=>{
      if(state.wakeLock||state.wakeRequest) releaseWakeLock(state);
      else requestWakeLock(state);
    });
    document.getElementById("cook-back").addEventListener("click",()=>{
      if(state.index>0) goToStep(state.index-1);
      else leave();
    });
    document.getElementById("cook-next").addEventListener("click",()=>{
      if(state.index===state.steps.length) finish();
      else goToStep(state.index+1);
    });
    document.querySelector(".prep-checklist")?.addEventListener("change",event=>{
      const item=event.target;
      const index=Number(item.dataset.prepItem);
      if(item.checked) state.prepared.add(index);
      else state.prepared.delete(index);
    });
    document.getElementById("timer-toggle")?.addEventListener("click",()=>{
      if(timer) stopTimer();
      else startTimer();
    });
    document.getElementById("timer-minus")?.addEventListener("click",()=>adjustTimer(-60));
    document.getElementById("timer-plus")?.addEventListener("click",()=>adjustTimer(60));
    document.getElementById("timer-minus-seconds")?.addEventListener("click",()=>adjustTimer(-10));
    document.getElementById("timer-plus-seconds")?.addEventListener("click",()=>adjustTimer(10));
    document.getElementById("timer-alarm-stop")?.addEventListener("click",()=>{
      stopTimer();
      document.getElementById("timer-toggle").focus();
    });
  }
  function updateTimer() {
    const toggle=document.getElementById("timer-toggle");
    if(!toggle) return;
    document.getElementById("timer-text").textContent=format(remaining);
    document.getElementById("timer-action").textContent=timer?"Pause":state.alarm?"Finished":"Start";
    toggle.setAttribute("aria-label",timer?"Pause timer":state.alarm?"Timer finished. Restart timer":"Start timer");
    toggle.setAttribute("aria-pressed",String(Boolean(timer)));
    const status=document.getElementById("timer-status");
    const message=state.alarm?"Timer finished.":"";
    if(status.textContent!==message) status.textContent=message;
    document.getElementById("timer-alarm-stop").hidden=!state.alarm;
  }
  function adjustTimer(seconds) {
    remaining=Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,remaining+seconds));
    if(remaining===0) stopTimer();
    else {
      silenceAlarm(state);
      updateTimer();
    }
  }
  function enableTimerAudio(session) {
    const AudioContext=globalThis.AudioContext||globalThis.webkitAudioContext;
    if(!AudioContext) return;
    try {
      session.audioContext??=new AudioContext();
      if(session.audioContext.state!=="running") session.audioContext.resume().catch(()=>{});
    } catch {}
  }
  function playAlarm(session) {
    session.alarm=true;
    const context=session.audioContext;
    if(!context) return;
    try {
      const {sampleRate}=context;
      const buffer=context.createBuffer(1,Math.round(sampleRate*1.6),sampleRate);
      const samples=buffer.getChannelData(0);
      const noteLength=Math.round(sampleRate*.2);
      // Softly fade each note in and out, then leave a gap before repeating.
      for(const [offset,frequency] of [[0,660],[.26,880]]) {
        const start=Math.round(sampleRate*offset);
        for(let i=0;i<noteLength;i++) {
          samples[start+i]=.18*Math.sin(2*Math.PI*frequency*i/sampleRate)*Math.sin(Math.PI*i/noteLength);
        }
      }
      const source=context.createBufferSource();
      source.buffer=buffer;
      source.loop=true;
      source.connect(context.destination);
      source.start();
      session.alarmSource=source;
    } catch {}
  }
  function silenceAlarm(session) {
    session.alarm=false;
    if(!session.alarmSource) return;
    session.alarmSource.stop();
    session.alarmSource.disconnect();
    session.alarmSource=null;
  }
  function startTimer() {
    if(timer)return;
    silenceAlarm(state);
    enableTimerAudio(state);
    if(remaining<=0)remaining=stepDuration();
    timer=setInterval(()=>{
      if(remaining>0)remaining--;
      if(remaining===0) {
        clearInterval(timer);
        timer=null;
        playAlarm(state);
      }
      updateTimer();
    },1000);
    updateTimer();
  }
  function stopTimer(){
    if(timer){clearInterval(timer);timer=null;}
    silenceAlarm(state);
    updateTimer();
  }
  function close() {
    if(!state) return;
    const session=state;
    stopTimer();
    state=null;
    session.audioContext?.close().catch(()=>{});
    releaseWakeLock(session);
    document.getElementById("cooking-overlay")?.remove();
    if(session.fullscreen&&document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  }
  function leave() {
    const onExit=state.onExit;
    close();
    onExit();
  }
  function finish() {
    try { Inventory.completeCooking(state.recipe.id); }
    catch(error) {
      const message=error?.name==="QuotaExceededError"||error?.name==="SecurityError" ?
        "Could not save your cooking history in this browser." : error?.message||"Could not finish the recipe. Try again.";
      App.toast(message);
      return;
    }
    leave();
    App.toast("Recipe marked as cooked!");
  }
  return {open,close};
})();
