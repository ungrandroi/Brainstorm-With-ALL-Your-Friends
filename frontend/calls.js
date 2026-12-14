import {t, english, speakerName, productName} from './i18n.js';
import {qualityText} from './audio-quality.js';
import {confirmLeave, cancelCommand, listening} from './commands.js';
import {briefingFor, showBriefing, speakIntroduction, retryBriefing, IntroductionError, JoinAnnouncements} from './briefing.js';
import {meetingNotes} from './minutes.js';
import {BrowserLine, loginWeb} from './browser-line.js';
import {GeminiLine} from './gemini-line.js';
import {Mixer, backgroundPaused, applyMix, release, validate, captureTab, cablePairs} from './mixer.js';

const $ = id => document.getElementById(id);
const defaultTitle=document.title;
const keepCall=$('keepCall');
function backgroundHint() {
  $('intro').textContent=t('入会时默认静音。')+(keepCall.checked
    ? t('切换标签页会保留开麦、互听和已开启的记录。')
    : t('切换到后台会自动静音，并暂停转发和记录。'));
}
try { keepCall.checked=localStorage.getItem('agentmeet.keepCall')!=='off'; } catch {}
backgroundHint();
keepCall.onchange=()=>{
  try { localStorage.setItem('agentmeet.keepCall',keepCall.checked?'on':'off'); } catch {}
  backgroundHint();
};
const icons = {
  brief:'M5 3h14v18H5z M9 8h6M9 12h6M9 16h3',
  route:'M3 8h17l-4-4M21 16H4l4 4',
  plug:'M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4',
  settings:'M10 2h4l.6 2.6 2.1 1.2 2.6-.7 2 3.5-2 1.9v3l2 1.9-2 3.5-2.6-.7-2.1 1.2L14 22h-4l-.6-2.6-2.1-1.2-2.6.7-2-3.5 2-1.9v-3l-2-1.9 2-3.5 2.6.7 2.1-1.2ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  muse:'M2 15c0-4 2-9 5-9 4 0 7 12 12 12 2 0 3-1 3-4 0-4-2-8-5-8-4 0-7 12-12 12-2 0-3-1-3-3Z',
  gemini:'M12 2C11 8 8 11 2 12c6 1 9 4 10 10 1-6 4-9 10-10-6-1-9-4-10-10Z',
  host:'M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM4 21a8 6 0 0 1 16 0',
  mic:'M8 6a4 4 0 1 1 8 0v6a4 4 0 1 1-8 0z M5 11v1a7 7 0 1 0 14 0v-1 M12 19v3 M9 22h6',
  codex:'M7 4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Zm0 5 3 3-3 3m6 0h4',
  claude:'M12 2v20 M2 12h20 M5 5l14 14M19 5 5 19 M8 3l8 18M3 16l18-8M3 8l18 8M16 3 8 21',
  mock:'M6 7h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3ZM12 7V3M9 3h6M9 12v3m6-3v3'
};
const svg = key => '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[key]+'"/></svg>';
document.querySelectorAll('[data-icon]').forEach(el => el.innerHTML=svg(el.dataset.icon));
const waves = '<svg class="waves" viewBox="0 0 360 240" preserveAspectRatio="none" aria-hidden="true">'+Array.from({length:27},(_,i)=>'<path d="M-10 '+(82+i*4)+' C86 '+(-45+i*10)+' 265 '+(328-i*9)+' 375 '+(95+i*3)+'" fill="none" stroke="#c2bdff" stroke-opacity=".39" stroke-width=".85"/>').join('')+'</svg>';
document.querySelectorAll('.scene').forEach(el=>el.insertAdjacentHTML('afterbegin',waves));
let startedAt;
function clock() {
  const seconds=Math.floor((performance.now()-startedAt)/1000);
  $('duration').textContent=[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
}
const roster=[
  {key:'claude',name:'Claude',method:t('桌面版')},
  {key:'codex',name:'Codex',method:t('ChatGPT 账号')},
  {key:'gemini',name:'Gemini',method:'Gemini Live'},
  {key:'muse',name:'Muse',method:t('Chrome 自动接入')}
];
function showMethod(key,text) {
  $(key+'Preview').textContent=text;
  $(key+'Settings').querySelector('.method').textContent=text;
}
for (const {key,name,method} of roster) {
  const card=document.createElement('article');
  card.className='tile picker '+key;
  const settings=name+t(' 接入设置');
  card.innerHTML='<label><span class="scene">'+waves+'<span class="art">'+svg(key)+'</span></span>'+
    '<span class="pickDetails"><span><strong>'+name+'</strong><small id="'+key+'Preview"></small></span>'+
    '<input type="checkbox" value="'+key+'" aria-label="'+name+'"></span></label>'+
    '<a class="accessLink" id="'+key+'Access" href="#'+key+'Settings" aria-label="'+settings+'" title="'+settings+'">'+svg('settings')+'<span>'+t('设置')+'</span></a>';
  $('participants').append(card);
  const panel=$(key+'Settings'), summary=panel.querySelector('summary');
  panel.classList.add(key);
  summary.insertAdjacentHTML('afterbegin','<span class="art">'+svg(key)+'</span>');
  summary.insertAdjacentHTML('beforeend','<span class="method"></span>');
  showMethod(key,method);
  const link=$(key+'Access');
  link.setAttribute('aria-controls','accounts');
  link.setAttribute('aria-haspopup','dialog');
  link.onclick=event=>{
    event.preventDefault();
    openAccounts(key,link);
  };
  const tile=document.createElement('article');
  tile.id=key+'Invite';
  tile.className='tile invitation '+key;
  tile.innerHTML='<div class="inviteRow"><span class="art">'+svg(key)+'</span>'+
    '<div><h3>'+name+'</h3><span class="flag">'+method+'</span></div>'+
    '<button id="join'+name+'" class="quiet">'+t('邀请 ')+name+'</button></div><p class="inviteError" hidden></p>';
  $('availableAgents').append(tile);
}
const attachClaude=document.createElement('button');
attachClaude.className='quiet';
attachClaude.id='attachClaude';
attachClaude.textContent=t('接入已有通话');
attachClaude.hidden=true;
attachClaude.onclick=()=>addClaude(false,undefined,true);
$('claudeInvite').append(attachClaude);
const picks=[...$('participants').querySelectorAll('input')];
const webCalls=new Map(), logins=new Map();
const directPlan={claude:'chrome',codex:'rtc',gemini:'live',muse:'chrome'};
const saveMethods=new Map();
function method(key) {
  const value=$(key+'Method').value;
  return value==='chrome' && $(key+'ShareTab')?.checked?'tab':value;
}
const webMode=key=>method(key)==='chrome';
const geminiWebStatus=t('Gemini 独立网页版正在等待网页 App 开放 Live。');
const webInfo={
  claude:t('首次使用请登录 Claude 并完成人机验证。若邀请时反复验证，可改用桌面版或手动分享标签页。'),
  codex:t('首次使用请登录 ChatGPT。若反复要求验证，可切换到 RTC 或手动分享标签页。'),
  gemini:geminiWebStatus+t('现在要语音入会，请选择「客户端 · Gemini Live 直连」。'),
  muse:t('首次使用请登录 Meta 账号。已登录过 Muse 的专用窗口可直接复用。')
};
const webName=key=>key==='codex'?'ChatGPT':roster.find(r=>r.key===key).name;
let desktop=true,codexSaved;
function updateMethod(key) {
  const value=method(key), web=value==='chrome';
  const label={chrome:key==='codex'?t('ChatGPT 网页'):key==='gemini'?t('网页 · 等待 Live 开放'):t('网页 · 自动拨号'),
    rtc:'RTC'+(codexSaved===undefined?'':codexSaved?t(' · 已绑定'):t(' · 未绑定')),
    desktop:$('desktopManual').checked?t('已有通话'):t('桌面版'),live:'Gemini Live',tab:t('网页 · 标签页')}[value];
  showMethod(key,label);
  $(key+'Chrome').hidden=!web;
  $(key+'ShareTab').parentElement.hidden=!(web || value==='tab');
  if (key==='claude') {
    desktop=value==='desktop';
    $('desktopDetails').hidden=!desktop;
    $('webGuide').hidden=desktop;
    $('claudeTab').hidden=value!=='tab';
  } else if (key==='codex') {
    $('codexRtc').hidden=value!=='rtc';
    if ($('codexAccount').dataset.mode!==value) {
      $('codexAccount').open=value==='rtc';
      $('codexAccount').dataset.mode=value;
    }
    $('codexTabHelp').hidden=value!=='tab';
  } else {
    if (key==='muse') {
      $('museManualLink').hidden=web;
    } else $('geminiAccount').hidden=value!=='live';
    $(key+'Help').textContent=web?'':value==='live'?
      t('通过本机 Antigravity 使用 Google 账号和语音额度。断线后自动重连一次并静音。重连可能丢失前文，官方 CLI 会保留会话记录。'):
      t('先在独立通话标签页选择专用麦克风并开启语音。入会时分享该标签页的音频，需要 1 条虚拟线路。');
  }
  $(key+'Invite').querySelector('.flag').textContent=label;
}
for (const {key} of roster) {
  const select=$(key+'Method');
  const preference=key==='muse'?'muse.method.chrome':key==='claude'?'claude.client':key+'.method';
  const panel=$(key+'Chrome');
  panel.className='webLogin';
  const loginHint=key==='gemini'?t('可提前登录，只有网页出现 Live 按钮才会拨号。'):
    t('看到对话页后关闭登录窗口。邀请时会自动拨号，通话期间请保留专用窗口。');
  panel.innerHTML='<div><p>'+webInfo[key]+'</p><p id="'+key+'LoginStatus" role="status">'+loginHint+'</p></div>'+
    '<button class="quiet" id="'+key+'WebLogin">'+t('打开专用 Chrome 登录')+'</button>';
  $(key+'WebLogin').onclick=()=>openLogin(key);
  panel.insertAdjacentHTML('afterend','<label class="checkline"><input type="checkbox" autocomplete="off" id="'+key+'ShareTab">'+t('改为手动分享标签页（关闭自动拨号，需虚拟线路）')+'</label>');
  const shareTab=$(key+'ShareTab');
  try {
    let saved=localStorage.getItem(preference);
    if (key==='claude') {
      const query=new URLSearchParams(location.search).get('client');
      saved=query==='web'?'chrome':query || (saved==='web'?'tab':saved);
    }
    if (saved==='device') saved='tab';
    if (saved==='tab' && shareTab) {
      saved='chrome';
      shareTab.checked=true;
    }
    if (select.options && [...select.options].some(option=>option.value===saved)) select.value=saved;
  } catch {}
  updateMethod(key);
  function saveMethod() {
    if (shareTab && select.value!=='chrome') shareTab.checked=false;
    try { localStorage.setItem(preference,method(key)); } catch {}
    if (key==='claude') {
      const link=new URL(location.href);
      link.searchParams.set('client',webMode(key)?'web':method(key));
      history.replaceState(null,'',link);
    }
    updateMethod(key);
    if (key==='gemini') refreshGemini();
    if (key==='claude') $('joinClaude').title=webMode(key)?t('在专用 Chrome 打开 Claude 语音'):'';
    refreshWeb(key);
    updateGuide();
  }
  saveMethods.set(key,saveMethod);
  select.addEventListener('change',saveMethod);
  shareTab?.addEventListener('change',saveMethod);
}
$('directPreset').onclick=()=>{
  if (pending || mixer) return;
  $('desktopManual').checked=false;
  for (const [key,value] of Object.entries(directPlan)) {
    const manual=$(key+'ShareTab');
    if (manual) manual.checked=false;
    $(key+'Method').value=value;
    saveMethods.get(key)();
  }
  notice(t('已切换为免驱配置。首次使用请在 Claude 和 Muse 设置中分别登录专用 Chrome。'));
};
// Each digital call owns a send sink and a return stream, even when the
// rendering clock is shared. Describe them from the meeting's perspective.
function digitalRoute(mode) {
  if (mode==='chrome') return [t('网页专用麦克风'),t('网页语音回传')];
  if (mode==='rtc') return [t('RTC 送话音轨'),t('RTC 回传音轨')];
  if (mode==='live') return [t('Live 送话流'),t('Live 回传流')];
}
function availablePairs(items,host,used,extended=false) {
  return cablePairs(items,extended).filter(p=>
    !used.has(p.key) && p.output!==host.output && p.input!==host.input);
}
function claudeTabPath() {
  const [line]=lines;
  return cablePairs(devices).find(p=>p.output===line?.sendTo.value);
}
function renderPlan(chosen) {
  const recommended=roster.every(({key})=>method(key)===directPlan[key]);
  const virtual=roster.filter(({key})=>(!chosen.size || chosen.has(key)) && ['desktop','tab'].includes(method(key))).map(r=>r.name);
  $('directPreset').hidden=recommended;
  $('routePlan').dataset.direct=String(!virtual.length);
  $('planLabel').textContent=virtual.length?virtual.join(t('、'))+t(' 当前使用虚拟线路'):
    t('免驱配置 · 自动建立通道');
  // Match the batch invitation order. No selections means preview all four.
  const host={input:$('mic').value,output:$('phones').value};
  const used=new Set(), missing=[], rows=[], assigned=new Map();
  const [line]=lines;
  const known=devices.some(d=>d.kind==='audioinput' && d.label);
  const pending=known?t('缺少独立线路'):t('待读取设备');
  let needsDevices=false;
  for (const {key,name} of roster) {
    if (chosen.size && !chosen.has(key)) continue;
    const mode=method(key);
    let path=digitalRoute(mode), unavailable=false;
    if (!path) {
      needsDevices=true;
      if (mode==='desktop') {
        used.add('B1');used.add('B2');
        path=['Voicemeeter Input → B1','AUX Input → B2'];
        unavailable=known && !desktopRouteReady(route(line.sendTo),desktopReturn());
      } else {
        const free=availablePairs(devices,host,used);
        const pair=key==='claude'?free.find(p=>p.output===line.sendTo.value):free[0];
        if (pair) {
          used.add(pair.key);
          assigned.set(key,pair);
        }
        path=[pair?pair.speaker+' → '+pair.mic:pending,t('共享标签页音频')];
        unavailable=known && !pair;
      }
    }
    if (unavailable) missing.push(name);
    const row=document.createElement('tr'), heading=document.createElement('th');
    row.dataset.agent=key;
    row.dataset.missing=String(unavailable);
    heading.scope='row';
    const link=document.createElement('button');
    link.className='link';
    link.setAttribute('aria-haspopup','dialog');
    link.textContent=name;
    link.onclick=()=>openAccounts(key,link);
    heading.append(link);
    row.append(heading);
    for (const label of path) row.insertCell().textContent=label;
    rows.push(row);
  }
  $('channelRows').replaceChildren(...rows);
  $('channelHint').dataset.missing=String(!!missing.length);
  $('channelHint').textContent=missing.length?missing.join(t('、'))+t(' 的虚拟线路未就绪。请检查设备，或使用免驱配置。'):
    !needsDevices?t('每位助手独享一条双向通道。只需选择自己的麦克风和耳机。'):
    known?t('已按当前设备预分配。邀请时会重新检查占用，手动接入需确认线路。'):t('请先读取音频设备，检查虚拟线路是否齐全。');
  if (missing.length) $('planLabel').textContent=missing.join(t('、'))+t(' 线路未就绪');
  return assigned;
}
function selectedAgents() {
  return new Set(picks.filter(input=>input.checked).map(input=>input.value));
}
let lastDeviceCheck;
function renderSelection() {
  const chosen=selectedAgents();
  const assigned=renderPlan(chosen);
  if (lastDeviceCheck && $('notice').textContent===lastDeviceCheck) notice('');
  lastDeviceCheck=undefined;
  $('pickedCount').textContent=t('已选 ')+chosen.size+t(' 位');
  $('selectAll').textContent=chosen.size===picks.length?t('取消全选'):t('全选');
  const hints=[];
  const browsers=[...chosen].filter(key=>key!=='gemini' && webMode(key)).map(webName);
  if (browsers.length) hints.push(browsers.join(t('、'))+t(' 将分别在专用 Chrome 自动拨号。首次使用请先在对应设置中登录。'));
  if (chosen.has('gemini') && webMode('gemini')) hints.push(webInfo.gemini);
  if (chosen.has('claude') && !webMode('claude')) {
    if (!desktop) hints.push(t('发起时请选择 Claude 通话标签页。'));
    else if ($('desktopManual').checked) hints.push(t('Claude 将接入已有通话。'));
    else if ($('desktopStatus').classList.contains('problem')) hints.push(t('请检查 Claude 接入方式，其他助手可独立加入。'));
  }
  for (const key of ['codex','gemini','muse']) {
    if (!chosen.has(key) || method(key)!=='tab') continue;
    const pair=assigned.get(key);
    hints.push(webName(key)+(pair?t(' 的麦克风选 ')+pair.mic+t('，入会后分享该标签页音频。'):
      t(' 将手动接入，需要一条独立线路。')));
  }
  $('selectionHint').textContent=hints.join(' ');
  $('selectionHint').hidden=!hints.length;
}
$('selectAll').onclick=()=>{
  const select=!picks.every(input=>input.checked);
  for (const input of picks) input.checked=select;
  renderSelection();
};
function updatePreview(saved) {
  codexSaved=saved;
  if (!webCalls.has('codex') && !native) { updateMethod('codex'); refreshWeb('codex'); }
}
fetch('/api/state',{headers:{'X-AgentMeet':'local'}}).then(r=>r.json())
  .then(state=>updatePreview(state.agents.codex.saved)).catch(()=>{});

const media = navigator.mediaDevices;
const lines = new Set();
let native=null, controller=null, claude=null, meeting=false;
let gemini=null;
let devices = [], mixer, policy, seats, timer, pending = false;
const notice = message => { $('notice').textContent = message; };
function describe(error) {
  return ({
    NotAllowedError:t('未获音频权限或已取消选择，请检查浏览器权限。'),
    NotFoundError:t('找不到音频设备，请刷新设备列表。'),
    NotReadableError:t('设备被占用或不可用，请检查音频设置。'),
    OverconstrainedError:t('指定设备不可用，请重新读取设备。')
  })[error.name] || error.message;
}
// Host selectors hide routing endpoints. The dedicated line selectors always show them.
const routingDevice=label=>/^(?:Voicemeeter\b|CABLE(?:-[A-D])?\s+(?:Input|Output|In 16ch)\b)/i.test(label.trim());
function options(select,kind) {
  const host=select===$('mic') || select===$('phones');
  const current = select.value;
  select.replaceChildren(new Option(devices.length?t('请选择设备'):t('请先读取音频设备'),''));
  for (const item of devices) {
    if (host && !$('showVirtual').checked && item.label && routingDevice(item.label)) continue;
    if (item.kind === kind && item.deviceId && item.label &&
        !['default','communications'].includes(item.deviceId))
      select.add(new Option(item.label,item.deviceId));
  }
  select.value = current;
}
// Exact device families only. Never fall back to a system mix or a loudspeaker.
const sends = [
  /^Voicemeeter Input(?:\s*\(|$)/i,
  /^Voicemeeter AUX Input(?:\s*\(|$)/i,
  /^Voicemeeter VAIO3 Input(?:\s*\(|$)/i
];
// Browser device IDs are origin-specific. Keep hardware names in the preset
// and only store IDs for explicit overrides in this browser.
const hostAudio={
  mic:{
    name:'麦克风阵列 (适用于数字麦克风的英特尔® 智音技术)',short:t('英特尔麦克风阵列'),
    family:/^(麦克风阵列|麥克風陣列|Microphone Array|Array Microphone)(?:\s*\(|$)/i
  },
  phones:{
    name:'耳机 (Realtek(R) Audio)',short:t('Realtek 耳机'),
    family:/^(耳机|耳機|Headphones|Headset)\s*\(.*Realtek/i
  }
};
const preferred={};
for (const id of Object.keys(hostAudio)) {
  try { preferred[id]=localStorage.getItem('agentmeet.audio.'+id); } catch {}
  $(id).addEventListener('change',()=>{
    rememberDevice(id,$(id).value);
    hostOptions();
  });
}
function rememberDevice(id,value) {
  preferred[id]=value;
  try {
    if (value) localStorage.setItem('agentmeet.audio.'+id,value);
    else localStorage.removeItem('agentmeet.audio.'+id);
  } catch {} // Private browsing can limit preferences to this page.
}
function chooseHostDevice(id) {
  const select=$(id),preset=hostAudio[id];
  if (preferred[id]) {
    // A missing personal device must not switch a meeting to a different mic.
    select.value=preferred[id];
    if (!select.value) select.value='';
    return;
  }
  const options=[...select.options].filter(o=>o.value);
  const exact=options.filter(o=>o.text.trim()===preset.name);
  const candidates=exact.length?exact:options.filter(o=>preset.family.test(o.text.trim()));
  select.value=candidates.length===1?candidates[0].value:'';
}
function match(select,pattern) {
  const found = [...select.options].filter(o=>o.value && pattern.test(o.text.trim()));
  if (found.length === 1) select.value = found[0].value;
}
function route(select) {
  const name = select.selectedOptions[0]?.text.trim() || '';
  return sends.findIndex(pattern=>pattern.test(name))+1;
}
// On this Banana preset the client hears B1, and AUX is routed only to B2.
// Keep the return local to this preset so switching back never captures a device.
function desktopReturn() {
  const available = devices.filter(d=>d.kind==='audioinput' && d.deviceId &&
    !['default','communications'].includes(d.deviceId));
  const distinct = pattern=>available.filter(d=>pattern.test(d.label.trim()));
  const toClient=distinct(/^Voicemeeter Out B1(?:\s*\(|$)/i);
  const fromClient=distinct(/^Voicemeeter Out B2(?:\s*\(|$)/i);
  const aux=devices.filter(d=>d.kind==='audiooutput' && d.deviceId &&
    !['default','communications'].includes(d.deviceId) && sends[1].test(d.label.trim()));
  if (toClient.length!==1 || fromClient.length!==1 || aux.length!==1) return null;
  return fromClient[0].deviceId;
}
function desktopRouteReady(bus,ret) {
  return bus===1 && !!ret && ret!==$('mic').value &&
    !/^Voicemeeter/i.test($('mic').selectedOptions[0]?.text||'') &&
    !route($('phones'));
}
function updateGuide() {
  for (const line of lines) {
    const bus = route(line.sendTo);
    line.el.querySelector('.routeHint').textContent = bus
      ? t('客户端麦克风选 Voicemeeter Out B')+bus+t('，请确认该通道只送至 B')+bus+t('。')
      : t('请为该客户端选择独立虚拟线路。');
  }
  const first = [...lines][0];
  // Sharing Claude's tab through an invitation is still a regular meeting.
  const single = lines.size===1 && first.name.value.trim()==='Claude' &&
    (!first.receive.value || first.meetingTab);
  $('quickCall').hidden = !single;
  $('startMeeting').hidden = !single || !!mixer;
  $('briefSettings').hidden=$('routePlan').hidden=!single;
  $('resetLines').hidden=single;
  $('manualState').textContent=single?t('高级 · 仅用于已接通的外部通话'):t('手动模式 · ')+lines.size+t(' 条线路');
  if (!single && !mixer) $('manualLines').open=true;
  const bus = first ? route(first.sendTo) : 0;
  const missing = [];
  if (!$('mic').value) missing.push(t('麦克风'));
  if (!$('phones').value) missing.push(t('耳机'));
  const hostReady = !missing.length;
  updateMethod('claude');
  const ret = desktopReturn();
  const validDesktop = hostReady && desktopRouteReady(bus,ret);
  $('startMeeting').disabled = pending;
  $('desktopStatus').textContent = !devices.length ? t('邀请时检查 B1、B2 和 AUX 线路。') :
    validDesktop ? t('已匹配专用线路。将自动开启当前对话的语音，断开时尝试挂断并恢复设备。') :
    !ret ? t('未找到独立的 B1、B2 和 AUX 设备。请检查 Voicemeeter，或切换到网页版。') :
    t('请在「我的设备」选择真实麦克风和耳机，在「手动接入通话」中将 Claude 的送话线路设为 Voicemeeter Input。');
  $('desktopStatus').classList.toggle('problem',!!devices.length && !validDesktop);
  if (single) renderSelection();
  $('checkAudio').disabled = pending || !hostReady || !single;
  $('clientMic').textContent = claudeTabPath()?.mic || 'Voicemeeter Out B'+(bus || 1);

  const custom=!!(preferred.mic || preferred.phones);
  $('defaults').textContent=custom?t('恢复默认音频'):t('使用默认音频');
  $('quickState').textContent=custom?t('自选设备'):t('默认音频');
  if (hostReady) {
    $('selectedDevices').textContent=Object.entries(hostAudio).map(([id,preset])=>{
      const label=$(id).selectedOptions[0].text.trim();
      return label===preset.name?preset.short:label;
    }).join(' · ');
  } else if (devices.length) {
    $('selectedDevices').textContent = t('无法匹配')+missing.join(t('、'))+t('。请点「更换设备」选择。');
  } else {
    $('selectedDevices').textContent=custom?t('入会时检查上次选择的设备。'):t('入会时优先使用英特尔麦克风阵列和 Realtek 耳机。');
  }
}
function chooseDefaults() {
  for (const id of Object.keys(hostAudio)) chooseHostDevice(id);
  const occupied = new Set([...lines].map(line=>route(line.sendTo)));
  for (const line of lines) {
    if (line.sendTo.value) continue;
    // This machine runs Banana with two configured virtual sends.
    const bus = [1,2].find(n=>!occupied.has(n));
    if (bus) {
      match(line.sendTo,sends[bus-1]);
      if (line.sendTo.value) occupied.add(bus);
    }
  }
  updateGuide();
}
function hostOptions() {
  const saved=Object.values(preferred).filter(Boolean);
  const usesVirtual=devices.some(d=>saved.includes(d.deviceId) && d.label && routingDevice(d.label));
  // A saved device must remain visible until the user explicitly replaces it.
  if (usesVirtual) $('showVirtual').checked=true;
  $('showVirtual').disabled=usesVirtual;
  $('showVirtual').parentElement.title=usesVirtual?t('先换掉已选的虚拟设备，再隐藏虚拟线路。'):'';
  options($('mic'),'audioinput');
  options($('phones'),'audiooutput');
}
$('showVirtual').onchange=hostOptions;
$('advanced').ontoggle=()=>{
  $('advanced').querySelector('.deviceEdit').textContent=$('advanced').open?t('收起设备'):t('更换设备');
};
function populate(reset=false) {
  if (reset) {
    for (const id of Object.keys(hostAudio)) rememberDevice(id,'');
    $('showVirtual').checked=false;
  }
  hostOptions();
  for (const line of lines) {
    if (!line.stream) options(line.receive,'audioinput');
    options(line.sendTo,'audiooutput');
  }
  chooseDefaults();
}
const accountHelp=$('accountHelp').textContent;
function busy(value) {
  pending = value;
  $('language').disabled=value || meetingNotes.processing();
  $('language').title=value?(english?'Change language after the call or device test':'会议或自检结束后可切换语言'):'';

  $('checkAudio').disabled = true;
  $('accountHelp').textContent=value?t('通话或设备检查期间不能切换接入方式。结束后可更改。'):accountHelp;
  for (const input of picks) input.disabled=value;
  for (const input of document.querySelectorAll('#agentSettings input[id$=ShareTab]')) input.disabled=value;
  for (const {key} of roster) $(key+'WebLogin').disabled=value && !logins.has(key);
  for (const id of ['devices','add','start','resetLines','defaults','claudeMethod','codexMethod','startMeeting','selectAll','directPreset','desktopManual','geminiMethod','museMethod']) $(id).disabled = value;
  for (const item of document.querySelectorAll('.tab,.removeLine')) item.disabled = value;
  if (!value) updateGuide();
}
async function readDevices(reset) {
  busy(true);
  try {
    const items=await media.enumerateDevices();
    if (['audioinput','audiooutput'].every(kind=>items.some(d=>d.kind===kind && d.label && d.deviceId &&
        !['default','communications'].includes(d.deviceId)))) devices=items;
    else {
      const stream = await media.getUserMedia({audio:true});
      try { devices = await media.enumerateDevices(); }
      finally { release(stream); }
    }
    populate(reset);
    notice('');
    if (reset && (!$('mic').value || !$('phones').value)) {
      $('advanced').open = true;
      notice(t('部分默认设备未找到，请检查下方未选中的设备。'));
    }
  } catch (error) { notice(describe(error)); }
  finally { busy(false); }
}
$('devices').onclick = () => readDevices(false);
$('defaults').onclick = () => readDevices(true);
$('startMeeting').onclick=()=>startRoom(selectedAgents());
$('joinClaude').onclick=()=>webMode('claude')?inviteWeb('claude'):claude ? removeClaude(t('已取消邀请。'),false) : addClaude(desktop && $('desktopManual').checked);

async function startRoom(chosen) {
  if (pending || mixer || controller) return;
  const [line]=lines;
  // Start the browser picker on the original user gesture, before any other await.
  let skipped='';
  if (chosen.has('claude') && method('claude')==='tab') {
    await capture(line,{meetingTab:true});
    if (!line.stream) {
      chosen.delete('claude');
      if (!chosen.size) return;
      skipped=$('notice').textContent || t('未选择 Claude 标签页。');
    }
  }
  if (!devices.length) await readDevices(false);
  if (!$('mic').value || !$('phones').value) {
    if (line.stream) detach(line);
    $('advanced').open=true;
    return notice(t('请在「我的设备」中选择麦克风和耳机。'));
  }
  const current=await connect(true);
  if (!current || mixer!==current) return;
  for (const input of picks) input.checked=false;
  if (skipped) seatError('claudeInvite',skipped);
  if (chosen.has('claude') && !webMode('claude')) addClaude(desktop && $('desktopManual').checked,chosen);
  if (chosen.has('codex') && method('codex')==='rtc') inviteCodex(chosen);
  if (chosen.has('gemini') && method('gemini')==='live') inviteGemini(chosen);
  for (const key of chosen) if (webMode(key)) inviteWeb(key,chosen);
  // Only the manual sharing fallback needs a cable and a selection dialog.
  const manual=['codex','gemini','muse'].filter(key=>chosen.has(key) && method(key)==='tab');
  if (manual.length) openGuest(manual[0],manual.slice(1),chosen);
}
$('setup').addEventListener('change',updateGuide);

function detach(line) {
  release(line.stream);
  line.stream = null;
  line.meetingTab = false;
  line.receive.disabled = false;
  options(line.receive,'audioinput');
  line.tab.textContent = t('选通话标签页');
  updateGuide();
}
async function capture(line,{owner=null,meetingTab=false}={}) {
  if (line.stream) { detach(line); return; }
  busy(true);
  let stream;
  try {
    stream=await captureTab(media);
    if (owner && claude!==owner) return release(stream);
    const audio=stream.getAudioTracks()[0];
    line.stream = stream;
    line.meetingTab = meetingTab;
    for (const track of stream.getTracks()) track.addEventListener('ended',()=>{
      if (line.stream !== stream) return;
      if (mixer && meeting) removeClaude(t('Claude 标签页已停止分享。'));
      else if (mixer) stop(t('标签页已停止分享，所有线路已断开。'));
      else detach(line);
    });
    line.receive.replaceChildren(new Option(t('通话标签页 · 已分享音频'),audio.id));
    line.receive.disabled = true;
    line.tab.textContent = t('停止分享');
    notice(t('已取得标签页音频。接通前请确认此标签页只有预期的通话。'));
  } catch (error) { release(stream); notice(describe(error)); }
  finally { busy(!!mixer); }
}
function add(name) {
  const el = $('line').content.firstElementChild.cloneNode(true);
  const line = {el, name:el.querySelector('input'), receive:el.querySelector('.receive'),
    sendTo:el.querySelector('.sendTo'),tab:el.querySelector('.tab')};
  line.name.value = name === t('自定义') ? '' : name;
  line.name.placeholder = t('填写客户端名称');
  line.tab.onclick = () => capture(line);
  el.querySelector('.removeLine').onclick = () => {
    detach(line); lines.delete(line); el.remove(); updateGuide();
  };
  lines.add(line);
  $('lines').append(el);
  populate();
}
$('add').onclick = () => add($('preset').value);
add('Claude');
$('resetLines').onclick=()=>{
  if (pending || mixer) return;
  for (const line of lines) {
    release(line.stream);
    line.el.remove();
  }
  lines.clear();
  add('Claude');
  $('manualLines').open=false;
  $('startMeeting').focus();
  notice(t('已清空手动线路。原客户端通话仍需自行挂断。'));
};


function setAgentMute(seat, enabled) {
  const index=seats.indexOf(seat);
  if (index<1) return;
  seat.silenced=enabled;
  redraw();
  notice(enabled ? seat.name+t(' 已静音。仍按当前模式收听，回复不会传给其他人。') : seat.name+t(' 已解除静音。'));
}

function dismiss(seat) {
  const index=seats.indexOf(seat);
  if (index<1) return;
  if (seat.web) return removeWeb(seat.web,t('已断开 ')+seat.name+t('。'));
  if (seat.gemini) return removeGemini(t('已断开 Gemini。'),false);
  if (seat.native) return removeCodex(t('已断开 Codex。'));
  if (seat.claude) return removeClaude(controller && !controller.attach?t('已移出 Claude，正在尝试挂断。'):t('已移出 Claude，请在原客户端结束通话。'),false);
  if (seat.guest) return dropGuest(seat.leg,t('已移出 ')+seat.name+t('。'));
  // Manually wired advanced lines own one local input and one output each.
  const line=[...lines].find(l=>l.stream && l.stream===seat.stream);
  focusOn(0);
  mixer.removeLocal(index);
  if (line) detach(line);
  changeSeats(seats.filter(s=>s!==seat));
  notice(t('已移出 ')+seat.name+t('，请在原客户端结束通话。'));
}

function handleSpokenAction(action,index) {
  const owner=mixer, snapshot=seats;
  if (!owner || $('live').inert || policy.muted || listening() || !$('autoName').checked) return;
  if (action==='pause') return pauseDiscussion();
  const seat=seats[index];
  if (!index || !seat) return notice(t('请用在会助手的名字或席位号重新发出指令。'));
  if (action==='mute' || action==='unmute') return setAgentMute(seat,action==='mute');
  if (action==='focus' || action==='address') {
    if (policy.isolated.has(index) || seat.intro) return notice(t('该席位正在隔离或接收入会说明，无法点名。'));
    focusOn(index);
    return notice(t('已点名 ')+seat.name+(seat.silenced?t('，该助手仍为静音。'):t('。')));
  }
  if (action!=='leave' || document.hidden) return;
  const mic=owner.streams[0].getAudioTracks()[0];
  confirmLeave(mic,seat,message=>{
    if (owner!==mixer || seats!==snapshot) return;
    redraw(false);
    if (message) notice(message);
  },target=>{
    if (owner===mixer && seats===snapshot && !$('live').inert && !document.hidden) dismiss(target);
  });
  redraw(false);
}

function cancelIntro(seat,reason='') {
  if (!seat.intro) return;
  seat.intro.abort();
  delete seat.intro;
  seat.introMessage=reason;
  if (!reason) delete seat.leg.briefing;
}
const announcements=new JoinAnnouncements();
function cancelIntros(reason) {
  announcements.clear();
  for (const seat of seats || []) cancelIntro(seat,reason);
}

async function introduce(seat) {
  const controller=seat.intro;
  const {signal}=controller;
  const timeout=setTimeout(()=>controller.abort(),90000);
  try {
    if (backgroundPaused()) {
      seat.introMessage=t('等待回到会议页再播放');
      redraw(false);
      await new Promise((resolve,reject)=>{
        document.addEventListener('visibilitychange',resolve,{once:true,signal});
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      });
    }
    signal.throwIfAborted();
    if (backgroundPaused()) throw new IntroductionError(t('会议页在后台，说明未发送'));
    if ($('live').inert) throw new IntroductionError(t('正在恢复音频线路，说明未发送'));
    seat.introMessage=t('正在生成入会说明');
    redraw(false);
    await speakIntroduction(seat,signal,()=>{
      seat.introMessage=t('正在播放入会说明');
      redraw(false);
    });
    if (seat.intro===controller) {
      delete seat.leg.briefing;
      seat.introMessage='';
    }
  } catch (error) {
    if (seat.intro===controller) {
      seat.introMessage=signal.aborted?t('入会说明超时'):
        error instanceof IntroductionError?error.message:t('浏览器播放入会说明失败');
    }
  } finally {
    clearTimeout(timeout);
    if (seat.intro===controller && mixer && seats.includes(seat)) {
      delete seat.intro;
      redraw(false);
    }
  }
}

function retryIntro(seat) {
  const index=seats.indexOf(seat);
  if (!mixer || index<1 || seat.intro || policy.isolated.has(index) ||
      document.hidden || $('live').inert || !seat.leg?.briefing) return;
  const briefing=retryBriefing(seat.leg.briefing);
  if (!briefing) return notice(t('入会说明已关闭，请在「入会说明」里开启后再重播。'));
  seat.leg.briefing=briefing;
  seat.intro=new AbortController();
  introduce(seat);
}

function admitAudio(seat,first=false,briefing=seat.leg.briefing) {
  const existing=seats;
  if (seat.leg.briefing) seat.intro=new AbortController();
  changeSeats(first?[seats[0],seat,...seats.slice(1)]:[...seats,seat]);
  if (seat.intro) introduce(seat);
  if (meeting && briefing?.kickoff===false && $('briefEnabled').checked) {
    const targets=existing.filter(s=>!s.leg?.attach && !s.leg?.unverified && !policy.isolated.has(seats.indexOf(s)));
    announcements.enqueue(seat,targets,mixer.contexts[0],()=>{
      if (seats.includes(seat)) notice(seat.name+t(' 已加入，未能播放入会通知。'));
    });
  }
}

let turns;
function updateAnnouncements() {
  announcements.update(seats,policy,mixer.contexts[0],listening() || turns?.host || turns?.owner || turns?.queue.length);
}
function resetTurns() {
  turns={owner:0,queue:[],priority:0,host:false};
  $('repeatStatus').textContent='';
}
function renderTurns() {
  if (!policy || !turns || !seats) return;
  const {floor,focus,shared,isolated}=policy;
  const smart=floor==='smart';
  const live=smart && seats.length>2;
  const eligible=i=>i>0 && seats[i] && !isolated.has(i) && !seats[i].intro && !seats[i].silenced;
  const queue=turns.queue.filter(eligible);
  const speaker=eligible(turns.owner)?seats[turns.owner]:null;
  const priority=eligible(turns.priority)?seats[turns.priority]:null;
  const ended=live && turns.roundEnded;
  const round=$('nextTurn');
  round.hidden=!live || !!policy.resume || (!ended && !speaker && !queue.length && !priority);
  round.textContent=ended?t('开始下一轮'):t('结束本轮');
  round.title=ended?t('允许助手重新发言，保持麦克风和静音设置'):t('停止当前回答并清空所有待播发言');
  $('autoNameLabel').hidden=seats.length<2;
  $('floorPanel').hidden=seats.length<3;
  $('repeatControls').hidden=!live;
  for (const [id,key] of [['smart','smart'],['share','free'],['named','named']]) {
    $(id).setAttribute('aria-pressed',String(key===floor && (key!=='free'||shared||policy.resume?.shared)));
  }
  let text=floor==='named' ? (focus?t('仅 ')+seats[focus].name+t(' 可以发言，其他助手不接收本轮对话。'):t('请在助手席位上点「点名」，或用语音指令点名。'))
    : !smart ? t('所有未静音的助手都可以同时发言。')
    : ended?t('本轮已结束，等待你')+(policy.muted?(english?'unmute and ':t('开麦')):'')+t('发言。')
    : turns.host?t('你正在发言，助手暂时让出发言权。')
    : speaker?speaker.name+t(' 正在发言')
    : priority?t('优先等待 ')+priority.name+t(' 回答')
    : queue.length?t('等待发言交接')
    : t('助手轮流发言，有新观点时可继续补充。')+($('autoName').checked?t('可说「一号，你怎么看」。'):'');
  if (smart && queue.length) text+=t('　排队中 · ')+queue.map(i=>seats[i].name).join(' → ');
  $('turnStatus').textContent=policy.resume?t('讨论已暂停，继续后恢复原发言模式。'):text;
  seats.forEach((seat,i)=>{
    const flag=seat.el.querySelector('.flag');
    delete seat.el.dataset.turn;
    if (!i || !eligible(i) || !live || !shared) {
      if (seat.baseFlag) flag.textContent=seat.baseFlag;
      return;
    }
    const waiting=queue.indexOf(i);
    seat.el.dataset.turn=speaker===seat?'owner':waiting>=0 || priority===seat?'waiting':'listener';
    flag.textContent=speaker===seat?t('正在发言'):priority===seat?t('优先发言'):
      waiting>=0?t('等待发言 · ')+(waiting+1):t('旁听中');
  });
}
function floorEvent(data,source) {
  if (mixer?.floor!==source) return;
  if (data.type==='state') {
    turns=data;
    if (turns.host || turns.owner || turns.roundEnded) $('repeatStatus').textContent='';
    renderTurns();
  } else if (data.type==='checking') {
    $('repeatStatus').textContent=t('本机正在检查 ')+seats[data.id].name+t(' 的接话…');
  } else if (data.type==='filtered') {
    $('repeatStatus').textContent=t('已跳过 ')+seats[data.id].name+t(' 的')+t(data.reason);
  } else if (data.type==='reviewUnavailable') {
    $('repeatStatus').textContent=t('本机识别暂不可用，正常播放');
  } else if (data.type==='interrupt') {
    for (const id of data.ids) seats[id]?.leg?.interrupt?.();
  } else if (data.type==='target') {
    const matches=seats.flatMap((seat,i)=>i && (typeof data.target==='number'?
      data.target===i:seat.name.trim().toLowerCase()===data.target)?[i]:[]);
    const index=matches.length===1?matches[0]:0;
    const priority=!data.action || (data.action==='address' && policy.floor==='smart');
    source.target(data.turn,priority?index:0);
    if (!priority && data.action!=='unknown') handleSpokenAction(data.action,index);
  } else if (data.type==='limit') {
    notice(seats[data.id].name+t(' 的排队语音已达 30 秒，超出部分将跳过。'));
  } else if (data.type==='labelError') {
    notice(t('部分发言人名称无法合成。未标明来源的助手回答只给你听，其他助手不会收到。'));
  } else if (data.type==='offline') {
    notice(t('本机语音控制暂不可用，请使用席位按钮。'));
  }
}
$('nextTurn').onclick=()=>{
  if (policy?.floor!=='smart' || policy.resume) return;
  if (turns.roundEnded) mixer?.floor?.startRound();
  else mixer?.floor?.endRound();
};
$('filterRepeats').onchange=()=>{
  $('repeatStatus').textContent='';
  redraw(false);
};
$('autoName').onchange=()=>{
  if (!$('autoName').checked && policy.floor==='named' && !policy.focus) {
    policy.muted=true;
    if (policy.resume && !policy.resume.focus) policy.resume.muted=true;
  }
  redraw(false);
};

function redraw(flush=true) {
  policy.filterRepeats=$('filterRepeats').checked;
  if (flush && !seats.some(s=>s.gemini && s.intro)) gemini?.pause();
  policy.introducing=new Set(seats.flatMap((seat,i)=>seat.intro?[i]:[]));
  mixer.streams[0].getAudioTracks()[0].enabled = !policy.muted && !listening();
  policy.silenced=new Set(seats.flatMap((seat,i)=>seat.silenced?[i]:[]));
  mixer.floor?.sync(policy,listening(),$('autoName').checked && seats.length>1,seats.map(s=>s.name.trim().toLowerCase()));
  applyMix(mixer.edges,policy);
  updateAnnouncements();
  meetingNotes.sync(mixer, seats, policy, startedAt, listening());
  const {muted,focus,shared,isolated} = policy;
  $('mode').textContent = shared ? (policy.floor==='smart'?t('智能轮流 · 全员互听'):t('全员互听')) : focus ? t('点名 · ')+seats[focus].name : t('仅我收听');
  const micOpen=!muted && !listening();
  const paused=!!policy.resume;
  $('pause').textContent=paused?t('继续讨论'):t('暂停讨论');
  $('pause').classList.toggle('resuming',paused);
  $('pause').title=paused?(policy.resume.muted?t('恢复讨论，保持麦克风静音'):t('恢复讨论并重新开麦')):t('关闭麦克风并暂停向助手转发，仍可收听');
  document.title=(micOpen?t('开麦中'):t('麦克风静音'))+' · '+(shared?t('全员互听 · '):'')+productName;
  $('live').classList.toggle('unmuted',micOpen);
  $('mute').textContent = muted ? t('开麦') : t('静音');
  const solo = seats.length===2;
  $('hostControls').hidden=seats.length===1;
  const observers=seats.filter((s,i)=>s.silenced && !isolated.has(i));
  $('listenerInfo').hidden=!observers.length;
  $('listenerInfo').textContent=observers.map(s=>s.name).join(t('、'))+t(' 已静音。')+
    (shared?t('仍能听到未静音的参会者。'):focus?t('点名时只有被点名的一方能听到你。'):t('开启全员互听后可旁听，当前未接收声音。'));
  const available=seats.some((s,i)=>i && !isolated.has(i) && !s.intro);
  const localOnly=policy.floor==='named' && !focus;
  $('mute').disabled = paused || (muted && (!available || (localOnly && !$('autoName').checked)));
  $('share').hidden = $('multiHint').hidden = seats.length<3;
  $('flow').textContent = shared ? (muted?t('互听已开启，你的麦克风已静音。'):t('未隔离的参会者能听到你和其他未静音成员。')) :
    focus ? (muted?t('点击「开麦」，仅向 ')+seats[focus].name+t(' 说话。'):t('只有 ')+seats[focus].name+t(' 能听见你。')) :
    policy.floor==='named'?t('请先点名要发言的助手。'):t('点击「开麦」开始全员互听，也可以单独点名。');
  if (seats.length===1) {
    $('mode').textContent=t('你已进入会议室');
    $('flow').textContent=t('从下方邀请参会者，接通后即可开麦。');
  }
  if (solo && isolated.has(1)) $('flow').textContent=t('对方已隔离。解除隔离后可继续通话。');
  if (solo && !isolated.has(1)) $('flow').textContent = muted
    ? t('点击「开麦」就可以和 ')+seats[1].name+t(' 说话。') : t('正在向 ')+seats[1].name+t(' 发送你的声音。');
  if (seats[focus]?.intro || (solo && seats[1].intro)) {
    $('mute').disabled=true;
    $('flow').textContent=t('正在单独发送入会说明。播完或跳过后即可开麦。');
  }
  if (shared && policy.floor==='smart') {
    $('flow').textContent=muted?t('你的麦克风已静音，助手仍可互相讨论。'):t('助手会听到发言人名字。你开口时，助手让出发言权。');
  }
  if (localOnly && $('autoName').checked) {
    if (!muted) $('mode').textContent=t('等待点名');
    $('flow').textContent=muted?t('可开麦说「点名一号」，也可点击助手席位点名。'):t('仅本机识别，点名后向该助手送话。');
  }
  if (paused) {
    $('mode').textContent=t('讨论已暂停');
    $('flow').textContent=policy.resume.muted?t('停止转发，仍可收听。继续后麦克风保持静音。'):t('停止转发，仍可收听。继续讨论时将重新开麦。');
  }
  $('named').disabled=paused;
  $('share').disabled = $('smart').disabled = paused || !available;
  $('share').title=t('全员互听，允许同时发言');
  $('smart').title=t('助手按顺序发言，旁听时会听到发言人名字');
  seats.forEach(({el},i) => {
    const off = isolated.has(i);
    const seat=seats[i], status=el.querySelector('.introStatus');
    status.hidden=!seat.intro && !seat.introMessage;
    status.querySelector('span').textContent=seat.introMessage || '';
    status.querySelector('.skipIntro').hidden=!seat.intro;
    status.querySelector('.retryIntro').hidden=off || !!seat.intro || !seat.leg?.briefing;
    el.querySelector('.flag').textContent = !i ? listening()?t('本机确认中'):muted?t('麦克风静音'):localOnly?t('仅本机识别'):t('已开麦') :
      off?t('已隔离'):seats[i].silenced?(shared || (focus===i && !muted)?t('静音 · 旁听中'):t('已静音')):shared?t('互听中'):focus===i?t('已点名'):seat.claude || seat.guest?t('线路已接入'):t('已接通');
    if (i && policy.floor==='named' && !off && !seat.silenced && focus!==i)
      el.querySelector('.flag').textContent=t('等待点名');
    seat.baseFlag=el.querySelector('.flag').textContent;
    if (!i) {
      el.classList.toggle('selected',micOpen);
      return;
    }
    el.classList.toggle('isolated',off);
    const silent=!!seats[i].silenced;
    el.classList.toggle('silenced',silent && !off);
    const button=el.querySelector('.agentMute');
    button.textContent=silent?t('解除静音'):t('静音');
    button.setAttribute('aria-pressed',String(silent));
    button.disabled=off;
    if (silent || off || seat.intro) el.classList.remove('talking');

    el.classList.toggle('selected',!off && (shared || focus===i));
    el.querySelector('.focus').disabled = paused || off || !!seat.intro;
    el.querySelector('.isolate').textContent = off?t('解除隔离'):t('隔离');
  });
  renderTurns();
}
function focusOn(index) {
  delete policy.resume;
  resetTurns();
  if (index && seats.length>2) policy.floor='named';
  policy.focus = index;
  policy.shared = false;
  if (!index) policy.muted = true;
  redraw();
}
$('mute').onclick = () => {
  if (seats.length===2) policy.focus = 1;
  else if (policy.muted && policy.floor!=='named') policy.shared=true;
  policy.muted = !policy.muted;
  redraw();
};
$('live').addEventListener('click',event=>{
  if (event.target.closest('#mute,#pause,#share,#smart,#named,.isolate,.focus') && (!native || native.ready)) notice('');
},true);
function pauseDiscussion() {
  if (policy.resume) return;
  const {focus,shared,muted}=policy;
  cancelIntros();
  resetTurns();
  policy.resume={focus,shared,muted};
  Object.assign(policy,{shared:false,muted:true});
  redraw();
}
$('pause').onclick=()=>{
  if (!policy.resume) return pauseDiscussion();
  const previous=policy.resume;
  delete policy.resume;
  if (!seats.some((seat,i)=>i && !seat.intro && !policy.isolated.has(i)) ||
      (previous.focus && policy.isolated.has(previous.focus))) return focusOn(0);
  Object.assign(policy,previous);
  resetTurns();
  redraw();
};
function openDiscussion(mode) {
  resetTurns();
  policy.floor=mode;
  policy.focus=0;
  policy.shared=true;
  redraw();
}
$('smart').onclick=()=>openDiscussion('smart');
$('share').onclick=()=>{
  if (policy.floor==='free' && policy.shared) {
    policy.floor='smart';
    return focusOn(0);
  }
  openDiscussion('free');
};
$('named').onclick=()=>{
  policy.floor='named';
  focusOn(0);
};

function renderQuality() {
  const rows=$('qualityRows');
  const items=seats.slice(1).flatMap(seat=>{
    const name=document.createElement('strong'), metrics=document.createElement('span');
    name.textContent=speakerName(seat.name);
    const path=digitalRoute(seat.web?'chrome':seat.native?'rtc':seat.gemini?'live':'') ||
      [seat.outputLabel,seat.inputLabel];
    metrics.textContent=t('送往助手 ')+path[0]+t(' · 收到 ')+path[1]+' · '+qualityText(seat.leg);
    return [name,metrics];
  });
  rows.replaceChildren(...items);
}
$('quality').ontoggle=()=>{ if ($('quality').open && mixer) renderQuality(); };
function showSeats(isolated=new Set()) {
  $('quality').hidden=seats.length<2;
  if ($('quality').open) renderQuality();
  let nextQuality=0;
  clearInterval(timer);
  $('status').textContent = seats.length+t(' 人在会');
  startedAt ??= performance.now();
  clock();
  $('seats').classList.toggle('regular',meeting);
  $('duration').hidden=false;
  for (const {key,name} of roster) {
    const present=seats.some(s=>s.name.toLowerCase()===name.toLowerCase());
    $(key+'Invite').hidden=present || (!meeting && key!=='codex');
  }
  $('seats').classList.toggle('even',seats.length===2 || seats.length===4);
  $('seats').classList.toggle('solo',seats.length===1);
  // Keep the same controls and click handlers across roster changes.
  const hostControls=$('hostControls');
  $('seats').replaceChildren();
  seats.forEach((seat,i) => {
    const el = seat.el = $('seat').content.firstElementChild.cloneNode(true);
    const kind=!i?'host':['claude','codex','gemini','muse'].includes(seat.name.toLowerCase())?seat.name.toLowerCase():'mock';
    el.classList.add(kind);
    el.querySelector('.scene').insertAdjacentHTML('afterbegin',waves);
    el.querySelector('.art').innerHTML=svg(kind);
    el.querySelector('h2').textContent = speakerName(seat.name);
    el.querySelector('.role').textContent=!i?t('主持人'):seat.web?(seat.web==='codex'?t('ChatGPT 网页语音'):t('网页语音')):seat.gemini?'Gemini Live':seat.native?t('RTC 实时语音'):seat.stream?t('网页通话'):t('客户端');
    seat.meter = el.querySelector('meter');
    if (!i) {
      el.querySelector('.buttons').replaceWith(hostControls);
      $('seats').append(el);
      return;
    }
    const role=el.querySelector('.role');
    role.textContent=i+t(' 号 · ')+(seat.guest?(seat.stream?t('标签页'):t('独立设备')):role.textContent);
    el.querySelector('.agentMute').onclick=()=>setAgentMute(seat,!seat.silenced);
    const leave=document.createElement('button');
    leave.className='leave link danger';
    leave.textContent=t('断开');
    leave.setAttribute('aria-label',t('断开 ')+seat.name);
    leave.onclick=()=>dismiss(seat);
    el.querySelector('.buttons').append(leave);
    if (seat.claude && seat.leg.automatic) {
      seat.returnStatus=document.createElement('small');
      seat.returnStatus.textContent=seat.received?t('已收到回传声音'):t('等待 Claude 回传声音');
      seat.meter.before(seat.returnStatus);
    }
    el.querySelector('.focus').hidden = seats.length===2;
    el.querySelector('.focus').onclick = () => focusOn(i);
    el.querySelector('.retryIntro').onclick=()=>retryIntro(seat);
    el.querySelector('.skipIntro').onclick=()=>{ cancelIntro(seat); redraw(); };
    el.querySelector('.isolate').onclick = () => {
      if (policy.isolated.has(i)) {
        // Rejoining must never silently expose the call to an active conference.
        if (policy.resume) {
          // Rejoining must not silently expose the resumed discussion.
          policy.resume={focus:0,shared:false,muted:true};
          policy.focus=0;
        } else focusOn(0);
        policy.isolated.delete(i);
      } else {
        cancelIntro(seat);
        policy.isolated.add(i);
        if (policy.resume && policy.focus===i) {
          policy.focus=0;
          policy.resume={focus:0,shared:false,muted:true};
        } else if (policy.focus === i || (policy.shared && policy.floor!=='smart')) focusOn(0);
      }
      redraw();
    };
    $('seats').append(el);
  });
  refreshClaudeButton();
  resetTurns();
  const floor=seats.length<3?'solo':policy?.floor==='named'?'named':'smart';
  policy = {focus:0,shared:false,muted:true,isolated,floor};
  redraw();
  const samples = new Float32Array(512);
  timer = setInterval(()=>{
    clock();
    if (!mixer?.meters.length) return;
    if ($('quality').open && performance.now()>=nextQuality) {
      renderQuality();
      nextQuality=performance.now()+1000;
    }
    seats.forEach(({meter},i)=>{
      mixer.meters[i].getFloatTimeDomainData(samples);
      let power = 0;
      for (const x of samples) power += x*x;
      meter.value = Math.min(1,Math.sqrt(power/samples.length)*6);
      const seat=seats[i];
      if (seat.intro || seat.silenced || policy.isolated.has(i) ||
          (i && policy.floor==='named' && policy.focus!==i)) {
        meter.value=0;
        seat.lastSound=undefined;
      }
      if (meter.value>0.12) seat.lastSound=performance.now();
      if (seat.returnStatus && !seat.received) {
        seat.audioHits=meter.value>.025 ? (seat.audioHits || 0)+1 : 0;
        if (seat.audioHits>=2) {
          seat.received=true;
          seat.returnStatus.textContent=t('已收到回传声音');
        }
      }
      const speaking=!policy.isolated.has(i) && (i || !policy.muted) && performance.now()-seat.lastSound<350;
      seat.el.classList.toggle('talking',speaking);
    });
    updateAnnouncements();
  },100);
}

function changeSeats(next,isolatedGuest=null) {
  for (const seat of seats) if (!next.includes(seat)) {
    cancelIntro(seat);
    if (seat.leg) delete seat.leg.briefing;
  }
  cancelCommand();
  // Isolation belongs to a participant, even when a new seat is inserted before it.
  const isolated=new Set(next.flatMap((seat,i)=>seat===isolatedGuest || policy.isolated.has(seats.indexOf(seat))?[i]:[]));
  focusOn(0);
  mixer.wire(next.filter(seat=>seat.leg).map(seat=>seat.leg));
  seats=next;
  showSeats(isolated);
}

function removeCodex(message,failed=false) {
  seatError('codexInvite',failed?message:'');
  const leg = native;
  native = null;
  $('codexInvite').querySelector('.flag').textContent=$('codexPreview').textContent;
  $('joinCodex').textContent = t('邀请 Codex');
  refreshWeb('codex');

  if (mixer && seats.some(s=>s.native)) changeSeats(seats.filter(s=>!s.native));
  leg?.close();
  refreshInvites();
  if (message) {
    if (mixer) focusOn(0);
    notice(message+(seats?.length>1?t(' 其他参会者仍在会，当前仅收听。'):''));
  }
}
// Choosing RTC for a single invitation leaves the saved web preference untouched.
const rtcAlternative=document.createElement('button');
rtcAlternative.id='codexUseRtc';
rtcAlternative.className='link manualGemini';
rtcAlternative.textContent=t('改用 RTC');
rtcAlternative.title=t('本次邀请使用已绑定的 ChatGPT 账号，不打开网页');
rtcAlternative.onclick=()=>{if (!native && !webCalls.has('codex')) inviteCodex();};
$('codexInvite').querySelector('.flag').after(rtcAlternative);
$('joinCodex').onclick=()=>native || method('codex')==='rtc'?inviteCodex():
  webMode('codex')?inviteWeb('codex'):openGuest('codex');
async function inviteCodex(chosen) {
  if (native) return removeCodex(native.ready?t('已断开 Codex。'):t('已取消 Codex 邀请。'));
  const current=mixer;
  if (!current || current.closed || $('live').inert || webCalls.has('codex') || guests.has('codex') ||
      invitation?.key==='codex' || $('joinCodex').disabled) return;
  focusOn(0);
  $('joinCodex').disabled=true;
  rtcAlternative.hidden=true;
  $('manualCodex').hidden=true;
  refreshInvites();
  seatError('codexInvite');
  const briefing=meeting?briefingFor('codex',seats,chosen):undefined;
  let leg;
  try {
    const {CodexLine}=await import('/codex-line.js');
    if (mixer!==current) return;
    leg=native=new CodexLine(current.virtualAudio(),msg=>{ if (native===leg) removeCodex(msg,true); });
    $('codexInvite').querySelector('.flag').textContent=t('连接中');
    $('joinCodex').textContent=t('取消邀请');
    $('joinCodex').disabled=false;
    notice(t('正在核对绑定账号并建立 Codex 实时语音…'));
    await leg.open(briefing);
    if (mixer!==current || native!==leg) return;
    if ($('live').inert) throw Error(t('请在音频恢复后再邀请 Codex。'));
    focusOn(0);
    admitAudio({name:'Codex',native:true,leg},false,briefing);
    notice('');
  } catch (error) {
    if (mixer===current && native===leg) removeCodex(error.message,true);
    else if (mixer===current && !leg) notice(t('无法载入 Codex 实时组件，请刷新会议页面。'));
  } finally { $('joinCodex').disabled=false; if(!native)refreshWeb('codex'); refreshInvites(); }
}

function labelDevices(lines) {
  const name = id => devices.find(d=>d.deviceId===id)?.label || t('指定设备');
  for (const line of lines) {
    line.inputLabel = line.stream?t('共享标签页'):name(line.input);
    line.outputLabel = name(line.output);
  }
}

// Local device checks never dial a provider.
$('checkAudio').onclick = async () => {
  if (pending || mixer) return;
  const chosen=selectedAgents();
  const [line]=lines;
  const probe=[{name:'我',input:$('mic').value,output:$('phones').value}];
  const test=new Mixer(message=>{ result=message; test.close(); });
  let result, source;
  busy(true);
  try {
    if (chosen.has('claude') && !webMode('claude')) {
      const bus=route(line.sendTo);
      if (desktop) {
        const input=desktopReturn();
        if (desktopRouteReady(bus,input))
          probe.push({name:'Claude',output:line.sendTo.value,input});
      } else if ((bus || claudeTabPath()) && line.sendTo.value!==probe[0].output) {
        source=new AudioContext({sinkId:{type:'none'}});
        probe.push({name:'Claude',output:line.sendTo.value,input:'silent',
          stream:source.createMediaStreamDestination().stream});
      }
    }
    const includesClaude=probe.length>1;
    notice(includesClaude?t('正在检查麦克风、耳机和 Claude 本地线路…'):t('正在检查麦克风和耳机…'));
    labelDevices(probe);
    await test.open(probe);
    if ([...chosen].some(key=>webMode(key) || ['live','rtc'].includes(method(key)))) {
      const clock=test.virtualAudio();
      await clock.resume();
      await Promise.all([test.contexts[0].audioWorklet.addModule('/floor-worklet.js'),
        clock.audioWorklet.addModule('/gemini-mic.js'),clock.audioWorklet.addModule('/gemini-playback.js')]);
      if (clock.sampleRate!==48000 || clock.state!=='running') throw Error(t('内部音频时钟未就绪。'));
    }
    const before=test.contexts.map(ctx=>ctx.currentTime);
    await new Promise(resolve=>setTimeout(resolve,1200));
    if (!result) {
      const failed=probe.findIndex((s,i)=>!test.contexts[i] ||
        test.contexts[i].state!=='running' || test.contexts[i].currentTime<=before[i]);
      if (failed>=0) {
        result=t('自检未通过。请检查「')+probe[failed].outputLabel+t('」是否被独占。');
      } else {
        result=t('本机自检通过。麦克风和耳机可用。');
        if (includesClaude) result+=desktop?t('Claude 的本地收发设备可用。'):t('Claude 的虚拟输出可用。');
        else if (chosen.has('claude') && !webMode('claude')) result=t('麦克风和耳机可用。Claude 线路未就绪，请检查接入设置。');
        if ([...chosen].some(webMode)) result+=t('内部 48 kHz 音频已就绪。未打开网页专用窗口或拨号。');
        else if (chosen.size) result+=t('未测试助手通话。');
      }
    }
  } catch (error) { result ||= describe(error); }
  finally {
    test.close();
    source?.close().catch(()=>{});
    busy(false);
    lastDeviceCheck=result;
    notice(result);
  }
};

function refreshInvites() {
  $('moreGuests').hidden=roster.every(({key})=>$(key+'Invite').hidden);
}
function seatError(id,message='') {
  const el=$(id).querySelector('.inviteError');
  el.textContent=message;
  el.hidden=!message;
}
function refreshClaudeButton() {
  refreshInvites();
  if (webMode('claude')) return refreshWeb('claude');
  const btn=$('joinClaude');
  attachClaude.disabled=!!controller || !!claude;
  btn.disabled=!!controller?.stopping;
  btn.textContent=controller?.stopping?(controller.attach || !attachClaude.hidden?t('正在断开…'):t('正在挂断…')):claude?t('取消邀请'):t('邀请 Claude');
  $('claudeInvite').querySelector('.flag').textContent=controller?.stopping?t('断开中'):claude?t('连接中'):$('claudePreview').textContent;
}

function admitClaude(leg) {
  if (claude!==leg || !mixer) return;
  if ($('live').inert) return removeClaude(t('音频正在恢复，请稍后邀请 Claude。'));
  admitAudio({...leg.line,claude:true,leg,introMessage:leg.introMessage},true);
  notice(leg.attach?t('已接入 Claude 原通话。结束会议后请在客户端自行挂断。'):leg.automatic?t('Claude 本地线路已接入，请留意席位的回传状态。'):leg.line.stream?t('已接入 Claude 标签页。'):t('已连接 Claude 音频线路，请在客户端确认通话。'));
}

async function addClaude(manual=false,chosen,attach=false) {
  if (!meeting || !mixer || claude || controller || $('live').inert) return;
  const current=mixer;
  const [line]=lines;
  const used=lockedCables({forClaude:true});
  const required=desktop?['B1','B2']:[claudeTabPath()?.key || 'B'+route(line.sendTo)];
  if (required.some(k=>used.has(k))) {
    const message=t('Claude 所需的 ')+required.join(t('、'))+t(' 已被其他通话使用。请为它们分配独立线路。');
    seatError('claudeInvite',message);
    return notice(message);
  }
  seatError('claudeInvite');
  attachClaude.hidden=true;
  const leg=claude={automatic:desktop && !manual,attach,briefing:attach?undefined:briefingFor('claude',seats,chosen),
    get stream(){return this.audio.streams[0];},
    get context(){return this.audio.contexts[0];}};
  refreshClaudeButton();
  focusOn(0);
  try {
    if (!desktop && !line.stream) {
      await capture(line,{meetingTab:true,owner:leg});
      if (claude!==leg) return;
      if (!line.stream) return removeClaude($('notice').textContent,false);
    }
    if (desktop) {
      devices=await media.enumerateDevices();
      if (claude!==leg) return;
      if (!line.sendTo.value) {
        options(line.sendTo,'audiooutput');
        match(line.sendTo,sends[0]);
      }
      if (!desktopRouteReady(route(line.sendTo),desktopReturn())) {
        throw Error(t('Claude 桌面版需要独立的 Voicemeeter Input、AUX、B1 和 B2。请检查设备后重新邀请。'));
      }
    }
    leg.line={name:'Claude',input:desktop?desktopReturn():line.receive.value,
      output:line.sendTo.value,stream:line.stream};
    leg.unverified=!route(line.sendTo) && !cablePairs(devices).some(p=>p.output===leg.line.output);
    if (leg.briefing && leg.unverified) {
      delete leg.briefing;
      leg.introMessage=t('未确认专线，已跳过说明');
    }
    validate([seats[0],leg.line]);
    labelDevices([leg.line]);
    leg.audio=new Mixer(message=>{
      if (claude===leg) removeClaude(message);
    },(retrying,reason)=>{
      if (claude!==leg || mixer!==current) return;
      if (retrying) cancelIntros(t('音频重连，入会说明已停止'));
      if (seats.some(seat=>seat.claude)) {
        focusOn(0);
        current.wire(current.remotes);
      }
      $('live').inert=retrying;
      notice(retrying?reason+t('，正在重连 Claude 音频…'):t('Claude 音频已恢复连接，请重新开麦。'));
    });
    await leg.audio.open([leg.line],true);
    if (claude!==leg) return;
    if (!leg.automatic) return admitClaude(leg);
    const response=await fetch('/api/state',{headers:{'X-AgentMeet':'local'}});
    if (!response.ok) throw Error(t('无法读取本机会议状态。'));
    const {room}=await response.json();
    if (claude===leg) inviteDesktop(current,room,leg);
  } catch(error) {
    if (claude===leg) removeClaude(describe(error));
  }
}

function removeClaude(message,reportError=true) {
  if (mixer && message && reportError) seatError('claudeInvite',message);
  const leg=claude;
  if (!leg) return;
  claude=null;
  if (mixer && seats.some(s=>s.claude)) changeSeats(seats.filter(s=>!s.claude));
  leg.audio?.close();
  const [line]=lines;
  if (line?.stream) detach(line);
  if (controller) requestHangup(message);
  if (mixer && mixer.contexts.length) $('live').inert=false;
  refreshClaudeButton();
  if (message) notice(message+(seats.length>1?t(' 其他参会者仍在会。'):''));
}

function requestHangup(message) {
  if (controller.stopping) return;
  controller.stopping=true;
  controller.message=message;
  const ws=controller.ws;
  if (ws.readyState===WebSocket.OPEN) ws.send('stop');
  else if (ws.readyState===WebSocket.CONNECTING) ws.close();
}

// A desktop call belongs to this socket. Closing the tab also asks the worker to hang up.
function inviteDesktop(current,room,leg) {
  const ws = new WebSocket('ws://'+location.host+'/claude-desktop?room='+encodeURIComponent(room));
  const call = controller = {ws,attach:leg.attach,ready:false,finished:false,warning:'',message:''};
  const timeout=setTimeout(()=>{
    if (controller===call && claude===leg) removeClaude(t('等待 Claude 超时。'));
  },35000);
  ws.onopen=()=>{
    if (controller===call && mixer===current && claude===leg) ws.send(JSON.stringify({type:leg.attach?'attach':'join'}));
    else ws.close();
  };
  ws.onmessage=event=>{
    if (controller!==call) return;
    const {type,message:raw}=JSON.parse(event.data);
    const message=t(raw);
    if (type==='closed') call.finished=true;
    if (type==='warning') call.warning=message;
    if (mixer!==current || claude!==leg) return;
    if (type==='existing' && !call.stopping) {
      attachClaude.hidden=false;
      return removeClaude(message+t(' 接入时跳过入会说明，结束后需自行挂断。'));
    }
    if (type==='progress') notice(message);
    if (type==='error' || type==='warning') removeClaude(message);
    if (type==='ready' && !call.ready) {
      clearTimeout(timeout);
      call.ready=true;
      try { admitClaude(leg); } catch (error) { removeClaude(describe(error)); }
    }
  };
  ws.onclose=()=>{
    clearTimeout(timeout);
    if (controller!==call) return;
    controller=null;
    if (!call.finished && !call.warning) call.warning=t('无法确认 Claude 通话状态，请检查客户端。');
    const message=[call.message,call.warning].filter(Boolean).join(' ') ||
      (call.attach?t('已停止转发，请在 Claude 客户端结束原通话。'):call.ready?t('已断开，Claude 语音已结束。'):t('已取消邀请。'));
    if (!mixer) return stop(message);
    if (claude===leg) removeClaude(message);
    else if (call.warning) notice(message);
    refreshClaudeButton();
  };
}

function stop(text) {
  cancelIntros();
  for (const seat of seats || []) if (seat.leg) delete seat.leg.briefing;
  showBriefing(false);
  if (policy) policy.muted=true;
  cancelCommand();
  document.title=defaultTitle;
  meetingNotes.end();
  $('quality').open=false;
  $('qualityRows').replaceChildren();
  if (guests.size) text=(text+t('  请在手动接入的页面或客户端结束原通话。')).trim();
  clearInterval(timer);
  mixer?.close();
  mixer = null;
  meeting=false;
  if (invitation) cancelGuest();
  for (const leg of guests.values()) dropGuest(leg);
  for (const key of [...webCalls.keys()]) removeWeb(key);
  removeGemini();
  removeCodex();
  seatError('claudeInvite');
  attachClaude.hidden=true;
  removeClaude(text);
  for (const line of lines) if (line.stream) detach(line);
  $('live').hidden = true;
  if (controller) {
    $('language').disabled=true;
    requestHangup(text);
    $('setup').hidden=true;
    $('status').textContent=t('断开中');
    $('end').disabled=true;
    notice(controller.attach?t('正在断开 Claude 线路，原通话将保留…'):t('已停止转发，正在确认 Claude 语音已结束…'));
    return;
  }
  $('end').disabled=false;
  $('end').hidden=true;
  $('live').inert = false;
  $('intro').hidden = false;
  $('setup').hidden = false;
  startedAt=undefined;
  $('duration').textContent='00:00';
  $('duration').hidden=true;
  $('desktopManual').checked=false;
  seatError('geminiInvite');
  $('status').textContent = t('未接通');
  busy(false);
  notice(text);
}
$('end').onclick = () => stop(controller?'':claude || !meeting?t('已结束会议，请在客户端结束原通话。'):t('已结束会议。'));
$('start').onclick = () => connect();
async function connect(hostOnly=false) {
  if (mixer || pending) return;
  if (!lines.size) return notice(t('请至少添加一路通话。'));
  seats = [{name:'我',input:$('mic').value,output:$('phones').value}];
  if (!hostOnly) seats.push(...Array.from(lines,l=>({name:l.name.value.trim(), input:l.receive.value,
      output:l.sendTo.value,stream:l.stream})));
  try { validate(seats); } catch (error) { notice(error.message); return; }
  meeting=hostOnly;
  labelDevices(seats);
  policy=null;
  const current = mixer = new Mixer(stop,(retrying,reason)=>{
    if (mixer !== current) return;
    $('live').inert = retrying;
    if (retrying) { cancelIntros(t('音频重连，入会说明已停止')); cancelCommand(); }
    if (!$('live').hidden) focusOn(0);
    notice(retrying ? reason+t('，已静音，正在重连原设备…') : reason+t('，已恢复连接。请重新开麦。'));
  });
  current.onFloor=floorEvent;
  busy(true);
  $('intro').hidden = $('startMeeting').hidden = $('setup').hidden = true;
  $('end').hidden = false;
  notice(t('正在检查音频设备…'));
  try {
    await current.open(seats);
    if (mixer !== current) return;
    $('live').hidden = false;
    if (meeting) showBriefing(true);
    showSeats();
    if (!current.retried) notice('');
    return current;
  } catch (error) {
    if (mixer === current) stop(describe(error));
  }
}
window.addEventListener('pagehide',()=>stop(t('已断开')));
document.addEventListener('visibilitychange',()=>{
  if (!document.hidden || !mixer || $('live').hidden) return;
  if (backgroundPaused()) {
    cancelIntros(t('会议页切到后台，说明已停止'));
    focusOn(0);
    cancelCommand();
  } else if (listening()) {
    // A private command temporarily disables the meeting microphone. Never
    // route the rest of that utterance into the call when the dialog closes.
    policy.muted=true;
    cancelCommand(t('切到后台已取消语音指令并静音，请手动开麦。'));
  }
});
media?.addEventListener('devicechange',async()=>{
  const current = mixer;
  if (!current) {
    if (!pending) {
      try {
        const items=await media.enumerateDevices();
        if (!pending && !mixer && items.some(d=>d.label)) {
          devices=items;
          populate();
        }
      } catch { notice(t('请重新读取音频设备。')); }
    }
    return;
  }
  try {
    const available = new Set((await media.enumerateDevices()).map(d=>d.deviceId));
    if (mixer!==current) return;
    for (const s of seats) {
      if (s.native || s.gemini || s.web) continue;
      const missing = !available.has(s.output)?s.outputLabel:!s.stream&&!available.has(s.input)?s.inputLabel:null;
      if (s.guest && (missing || s.leg.paths.some(p=>!available.has(p.input) || !available.has(p.output)))) {
        dropGuest(s.leg,s.name+t(' 的专用设备已断开。'));
        continue;
      }
      if (missing && s.claude) return removeClaude(t('Claude 音频设备已移除，请重新连接后再邀请。'));
      if (missing) { stop(t('「')+speakerName(s.name)+t('」的设备已移除（')+missing+t('）。请连接后重新读取设备。')); return; }
    }
  } catch { if (mixer === current) stop(t('无法确认音频设备，已断开。')); }
});
if (!media?.getUserMedia || !window.AudioContext?.prototype.setSinkId) {
  busy(true);
  $('language').disabled=false;
  $('language').title='';
  notice(t('此浏览器无法指定独立音频输出，请使用桌面版 Chrome 或 Edge。'));
} else {
  // A previous permission grant can expose names without opening a microphone.
  media.enumerateDevices().then(items=>{
    if (!pending && !mixer && !devices.length && items.some(d=>d.kind==='audioinput' && d.label)) {
      devices = items;
      populate();
    }
  }).catch(()=>{});
}

// Manage the local binding without navigating away from an active call.
const accounts=$('accounts');
let bindingRoom, pollBinding, bindingSeq=0;
function bindingControls(busy, saved=false) {
  $('login').disabled=$('check').disabled=!!busy || !!native;
  $('cancelLogin').hidden=!['login','check'].includes(busy);
  $('forget').hidden=!saved || !!busy || !!native;
}
async function binding(op) {
  const id=++bindingSeq;
  clearTimeout(pollBinding);
  bindingControls('loading');
  try {
    const response=await fetch(op?'/api/action':'/api/state',{
      method:op?'POST':'GET',headers:{'X-AgentMeet':'local','Content-Type':'application/json'},
      body:op?JSON.stringify({room:bindingRoom,provider:'codex',op}):undefined
    });
    const result=await response.json();
    if(id!==bindingSeq || !accounts.open) return;
    if(!response.ok) throw Error(result.error || t('无法更新账号。'));
    bindingRoom=result.room;
    const account=result.agents.codex;
    updatePreview(account.saved);
    bindingControls(account.busy,account.saved);
    $('binding').textContent=native?t('语音通话中，断开 Codex 后可以更换账号。'):
      account.busy==='login'?t('请在官方浏览器登录页完成授权。'):
      account.busy?t('正在更新账号…'):t(account.error) ||
      (account.saved?t('已绑定 · #')+account.alias+(account.ref?t(' · 已验证'):t(' · 入会时核对身份')):t('还未绑定 ChatGPT 账号。'));
    if(account.busy) pollBinding=setTimeout(()=>binding(),800);
  } catch (error) {
    if (id===bindingSeq) $('binding').textContent=t(error.message);
  }
}
let accountTrigger;
function openAccounts(key,trigger=$('openAccounts')) {
  accountTrigger=trigger;
  for (const item of roster) $(item.key+'Settings').open=item.key===key;
  accounts.showModal();
  accounts.scrollTop=0;
  if (key) $(key+'Settings').querySelector('summary').focus();
  binding();
}
$('openAccounts').onclick=()=>openAccounts();
$('desktopManual').onchange=updateGuide;
$('closeAccounts').onclick=()=>accounts.close();
accounts.onclose=()=>{
  ++bindingSeq;
  clearTimeout(pollBinding);
  if (accountTrigger?.isConnected) accountTrigger.focus({preventScroll:true});
};
$('check').onclick=()=>binding('check');
$('login').onclick=()=>binding('login');
$('cancelLogin').onclick=()=>binding('stop');
$('forget').onclick=()=>{
  if (confirm(t('解除本机的 Codex 绑定？此操作不会注销官方客户端。'))) binding('forget');
};

// The provider owns sign-in and dialing. These guests contribute only the
// explicitly selected audio tracks and never receive the host's raw mic.
const providers = {
  codex: {
    name:'Codex',site:'https://chatgpt.com/',link:t('打开 ChatGPT 网页 ↗'),
    guide:'https://help.openai.com/en/articles/20001274-chatgpt-voice',
    help:t('用当前浏览器打开 ChatGPT，登录后为该网站选择下方的专用麦克风，再手动开启语音。请勿使用真实麦克风或更改全局默认设备。若无法单独选择设备，请取消接入。离会后请在网页挂断。')
  },
  muse: {
    name:'Muse',site:'https://muse.ai/',link:t('打开 Meta Muse ↗'),
    guide:'https://www.meta.com/help/superintelligence/1331373868832401/',
    help:t('登录 Meta 账号。语音模式受所在地区和客户端限制。若只有文字输入，请换用支持语音的客户端。')
  },
  gemini: {
    name:'Gemini',site:'https://aistudio.google.com/live',link:t('打开 Google AI Studio Live ↗'),
    help:t('手动接入需要支持双向语音的独立标签页或客户端。仅有听写功能时，请改用「Live 直连」。')
  }
};
const guests=new Map();
let invitation=null;
const dialog=$('guestDialog');

function removeGemini(message,reportError=true) {
  const leg=gemini;
  if (!leg) return;
  gemini=null;
  if (mixer && seats.some(s=>s.gemini)) changeSeats(seats.filter(s=>!s.gemini));
  leg.close();
  refreshGemini();
  if (message && mixer) {
    if (reportError) seatError('geminiInvite',message);
    notice(message);
  }
}

function refreshGemini() {
  if (webMode('gemini') && !gemini) return refreshWeb('gemini');
  const live=method('gemini')==='live';
  const cancel=gemini?.reconnecting?t('取消重连'):t('取消邀请');
  $('geminiInvite').querySelector('.flag').textContent=gemini?
    (gemini.reconnecting?t('重连中'):t('连接中')):$('geminiPreview').textContent;
  $('joinGemini').title=gemini?cancel:live?t('使用当前 Google 账号及语音额度'):t('手动选择音频线路');
  $('manualGemini').textContent=live?t('手动接入'):t('Live 直连');
  $('joinGemini').textContent=gemini?cancel:t('邀请 Gemini');
  $('manualGemini').hidden=!!gemini;
}

async function inviteGemini(chosen,retry=null) {
  if (gemini) return removeGemini(gemini.reconnecting?t('已取消 Gemini 重连。'):t('已取消 Gemini 邀请。'),false);
  const current=mixer;
  if (webCalls.has('gemini') || !current || current.closed || guests.has('gemini') || (invitation && !retry)) return;
  seatError('geminiInvite');
  focusOn(0);
  let leg;
  try {
    leg=gemini=new GeminiLine(current.virtualAudio(),(message,retryable)=>{
      if (gemini!==leg || mixer!==current) return;
      const seat=seats.find(s=>s.leg===leg);
      if (!seat || !retryable || retry || current.closed || $('live').inert) {
        return removeGemini(retry && retryable?message+t(' 已自动重连过一次，请手动重新邀请。'):message);
      }
      const recovery={silenced:seat.silenced,isolated:policy.isolated.has(seats.indexOf(seat)),message};
      removeGemini();
      inviteGemini(undefined,recovery);
    },message=>{ if (gemini===leg) notice((retry?t('Gemini 重连中。'):'')+message); });
    leg.reconnecting=!!retry;
    refreshGemini();
    if (retry) {
      // Give the previous CLI time to release the profile. A hangup, cancel
      // or new room during this interval invalidates this exact leg.
      notice(retry.message+t(' 正在自动重连一次，主持人已静音。'));
      await new Promise(resolve=>setTimeout(resolve,1500));
      if (mixer!==current || gemini!==leg || current.closed) return;
      if ($('live').inert) throw Error(t('本机音频正在恢复，请稍后重新邀请。'));
    } else {
      leg.briefing=briefingFor('gemini',seats,chosen);
      notice(t('正在连接 Gemini Live…'));
    }
    await leg.open();
    if (mixer!==current || gemini!==leg) return;
    if ($('live').inert) throw Error(t('请等音频恢复后重新邀请 Gemini。'));
    const seat={name:'Gemini',gemini:true,leg};
    if (retry) {
      // Re-enter listen-only. Do not submit a second briefing or recent transcript.
      leg.reconnecting=false;
      seat.silenced=retry.silenced;
      changeSeats([...seats,seat],retry.isolated?seat:null);
      notice(t('Gemini 已重新接通，主持人已静音。新通话可能不记得之前的讨论。'));
    } else {
      admitAudio(seat);
      notice(t('Gemini Live 已接通。')+(leg.briefing?'':seats.length===2?t('点击「开麦」即可通话。'):t('请开麦或点名发言。')));
    }
  } catch (error) {
    const message=(retry?t('Gemini 自动重连失败。'):'')+describe(error);
    if (leg && gemini===leg) removeGemini(message);
    else if (!leg && mixer===current) notice(message);
  }
}
$('joinGemini').onclick=()=>gemini?inviteGemini():webMode('gemini')?inviteWeb('gemini'):
  method('gemini')==='live'?inviteGemini():openGuest('gemini');
$('joinMuse').onclick=()=>webMode('muse')?inviteWeb('muse'):openGuest('muse');

async function openLogin(key) {
  if (logins.has(key)) return logins.get(key).abort();
  const controller=new AbortController();
  logins.set(key,controller);
  const status=message=>$(key+'LoginStatus').textContent=message;
  const button=$(key+'WebLogin');
  const manual=key!=='muse';
  button.textContent=manual?t('停止等待'):t('关闭登录窗口');
  const stopped=manual?t('已停止等待。请自行关闭 ')+webName(key)+t(' 专用窗口。'):t('登录窗口已关闭。');
  status(t('正在打开专用登录窗口…'));
  try {
    await loginWeb(key,controller.signal,status);
    status(controller.signal.aborted?stopped:key==='gemini'?t('窗口已关闭。')+geminiWebStatus:
      t('窗口已关闭。若已完成登录，现在可以邀请 ')+webName(key)+t('。'));
  } catch (error) {
    status(controller.signal.aborted?stopped:describe(error));
  } finally {
    logins.delete(key);
    button.textContent=t('打开专用 Chrome 登录');
    button.disabled=pending;
  }
}
function refreshWeb(key) {
  const {name}=roster.find(r=>r.key===key);
  const button=$('join'+name), leg=webCalls.get(key);
  if (key==='codex') {
    const available=!leg && !native && !button.disabled;
    rtcAlternative.hidden=method(key)==='rtc' || !codexSaved || !available;
    $('manualCodex').hidden=!webMode(key) || !available;
    if (native) return;
  }
  if (webMode(key) || key==='muse' || key==='codex') {
    $(key+'Invite').querySelector('.flag').textContent=leg?t('连接中'):$(key+'Preview').textContent;
    button.textContent=leg?t('取消邀请'):t('邀请 ')+name;
    button.title=webMode(key) && key==='gemini'?geminiWebStatus:webMode(key)?t('在专用 Chrome 打开 ')+webName(key)+t(' 语音'):
      method(key)==='rtc'?t('使用已绑定的 ChatGPT 账号及语音额度'):t('手动分享网页通话');
  }
  if (key==='muse') $('manualMuse').hidden=!!leg || !webMode(key);
  if (key==='gemini' && webMode(key)) {
    $('manualGemini').hidden=!!leg || !!gemini;
    $('manualGemini').textContent=t('Live 直连');
  }
}
function removeWeb(key,message,failed=false) {
  const leg=webCalls.get(key);
  if (!leg) return;
  webCalls.delete(key);
  if (mixer && seats.some(s=>s.web===key)) changeSeats(seats.filter(s=>s.web!==key));
  leg.close();
  refreshWeb(key);
  seatError(key+'Invite',failed?message:'');
  if (message && mixer) notice(message);
}
async function inviteWeb(key,chosen) {
  const {name}=roster.find(r=>r.key===key);
  const label=webName(key),tile=key+'Invite';
  if (webCalls.has(key)) return removeWeb(key,t('已取消 ')+name+t(' 邀请。'));
  if (key==='codex' && (native || $('joinCodex').disabled)) return;
  const current=mixer;
  if (!current || current.closed || $('live').inert || guests.has(key) || invitation?.key===key ||
      seats.some(s=>s.name.toLowerCase()===key)) return;
  if (logins.has(key)) {
    const error=t('请先在专用 Chrome 完成登录，关闭登录窗口后再邀请 ')+label+t('。');
    seatError(tile,error);
    return notice(error);
  }
  seatError(tile);
  focusOn(0);
  let leg;
  const active=()=>mixer===current && webCalls.get(key)===leg;
  try {
    leg=new BrowserLine(current.virtualAudio(),key,label,message=>{
      if (active()) removeWeb(key,message,true);
    },message=>{
      if (active()) $(tile).querySelector('.flag').textContent=message;
    });
    webCalls.set(key,leg);
    leg.briefing=meeting?briefingFor(key,seats,chosen):undefined;
    refreshWeb(key);
    await leg.open();
    if (!active()) return;
    if ($('live').inert) throw Error(t('音频恢复中，请稍后重新邀请 ')+name+t('。'));
    admitAudio({name,web:key,leg});
    notice(label+t(' 网页语音已接通。'));
  } catch (error) {
    if (leg && active()) removeWeb(key,describe(error),true);
    else if (!leg && mixer===current) seatError(tile,describe(error));
  }
}
for (const key of ['codex','muse','gemini']) {
  const name=roster.find(r=>r.key===key).name;
  const manual=document.createElement('button');
  manual.className='link manualGemini';
  manual.id='manual'+name;
  manual.textContent=t('手动接入');
  manual.onclick=()=>{
    if (webCalls.has(key)) return;
    if (key==='gemini' && method(key)!=='live') return inviteGemini();
    openGuest(key);
  };
  $(key+'Invite').querySelector('.flag').after(manual);
}
refreshGemini();
for (const {key} of roster) refreshWeb(key);

function lockedCables({forClaude=false}={}) {
  const used=new Set();
  for (const leg of guests.values()) for (const path of leg.paths) used.add(path.key);
  // A detached desktop call may still be listening on B1.
  if (controller || (claude && desktop) || (!forClaude && !attachClaude.hidden)) {
    used.add('B1');
    used.add('B2');
  } else if (claude) used.add(claudeTabPath()?.key || 'B'+route([...lines][0].sendTo));
  return used;
}
function freePairs(items) {
  return availablePairs(items,seats[0],lockedCables(),$('guestExtension').checked);
}
function displayGuestRoute() {
  if (!invitation) return;
  const tab=$('guestMode').value==='tab', pairs=invitation.pairs;
  const selected=pairs.find(p=>p.key===$('guestMic').value);
  const returns=pairs.filter(p=>p!==selected);
  $('guestSpeaker').replaceChildren(...returns.map(p=>new Option(p.speaker,p.key)));
  $('guestReturn').hidden=tab;
  $('guestRoute').hidden=!selected;
  const available=!!selected && (tab || returns.length>0);
  $('guestConfirmed').checked=false;
  $('guestConfirmed').disabled=!available;
  $('guestConfirm').disabled=true;
  $('guestConfirm').textContent=tab?t('选择标签页并接入'):t('接入专用线路');
  $('guestError').textContent='';
  updateGuestHint(tab,available);
}
function updateGuestHint(tab,available) {
  $('guestHint').textContent=available?
    (tab?t('只选择这位助手的通话标签页并勾选分享音频。请确认该标签页单独使用上述麦克风。'):
      t('在应用内指定这两个设备。若应用共用浏览器的音频设置，请不要更改整个浏览器的设备。')):
    t('空闲线路不足。标签页需要 1 条，客户端需要 2 条。可切换为免驱配置，或为手动接入分配独立音频线路。');
  if ($('guestExtension').checked) $('guestHint').textContent+=t(' 扩展需另行激活。In 2 只送 A2，In 3 只送 A3，通道不得混入物理麦克风。');
}
async function refreshGuest() {
  const target=invitation;
  if (!target || target.busy) return;
  $('guestConfirm').disabled=true;
  $('guestConfirmed').disabled=true;
  try {
    const items=await media.enumerateDevices();
    if (invitation!==target) return;
    target.pairs=freePairs(items);
    $('guestMic').replaceChildren(...target.pairs.map(p=>new Option(p.mic,p.key)));
    displayGuestRoute();
  } catch (error) {
    if (target===invitation) $('guestError').textContent=describe(error);
  }
}
function openGuest(key,next=[],chosen) {
  if (invitation || guests.has(key) || webCalls.has(key)) return;
  if (key==='codex' && (native || $('joinCodex').disabled)) return;
  seatError(key+'Invite');
  focusOn(0);
  const info=providers[key];
  invitation={key,next,current:mixer,pairs:[],chosen,briefing:briefingFor(key,seats,chosen)};
  $('guestTitle').textContent=t('邀请 ')+info.name;
  $('guestHelp').textContent=info.help;
  $('guestSite').href=info.site;
  $('guestSite').textContent=info.link;
  $('guestGuide').hidden=!info.guide;
  if (info.guide) $('guestGuide').href=info.guide;
  else $('guestGuide').removeAttribute('href');
  $('guestMode').value='tab';
  $('guestMode').querySelector('[value=device]').disabled=key!=='gemini';
  $('guestExtension').checked=false;
  $('guestRoute').hidden=true;
  $('guestHint').textContent=t('正在检查空闲线路…');
  $('guestError').textContent='';
  $('guestConfirmed').checked=false;
  $('guestConfirm').disabled=$('guestConfirmed').disabled=true;
  dialog.showModal();
  refreshGuest();
}
function finishGuest(target) {
  invitation=null;
  dialog.querySelectorAll('select,input,#guestRefresh').forEach(el=>el.disabled=false);
  $('guestConfirm').disabled=$('guestConfirmed').disabled=true;
  dialog.close();
  if (target.next.length && mixer===target.current) openGuest(target.next[0],target.next.slice(1),target.chosen);
}
function cancelGuest() {
  const target=invitation;
  if (!target) return;
  if (target.leg) {
    dropGuest(target.leg);
    release(target.leg.tab);
  }
  finishGuest(target);
}
$('guestCancel').onclick=cancelGuest;
dialog.oncancel=e=>{e.preventDefault();cancelGuest();};
$('guestRefresh').onclick=refreshGuest;
$('guestMode').onchange=displayGuestRoute;
$('guestExtension').onchange=refreshGuest;
$('guestMic').onchange=displayGuestRoute;
$('guestSpeaker').onchange=()=>{
  if (!invitation) return;
  const selected=invitation.pairs.find(p=>p.key===$('guestMic').value);
  updateGuestHint(false,!!selected && !!$('guestSpeaker').value);
  $('guestConfirmed').checked=false;
  $('guestConfirm').disabled=true;
};
$('guestConfirmed').onchange=()=>{
  $('guestConfirm').disabled=!$('guestConfirmed').checked;
};

function dropGuest(leg,message='') {
  if (guests.get(leg.key)!==leg) return;
  guests.delete(leg.key);
  if (mixer && seats.some(s=>s.leg===leg)) changeSeats(seats.filter(s=>s.leg!==leg));
  leg.audio?.close();
  release(leg.tab);
  if (message) notice(message+t(' 请在原客户端结束通话。'));
}

$('guestConfirm').onclick=async()=>{
  const target=invitation;
  if (!target || target.busy || !$('guestConfirmed').checked || $('guestConfirmed').disabled) return;
  const {key,current,pairs}=target;
  const name=providers[key].name;
  const tab=$('guestMode').value==='tab';
  const send=pairs.find(p=>p.key===$('guestMic').value);
  const receive=tab?null:pairs.find(p=>p.key===$('guestSpeaker').value);
  if (!send || (!tab && (!receive || send===receive))) return;
  const leg=target.leg={key,briefing:target.briefing,paths:tab?[send]:[send,receive],
    get stream(){return this.audio.streams[0];},
    get context(){return this.audio.contexts[0];}};
  const active=()=>invitation===target && mixer===current;
  target.busy=true;
  const controls=dialog.querySelectorAll('select,input,#guestRefresh,#guestConfirm');
  controls.forEach(el=>el.disabled=true);
  $('guestError').textContent='';
  try {
    if (tab) {
      const stream=await captureTab(media);
      if (!active()) return release(stream);
      leg.tab=stream;
      for (const track of stream.getTracks()) track.addEventListener('ended',()=>{
        dropGuest(leg,name+t(' 已停止分享。'));
      });
    }
    const items=await media.enumerateDevices();
    if (!active()) return;
    const free=freePairs(items);
    if (leg.paths.some(path=>!free.some(p=>p.input===path.input && p.output===path.output)))
      throw Error(t('线路状态已变化，请重新检查线路。'));
    guests.set(key,leg);
    const line={name,input:tab?leg.tab.getAudioTracks()[0].id:receive.input,
      output:send.output,stream:leg.tab,inputLabel:tab?t('共享标签页'):receive.mic,outputLabel:send.speaker};
    validate([...seats.filter(s=>!s.native && !s.gemini && !s.web),line]);
    leg.audio=new Mixer(reason=>dropGuest(leg,reason),(retrying,reason)=>{
      if (mixer!==current || !seats.some(s=>s.leg===leg)) return;
      if (retrying) cancelIntros(t('音频重连，入会说明已停止'));
      focusOn(0);
      current.wire(current.remotes);
      notice(retrying?reason+t('，正在恢复线路…'):name+t(' 音频已恢复，当前仅收听。'));
    });
    await leg.audio.open([line],true);
    if (!active() || guests.get(key)!==leg) return;
    if ($('live').inert || leg.tab?.getTracks().some(t=>t.readyState!=='live'))
      throw Error(t('线路发生变化，请重新接入。'));
    admitAudio({...line,leg,guest:key});
    finishGuest(target);
    notice(name+t(' 音频线路已接入。')+(leg.briefing?'':t('请开麦试音，确认对应音量条随回答变化。')));
  } catch(error) {
    dropGuest(leg);
    release(leg.tab);
    if (active()) $('guestError').textContent=describe(error);
  } finally {
    target.busy=false;
    if (!invitation || invitation===target) {
      controls.forEach(el=>el.disabled=false);
      $('guestConfirmed').checked=false;
      $('guestConfirm').disabled=true;
    }
  }
};
