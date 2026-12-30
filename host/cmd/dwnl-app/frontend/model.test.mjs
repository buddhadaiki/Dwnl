import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Window} from 'happy-dom';
import {defaultChoice, qualityPixels, progressPercent, appendChoices, partitionTasks, isVideoURL, pollDelay, capability, choiceLabel, choiceParts, qualityName, newlyCompleted, newlyFinished, listLayout, clock, showExtensionCard, extensionView, retryLabel, updateView, downloadInProgress, waitingLabel, dependencySummary, itemKind, itemLabel, itemDetail, postSelection, pickSummary, enqueueLabel, thumbnailSource, postTitle, taskView, titleParts, postPending, retryPositions, completionToast} from './model.mjs';

// The value of a chip group (quality or bitrate) as the person picked it.
const checked = (window, name) => window.document.querySelector('input[name="' + name + '"]:checked')?.value;

test('a quality chip names the resolution and what it costs', () => {
  assert.deepEqual(choiceParts({width:1920,height:1080,hasAudio:true,sizeBytes:536870912,sizeEstimated:true}), {name:'1080p', detail:'≈ 512 MB'});
  assert.deepEqual(choiceParts({width:3840,height:2160,hasAudio:true}), {name:'4K', detail:''});
  assert.deepEqual(choiceParts({width:576,height:1024,hasAudio:false,sizeBytes:1048576}), {name:'576p', detail:'1 MB · sem som'});
  assert.deepEqual(choiceParts({hasAudio:true}), {name:'Padrão', detail:''});
});

test('waiting rows say where they stand in the line', () => {
  const running = {id:'a',state:'downloading'};
  const second = {id:'b',state:'queued'}, third = {id:'c',state:'queued'};
  assert.equal(waitingLabel([running,second,third],second),'Próximo');
  assert.equal(waitingLabel([running,second,third],third),'2º na fila');
  // An interrupted download goes first when the line continues.
  const interrupted = {id:'i',state:'interrupted'};
  assert.equal(waitingLabel([interrupted,second],interrupted),'Interrompido');
  assert.equal(waitingLabel([interrupted,second],second),'2º na fila');
  assert.equal(waitingLabel([running],running),'Baixando');
  // Converting names the file that comes out of it.
  const converting = extra => { const task = {id:'x',state:'converting',...extra}; return waitingLabel([task],task); };
  assert.equal(converting({mode:'mp3'}),'Convertendo para MP3');
  assert.equal(converting({mode:'video',container:'gif'}),'Convertendo para GIF');
});

test('the components row sums up what the check found', () => {
  assert.equal(dependencySummary([]),'Aguardando verificação.');
  assert.equal(dependencySummary([{name:'yt-dlp',available:true},{name:'FFmpeg',available:true}]),'Todos disponíveis.');
  assert.equal(dependencySummary([{name:'yt-dlp',available:false},{name:'FFmpeg',available:true}]),'1 indisponível.');
  assert.equal(dependencySummary([{name:'yt-dlp',available:false},{name:'FFmpeg',available:false}]),'2 indisponíveis.');
});

test('quality selection treats a portrait Short as 1080p, without selecting 4K', () => {
  const choices = [
    {optionId:'4k',width:2160,height:3840,hasAudio:true},
    {optionId:'portrait',width:1080,height:1920,hasAudio:true},
    {optionId:'720',width:1280,height:720,hasAudio:true},
  ];
  assert.equal(defaultChoice(choices),'portrait');
  assert.equal(qualityPixels(choices[1]),1080);
  assert.match(choiceLabel(choices[1]),/^1080p/);
});

test('default choice is deterministic and prefers audio at equal resolution', () => {
  assert.equal(defaultChoice([{optionId:'silent',height:1080,hasAudio:false},{optionId:'audio',height:1080,hasAudio:true}]),'audio');
  assert.equal(defaultChoice([{optionId:'2160',height:2160},{optionId:'1440',height:1440}]),'1440');
  assert.equal(defaultChoice([]),'');
});

test('progress is bounded; unknown progress stays indeterminate', () => {
  assert.equal(progressPercent({percent:400}),100);
  assert.equal(progressPercent({percent:-5}),0);
  assert.equal(progressPercent({completedBytes:20,totalBytes:80}),25);
  assert.equal(progressPercent({processedSeconds:30,durationSeconds:60}),50);
  assert.equal(progressPercent({}),null);
  assert.equal(progressPercent({percent:NaN}),null);
});

test('pagination keeps selected option identity and omits duplicates', () => {
  assert.deepEqual(appendChoices([{optionId:'a'}],[{optionId:'a'},{optionId:'b'},{optionId:'b'}]),[{optionId:'a'},{optionId:'b'}]);
});

test('interrupted tasks remain actionable in queue; history is newest first', () => {
  const {queue,history} = partitionTasks([{id:'a',state:'completed'},{id:'b',state:'interrupted'},{id:'c',state:'failed'}]);
  assert.deepEqual(queue.map(t=>t.id),['b']);
  assert.deepEqual(history.map(t=>t.id),['c','a']);
});

test('links reject credential-bearing and script URLs', () => {
  assert.equal(isVideoURL('https://youtube.com/shorts/123'),true);
  assert.equal(isVideoURL('javascript:alert(1)'),false);
  assert.equal(isVideoURL('https://user:secret@example.com/a'),false);
});

test('polling slows when idle or disconnected', () => {
  assert.equal(pollDelay({readiness:'ready',tasks:[]}),8000);
  assert.equal(pollDelay({readiness:'ready',tasks:[{state:'downloading'}]}),1000);
  assert.equal(pollDelay(null,10),30000);
  // While the user follows the Chrome steps, the connection shows up quickly.
  assert.equal(pollDelay({readiness:'ready',tasks:[]},0,true),2000);
  assert.equal(pollDelay({readiness:'ready',tasks:[{state:'downloading'}]},0,true),1000);
  // Preparing ends within seconds, so Baixar unlocks without a visible wait.
  assert.equal(pollDelay({readiness:'preparing',tasks:[]}),250);
});

test('capabilities are provisional while the app prepares', () => {
  const none = {video:false, mp3:false, networkAccess:false};
  assert.equal(capability({readiness:'preparing',capabilities:none},'video'),true);
  assert.equal(capability({readiness:'ready',capabilities:none},'video'),false);
  assert.equal(capability({readiness:'degraded',capabilities:{...none, mp3:true}},'mp3'),true);
  assert.equal(capability({readiness:'degraded',capabilities:none},'networkAccess'),false);
  assert.equal(capability(null,'video'),false);
});

test('the Chrome card appears only for an installed extension that never connected, until dismissed', () => {
  const extension = {folder:'C:\\Dwnl\\extension',connected:false};
  assert.equal(showExtensionCard({extension},false),true);
  assert.equal(showExtensionCard({extension},true),false);
  assert.equal(showExtensionCard({extension:{...extension,connected:true}},false),false);
  assert.equal(showExtensionCard({extension:{...extension,lastSeen:'2026-11-05T19:58:06Z'}},false),false);
  assert.equal(showExtensionCard({},false),false);
  assert.equal(showExtensionCard(null,false),false);
});

test('only a contact in this run reads as connected; an earlier one is dated', () => {
  assert.deepEqual(extensionView({connected:true,lastSeen:'2026-11-08T03:00:00Z'}), {setting:'Conectada.', button:'Ver passos', wait:'Extensão conectada. Já pode baixar pelo Chrome.', connected:true});
  const earlier = extensionView({connected:false,lastSeen:'2026-11-05T19:58:06Z'});
  assert.equal(earlier.setting, `Última conexão em ${new Date('2026-11-05T19:58:06Z').toLocaleDateString('pt-BR')}.`);
  assert.equal(earlier.connected, false);
  assert.equal(earlier.button, 'Conectar');
  assert.match(earlier.wait, /^Aguardando a extensão/);
  assert.equal(extensionView({connected:false}).setting, 'Ainda não conectada.');
  assert.equal(extensionView({connected:false,lastSeen:'not a date'}).setting, 'Ainda não conectada.');
});

test('quality labels name the resolution and size, never codecs or containers', () => {
  assert.equal(choiceLabel({width:3840,height:2160,hasAudio:true,videoCodec:'av01.0.13M.08',container:'mp4'}),'4K');
  assert.equal(choiceLabel({width:1920,height:1080,hasAudio:true,sizeBytes:268435456}),'1080p Full HD · 256 MB');
  assert.equal(choiceLabel({width:1280,height:720,hasAudio:true,sizeBytes:1048576,sizeEstimated:true}),'720p HD · ≈ 1 MB');
  assert.equal(choiceLabel({width:576,height:1024,hasAudio:false}),'576p · sem som');
  assert.equal(qualityName({}),'Qualidade padrão');
  // Named like the engine groups them: a widescreen crop and 16:10 are 1080p.
  assert.equal(qualityName({width:1920,height:800}),'1080p Full HD');
  assert.equal(qualityName({width:1920,height:1200}),'1080p Full HD');
  assert.equal(qualityName({height:720}),'720p HD');
});

test('durations read like a player clock', () => {
  assert.equal(clock(634.5),'10:34');
  assert.equal(clock(5),'0:05');
  assert.equal(clock(3725),'1:02:05');
  assert.equal(clock(undefined),'');
});

test('only tasks seen unfinished count as newly completed', () => {
  const seen = new Map([['a','downloading'],['b','completed'],['c','saving']]);
  const tasks = [{id:'a',state:'completed'},{id:'b',state:'completed'},{id:'c',state:'failed'},{id:'d',state:'completed'}];
  assert.deepEqual(newlyCompleted(seen,tasks).map(t=>t.id),['a']);
});

test('a task that ends in any way gets a new icon; only a completed one gets a toast', () => {
  const seen = new Map([['a','downloading'],['b','saving'],['c','queued'],['d','completed']]);
  const tasks = [{id:'a',state:'completed'},{id:'b',state:'failed'},{id:'c',state:'downloading'},{id:'d',state:'completed'},{id:'e',state:'canceled'}];
  assert.deepEqual(newlyFinished(seen,tasks).map(t=>t.id),['a','b']);
  assert.deepEqual(newlyCompleted(seen,tasks).map(t=>t.id),['a']);
});

test('the list layout changes when rows arrive, leave or change state, not with progress', () => {
  const running = {id:'a',state:'downloading',progress:{completedBytes:10}};
  const base = {tasks:[{id:'old',state:'completed'},running]};
  const layout = listLayout(base,'queue');
  assert.equal(listLayout({tasks:[base.tasks[0],{...running,progress:{completedBytes:99}}]},'queue'),layout);
  assert.notEqual(listLayout({tasks:[...base.tasks,{id:'b',state:'queued'}]},'queue'),layout);
  assert.notEqual(listLayout({tasks:[base.tasks[0],{...running,state:'failed',error:'x'}]},'queue'),layout);
  assert.notEqual(listLayout({tasks:[running]},'queue'),layout);
  assert.notEqual(listLayout({...base,paused:true},'queue'),layout);
  assert.notEqual(listLayout(base,'history'),layout);
  // History shows finished rows only, so a queued arrival leaves it in place.
  assert.equal(listLayout({tasks:[...base.tasks,{id:'b',state:'queued'}]},'history'),listLayout(base,'history'));
});

test('desktop uses native state, explicit quality, guards double clicks and escapes titles', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window;
  globalThis.document = window.document;
  const snapshot = {version:'test',readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},dependencies:[],destination:{destinationId:'dest',label:'Downloads'},paused:false,tasks:[]};
  const calls = [];
  let completeEnqueue;
  const analysis = {analysisId:'analysis',sourceUrl:'https://youtube.com/shorts/123',items:[{itemId:'item',title:'<img src=x onerror=alert(1)>',hasAudio:true,videoChoices:[{optionId:'4k',width:2160,height:3840,hasAudio:true},{optionId:'short',width:1080,height:1920,hasAudio:true}],formatsCursor:'page2'}]};
  window.go = {main:{App:{Call:async(method,serialized) => {
    const payload = JSON.parse(serialized);
    calls.push({method,payload});
    if (method === 'snapshot') return snapshot;
    if (method === 'analyze') return analysis;
    if (method === 'listFormats') return {choices:[{optionId:'720',width:1280,height:720,hasAudio:true}]};
    if (method === 'enqueue') return new Promise(resolve => { completeEnqueue=resolve; });
    throw new Error('Unexpected method '+method);
  }}}};
  const settle = async () => { for (let i=0;i<5;i++) await new Promise(resolve=>setTimeout(resolve,0)); };
  try {
    await import('./app.js?test='+Date.now());
    await settle();
    const $ = id => window.document.getElementById(id);
    assert.equal($('analyze-button').disabled,false);
    assert.equal($('enqueue-button').hidden,true,'Baixar waits for a video');
    $('source-url').value='https://youtube.com/shorts/123';
    $('analyze-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await settle();
    // Every quality is a visible chip; the Short's 1080p is picked, not 4K.
    assert.deepEqual([...$('quality-field').querySelectorAll('input[name="quality"]')].map(input => input.value),['4k','short']);
    assert.equal(checked(window,'quality'),'short');
    assert.equal($('enqueue-button').hidden,false);
    assert.equal($('media-title').textContent,'<img src=x onerror=alert(1)>');
    assert.equal(window.document.querySelector('img'),null);
    $('more-formats').click();
    await settle();
    assert.equal(checked(window,'quality'),'short');
    assert.equal($('quality-field').querySelectorAll('input[name="quality"]').length,3);
    $('enqueue-button').click();
    $('enqueue-button').click();
    await settle();
    assert.equal(calls.filter(c=>c.method==='enqueue').length,1);
    const queued = calls.find(c=>c.method==='enqueue').payload;
    assert.equal(queued.videoOptionId,'short');
    assert.equal(queued.destinationId,'dest');
    assert.match(queued.requestId,/^[a-f0-9-]{36}$/);
    snapshot.tasks = [{id:'task1',title:'Safe title',url:analysis.sourceUrl,state:'queued',mode:'video'}];
    snapshot.legacyHistory = [{hostSessionId:'old',jobId:'old-job',state:'completed',completedFile:{path:'C:/Downloads/old-video.mp4',format:'mp4',sizeBytes:1234}}];
    completeEnqueue({id:'task1'});
    await settle();
    assert.equal($('selection').hidden,true);
    assert.equal($('queue-count').textContent,'1');
    assert.match($('task-list').textContent,/Safe title/);
    snapshot.tasks = [{id:'task1',title:'Safe title',url:analysis.sourceUrl,state:'completed',mode:'video',completedFile:{path:'C:/Downloads/Safe title.mp4',format:'mp4',sizeBytes:2048}}];
    window.document.dispatchEvent(new window.Event('visibilitychange'));
    await settle();
    // Finished downloads stay in the Downloads view, with the folder shortcut.
    assert.equal($('task-list').children.length,0);
    assert.equal($('recent-section').hidden,false);
    assert.ok($('recent-list').querySelector('button[data-action="openFolder"][data-id="task1"]'));
    assert.equal($('toast').hidden,false);
    assert.equal($('toast-title').textContent,'Safe title');
    $('nav-history').click();
    assert.equal($('composer').hidden,true);
    assert.equal($('empty-state').hidden,true);
    assert.equal($('legacy-section').hidden,false);
    assert.match($('legacy-list').textContent,/old-video.mp4/);
    assert.equal($('legacy-list').querySelectorAll('button').length,0);
    assert.equal($('nav-history').getAttribute('aria-current'),'page');
  } finally {
    window.dispatchEvent(new window.Event('beforeunload'));
    await window.happyDOM.abort();
    delete globalThis.document; delete globalThis.window;
  }
});

test('late analysis results do not replace a link edited while analysis was running', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  let finishAnalysis;
  window.go={main:{App:{Call:async(method) => {
    if(method==='snapshot')return {readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},destination:{destinationId:'d'},tasks:[]};
    if(method==='analyze')return new Promise(resolve=>{finishAnalysis=resolve;});
  }}}};
  const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  try {
    await import('./app.js?stale='+Date.now()); await settle();
    const $=id=>window.document.getElementById(id);
    $('source-url').value='https://youtube.com/shorts/first';
    $('analyze-form').dispatchEvent(new window.Event('submit',{cancelable:true})); await settle();
    $('source-url').value='https://youtube.com/shorts/second';
    $('source-url').dispatchEvent(new window.Event('input'));
    finishAnalysis({analysisId:'old',sourceUrl:'https://youtube.com/shorts/first',items:[{itemId:'i',title:'Old result',videoChoices:[]}]});
    await settle();
    assert.equal($('selection').hidden,true);
    assert.equal($('source-url').value,'https://youtube.com/shorts/second');
    assert.equal($('analyze-button').disabled,false);
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document;delete globalThis.window;
  }
});

test('the Chrome steps open the extensions page and notice the connection', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  const folder = 'C:\\Users\\Ana\\AppData\\Local\\Dwnl\\extension';
  const snapshot = {readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},destination:{destinationId:'d'},tasks:[],extension:{folder,connected:false}};
  const opened = []; let copied = '';
  window.go={main:{App:{
    Call:async method => { if(method==='snapshot')return snapshot; throw new Error('Unexpected method '+method); },
    OpenChrome:async () => { opened.push('chrome'); },
    OpenExtensionFolder:async () => { opened.push('folder'); },
  }}};
  window.runtime={ClipboardSetText:async text => { copied = text; return true; }};
  const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  try {
    await import('./app.js?extension='+Date.now()); await settle();
    const $=id=>window.document.getElementById(id);
    assert.equal($('extension-card').hidden,false);
    $('extension-connect').click(); await settle();
    assert.equal($('extension-dialog').open,true);
    assert.equal($('extension-folder').textContent,folder);
    $('extension-open-chrome').click(); await settle();
    $('extension-open-folder').click(); await settle();
    assert.deepEqual(opened,['chrome','folder']);
    // Chrome ignores chrome:// on its command line, so the address is copied instead.
    $('extension-copy-address').click(); await settle();
    assert.equal(copied,'chrome://extensions');
    $('extension-copy').click(); await settle();
    assert.equal(copied,folder);
    assert.equal($('extension-copy').textContent,'Copiado');
    assert.equal($('extension-copy-address').textContent,'Copiar');
    assert.match($('extension-wait').textContent,/Aguardando/);
    snapshot.extension = {folder,connected:true};
    window.document.dispatchEvent(new window.Event('visibilitychange')); await settle();
    assert.match($('extension-wait').textContent,/conectada/);
    assert.equal($('extension-card').hidden,true);
    assert.match($('extension-setting-status').textContent,/Conectada/);
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document;delete globalThis.window;
  }
});

test('dismissing the Chrome card keeps it closed on the next start', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  window.go={main:{App:{Call:async method => {
    if(method==='snapshot')return {readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},destination:{destinationId:'d'},tasks:[],extension:{folder:'C:\\Dwnl\\extension',connected:false}};
  }}}};
  const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  try {
    await import('./app.js?dismiss='+Date.now()); await settle();
    const $=id=>window.document.getElementById(id);
    $('extension-dismiss').click(); await settle();
    assert.equal($('extension-card').hidden,true);
    assert.equal(window.localStorage.getItem('dwnl.extensionCardDismissed'),'1');
    // Settings still offer the steps, so the card is never the only way in.
    assert.equal($('extension-setting').hidden,false);
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document;delete globalThis.window;
  }
});

test('history rows describe their buttons, confirm removal and rename the video', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  const done = {id:'done',title:'Aula 1',url:'https://youtube.com/watch?v=1',state:'completed',mode:'video',completedFile:{path:'C:\\Downloads\\Aula 1.mp4',format:'mp4',sizeBytes:2048}};
  const failed = {id:'failed',title:'Falhou',url:'https://youtube.com/watch?v=2',state:'failed',mode:'video',error:'Sem rede'};
  const snapshot = {readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},destination:{destinationId:'d'},tasks:[failed,done]};
  const calls = [];
  window.go={main:{App:{Call:async(method,serialized) => {
    const payload = JSON.parse(serialized);
    if (method === 'snapshot') return snapshot;
    calls.push({method,payload});
    if (method === 'renameTask' && payload.title === 'Repetido') throw new Error('Já existe um arquivo com esse nome na pasta. Escolha outro nome.');
    if (method === 'renameTask') { done.title = payload.title; return done; }
    if (method === 'archiveHistory') { snapshot.tasks = snapshot.tasks.filter(task => task.id !== payload.id); return {archived:1}; }
    throw new Error('Unexpected method '+method);
  }}}};
  const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  try {
    await import('./app.js?history='+Date.now()); await settle();
    const $=id=>window.document.getElementById(id);
    $('nav-history').click();
    const row = id => $('task-list').querySelector('article[data-id="'+id+'"]');
    const buttons = id => [...row(id).querySelectorAll('.task-actions button')];
    // The folder is the worded action; every icon names its action for the
    // hover tip and for screen readers.
    const name = b => b.getAttribute('aria-label') ?? b.textContent;
    assert.deepEqual(buttons('done').map(b => [b.dataset.action, name(b)]), [
      ['openFolder','Mostrar na pasta'],
      ['openFile','Abrir o vídeo'],
      ['rename','Renomear o vídeo'],
      ['remove','Apagar do histórico'],
    ]);
    for (const b of buttons('done').slice(1)) assert.equal(b.dataset.tip, b.getAttribute('aria-label'));
    assert.deepEqual(buttons('failed').map(b => b.dataset.action), ['retry','remove']);
    assert.equal($('page-title').textContent,'Histórico');
    assert.equal($('history-count').textContent,'2 itens');
    assert.equal($('archive-history').hidden,false);

    buttons('done')[3].click(); await settle();
    assert.equal($('remove-dialog').open,true);
    assert.match($('remove-description').textContent,/Aula 1/);
    assert.match($('remove-description').textContent,/continua na pasta/);
    assert.equal($('remove-confirm').textContent,'Apagar do histórico');
    assert.equal($('remove-cancel').textContent,'Cancelar');
    $('remove-cancel').click(); await settle();
    assert.equal($('remove-dialog').open,false);
    assert.equal(calls.length,0);

    buttons('done')[2].click(); await settle();
    assert.equal($('rename-dialog').open,true);
    assert.equal($('rename-input').value,'Aula 1');
    $('rename-input').value = 'Repetido';
    $('rename-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})); await settle();
    assert.equal($('rename-dialog').open,true);
    assert.match($('rename-error').textContent,/Já existe/);
    $('rename-input').value = '  Aula 1 revisada  ';
    $('rename-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})); await settle();
    assert.deepEqual(calls.at(-1),{method:'renameTask',payload:{id:'done',title:'Aula 1 revisada'}});
    assert.equal($('rename-dialog').open,false);
    assert.match(row('done').textContent,/Aula 1 revisada/);

    buttons('failed')[1].click(); await settle();
    assert.doesNotMatch($('remove-description').textContent,/continua na pasta/);
    $('remove-confirm').click(); await settle();
    assert.deepEqual(calls.at(-1),{method:'archiveHistory',payload:{id:'failed'}});
    assert.equal($('remove-dialog').open,false);
    assert.equal(row('failed'),null);
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document;delete globalThis.window;
  }
});

test('only failed or canceled downloads with a link offer to download again', () => {
  const url = 'https://youtube.com/watch?v=1';
  assert.equal(retryLabel({state:'failed',url}),'Tentar de novo');
  assert.equal(retryLabel({state:'canceled',url}),'Baixar de novo');
  for (const state of ['completed','queued','downloading','interrupted']) assert.equal(retryLabel({state,url}),'');
  assert.equal(retryLabel({state:'failed',url:''}),'');
  assert.equal(retryLabel({state:'failed',url:'file:///C:/x.mp4'}),'');
  assert.equal(retryLabel(undefined),'');
});

test('trying a failed MP3 again brings its link back and keeps the format', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  const failed = {id:'failed',title:'Podcast',url:'https://youtube.com/watch?v=pod',state:'failed',mode:'mp3',bitrateKbps:320,error:'Sem rede'};
  const canceled = {id:'canceled',title:'Clipe',url:'https://x.com/a/status/1',state:'canceled',mode:'video'};
  const snapshot = {readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},destination:{destinationId:'d'},tasks:[canceled,failed]};
  const analyzed = [];
  window.go={main:{App:{Call:async(method,serialized) => {
    if (method === 'snapshot') return snapshot;
    if (method === 'analyze') { const {url} = JSON.parse(serialized); analyzed.push(url); return {analysisId:'a',sourceUrl:url,items:[{itemId:'i',title:'Podcast',hasAudio:true,videoChoices:[{optionId:'v',width:1280,height:720,hasAudio:true}]}]}; }
    throw new Error('Unexpected method '+method);
  }}}};
  const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  try {
    await import('./app.js?retry='+Date.now()); await settle();
    const $=id=>window.document.getElementById(id);
    $('nav-history').click();
    const retry = id => $('task-list').querySelector('article[data-id="'+id+'"] button[data-action="retry"]');
    assert.equal(retry('canceled').textContent,'Baixar de novo');
    assert.equal(retry('failed').textContent,'Tentar de novo');
    retry('failed').click(); await settle();
    // Back on Downloads with the link in the field and a fresh analysis.
    assert.equal($('composer').hidden,false);
    assert.equal($('nav-queue').getAttribute('aria-current'),'page');
    assert.equal($('source-url').value,failed.url);
    assert.deepEqual(analyzed,[failed.url]);
    assert.equal($('selection').hidden,false);
    assert.equal($('mode-mp3').checked,true);
    assert.equal(checked(window,'bitrate'),'320');
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document;delete globalThis.window;
  }
});

// Regression: a link pasted while the app prepared waited for the whole
// dependency check before the search started.
test('a link pasted while the app prepares is searched at once and Baixar opens when ready', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  let readiness = 'preparing';
  const analyzed = [];
  window.go={main:{App:{Call:async(method,serialized) => {
    if (method === 'snapshot') return {readiness,capabilities:{video:readiness === 'ready',mp3:readiness === 'ready',networkAccess:readiness === 'ready'},destination:{destinationId:'d'},tasks:[]};
    if (method === 'analyze') { const {url} = JSON.parse(serialized); analyzed.push(url); return {analysisId:'a',sourceUrl:url,items:[{itemId:'i',title:'Clipe',hasAudio:true,videoChoices:[{optionId:'v',width:1080,height:1920,hasAudio:true}]}]}; }
    throw new Error('Unexpected method '+method);
  }}}};
  const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  try {
    await import('./app.js?preparing='+Date.now()); await settle();
    const $=id=>window.document.getElementById(id);
    assert.equal($('analyze-button').disabled,false);
    $('source-url').value='https://youtube.com/shorts/early';
    $('source-url').dispatchEvent(new window.Event('paste')); await settle();
    assert.deepEqual(analyzed,['https://youtube.com/shorts/early']);
    // Unknown capabilities are not missing ones: the video stays selected.
    assert.equal($('selection').hidden,false);
    assert.equal($('mode-video').checked,true);
    assert.equal($('enqueue-button').disabled,true);
    assert.match($('format-hint').textContent,/Preparando/);
    readiness = 'ready';
    for (let i = 0; i < 100 && $('enqueue-button').disabled; i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal($('enqueue-button').disabled,false);
    assert.equal($('format-hint').textContent,'');
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document;delete globalThis.window;
  }
});

test('a link pasted while another is being analyzed is analyzed next', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  const analyzed = []; const pending = [];
  window.go={main:{App:{Call:async(method,serialized) => {
    if(method==='snapshot')return {readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},destination:{destinationId:'d'},tasks:[]};
    if(method==='analyze'){analyzed.push(JSON.parse(serialized).url);return new Promise(resolve=>pending.push(resolve));}
  }}}};
  const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  try {
    await import('./app.js?paste='+Date.now()); await settle();
    const $=id=>window.document.getElementById(id);
    $('source-url').value='https://youtube.com/shorts/first';
    $('source-url').dispatchEvent(new window.Event('paste')); await settle();
    $('source-url').value='https://youtube.com/shorts/second';
    $('source-url').dispatchEvent(new window.Event('input'));
    $('source-url').dispatchEvent(new window.Event('paste')); await settle();
    assert.deepEqual(analyzed,['https://youtube.com/shorts/first']);
    pending[0]({analysisId:'old',sourceUrl:'https://youtube.com/shorts/first',items:[{itemId:'i',title:'Old',videoChoices:[]}]});
    await settle();
    assert.deepEqual(analyzed,['https://youtube.com/shorts/first','https://youtube.com/shorts/second']);
    // Settle the call so its 120 s timeout does not keep the runner alive.
    pending[1]({analysisId:'new',sourceUrl:'https://youtube.com/shorts/second',items:[{itemId:'i',title:'New',videoChoices:[]}]});
    await settle();
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document;delete globalThis.window;
  }
});

test('the update row offers to install only a newer version this app can install', () => {
  assert.deepEqual(updateView(null), {status:'Confira se há uma versão nova no GitHub.', action:'check', notes:false});
  assert.deepEqual(updateView({current:'0.3.0', latest:'0.3.0', available:false}), {status:'Você está na versão mais recente (0.3.0).', action:'check', notes:false});
  assert.deepEqual(updateView({current:'0.3.0', latest:'0.4.0', available:true, canInstall:true}), {status:'Dwnl 0.4.0 disponível.', action:'install', notes:true});
  const blocked = updateView({current:'0.3.0', latest:'0.4.0', available:true, canInstall:false, blocked:'Atualização automática indisponível nesta execução de teste.'});
  assert.equal(blocked.action, 'check');
  assert.equal(blocked.status, 'Dwnl 0.4.0 disponível. Atualização automática indisponível nesta execução de teste.');
  assert.equal(downloadInProgress({tasks:[{state:'queued'},{state:'completed'}]}), false);
  assert.equal(downloadInProgress({tasks:[{state:'queued'},{state:'downloading'}]}), true);
  assert.equal(downloadInProgress(undefined), false);
});

test('updating checks GitHub on click, warns about a running download and installs the found version', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  const installed = [];
  let checks = 0;
  window.go = {main:{App:{
    Call:async method => {
      if (method === 'snapshot') return {version:'0.3.0',readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},destination:{destinationId:'d'},tasks:[{id:'t',state:'downloading',title:'Clip'}]};
      throw new Error('Unexpected method '+method);
    },
    CheckForUpdate:async () => { checks++; return {current:'0.3.0',latest:'0.4.0',available:true,canInstall:true,page:'https://github.com/buddhadaiki/Dwnl/releases/tag/v0.4.0'}; },
    InstallUpdate:async version => { installed.push(version); },
  }}};
  const settle = async () => { for (let i=0;i<5;i++) await new Promise(resolve=>setTimeout(resolve,0)); };
  try {
    await import('./app.js?update='+Date.now()); await settle();
    const $ = id => window.document.getElementById(id);
    assert.equal(checks, 0, 'GitHub is not contacted before the click');
    assert.equal($('update-button').textContent, 'Buscar atualizações');
    $('update-button').click(); await settle();
    assert.equal(checks, 1);
    assert.equal($('update-status').textContent, 'Dwnl 0.4.0 disponível.');
    assert.equal($('update-notes').hidden, false);
    assert.equal($('update-button').textContent, 'Atualizar');
    $('update-button').click(); await settle();
    assert.equal(checks, 1, 'Atualizar does not check again');
    assert.equal($('update-dialog').open, true);
    assert.equal($('update-title').textContent, 'Atualizar para o Dwnl 0.4.0?');
    assert.equal($('update-busy').hidden, false, 'the running download is mentioned');
    assert.deepEqual(installed, []);
    $('update-confirm').click(); await settle();
    assert.deepEqual(installed, ['0.4.0']);
    assert.equal($('update-confirm').disabled, true);
    assert.equal($('update-confirm').textContent, 'Abrindo o instalador…');
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document; delete globalThis.window;
  }
});

test('the sidebar leads to Downloads, Histórico and Configurações, and the line shows who runs now', async () => {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  const MB = 1048576;
  const snapshot = {version:'0.5.0',readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true},destination:{destinationId:'d',label:'C:\\Downloads\\Dwnl'},startAtLogin:true,
    dependencies:[{name:'yt-dlp',available:true,version:'1'},{name:'FFmpeg',available:false}],
    extension:{folder:'C:\\Dwnl\\extension',connected:false},
    tasks:[{id:'run',title:'Agora',state:'downloading',mode:'video',progress:{completedBytes:62*MB,totalBytes:100*MB}},{id:'next',title:'Depois',state:'queued',mode:'mp3'},{id:'last',title:'Por último',state:'queued',mode:'video'}]};
  const calls = [];
  window.go={main:{App:{Call:async(method,serialized) => {
    if (method === 'snapshot') return snapshot;
    calls.push({method,payload:JSON.parse(serialized)});
    return {};
  }}}};
  const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  try {
    await import('./app.js?sidebar='+Date.now()); await settle();
    const $=id=>window.document.getElementById(id);
    const row = id => $('task-list').querySelector('article[data-id="'+id+'"]');
    assert.match($('service-label').textContent,/Pronto/);
    assert.equal($('nav-version').textContent,'Dwnl 0.5.0');
    assert.equal($('page-title').textContent,'Downloads');
    // The running download leads with its percentage and a worded Cancelar.
    assert.ok(row('run').classList.contains('active'));
    assert.equal(row('run').querySelector('.task-percent').textContent,'62%');
    assert.equal(row('run').querySelector('button[data-action="cancel"]').textContent,'Cancelar');
    // Waiting rows say their place and cancel with a named icon.
    assert.match(row('next').querySelector('.task-meta').textContent,/Próximo/);
    assert.match(row('last').querySelector('.task-meta').textContent,/2º na fila/);
    assert.equal(row('next').querySelector('button[data-action="cancel"]').getAttribute('aria-label'),'Cancelar');
    assert.equal(row('next').querySelector('.task-percent').hidden,true);

    // The extension's place in the sidebar opens its steps.
    assert.equal($('nav-extension').hidden,false);
    assert.match($('nav-extension').title,/não conectada/);
    $('nav-extension').click(); await settle();
    assert.equal($('extension-dialog').open,true);
    $('extension-dialog').close();

    $('nav-settings').click(); await settle();
    assert.equal($('nav-settings').getAttribute('aria-current'),'page');
    assert.equal($('nav-queue').getAttribute('aria-current'),null);
    assert.equal($('page-title').textContent,'Configurações');
    assert.equal($('settings-page').hidden,false);
    assert.equal($('composer').hidden,true);
    assert.equal($('transfers').hidden,true);
    assert.equal($('settings-destination-label').textContent,'C:\\Downloads\\Dwnl');
    assert.equal($('dependency-summary').textContent,'1 indisponível.');
    $('settings-destination-button').click(); await settle();
    assert.deepEqual(calls.at(-1),{method:'chooseDestination',payload:{}});

    $('nav-queue').click(); await settle();
    assert.equal($('settings-page').hidden,true);
    assert.equal($('composer').hidden,false);
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document;delete globalThis.window;
  }
});

const jpeg = 'data:image/jpeg;base64,AAAA';
const photoItem = (n, extra = {}) => ({itemId:'item-'+n, title:'Praia #'+n, hasAudio:false, videoChoices:[{optionId:'photo-'+n,container:'jpg',width:1080,height:1350,hasAudio:false}], ...extra});
const videoItem = (n, ...heights) => ({itemId:'item-'+n, title:'Praia #'+n, hasAudio:true, durationSeconds:14, videoChoices:heights.map(height => ({optionId:height+'-'+n,container:'mp4',width:height*16/9,height,hasAudio:true}))});
const gifItem = n => ({itemId:'item-'+n, title:'Praia #'+n, hasAudio:false, videoChoices:[{optionId:'small-'+n,container:'mp4',width:320,height:180,hasAudio:false},{optionId:'mp4-'+n,container:'mp4',width:640,height:360,hasAudio:false},{optionId:'gif-'+n,container:'gif',width:640,height:360,hasAudio:false}]});
const soundItem = (n, extra = {hasAudio:true}) => ({itemId:'item-'+n, title:'Praia #'+n, videoChoices:[], ...extra});
const lostItem = n => ({itemId:'item-'+n, title:'Praia #'+n, hasAudio:false, videoChoices:[]});

test('an item is told by what it can be saved as', () => {
  assert.equal(itemKind(photoItem(1)),'photo');
  assert.equal(itemKind(photoItem(1,{videoChoices:[{optionId:'p',container:'png'}]})),'photo');
  assert.equal(itemKind(gifItem(1)),'gif');
  assert.equal(itemKind(videoItem(1,1080)),'video');
  assert.equal(itemKind(soundItem(1)),'audio');
  assert.equal(itemKind(soundItem(1,{audioUnknown:true})),'audio');
  // Choices without a container come from an app older than photos.
  assert.equal(itemKind({videoChoices:[{optionId:'v',height:720}]}),'video');
  assert.equal(itemKind(lostItem(1)),'video');
});

test('a tile names the item, its place in the post and what it saves', () => {
  assert.deepEqual([photoItem(1),videoItem(2,1440,1080,720),gifItem(3),soundItem(4),lostItem(5)].map((item,index) => [itemLabel(item,index+1),itemDetail(item)]), [
    ['Foto 1','1080 × 1350'],
    ['Vídeo 2','1080p'],
    ['GIF 3','360p'],
    ['Som','MP3'],
    ['Vídeo 5','Indisponível'],
  ]);
  assert.equal(itemDetail(photoItem(1,{videoChoices:[{optionId:'p',container:'png'}]})),'PNG');
  assert.equal(itemDetail({hasAudio:false,videoChoices:[{optionId:'m',container:'mp4'},{optionId:'g',container:'gif'}]}),'MP4');
});

test('a photo chip shows its size and a GIF post tells its two files apart', () => {
  assert.deepEqual(choiceParts({container:'jpg',width:1080,height:1350}),{name:'1080 × 1350',detail:'JPG'});
  assert.deepEqual(choiceParts({container:'png'}),{name:'PNG',detail:''});
  assert.deepEqual(choiceParts({container:'gif',width:640,height:360}),{name:'GIF',detail:'Arquivo .gif'});
  assert.deepEqual(choiceParts({container:'mp4',width:640,height:360,hasAudio:false,sizeBytes:1048576},'gif'),{name:'360p',detail:'MP4 · 1 MB'});
  assert.equal(choiceLabel({container:'jpg',width:1080,height:1350}),'1080 × 1350 · JPG');
  assert.equal(choiceLabel({container:'gif'}),'GIF · Arquivo .gif');
});

test('sending several items picks one file for each ticked item that has one', () => {
  const large = photoItem(1,{videoChoices:[{optionId:'large',container:'jpg',width:3024,height:4032},{optionId:'other',container:'jpg',width:1080,height:1440}]});
  const items = [large,photoItem(2),videoItem(3,2160,1080,720),videoItem(4,2160,1440),gifItem(5),soundItem(6),lostItem(7)];
  assert.deepEqual(postSelection(items,new Set(items.map(item => item.itemId)),192), [
    {itemId:'item-1',mode:'video',videoOptionId:'large'},
    {itemId:'item-2',mode:'video',videoOptionId:'photo-2'},
    {itemId:'item-3',mode:'video',videoOptionId:'1080-3'},
    {itemId:'item-4',mode:'video',videoOptionId:'1440-4'},
    {itemId:'item-5',mode:'video',videoOptionId:'mp4-5'},
    {itemId:'item-6',mode:'mp3',bitrateKbps:192},
  ]);
  assert.deepEqual(postSelection(items,new Set(['item-6','item-2']),128), [
    {itemId:'item-2',mode:'video',videoOptionId:'photo-2'},
    {itemId:'item-6',mode:'mp3',bitrateKbps:128},
  ],'post order, whatever the order of the clicks');
  assert.deepEqual(postSelection(items,new Set(),192),[]);
});

test('the summary names only the kinds that are ticked', () => {
  const items = [photoItem(1),photoItem(2),videoItem(3,1080),videoItem(4,720),gifItem(5),soundItem(6)];
  const summary = (...ids) => pickSummary(items,new Set(ids.map(n => 'item-'+n)));
  assert.equal(summary(1,2,3,4),'Fotos no tamanho original e vídeos em MP4 até 1080p.');
  assert.equal(summary(1,2,3),'Fotos no tamanho original e vídeo em MP4 até 1080p.');
  assert.equal(summary(1,2),'Fotos no tamanho original.');
  assert.equal(summary(3,4),'Vídeos em MP4 até 1080p.');
  assert.equal(summary(1,3,5,6),'Foto no tamanho original, vídeo em MP4 até 1080p, GIF em MP4 e som em MP3.');
  assert.equal(summary(),'');
  // Nothing at 1080p or below: the promise would be false.
  assert.equal(pickSummary([videoItem(1,2160),videoItem(2,1080)],new Set(['item-1','item-2'])),'Vídeos em MP4.');
});

test('the download button says what it sends', () => {
  const items = [photoItem(1),videoItem(2,1080),lostItem(3)];
  assert.equal(enqueueLabel(items,new Set(['item-1','item-2'])),'Baixar selecionados (2)');
  assert.equal(enqueueLabel(items,new Set(['item-1','item-3'])),'Baixar foto');
  assert.equal(enqueueLabel(items,new Set(['item-2'])),'Baixar');
  assert.equal(enqueueLabel(items,new Set()),'Baixar');
});

test('only a JPEG data URI reaches an image', () => {
  assert.equal(thumbnailSource({thumbnail:jpeg}),jpeg);
  for (const thumbnail of [undefined,'',42,'https://example.com/a.jpg','data:image/svg+xml;base64,AAAA','javascript:alert(1)',' '+jpeg]) assert.equal(thumbnailSource({thumbnail}),'');
});

test('a post is named once, without the number its first item carries', () => {
  assert.equal(postTitle([photoItem(1),photoItem(2)]),'Praia');
  assert.equal(postTitle([{title:'Foto de ana'},{title:'Foto de ana #2'}]),'Foto de ana');
  assert.equal(postTitle([{title:'Top #10'},{title:'Outro'}]),'Top #10');
  assert.equal(postTitle([{title:''},{title:''}]),'Post sem título');
});

test('a row is told by its file: format, icon and words', () => {
  const words = task => { const view = taskView(task); return [view.icon,view.format,view.the,view.name]; };
  assert.deepEqual(words({mode:'video',container:'png'}),['photo','PNG','a foto','foto']);
  // The saved file wins: a photo served as PNG may be a JPEG.
  assert.deepEqual(words({mode:'video',container:'png',completedFile:{format:'jpg'}}),['photo','JPG','a foto','foto']);
  assert.deepEqual(words({mode:'video',container:'gif'}),['gif','GIF','o GIF','GIF']);
  assert.deepEqual(words({mode:'mp3'}),['mp3','MP3','o áudio','áudio']);
  assert.deepEqual(words({mode:'mp3',postId:'p'}),['mp3','MP3','o som','som']);
  assert.deepEqual(words({mode:'video',completedFile:{format:'mp4'}}),['video','MP4','o vídeo','vídeo']);
  assert.deepEqual(words({mode:'video'}),['video','MP4','o vídeo','vídeo']);
});

test('canceling a post takes the waiting items first, so the next one never starts', () => {
  const tasks = [
    {id:'done',postId:'p',state:'completed'},{id:'run',postId:'p',state:'downloading'},{id:'a',postId:'p',state:'queued'},
    {id:'other',state:'queued'},{id:'b',postId:'p',state:'interrupted'},{id:'last',postId:'q',state:'queued'},{id:'gone',postId:'q',state:'canceling'},
  ];
  assert.deepEqual(postPending(tasks,'p').map(task => task.id),['a','b','run']);
  assert.deepEqual(postPending(tasks,'q').map(task => task.id),['last']);
  assert.deepEqual(postPending(tasks,undefined),[]);
});

test('trying a post again takes every item it still owes', () => {
  const url = 'https://x.com/a/status/1';
  const task = (position,state,postId='p',extra={}) => ({id:postId+position,url,position,state,postId,...extra});
  const tasks = [task(1,'completed'),task(2,'failed'),task(3,'canceled'),task(4,'failed'),task(5,'queued')];
  assert.deepEqual([...retryPositions(tasks,tasks[1])].sort(),[2,3,4],'item 5 is still in the queue');
  // A later attempt already brought item 4; asking for it again still works.
  const later = [...tasks,task(4,'completed','p2')];
  assert.deepEqual([...retryPositions(later,later[1])].sort(),[2,3]);
  assert.deepEqual([...retryPositions(later,later[3])].sort(),[2,3,4]);
  // A place counts only among searches that found as many items.
  const resent = [task(2,'completed','p1',{postItems:5}),task(2,'failed','p2',{postItems:4}),task(3,'failed','p2',{postItems:4})];
  assert.deepEqual([...retryPositions(resent,resent[2])].sort(),[2,3]);
  // One item sent alone has a place in the post but no post of tasks.
  assert.deepEqual([...retryPositions([task(2,'failed',undefined)],task(2,'failed',undefined))],[2]);
  assert.equal(retryPositions(tasks,{url,state:'failed'}),null);
  // The sound of a video, saved on its own, is not the video.
  const sound = task(2,'completed',undefined,{mode:'mp3'}), video = task(2,'failed','p',{mode:'video'}), photo = task(3,'failed','p',{mode:'video',container:'jpg'});
  assert.deepEqual([...retryPositions([sound,video,photo],photo)].sort(),[2,3]);
});

test('a long title never hides which item of the post a row is', () => {
  assert.deepEqual(titleParts({title:'Praia bem comprida #12',position:12}),['Praia bem comprida',' #12']);
  assert.deepEqual(titleParts({title:'Praia (som)',position:3}),['Praia',' (som)']);
  assert.deepEqual(titleParts({title:'Praia',position:1}),['Praia','']);
  // Outside a post the number belongs to the author's title.
  assert.deepEqual(titleParts({title:'Aula #12'}),['Aula #12','']);
});

test('a post is announced once, when its last item ends, with what was saved', () => {
  const task = (id,state,postId='p') => ({id,state,postId,title:'Praia #'+id});
  const seen = new Map([['1','completed'],['2','downloading'],['3','queued']]);
  assert.equal(completionToast(seen,[task('1','completed'),task('2','completed'),task('3','queued')]),null);
  assert.deepEqual(completionToast(seen,[task('1','completed'),task('2','completed'),task('3','completed')]),{id:'3',text:'3 itens salvos'});
  // The last item failing still ends the post; the folder opens at a saved one.
  assert.deepEqual(completionToast(seen,[task('1','completed'),task('2','completed'),task('3','failed')]),{id:'2',text:'2 itens salvos'});
  assert.deepEqual(completionToast(seen,[task('1','failed'),task('2','completed'),task('3','failed')]),{id:'2',text:'1 item salvo'});
  assert.equal(completionToast(seen,[task('1','failed'),task('2','failed'),task('3','failed')]),null);
  // Canceling what is left is not news to who canceled it.
  assert.equal(completionToast(new Map([['1','completed'],['2','queued']]),[task('1','completed'),task('2','canceled')]),null);
  assert.deepEqual(completionToast(seen,[{id:'2',state:'completed',title:'Clipe'}]),{id:'2',text:'Clipe'});
  assert.equal(completionToast(seen,[{id:'2',state:'failed',title:'Clipe'}]),null);
});

// The window with a stubbed app behind it. answer() sees every call but snapshot.
async function withWindow(name, {tasks = [], capabilities = {}, ...rest}, answer, check) {
  const window = new Window({url:'http://localhost/',settings:{disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
  window.document.write(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  globalThis.window = window; globalThis.document = window.document;
  const snapshot = {readiness:'ready',capabilities:{video:true,mp3:true,networkAccess:true,...capabilities},destination:{destinationId:'d',label:'Downloads'},tasks,...rest};
  const calls = [];
  window.go = {main:{App:{Call:async(method,serialized) => {
    if (method === 'snapshot') return structuredClone(snapshot);
    const payload = JSON.parse(serialized);
    calls.push({method,payload});
    return answer(method,payload,snapshot);
  }}}};
  const settle = async () => { for (let i=0;i<6;i++) await new Promise(resolve=>setTimeout(resolve,0)); };
  const $ = id => window.document.getElementById(id);
  const poll = async () => { window.document.dispatchEvent(new window.Event('visibilitychange')); await settle(); };
  const search = async url => {
    $('source-url').value = url;
    $('source-url').dispatchEvent(new window.Event('input'));
    $('analyze-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await settle();
  };
  const tiles = () => [...$('post-items').querySelectorAll('input[type="checkbox"]')];
  try {
    await import('./app.js?'+name+'='+Date.now()); await settle();
    await check({window,$,snapshot,calls,settle,poll,search,tiles});
  } finally {
    window.dispatchEvent(new window.Event('beforeunload')); await window.happyDOM.abort();
    delete globalThis.document; delete globalThis.window;
  }
}
const post = (...items) => ({analysisId:'post',sourceUrl:'https://www.instagram.com/p/abc/',omittedMetadata:false,items});

test('a post opens as ticked tiles and goes to the queue in one request, resent under the same id', async () => {
  const items = [photoItem(1,{thumbnail:jpeg,title:'<b>Praia</b> #1'}),photoItem(2,{thumbnail:'https://example.com/a.jpg',title:'<b>Praia</b> #2'}),videoItem(3,1440,1080),lostItem(4)];
  let answers = 0;
  await withWindow('post',{},(method,payload,snapshot) => {
    if (method === 'analyze') return post(...items);
    if (method !== 'enqueueItems') throw new Error('Unexpected method '+method);
    if (++answers === 1) throw new Error('O aplicativo demorou para responder.');
    snapshot.tasks = payload.items.map((item,index) => ({id:'t'+index,title:'Praia #'+(index+1),state:'queued',mode:item.mode,postId:payload.requestId,position:index+1}));
    return {tasks:snapshot.tasks};
  }, async ({window,$,calls,settle,search,tiles}) => {
    await search('https://www.instagram.com/p/abc/');
    assert.equal($('media-title').textContent,'<b>Praia</b>');
    assert.equal($('post-count').textContent,'4 itens neste post');
    // Everything that can be saved comes ticked; each box says what it is.
    assert.deepEqual(tiles().map(input => [input.getAttribute('aria-label'),input.checked,input.disabled]), [
      ['Foto 1, 1080 × 1350',true,false],['Foto 2, 1080 × 1350',true,false],['Vídeo 3, 1080p',true,false],['Vídeo 4, Indisponível',false,true],
    ]);
    // Only the app's own JPEG preview is loaded; the rest show their kind's icon.
    assert.deepEqual([...window.document.querySelectorAll('img')].map(image => image.src),[jpeg]);
    assert.equal($('post-items').querySelectorAll('.thumb svg').length,3);
    assert.equal(window.document.querySelector('#selection b b'),null);
    assert.equal($('pick').hidden,true);
    assert.equal($('post-summary').textContent,'Fotos no tamanho original e vídeo em MP4 até 1080p.');
    assert.equal($('enqueue-label').textContent,'Baixar selecionados (3)');
    $('enqueue-button').click(); $('enqueue-button').click(); await settle();
    assert.equal(calls.filter(call => call.method === 'enqueueItems').length,1);
    assert.match($('analysis-error').textContent,/demorou/);
    $('enqueue-button').click(); await settle();
    const [first,second] = calls.filter(call => call.method === 'enqueueItems').map(call => call.payload);
    assert.deepEqual(second,first,'a retry after a lost answer is the same request');
    assert.match(first.requestId,/^[a-f0-9-]{36}$/);
    assert.deepEqual(first, {requestId:first.requestId,analysisId:'post',destinationId:'d',items:[
      {itemId:'item-1',mode:'video',videoOptionId:'photo-1'},
      {itemId:'item-2',mode:'video',videoOptionId:'photo-2'},
      {itemId:'item-3',mode:'video',videoOptionId:'1080-3'},
    ]});
    assert.equal($('selection').hidden,true);
    assert.equal($('queue-count').textContent,'3');
  });
});

test('one ticked item shows its own options and goes alone; none leaves nothing to download', async () => {
  await withWindow('one',{},method => {
    if (method === 'analyze') return {...post(photoItem(1),videoItem(2,1080,720),soundItem(3)),omittedMetadata:true};
    if (method === 'enqueue') return new Promise(() => {});
    throw new Error('Unexpected method '+method);
  }, async ({window,$,calls,settle,search,tiles}) => {
    await search('https://www.instagram.com/p/abc/');
    assert.equal($('post-omitted').hidden,false);
    assert.equal($('tick-all').textContent,'Desmarcar todos');
    $('tick-all').click();
    assert.deepEqual(tiles().map(input => input.checked),[false,false,false]);
    assert.equal($('tick-all').textContent,'Marcar todos');
    assert.equal($('enqueue-button').disabled,true);
    assert.equal($('pick').hidden,true);
    assert.equal($('post-summary').textContent,'Marque pelo menos um item.');

    tiles()[2].click();
    assert.equal($('pick').hidden,false);
    assert.equal($('mode-mp3').checked,true,'a sound has no video to offer');
    assert.equal($('bitrate-field').hidden,false);
    tiles()[2].click(); tiles()[0].click();
    assert.equal($('mode-field').hidden,true);
    assert.equal($('quality-field').textContent,'1080 × 1350JPG');
    assert.equal($('enqueue-label').textContent,'Baixar foto');
    tiles()[0].click(); tiles()[1].click();
    assert.equal($('mode-field').hidden,false);
    assert.equal($('mode-video').checked,true);
    assert.equal($('post-summary').hidden,true);
    window.document.querySelector('input[name="quality"][value="720-2"]').click();
    $('enqueue-button').click(); await settle();
    const {requestId,...sent} = calls.at(-1).payload;
    assert.deepEqual([calls.at(-1).method,sent],['enqueue',{analysisId:'post',itemId:'item-2',mode:'video',destinationId:'d',videoOptionId:'720-2'}]);
    assert.ok(requestId);
  });
});

test('a sound the app cannot convert now stays out of the post', async () => {
  await withWindow('nomp3',{capabilities:{mp3:false}},() => post(photoItem(1),photoItem(2),soundItem(3)), async ({$,search,tiles}) => {
    await search('https://www.tiktok.com/@a/photo/1');
    assert.deepEqual(tiles().map(input => [input.checked,input.disabled]),[[true,false],[true,false],[false,true]]);
    assert.equal($('enqueue-label').textContent,'Baixar selecionados (2)');
    assert.equal($('tick-all').textContent,'Desmarcar todos');
  });
});

test('a single photo shows its preview, its size and no MP3', async () => {
  await withWindow('photo',{},() => post(photoItem(1,{thumbnail:jpeg,title:'Foto de ana'})), async ({$,search,window}) => {
    await search('https://www.instagram.com/p/abc/');
    assert.equal($('post-field').hidden,true);
    assert.equal($('media-title').textContent,'Foto de ana');
    assert.equal($('media-thumb').hidden,false);
    assert.equal($('media-thumb').querySelector('img').src,jpeg);
    assert.equal($('mode-field').hidden,true);
    assert.equal($('quality-label').textContent,'Tamanho');
    assert.equal(window.document.querySelectorAll('input[name="quality"]').length,1);
    assert.equal($('quality-field').textContent,'1080 × 1350JPG');
    assert.equal($('enqueue-label').textContent,'Baixar foto');
    assert.equal($('format-hint').textContent,'');
    assert.equal($('enqueue-button').disabled,false);
  });
});

test('a GIF is an MP4 unless the person picks the .gif file', async () => {
  const failed = {id:'g',title:'Gato',url:'https://x.com/a/status/9',state:'failed',mode:'video',container:'gif'};
  await withWindow('gif',{tasks:[failed]},() => post(gifItem(1)), async ({window,$,search,settle}) => {
    await search('https://x.com/a/status/1');
    assert.equal(checked(window,'quality'),'mp4-1');
    assert.equal($('media-thumb').hidden,true);
    const chips = [...$('quality-field').querySelectorAll('.chip')].map(chip => chip.textContent);
    assert.deepEqual(chips,['180pMP4','360pMP4','GIFArquivo .gif']);
    assert.equal($('format-hint').textContent,'','a GIF never has sound');
    assert.equal($('enqueue-label').textContent,'Baixar');
    // Trying a failed .gif again keeps the format that was asked for.
    $('recent-list').querySelector('button[data-action="retry"]').click(); await settle();
    assert.equal(checked(window,'quality'),'gif-1');
  });
});

test('rows name photos, GIFs and sounds, and one row cancels what is left of a post', async () => {
  const task = (id,state,extra) => ({id,title:id,url:'https://x.com/a/status/1',state,mode:'video',postId:'p',...extra});
  const tasks = [
    task('done','completed',{position:1,container:'jpg',completedFile:{path:'C:\\d\\1.png',format:'png',sizeBytes:2048}}),
    task('run','downloading',{position:2,container:'jpg'}),
    task('gif','queued',{position:3,container:'gif'}),
    task('sound','queued',{position:4,mode:'mp3',bitrateKbps:192}),
    {id:'alone',title:'alone',state:'queued',mode:'video'},
  ];
  await withWindow('rows',{tasks},(method,payload,snapshot) => {
    if (method !== 'cancel') throw new Error('Unexpected method '+method);
    snapshot.tasks.find(item => item.id === payload.id).state = 'canceled';
    return {};
  }, async ({$,calls,settle,window}) => {
    const row = id => window.document.querySelector('.task[data-id="'+id+'"]');
    const meta = id => row(id).querySelector('.task-meta').textContent;
    assert.match(meta('run'),/JPG/);
    assert.equal(row('run').dataset.icon,'photo');
    assert.match(meta('gif'),/GIF/);
    assert.equal(row('gif').dataset.icon,'gif');
    assert.match(meta('sound'),/MP3/);
    assert.match(meta('done'),/PNG/);
    assert.deepEqual([...row('done').querySelectorAll('[data-tip]')].map(button => button.dataset.tip),['Abrir a foto','Renomear a foto','Apagar do histórico']);
    row('done').querySelector('[data-action="rename"]').click();
    assert.equal($('rename-title').textContent,'Renomear foto');
    $('rename-cancel').click();

    const buttons = window.document.querySelectorAll('[data-action="cancelPost"]');
    assert.equal(buttons.length,1,'only the first row speaks for the post');
    assert.equal(buttons[0].closest('.task').dataset.id,'run');
    assert.equal(buttons[0].textContent,'Cancelar os 3 itens do post');
    buttons[0].click(); await settle(); await settle();
    assert.deepEqual(calls.map(call => call.payload.id),['gif','sound','run']);
    assert.equal(window.document.querySelector('[data-action="cancelPost"]'),null);
    assert.equal($('toast').hidden,true);
  });
});

test('trying a post again ticks what it still owes, by position', async () => {
  const url = 'https://x.com/a/status/1';
  const task = (position,state) => ({id:'t'+position,title:'Praia #'+position,url,state,mode:'video',container:'jpg',postId:'p',position});
  await withWindow('repost',{tasks:[task(1,'completed'),task(2,'failed'),task(3,'failed'),task(4,'completed')]},() => post(photoItem(1),photoItem(2),photoItem(3),photoItem(4)), async ({$,settle,tiles,calls,window}) => {
    window.document.querySelector('.task[data-id="t3"] [data-action="retry"]').click(); await settle();
    assert.deepEqual(calls.map(call => call.payload.url),[url]);
    assert.deepEqual(tiles().map(input => input.checked),[false,true,true,false]);
    assert.equal($('enqueue-label').textContent,'Baixar selecionados (2)');
  });
});

// The person must never get, or repeat, a file they did not ask for.
test('trying again a post that changed ticks nothing and says why', async () => {
  const url = 'https://x.com/a/status/1';
  const task = (position,state,extra) => ({id:'t'+position,title:'Praia #'+position,url,state,mode:'video',container:'jpg',postId:'p',position,...extra});
  const four = [photoItem(1),photoItem(2),photoItem(3),photoItem(4)];
  const cases = {
    // The author removed the item, or one before it: every place moved.
    last:[[task(1,'completed'),task(2,'completed'),task(3,'completed'),task(4,'completed'),task(5,'failed')],'t5',four,{},'Este post mudou desde a primeira busca. Confira o que falta antes de baixar.'],
    middle:[[task(1,'completed'),task(2,'failed'),task(3,'completed'),task(4,'completed'),task(5,'completed')],'t2',four,{},'Este post mudou desde a primeira busca. Confira o que falta antes de baixar.'],
    // Its last items were never asked for, so only their count tells.
    unasked:[[task(1,'completed',{postItems:5}),task(2,'failed',{postItems:5})],'t2',four,{},'Este post mudou desde a primeira busca. Confira o que falta antes de baixar.'],
    // An item the first search could not read came back, and moved the rest.
    returned:[[task(1,'completed',{postItems:4}),task(2,'completed',{postItems:4}),task(3,'failed',{postItems:4})],'t3',[...four,photoItem(5)],{},'Este post mudou desde a primeira busca. Confira o que falta antes de baixar.'],
    // Still there, but there is nothing to save from it now.
    sound:[[task(1,'completed'),task(2,'failed',{mode:'mp3',container:undefined,bitrateKbps:192})],'t2',[photoItem(1),soundItem(2)],{mp3:false},'O item que faltava não pode ser baixado agora.'],
  };
  for (const [name,[tasks,id,items,capabilities,message]] of Object.entries(cases)) {
    await withWindow('changed-'+name,{tasks,capabilities},() => post(...items), async ({$,settle,tiles,window}) => {
      window.document.querySelector('.task[data-id="'+id+'"] [data-action="retry"]').click(); await settle();
      assert.deepEqual(tiles().map(input => input.checked),items.map(() => false),name);
      assert.equal($('enqueue-button').disabled,true,name);
      assert.equal($('analysis-error').textContent,message,name);
      assert.equal($('analysis-error').hidden,false,name);
    });
  }
  // The same post, of which only some items were asked for, is not a changed one.
  await withWindow('unchanged',{tasks:[task(1,'completed',{postItems:4}),task(2,'failed',{postItems:4})]},() => post(...four), async ({$,settle,tiles,window}) => {
    window.document.querySelector('.task[data-id="t2"] [data-action="retry"]').click(); await settle();
    assert.deepEqual(tiles().map(input => input.checked),[false,true,false,false]);
    assert.equal($('analysis-error').hidden,true);
  });
  // The first search could read one item only, or the task is older than places.
  await withWindow('changed-from-one',{tasks:[task(undefined,'failed',{id:'only',postId:undefined})]},() => post(photoItem(1),photoItem(2),photoItem(3)), async ({$,settle,tiles,window}) => {
    window.document.querySelector('.task[data-id="only"] [data-action="retry"]').click(); await settle();
    assert.deepEqual(tiles().map(input => input.checked),[false,false,false]);
    assert.equal($('enqueue-button').disabled,true);
    assert.equal($('analysis-error').textContent,'Este post tem vários itens. Marque o que quer baixar.');
  });
  // No place can be trusted, so whatever the person picks opens as asked before.
  const sound = task(2,'failed',{mode:'mp3',container:undefined,bitrateKbps:320,postItems:3});
  await withWindow('changed-mp3',{tasks:[sound]},() => post(videoItem(1,1080),videoItem(2,1080)), async ({$,settle,tiles,window}) => {
    window.document.querySelector('.task[data-id="t2"] [data-action="retry"]').click(); await settle();
    tiles()[0].click();
    assert.equal($('mode-mp3').checked,true);
    assert.equal(checked(window,'bitrate'),'320');
  });
  // One item left opens at its own options, under the same warning.
  await withWindow('changed-single',{tasks:[task(1,'completed'),task(2,'failed')]},() => post(photoItem(1)), async ({$,settle,window}) => {
    window.document.querySelector('.task[data-id="t2"] [data-action="retry"]').click(); await settle();
    assert.equal($('enqueue-label').textContent,'Baixar foto');
    assert.equal($('analysis-error').textContent,'Este post mudou desde a primeira busca. Confira o que falta antes de baixar.');
  });
});

test('trying one MP3 of a post again ticks it alone, at its bitrate', async () => {
  const failed = {id:'m',title:'Praia #2',url:'https://x.com/a/status/1',state:'failed',mode:'mp3',bitrateKbps:320,position:2};
  await withWindow('repostmp3',{tasks:[failed]},() => post(videoItem(1,1080),videoItem(2,1080)), async ({window,$,settle,tiles}) => {
    window.document.querySelector('.task[data-id="m"] [data-action="retry"]').click(); await settle();
    assert.deepEqual(tiles().map(input => input.checked),[false,true]);
    assert.equal($('mode-mp3').checked,true);
    assert.equal(checked(window,'bitrate'),'320');
    // The other item was never an MP3.
    tiles()[1].click(); tiles()[0].click();
    assert.equal($('mode-video').checked,true);
  });
});

test('a post that ends raises one notice with what it saved', async () => {
  const task = (id,state) => ({id,title:'Praia #'+id,state,mode:'video',container:'jpg',postId:'p',position:Number(id),...(state === 'completed' ? {completedFile:{path:'C:\\d\\'+id+'.jpg',format:'jpg',sizeBytes:1}} : {})});
  await withWindow('toast',{tasks:[task('1','downloading'),task('2','queued')]},() => ({}), async ({$,snapshot,poll}) => {
    snapshot.tasks = [task('1','completed'),task('2','downloading')];
    await poll();
    assert.equal($('toast').hidden,true);
    snapshot.tasks = [task('1','completed'),task('2','completed')];
    await poll();
    assert.equal($('toast').hidden,false);
    assert.equal($('toast-title').textContent,'2 itens salvos');
  });
});
