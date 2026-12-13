const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function fixture() {
  const listeners = [];
  const context = vm.createContext({
    MotifTextLimits: {issue: () => null, guardFields: () => true},
    document: { addEventListener() {} },
    $: () => ({ getBoundingClientRect: () => ({ left: 10, top: 20, width: 540, height: 540 }) }),
    listeners, copy: structuredClone, scheduleStudioSave(){},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/campaign_studio/static/motif/text.js'), 'utf8'), context);
  vm.runInContext(`
    let modal = 'text', C = { id: '08639a3c-6df4-53cd-9cf4-e1ce27b66273' };
    textEditor = {
      campaign: C.id, selected: 'message', width: 1080, height: 1080,
      sequence: 2, geometrySequence: 2, pending: false, saving: false,
      placements: {}, input: { cancel() { listeners.push('cancel'); } },
      geometry: { text_blocks: {
        message: { bounds: [100, 100, 500, 150] },
        cta: { bounds: [100, 150, 400, 180] }
      }}
    };
    paintText = () => listeners.push(textEditor.selected);
  `, context);
  return {
    context,
    run: code => vm.runInContext(code, context),
    point(x, y, handle = false) {
      context.event = { clientX: 10 + x / 2, clientY: 20 + y / 2, button: 0, isPrimary: true, target: { closest: selector => handle && selector === '[data-mf-corner]' ? {} : null } };
      vm.runInContext('selectTextAtPointer(event, textEditor)', context);
    },
  };
}

test('actual CTA glyphs select through the expanded Message frame without changing layout', () => {
  const f = fixture();
  f.point(250, 165);
  assert.equal(f.run('textEditor.selected'), 'cta');
  assert.equal(f.run('JSON.stringify(textEditor.placements)'), '{}');
  assert.deepEqual(Array.from(f.context.listeners), ['cancel', 'cta']);
});

test('explicit resize handles keep their selected block and overlap follows CTA draw order', () => {
  const f = fixture();
  f.point(250, 165, true);
  assert.equal(f.run('textEditor.selected'), 'message');
  f.run('textEditor.geometry.text_blocks.cta.bounds = [100, 120, 400, 170]');
  f.point(250, 140);
  assert.equal(f.run('textEditor.selected'), 'cta');
  f.point(450, 140);
  assert.equal(f.run('textEditor.selected'), 'message');
});

test('padding stays a move surface while stale geometry and retired editor owners cannot select', () => {
  const f = fixture();
  f.point(250, 190);
  assert.equal(f.run('textEditor.selected'), 'message');
  f.run('textEditor.pending = true');
  f.point(250, 165);
  assert.equal(f.run('textEditor.selected'), 'message');
  f.run('textEditor.pending = false; textEditor.geometrySequence = 1');
  f.point(250, 165);
  assert.equal(f.run('textEditor.selected'), 'message');
  f.run("textEditor.geometrySequence = 2; const retired = textEditor; textEditor = { ...retired, campaign: '8f57d6d7-9318-564d-b7a8-1b78b4e978b7' }; C.id = '8f57d6d7-9318-564d-b7a8-1b78b4e978b7'");
  f.run('selectTextAtPointer(event, retired)');
  assert.equal(f.run('textEditor.selected'), 'message');
});

test('fallback Story handles clear neighboring words and the tag stays outside the photo', () => {
  const f = fixture();
  f.context.MotifManipulation = require('../src/campaign_studio/static/motif/direct-manipulation.js');
  f.run(`
    textEditor.width = 218;
    textEditor.height = 388;
    textEditor.geometry.text_blocks = {
      message: {bounds: [13,81,130,94]},
      cta: {bounds: [13,113,88,120]},
    };
    const photo = {width:218,height:388,left:83,right:301,top:0,bottom:388};
    const stage = {...photo, left:0, right:384, width:384};
    const label = {width:64,height:19};
    const title = fallbackTextFrame(textEditor, photo);
    textEditor.selected = 'cta';
    const cta = fallbackTextFrame(textEditor, photo);
  `);
  assert.ok(f.run('title.top + title.height + 6 < 113 && cta.top - 6 > 94'));
  assert.ok(f.run('title.height >= 26 && cta.height >= 26'));
  assert.equal(f.run('cta.top + cta.height / 2'), 116.5);
  f.run(`
    textEditor.width = 384;
    textEditor.height = 216;
    textEditor.geometry.text_blocks = {
      message: {bounds: [21,52,120,63]},
      cta: {bounds: [21,73,95,81]},
    };
    textEditor.selected = 'message';
    const wide = {width:384, height:216, top:86, bottom:302, left:0, right:384};
    const short = fallbackTextFrame(textEditor, wide);
  `);
  // Clear the logo above and call to action below a landscape headline.
  assert.ok(f.run('short.top > 47 && short.top + short.height + 6 < 73'));
  assert.equal(f.run('fallbackLabel(short, wide, stage, label)'), null);
  assert.ok(f.run('title.left + fallbackLabel(title, photo, stage, label).left + label.width < 0'));
  assert.equal(f.run('fallbackLabel(title, photo, photo, label)'), null);
});

test('invisible fallback handle padding over another line selects that line for movement', () => {
  const f = fixture();
  f.run(`
    const corner = {getBoundingClientRect: () => ({left:122,top:80,width:26,height:26})};
    const click = {button:0, clientX:135,clientY:103,target:{closest:()=>corner}};
    selectTextAtPointer(click, textEditor);
  `);
  assert.equal(f.run('textEditor.selected'), 'cta');
  assert.equal(f.run('textMoveEvents.has(click)'), true);
  assert.equal(f.run('textResizeHandle({...click, clientY:93}) === corner'), true);
});

function keyboardFixture() {
  const nodes = new Map(), events = {}, timers = [];
  const node = key => {
    if (!nodes.has(key)) nodes.set(key, {
      handlers: {}, classList: {add() {}, remove() {}},
      addEventListener(type, fn) { this.handlers[type] = fn; },
      getBoundingClientRect: () => ({width: 540, height: 540}),
    });
    return nodes.get(key);
  };
  const context = vm.createContext({
    MotifTextLimits: {issue: () => null, guardFields: () => true},
    document: {addEventListener(type, fn) { const prior = events[type]; events[type] = e => { prior?.(e); fn(e); }; }},
    $: node, structuredClone, copy: structuredClone, AbortController, scheduleStudioSave(){},
    setTimeout(fn) {timers.push(fn); return timers.length;}, clearTimeout() {},
    requestAnimationFrame() {return 1;}, cancelAnimationFrame() {},
    ResizeObserver: class {observe() {} disconnect() {}},
    C: {id: '292e9e84-eb00-5fdb-87e8-423f5e51fac4'}, modal: 'text',
  });
  const run = code => vm.runInContext(code, context);
  run(fs.readFileSync('src/campaign_studio/static/motif/editor-controls.js', 'utf8'));
  run(fs.readFileSync('src/campaign_studio/static/motif/direct-manipulation.js', 'utf8'));
  run(fs.readFileSync('src/campaign_studio/static/motif/text.js', 'utf8'));
  run(`textEditor = {
    values:{message:'Saved',cta:'Explore'}, campaign:'292e9e84-eb00-5fdb-87e8-423f5e51fac4', selected:'message', width:1080, height:1080,
    sequence:0, geometrySequence:0, gestureBlock:'message', placements:{},
    pending:false, saving:false, recovery:null, layers:null,
    geometry:{text_blocks:{
      message:{bounds:[100,100,400,160],placement:{left:0.1,top:0.1,width:0.5,font_size:60,font_id:'noto_sans',color:null}},
      cta:{bounds:[100,200,300,240],placement:{left:0.1,top:0.2,width:0.5,font_size:40,font_id:'noto_sans',color:null}}
    }}
  }; paintText=()=>{};positionTextSelection=()=>{};sizeTextCanvas=()=>{};previewText=()=>{};bindText();`);
  const key = (name, corner = null, shift = false) => node('.mf-direct-selection').handlers.keydown({
    key:name,shiftKey:shift,preventDefault() {},stopPropagation() {},
    target:{closest:()=>corner ? {dataset:{mfCorner:corner}} : null},
  });
  return {run,key,events,context};
}

test('rapid direct gestures retain every nudge and resize while wording changes require fresh geometry', () => {
  const f = keyboardFixture();
  f.key('ArrowRight');
  f.run('textEditor.pending=true');
  for (let i=0;i<9;i++) f.key('ArrowRight');
  f.key('ArrowDown',null,true);
  assert.equal(f.run('textEditor.geometry.text_blocks.message.bounds[0]'),110);
  assert.equal(f.run('textEditor.geometry.text_blocks.message.bounds[1]'),110);
  assert.equal(f.run('textEditor.sequence'),11);
  f.key('ArrowRight','se');
  assert.equal(f.run('textEditor.sequence'),12);
  assert.equal(f.run('textEditor.placements.message.font_size'),61);
  f.events.change({target:{matches:selector=>selector==='[data-mf-font]',value:'barlow_condensed'}});
  f.key('ArrowRight');
  assert.equal(f.run('textEditor.sequence'),13);
  assert.equal(f.run('textEditor.placements.message.font_id'),'barlow_condensed');
});

test('pending move keys stay bound to the measured block and retired editor owner', () => {
  const f = keyboardFixture();
  f.key('ArrowRight');
  f.run("textEditor.pending=true;textEditor.selected='cta'");
  f.key('ArrowRight');
  assert.equal(f.run('textEditor.geometry.text_blocks.cta.bounds[0]'),100);
  f.run("const retired=textEditor;endText();textEditor={...retired,selected:'message',campaign:'62220994-1d32-5713-80d2-ac0b6ff0baf3',closing:false};C.id='62220994-1d32-5713-80d2-ac0b6ff0baf3'");
  f.key('ArrowRight');
  assert.equal(f.run('textEditor.geometry.text_blocks.message.bounds[0]'),101);
});

test('a color click paints decoded glyphs immediately and preserves the other block before any preview request',()=>{
 const f=keyboardFixture(),draws=[],fills=[],masks=[];
 const canvas={hidden:true,getContext:()=>({clearRect(){},drawImage:(...args)=>draws.push(args)})},image={hidden:false};
 f.context.$=selector=>selector==='#text-canvas'?canvas:image;
 f.context.document.createElement=()=>{const mask={getContext:()=>({drawImage(){},set globalCompositeOperation(value){assert.equal(value,'source-in')},set fillStyle(color){fills.push(color)},fillRect(){}})};masks.push(mask);return mask};
 f.run("textEditor.brand={text_color:'#ffffff'};textEditor.layers={base:{id:'base'},blocks:{message:{image:{id:'message'},fontSize:60,color:'#ffffff',bounds:[100,100,400,160]},cta:{image:{id:'cta'},fontSize:40,color:'#123456',bounds:[100,200,300,240]}}};textEditor.geometry.text_blocks.cta.placement.color='#123456'");
 f.run("changeTextStyle({color:'#8C3035'})");
 assert.equal(canvas.hidden,false);assert.equal(image.hidden,true);
 assert.deepEqual(fills,['#8C3035']);assert.equal(draws.length,3);
 assert.equal(draws[0][0].id,'base');assert.equal(draws[1][0],masks[0]);assert.equal(draws[2][0].id,'cta');
 assert.equal(f.run('textEditor.sequence'),1);assert.equal(f.run('textEditor.pending'),false,'color is visible without a completed or even started server preview');
 f.run("changeTextStyle({color:null})");
 assert.equal(draws[4][0].id,'message','returning to campaign default uses the original glyph colors');
 assert.equal(draws[5][0].id,'cta','the individual CTA choice remains intact');
 f.run('textEditor.pending=true');
 f.key('ArrowRight');
 assert.equal(f.run('textEditor.geometry.text_blocks.message.bounds[0]'),101,'a color-only preview does not disable the next direct movement');
 f.run("changeTextStyle({font_id:'barlow_condensed'})");
 f.key('ArrowRight');
 assert.equal(f.run('textEditor.geometry.text_blocks.message.bounds[0]'),101,'a font change still requires newly measured glyphs before moving');
});

test('fractional text origins stay valid at each canvas edge without changing measured shape', () => {
  const f = keyboardFixture();
  for (const [id, placement, bounds] of [
    ['message', {left:0.004444444444444442,top:0.23166666666666666,width:0.88,font_size:88,font_id:'barlow_condensed',color:'#FFF4DC'}, [5,250,592,332]],
    ['cta', {left:0.015555555555555555,top:0.3316666666666667,width:0.88,font_size:52,font_id:'noto_sans',color:'#FFF4DC'}, [17,358,421,411]],
  ]) {
    f.context.start = {id,placement,bounds,patch:{other:'preserved'},anchor:null};
    assert.equal(f.run('moveTextGesture(start,0,0)'), f.context.start);
    for (const [dx,dy] of [[-2000,-2000],[2000,2000]]) {
      const moved = f.run(`moveTextGesture(start,${dx},${dy})`);
      assert.ok(moved.placement.left >= 0 && moved.placement.left <= 1, id);
      assert.ok(moved.placement.top >= 0 && moved.placement.top <= 1, id);
      assert.ok(moved.bounds[0] >= 0 && moved.bounds[1] >= 0, id);
      assert.ok(moved.bounds[2] <= 1080 && moved.bounds[3] <= 1080, id);
      assert.ok(Math.abs(moved.bounds[0]-bounds[0]-(moved.placement.left-placement.left)*1080)<1e-10);
      assert.ok(Math.abs(moved.bounds[1]-bounds[1]-(moved.placement.top-placement.top)*1080)<1e-10);
      assert.equal(moved.bounds[2]-moved.bounds[0],bounds[2]-bounds[0]);
      assert.equal(moved.bounds[3]-moved.bounds[1],bounds[3]-bounds[1]);
      for (const key of ['width','font_size','font_id','color']) assert.equal(moved.placement[key],placement[key]);
      assert.equal(moved.patch.other,'preserved');
      assert.equal(moved.patch[id],moved.placement);
    }
  }
});

test('unaccepted text layout preserves placement and offers an explicit Apply retry', async () => {
  const f = keyboardFixture();
  f.context.imageCleanupReady = async () => true;
  f.context.imageCapacity = async () => false;
  f.context.api = async () => { throw {status:409,code:'apply_not_accepted',message:'Could not apply. Your edits are still here.'}; };
  f.run(`textEditor.preview={displayed:true,body:{},result:{digest:'preview',impact:{render_outputs:['one']}}};
    textEditor.placements.message={left:0.2};`);
  assert.equal(await f.run('applyText()'),false);
  assert.equal(f.run('textEditor.placements.message.left'),0.2);
  assert.equal(f.run('textEditor.recovery'),'apply');
  assert.equal(f.context.modal,'text');
});


test('each corner scales the font and wrap column together about the opposite glyph corner', () => {
  const f = keyboardFixture();
  f.context.start = {id:'message',placement:{left:.34,top:.24,width:.42,font_size:54,font_id:'barlow_condensed',color:'#B5542F'},bounds:[367,259,773,309],patch:{cta:{font_size:30}},anchor:null};
  for (const corner of ['nw','ne','sw','se']) {
    const east=corner.endsWith('e'),south=corner.startsWith('s');
    const value=f.run(`resizeTextGesture(start,'${corner}',${east?50:-50},${south?20:-20})`);
    const scale=value.placement.font_size/54;
    assert.ok(scale>1);
    assert.equal(value.placement.width,.42*scale);
    assert.equal(value.bounds[east?0:2],f.context.start.bounds[east?0:2]);
    assert.equal(value.bounds[south?1:3],f.context.start.bounds[south?1:3]);
    assert.ok(Math.abs((value.bounds[2]-value.bounds[0])/406-scale)<1e-12);
    assert.ok(Math.abs((value.bounds[3]-value.bounds[1])/50-scale)<1e-12);
    assert.equal(value.patch.cta.font_size,30);
    assert.equal(value.placement.font_id,'barlow_condensed');
    assert.equal(value.placement.color,'#B5542F');
  }
});

test('unused CTA wrapping width does not impose an invisible enlargement limit', () => {
  const f=keyboardFixture();
  f.context.start={id:'cta',placement:{left:.06,top:.3,width:.88,font_size:38,font_id:'noto_sans',color:null},bounds:[65,324,165,360],patch:{},anchor:null};
  const value=f.run("resizeTextGesture(start,'se',300,100)");
  assert.ok(value.placement.font_size>38*2);
  assert.equal(value.placement.width,1);
  assert.ok(value.bounds[2]<1080&&value.bounds[3]<1080);
  for (const corner of ['nw','ne','sw','se']) {
    const east=corner.endsWith('e'),south=corner.startsWith('s');
    const edge=f.run(`resizeTextGesture(start,'${corner}',${east?5000:-5000},${south?5000:-5000})`);
    assert.ok(edge.bounds[0]>=0&&edge.bounds[1]>=0&&edge.bounds[2]<=1080&&edge.bounds[3]<=1080);
    assert.ok(edge.placement.left>=0&&edge.placement.top>=0);
  }
});

test('wording correction clears only its own field-error token while preserving a length error',()=>{
 const nodes=new Map();
 const make=id=>{const attrs=new Map();const node={setAttribute:(k,v)=>attrs.set(k,v),getAttribute:k=>attrs.get(k)||null,hasAttribute:k=>attrs.has(k),removeAttribute:k=>attrs.delete(k),insertAdjacentHTML(){nodes.set('#mw-message-error',{remove(){nodes.delete('#mw-message-error')}})}};nodes.set(id,node);return node};
 const field=make('#mf-word-message');
 field.setAttribute('aria-describedby','mf-word-message-length');
 const item={value:'guaranteed',terms:['guaranteed'],target:{productId:'p1',market:'en-US',field:'message'}};
 const context=vm.createContext({document:{addEventListener(){}},$:id=>nodes.get(id),MARKET:{en:'en-US'},currentWordingView:()=>({cases:[item]}),MotifWording:{fieldMessage:()=>'<p></p>'}});
 vm.runInContext(fs.readFileSync('src/campaign_studio/static/motif/text.js','utf8'),context);
 const editor={product:'p1',language:'en',values:{message:'guaranteed'}};
 context.paintTextWordingErrors(editor);
 assert.equal(field.getAttribute('aria-describedby'),'mf-word-message-length mw-message-error');
 field.setAttribute('data-length-invalid','');editor.values.message='Corrected';context.paintTextWordingErrors(editor);
 assert.equal(field.getAttribute('aria-describedby'),'mf-word-message-length');assert.equal(field.getAttribute('aria-invalid'),'true');
 field.removeAttribute('data-length-invalid');field.setAttribute('data-wording-invalid','');context.paintTextWordingErrors(editor);
 assert.equal(field.getAttribute('aria-invalid'),null);assert.equal(nodes.has('#mw-message-error'),false);
});

test('Apply to all products is a one-shot field action with in-flight duplicate protection',async()=>{
 const f=fixture();let release,calls=0,captured;
 f.run("textEditor.values={message:'Just typed',cta:'Keep CTA'};textEditor.all={message:false,cta:false};textEditor.applyingAll=null");
 f.context.flushStudioSave=()=>{calls++;captured=JSON.parse(f.run('JSON.stringify({values:textEditor.values,all:textEditor.all})'));return new Promise(resolve=>release=resolve)};
 const first=f.run('applyTextToAllProducts("message")');
 await f.run('applyTextToAllProducts("message")');await f.run('applyTextToAllProducts("cta")');
 assert.equal(calls,1);assert.deepEqual(captured,{values:{message:'Just typed',cta:'Keep CTA'},all:{message:true,cta:false}});
 release(true);await first;
 assert.equal(f.run('textEditor.all.message'),false);assert.equal(f.run('textEditor.applyingAll'),null);
 f.run("textEditor.values.message='Later individual text'");
 assert.equal(f.run('textEditor.all.message'),false,'later typing is not a shared operation');
 const second=f.run('applyTextToAllProducts("cta")');assert.equal(captured.all.cta,true);assert.equal(captured.all.message,false);release(false);await second;
 assert.equal(f.run('textEditor.all.cta'),false,'failure cannot leave a sticky all-products scope');
});


test('Reset placement uses newly measured geometry for subsequent movement',()=>{
 const f=fixture();
 f.run(`textEditor.placements={message:null,cta:null};textEditor.geometry.text_blocks.message.placement={left:.1,top:.1,width:.8,font_size:60};`);
 const gesture=f.run('moveTextGesture(readTextGesture(),20,10)');
 assert.equal(gesture.placement.left,.1+20/1080);
 assert.equal(gesture.placement.top,.1+10/1080);
});

test('style proposed for empty optional wording does not require nonexistent geometry',async()=>{
 const f=fixture();
 f.run(`textEditor.selected='cta';textEditor.values={message:'Keep saving',cta:''};textEditor.pendingStyles={cta:{font_id:'barlow_condensed'}};`);
 assert.equal(await f.run('prepareTextStyleSave()'),true);
 assert.equal(f.run('textEditor.pendingStyles.cta.font_id'),'barlow_condensed');
});

test('a late resize measurement saves the fixed corner once and respects a failed save', async () => {
  for (const failed of [false, true]) {
    const f = fixture(), scheduled = [];
    Object.assign(f.context, {
      scheduleStudioSave:immediate => scheduled.push(immediate),
      studioSave:{state:()=>({error:failed ? Error('save failed') : null})},
      api:async (_path, body) => {
        const placement = body.placements.cta;
        const x = Math.round(placement.left*1080);
        return { geometry:{text_blocks:{cta:{placement,bounds:[x,150,x+200,170]}}}, images:[] };
      },
    });
    f.run(`positionTextSelection=()=>{};
      textBody=e=>({placements:copy(e.placements)});
      Object.assign(textEditor,{values:{message:'Winter',cta:'Explore'},
        input:{active:()=>false},anchor:{id:'cta',corner:'se',x:100,y:150},
        placements:{cta:{left:101/1080,top:150/1080}}})`);
    await f.run('performTextPreview()');
    assert.equal(Math.round(f.run('textEditor.placements.cta.left')*1080),100);
    assert.equal(f.run('textEditor.anchor'),null);
    await f.run('performTextPreview()');
    assert.deepEqual(scheduled,failed ? [] : [true]);
  }
});

test('resizing from the right or bottom preserves fractional fixed edges', () => {
  const f=keyboardFixture();
  f.context.start={id:'cta',placement:{left:0.0920733104238259,top:0.32609494320351284,width:.88,font_size:36,font_id:'noto_sans',color:null},bounds:[99,626,469,662],patch:{},anchor:null};
  f.run('textEditor.height=1920');
  for (const corner of ['se','ne','sw']) {
    const east=corner.endsWith('e'),south=corner.startsWith('s');
    const value=f.run(`resizeTextGesture(start,'${corner}',${east?50:-50},${south?20:-20})`);
    assert.equal(value.placement.font_size,41);
    if (east) assert.equal(value.placement.left,f.context.start.placement.left);
    if (south) assert.equal(value.placement.top,f.context.start.placement.top);
  }
});
