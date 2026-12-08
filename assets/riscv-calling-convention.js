(() => {
  'use strict';

  const player = document.querySelector('[data-callabi]');
  if (!player) return;

  const entrySp = 0x1000;
  const slotSize = 8;
  const hex = value => `0x${value.toString(16).padStart(4, '0')}`;
  const initialRegisters = { a0: '—', ra: '—', sp: entrySp, x8: '0x1040', s1: '27' };
  const addresses = [8, 16, 24, 32].map(offset => entrySp - offset);

  function makeTrace(useFramePointer) {
    const frameSize = useFramePointer ? 32 : 16;
    const frameSp = entrySp - frameSize;
    const xRegister = useFramePointer ? 's1' : 's0';
    const saves = [
      { register: 'ra', address: entrySp - 8, value: '.Lafter_outer' },
      { register: 's0', address: entrySp - 16, value: initialRegisters.x8 }
    ];
    if (useFramePointer) {
      saves.push({ register: 's1', address: entrySp - 24, value: initialRegisters.s1 });
    }

    const saveInstructions = saves.map(({ register, address }) => `sd   ${register}, ${address - frameSp}(sp)`);
    if (useFramePointer) saveInstructions.push(`addi s0, sp, ${frameSize}`);
    const restoreInstructions = [...saves.map(({ register, address }) => `ld   ${register}, ${address - frameSp}(sp)`),
      `addi sp, sp, ${frameSize}`];

    const steps = [
      {
        title: '把第一个参数放进 a0', location: '上层函数', line: 'outer-entry',
        instructions: ['li   a0, 5'], registers: { a0: '5' },
        text: '调用者准备 outer(5)。标准整数调用约定用 a0 传递第一个整数参数。'
      },
      {
        title: '进入 outer', location: 'outer', line: 'outer-entry',
        instructions: ['call outer'], registers: { ra: '.Lafter_outer' },
        text: '调用把上层的续执行地址 .Lafter_outer 写进 ra。刚进 outer 时，sp 仍是 0x1000。'
      },
      {
        title: '向低地址分配栈帧', location: 'outer', line: 'outer-entry', scope: 'outer',
        instructions: [`addi sp, sp, -${frameSize}`], registers: { sp: frameSp }, frame: 'allocated',
        text: `outer 把 sp 下移 ${frameSize} 字节。当前帧覆盖 ${hex(frameSp)} 到 0x0fff，sp 仍保持 16 字节对齐。`
      },
      {
        title: useFramePointer ? '保存现场并建立帧指针' : '用 sp 寻址，保存现场',
        location: 'outer', line: 'outer-entry', scope: 'outer', instructions: saveInstructions,
        registers: useFramePointer ? { x8: hex(entrySp) } : {}, frame: 'saved',
        text: useFramePointer
          ? '保存 ra、旧 s0 和旧 s1，再把 x8 设为入口 sp。保存的 ra 在 fp−8，旧 s0 在 fp−16。'
          : '保存 ra 和旧 s0。接下来可以把 x8 当普通的 s0 来用，栈槽继续通过 sp 加偏移访问。'
      },
      {
        title: '保住 x，再准备内层参数', location: 'outer', line: 'outer-body', scope: 'outer',
        instructions: [`mv   ${xRegister}, a0`, 'slli a0, a0, 1'],
        registers: { a0: '10', [useFramePointer ? 's1' : 'x8']: '5' },
        text: `x = 5 放进 ${xRegister}，跨调用继续存活。a0 改成 2 × x = 10，用来传给 plus_one。`
      },
      {
        title: '内层调用改写 ra', location: 'plus_one', line: 'leaf-entry', scope: 'outer',
        instructions: ['call plus_one'], registers: { ra: '.Lafter_leaf' },
        text: 'outer 现在是 caller。ra 改成 outer 内的续执行地址 .Lafter_leaf，上层的返回地址仍保存在栈里。'
      },
      {
        title: '叶函数把结果留在 a0', location: 'plus_one', line: 'leaf-body', scope: 'plus_one',
        instructions: ['addi a0, a0, 1'], registers: { a0: '11' },
        text: 'plus_one 用一条 addi 算出 11。它无需再发起调用，也无需额外的栈槽，所以 sp、ra 和 s 寄存器都保持原值。'
      },
      {
        title: '返回 outer 的续执行点', location: 'outer', line: 'outer-body', scope: 'plus_one',
        instructions: ['ret'],
        text: 'plus_one 用 ra 跳回 .Lafter_leaf。ret 不取栈，也不改写 ra。outer 现在可以从 a0 读到 11。'
      },
      {
        title: '取回跨调用保存的 x', location: 'outer', line: 'outer-body', scope: 'outer', label: '.Lafter_leaf:',
        instructions: [`add  a0, a0, ${xRegister}`], registers: { a0: '16' },
        text: `outer 从 ${xRegister} 取出 5，加到内层的结果 11 上。a0 中的 16 是 outer 的返回值。`
      },
      {
        title: '恢复寄存器并归还栈帧', location: 'outer', line: 'outer-body', scope: 'outer',
        instructions: restoreInstructions,
        registers: { ra: '.Lafter_outer', sp: entrySp, x8: initialRegisters.x8, s1: initialRegisters.s1 }, frame: 'released',
        text: '从栈里取回上层返回地址和被覆盖的保存寄存器，再把 sp 恢复到 0x1000。栈槽已归还，内存字节可能仍留有旧值。'
      },
      {
        title: '返回上层，a0 = 16', location: '上层函数', line: 'outer-body', scope: 'outer',
        instructions: ['ret'],
        text: 'outer 用恢复后的 ra 跳到 .Lafter_outer。上层从 a0 取结果。'
      }
    ];

    let registers = initialRegisters;
    let frame = 'outside';
    const snapshots = steps.map(step => {
      registers = { ...registers, ...step.registers };
      frame = step.frame ?? frame;
      return { ...step, registers, frame };
    });
    const listing = ['outer', 'plus_one'].map(scope => {
      const lines = steps.filter(step => step.scope === scope).flatMap(step => [
        ...(step.label ? [step.label] : []),
        ...step.instructions.map(instruction => `    ${instruction}`)
      ]);
      return [`${scope}:`, ...lines].join('\n');
    }).join('\n\n');

    return { snapshots, listing, saves, frameSize, frameSp, useFramePointer };
  }

  const find = selector => player.querySelector(selector);
  const buttons = Object.fromEntries([...player.querySelectorAll('[data-action]')]
    .map(button => [button.dataset.action, button]));
  const registers = [...player.querySelectorAll('[data-register]')];
  const sourceLines = [...player.querySelectorAll('[data-line]')];
  const progress = find('[data-progress]');
  const counter = find('[data-counter]');
  const title = find('[data-step-title]');
  const explanation = find('[data-step-text]');
  const location = find('[data-location]');
  const assembly = find('[data-assembly]');
  const listing = find('[data-full-assembly]');
  const frameRole = find('[data-x8-role]');
  const stackCaption = find('[data-stack-caption]');
  const sp = find('[data-sp]');
  const fp = find('[data-fp]');
  const slots = addresses.map(address => {
    const row = document.createElement('div');
    const label = document.createElement('code');
    const content = document.createElement('div');
    const name = document.createElement('span');
    const value = document.createElement('code');
    row.className = 'callabi-slot';
    content.className = 'callabi-slot-content';
    label.textContent = hex(address);
    content.append(name, value);
    row.append(label, content);
    find('[data-slots]').append(row);
    return { address, row, name, value };
  });

  let trace;
  let stepIndex = 0;
  let timer = null;

  function render() {
    const step = trace.snapshots[stepIndex];
    const previous = trace.snapshots[stepIndex - 1]?.registers ?? initialRegisters;
    const activeFrame = step.frame === 'allocated' || step.frame === 'saved';
    const hasFramePointer = trace.useFramePointer && step.frame === 'saved';
    const last = trace.snapshots.length - 1;
    const position = `${stepIndex + 1} / ${last + 1}`;

    counter.textContent = position;
    progress.value = stepIndex;
    progress.setAttribute('aria-valuetext', `第 ${stepIndex + 1} 步，共 ${last + 1} 步，${step.title}`);
    buttons.previous.setAttribute('aria-disabled', String(stepIndex === 0));
    buttons.next.setAttribute('aria-disabled', String(stepIndex === last));
    buttons.play.textContent = timer !== null ? '暂停' : stepIndex === last ? '重播' : '播放';

    title.textContent = step.title;
    explanation.textContent = step.text;
    location.textContent = step.location;
    assembly.textContent = step.instructions.join('\n');
    sourceLines.forEach(line => line.classList.toggle('is-current', line.dataset.line === step.line));

    frameRole.textContent = hasFramePointer ? 'fp' : 's0';
    fp.hidden = !hasFramePointer;
    sp.style.setProperty('--position', (entrySp - step.registers.sp) / slotSize);
    for (const cell of registers) {
      const name = cell.dataset.register;
      cell.textContent = name === 'sp' ? hex(step.registers.sp) : step.registers[name];
      cell.closest('div').classList.toggle('is-changed', step.registers[name] !== previous[name]);
    }

    for (const slot of slots) {
      const inFrame = activeFrame && slot.address >= trace.frameSp;
      const saved = trace.saves.find(save => save.address === slot.address);
      const hasValue = saved && (step.frame === 'saved' || step.frame === 'released');
      slot.row.classList.toggle('is-allocated', inFrame);
      slot.row.classList.toggle('is-written', Boolean(hasValue && inFrame));
      slot.row.classList.toggle('is-released', Boolean(hasValue && !inFrame));
      slot.name.textContent = hasValue ? `保存的 ${saved.register}`
        : inFrame ? (saved ? '未写入' : '对齐留白') : '—';
      slot.value.textContent = hasValue ? saved.value : '';
      slot.value.hidden = !hasValue;
    }
    stackCaption.textContent = activeFrame ? `outer 的栈帧 · ${trace.frameSize} B`
      : step.frame === 'released' ? 'outer 的栈帧已归还 · 灰色为留存的旧值' : 'outer 尚未分配栈帧';
  }

  function stopPlayback() {
    window.clearInterval(timer);
    timer = null;
  }

  function goTo(index) {
    stopPlayback();
    stepIndex = Math.max(0, Math.min(index, trace.snapshots.length - 1));
    render();
  }

  function togglePlayback() {
    if (timer !== null) {
      stopPlayback();
    } else {
      const last = trace.snapshots.length - 1;
      if (stepIndex === last) stepIndex = 0;
      timer = window.setInterval(() => {
        stepIndex += 1;
        if (stepIndex === last) stopPlayback();
        render();
      }, 1900);
    }
    render();
  }

  function changeMode(value) {
    stopPlayback();
    trace = makeTrace(value === 'with');
    progress.max = trace.snapshots.length - 1;
    listing.textContent = trace.listing;
    render();
  }

  buttons.reset.addEventListener('click', () => goTo(0));
  buttons.previous.addEventListener('click', () => { if (stepIndex > 0) goTo(stepIndex - 1); });
  buttons.next.addEventListener('click', () => { if (stepIndex < trace.snapshots.length - 1) goTo(stepIndex + 1); });
  buttons.play.addEventListener('click', togglePlayback);
  progress.addEventListener('input', () => goTo(progress.valueAsNumber));
  for (const input of player.querySelectorAll('input[name="callabi-frame"]')) {
    input.addEventListener('change', () => { if (input.checked) changeMode(input.value); });
  }

  changeMode(find('input[name="callabi-frame"]:checked').value);
  for (const selector of ['[data-controls]', '[data-stage]', '[data-instructions]', '[data-state]', '[data-listing]']) {
    find(selector).hidden = false;
  }
  player.classList.add('is-ready');
})();
