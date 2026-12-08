(() => {
  'use strict';

  const app = document.querySelector('[data-callabi]');
  if (!app) return;

  const find = selector => app.querySelector(selector);
  const all = selector => [...app.querySelectorAll(selector)];
  const entrySp = 0x1000;
  const slotSize = 8;
  const hex = value => `0x${value.toString(16).padStart(4, '0')}`;
  const initial = { a0: '—', ra: '—', sp: entrySp, x8: '0x1040', s1: '27' };
  const upstreamReturn = '.Lafter_outer';
  const leafReturn = '.Lafter_leaf';
  const names = { upper: '上层函数', outer: 'outer', leaf: 'plus_one' };
  const roleNames = { caller: 'Caller', callee: 'Callee', fixed: '固定', special: '专用', zero: '边界为 0' };
  const repeatedNames = (prefix, first, count) => Array.from({ length: count }, (_, i) => prefix + (first + i));

  const integerNames = ['zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0/fp', 's1',
    ...repeatedNames('a', 0, 8), ...repeatedNames('s', 2, 10), 't3', 't4', 't5', 't6'];
  const integerSpecial = {
    x0: ['fixed', '读出恒为 0，写入被丢弃。'],
    x1: ['caller', '普通调用把续执行地址写入 ra。还要继续调用的函数需保留自己收到的返回地址。'],
    x2: ['callee', '栈向低地址增长。sp 始终保持 16 字节对齐，callee 返回前恢复入口值。'],
    x3: ['special', '全局指针。链接器可把部分符号访问改成 gp 相对寻址，普通函数保持它的值。'],
    x4: ['special', '线程指针，常用于访问 TLS。普通函数保持它的值。'],
    x8: ['callee', '保留帧指针时，x8 可指向当前帧的 CFA。省略时，它是普通的 s0。两种用法都要恢复旧值。']
  };
  const integerRegisters = integerNames.map((alias, index) => {
    const id = `x${index}`;
    const special = integerSpecial[id];
    if (special) return { id, alias, role: special[0], description: special[1] };
    if (alias.startsWith('s')) {
      return { id, alias, role: 'callee', description: '用于跨调用保留值。callee 改过就要恢复。' };
    }
    if (alias.startsWith('a')) {
      const returns = alias === 'a0' || alias === 'a1' ? '，也用于返回值' : '';
      return { id, alias, role: 'caller', description: `整数参数寄存器${returns}。caller 若还需要旧值，要先保留。` };
    }
    return { id, alias, role: 'caller', description: '临时寄存器。caller 若跨调用仍需要旧值，要先保留。' };
  });

  const floatNames = [...repeatedNames('ft', 0, 8), 'fs0', 'fs1', ...repeatedNames('fa', 0, 8),
    ...repeatedNames('fs', 2, 10), ...repeatedNames('ft', 8, 4)];
  const floatStatus = [
    { id: 'fcsr', role: 'special', description: '浮点控制与状态，包含 frm 和 fflags。浮点环境具有线程存储期。' },
    { id: 'frm', role: 'special', description: 'fcsr 内的浮点舍入模式字段。' },
    { id: 'fflags', role: 'special', description: 'fcsr 内累计的浮点异常标志。' }
  ];
  const vectorStatus = [
    { id: 'vl', role: 'caller', description: '有效向量长度。跨调用不保证保留。' },
    { id: 'vtype', role: 'caller', description: '向量元素宽度、寄存器组大小等配置。跨调用不保证保留。' },
    { id: 'vcsr', role: 'caller', description: '包含 vxrm 和 vxsat。两个字段跨调用均不保证保留。' },
    { id: 'vxrm', role: 'caller', description: '向量定点舍入模式。跨调用不保证保留。' },
    { id: 'vxsat', role: 'caller', description: '向量定点饱和标志。跨调用不保证保留。' },
    { id: 'vstart', role: 'zero', description: '进入函数和从函数返回时都为 0。显式设为非零的函数，在再调用或返回前须清零。' },
    { id: 'vlenb', role: 'fixed', description: '只读的向量寄存器字节数 VLEN/8。' }
  ];

  function floatRegisters(abi) {
    const hard = abi !== 'LP64';
    const width = abi === 'LP64D' ? 64 : 32;
    const entries = floatNames.map((alias, index) => {
      const id = `f${index}`;
      if (!hard) return { id, alias, role: 'caller', description: 'LP64 按整数约定传参，浮点寄存器均无跨调用保留保证。' };
      if (alias.startsWith('fs')) {
        return { id, alias, role: 'callee', description: `${abi} 保证 callee 恢复其中宽度不超过 ${width} 位的浮点值。` };
      }
      if (alias.startsWith('fa')) {
        const returns = alias === 'fa0' || alias === 'fa1' ? '，也用于返回值' : '';
        return { id, alias, role: 'caller', description: `用于符合条件的浮点参数${returns}。跨调用不保证保留。` };
      }
      return { id, alias, role: 'caller', description: '浮点临时寄存器。跨调用不保证保留。' };
    });
    return [...entries, ...floatStatus];
  }

  function vectorRegisters(variant) {
    const entries = repeatedNames('v', 0, 32).map((id, index) => {
      if (!variant) return { id, role: 'caller', description: '标准约定把向量寄存器用作临时寄存器。' };
      if (index === 0) return { id, role: 'caller', description: '传递第一个向量掩码参数或掩码返回值。' };
      if ((index >= 1 && index <= 7) || index >= 24) {
        return { id, role: 'callee', description: '向量传参变体要求 callee 恢复整个向量寄存器。' };
      }
      return { id, role: 'caller', description: '向量传参变体用 v8–v23 传递向量数据参数和结果。跨调用不保证保留。' };
    });
    return [...entries, ...vectorStatus];
  }

  function makeTrace(useFramePointer) {
    const frameSize = useFramePointer ? 32 : 16;
    const frameSp = entrySp - frameSize;
    const xRegister = useFramePointer ? 's1' : 's0';
    const xKey = useFramePointer ? 's1' : 'x8';
    const saves = [
      { name: 'ra', address: entrySp - 8, value: upstreamReturn },
      { name: 's0', address: entrySp - 16, value: initial.x8 }
    ];
    if (useFramePointer) saves.push({ name: 's1', address: entrySp - 24, value: initial.s1 });

    const stores = saves.map(({ name, address }) => `sd   ${name}, ${address - frameSp}(sp)`);
    if (useFramePointer) stores.push(`addi s0, sp, ${frameSize}`);
    const loads = saves.map(({ name, address }) => `ld   ${name}, ${address - frameSp}(sp)`);
    loads.push(`addi sp, sp, ${frameSize}`);

    const steps = [
      {
        actor: 'upper', title: '传入参数 5', source: 'outer-entry', instructions: ['li   a0, 5'],
        registers: { a0: '5' }, touched: ['a0'], effect: 'a0 ← 5',
        note: '上层 caller 把第一个整数参数放进 a0。'
      },
      {
        actor: 'upper', pc: 'outer', title: '跳到 outer', source: 'outer-entry', instructions: ['call outer'],
        registers: { ra: upstreamReturn }, touched: ['ra', 'a0'], effect: `ra ← ${upstreamReturn}`, direction: 'call',
        note: 'call 写入上层的续执行地址，sp 原地不动。'
      },
      {
        actor: 'outer', title: '分配栈帧', source: 'outer-entry', instructions: [`addi sp, sp, -${frameSize}`],
        registers: { sp: frameSp }, touched: ['sp'], frame: 'allocated', effect: `sp ↓ ${frameSize} B`,
        note: 'outer 作为 callee 把 sp 移向低地址，仍保持 16 B 对齐。'
      },
      {
        actor: 'outer', title: useFramePointer ? '保存寄存器，设置 fp' : '保存寄存器',
        source: 'outer-entry', instructions: stores,
        registers: useFramePointer ? { x8: hex(entrySp) } : {},
        touched: useFramePointer ? ['ra', 'sp', 'x8', 's1'] : ['ra', 'sp', 'x8'],
        frame: 'saved', stackEvent: `sd · ${saves.length} 个槽写入`, effect: `${saves.map(save => save.name).join(' / ')} → 栈`,
        note: useFramePointer ? '旧 ra 和旧 s0 分别存到 fp−8 与 fp−16，再令 fp = 入口 sp。'
          : '旧 ra 和旧 s0 入栈。接下来 x8 可用作普通 s0。'
      },
      {
        actor: 'outer', title: '保住 x，再算内层参数', source: 'outer-body',
        instructions: [`mv   ${xRegister}, a0`, 'slli a0, a0, 1'],
        registers: { a0: '10', [xKey]: '5' }, touched: ['a0', xKey], effect: `${xRegister} ← 5   ·   a0 ← 10`,
        note: `outer 作为 caller，把调用后还要用的 x 放进 ${xRegister}。`
      },
      {
        actor: 'outer', pc: 'leaf', title: '调用 plus_one', source: 'leaf-entry', instructions: ['call plus_one'],
        registers: { ra: leafReturn }, touched: ['ra', 'a0'], effect: `ra ← ${leafReturn}`, direction: 'call',
        note: 'ra 换成 outer 内的续执行地址。上层返回地址还在栈里。'
      },
      {
        actor: 'leaf', title: '叶函数计算结果', source: 'leaf-body', instructions: ['addi a0, a0, 1'],
        registers: { a0: '11' }, touched: ['a0'], stackEvent: '叶函数沿用入口 sp', effect: 'a0 ← 10 + 1',
        note: 'plus_one 只改 a0，无需分配自己的栈帧。'
      },
      {
        actor: 'leaf', pc: 'outer', title: '返回 outer', source: 'outer-body', instructions: ['ret'],
        touched: ['ra', 'a0'], effect: 'PC ← ra   ·   a0 = 11', direction: 'return',
        note: 'ret 跳到 ra 记录的地址，outer 从 a0 拿到 11。'
      },
      {
        actor: 'outer', label: `${leafReturn}:`, title: '取回 x，算出 16', source: 'outer-body',
        instructions: [`add  a0, a0, ${xRegister}`], registers: { a0: '16' }, touched: ['a0', xKey],
        effect: `a0 ← 11 + ${xRegister}`, note: `${xRegister} 仍保留着之前存入的 x = 5。`
      },
      {
        actor: 'outer', title: '恢复现场，归还栈帧', source: 'outer-body', instructions: loads,
        registers: { ...initial, a0: '16', ra: upstreamReturn }, frame: 'released',
        touched: useFramePointer ? ['ra', 'sp', 'x8', 's1'] : ['ra', 'sp', 'x8'],
        effect: `栈 → ${saves.map(save => save.name).join(' / ')}   ·   sp ↑ ${frameSize} B`,
        stackEvent: '灰色为已归还槽位的旧值',
        note: 'outer 恢复上层的 ra 和改过的保存寄存器，再还原 sp。'
      },
      {
        actor: 'outer', pc: 'upper', title: '把 16 返回上层', source: 'outer-body', instructions: ['ret'],
        touched: ['ra', 'a0'], effect: 'PC ← ra   ·   a0 = 16', direction: 'return',
        note: '上层从 a0 读取结果。返回地址来自刚从栈里恢复的 ra。'
      }
    ];

    let registers = initial;
    let frame = 'outside';
    const snapshots = steps.map(step => {
      registers = { ...registers, ...step.registers };
      frame = step.frame ?? frame;
      return { ...step, pc: step.pc ?? step.actor, registers, frame };
    });
    const listing = ['outer', 'leaf'].map(actor => {
      const lines = steps.filter(step => step.actor === actor).flatMap(step => [
        ...(step.label ? [step.label] : []),
        ...step.instructions.map(instruction => `    ${instruction}`)
      ]);
      return [`${names[actor]}:`, ...lines].join('\n');
    }).join('\n\n');

    return { snapshots, listing, saves, frameSize, frameSp, useFramePointer };
  }

  const registerGrid = find('[data-register-grid]');
  const bankButtons = all('[data-bank]');
  const floatAbi = find('[data-float-abi]');
  const vectorAbi = find('[data-vector-abi]');
  const detailTitle = find('[data-register-title]');
  const detailRole = find('[data-register-role]');
  const detail = find('[data-register-detail]');
  const registerIds = { a0: 'x10', ra: 'x1', sp: 'x2', x8: 'x8', s1: 'x9' };

  let bank = 'integer';
  let selected = 'x1';
  let entries = [];
  const registerButtons = new Map();

  function showRegister() {
    const entry = entries.find(item => item.id === selected);
    if (!entry) return;
    detailTitle.textContent = entry.alias ? `${entry.id} · ${entry.alias}` : entry.id;
    detailRole.textContent = roleNames[entry.role];
    detailRole.dataset.role = entry.role;
    detail.textContent = entry.description;
    for (const [id, button] of registerButtons) button.setAttribute('aria-pressed', String(id === selected));
  }

  function selectRegister(id) {
    selected = id;
    showRegister();
  }

  function renderBank(touched) {
    const integer = bank === 'integer';
    const float = bank === 'float';
    bankButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.bank === bank)));
    find('[data-bank-caption]').textContent = integer ? '32 个通用寄存器' : float ? '32 个浮点寄存器' : '32 个向量寄存器';
    find('[data-float-mode]').hidden = !float;
    find('[data-vector-mode]').hidden = integer || float;
    entries = integer
      ? [...integerRegisters, { id: 'pc', role: 'special', description: '程序计数器指向当前指令。call 和 ret 改变控制流。' }]
      : float ? floatRegisters(floatAbi.value) : vectorRegisters(vectorAbi.value === 'variant');

    registerButtons.clear();
    const fragment = document.createDocumentFragment();
    for (const { id, alias, role } of entries) {
      const button = document.createElement('button');
      const number = document.createElement('code');
      const name = document.createElement('span');
      const badge = document.createElement('span');
      button.type = 'button';
      button.className = 'register';
      button.dataset.regId = id;
      number.textContent = id;
      name.textContent = alias ?? '';
      badge.className = 'badge';
      badge.dataset.role = role;
      badge.textContent = roleNames[role];
      button.append(number, name, badge);
      registerButtons.set(id, button);
      fragment.append(button);
    }
    registerGrid.replaceChildren(fragment);
    showRegister();
    markRegisters(touched);
  }

  function markRegisters(touched) {
    const ids = touched.map(name => registerIds[name]);
    for (const [id, button] of registerButtons) button.classList.toggle('is-touched', ids.includes(id));
  }

  registerGrid.addEventListener('click', event => {
    const button = event.target.closest('[data-reg-id]');
    if (button) selectRegister(button.dataset.regId);
  });

  const buttons = Object.fromEntries(all('[data-action]').map(button => [button.dataset.action, button]));
  const memoryButtons = all('[data-memory-step]');
  const progress = find('[data-progress]');
  const counter = find('[data-counter]');
  const memoryCounter = find('[data-memory-counter]');
  const title = find('[data-step-title]');
  const explanation = find('[data-step-text]');
  const actor = find('[data-actor]');
  const actorRole = find('[data-actor-role]');
  const transfer = find('[data-transfer]');
  const assembly = find('[data-assembly]');
  const fullAssembly = find('[data-full-assembly]');
  const sourceLines = all('[data-line]');
  const functions = all('[data-function]');
  const edges = all('[data-edge]');
  const roleLabels = all('[data-role-for]');
  const nodeValues = all('[data-node-value]');
  const liveRegisters = all('[data-register]');
  const frameRole = find('[data-x8-role]');
  const stackCaption = find('[data-stack-caption]');
  const stackEvent = find('[data-stack-event]');
  const sp = find('[data-sp]');
  const fp = find('[data-fp]');
  const slotList = find('[data-slots]');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const slots = Array.from({ length: 4 }, (_, i) => {
    const address = entrySp - slotSize * (i + 1);
    const row = document.createElement('div');
    const label = document.createElement('code');
    const content = document.createElement('div');
    const name = document.createElement('span');
    const value = document.createElement('code');
    row.className = 'stack-row';
    content.className = 'slot';
    label.textContent = hex(address);
    content.append(name, value);
    row.append(label, content);
    slotList.append(row);
    return { address, row, content, name, value };
  });

  let trace;
  let stepIndex = 0;
  let timer = null;
  let lastFrame = null;
  let lastStep = -1;

  function renderFlow(step, moved) {
    const nested = stepIndex >= 4 && stepIndex <= 7;
    const roles = { upper: 'Caller', outer: nested ? 'Caller' : 'Callee', leaf: nested ? 'Callee' : '叶函数' };
    const values = {
      upper: stepIndex === 10 ? '读 a0 = 16' : 'outer(5)',
      outer: stepIndex >= 8 ? 'a0 = 16' : stepIndex >= 7 ? '收到 11' : 'x = 5',
      leaf: stepIndex >= 6 ? 'a0 = 11' : stepIndex >= 5 ? 'y = 10' : 'y + 1'
    };
    for (const node of functions) {
      const active = node.dataset.function === step.pc;
      node.classList.toggle('is-current', active);
      if (active) node.setAttribute('aria-current', 'step');
      else node.removeAttribute('aria-current');
    }
    for (const label of roleLabels) {
      const role = roles[label.dataset.roleFor];
      label.textContent = role;
      label.dataset.role = role.toLowerCase();
    }
    for (const value of nodeValues) value.textContent = values[value.dataset.nodeValue];
    actor.textContent = names[step.actor];
    actorRole.textContent = roles[step.actor];
    actorRole.dataset.role = roles[step.actor].toLowerCase();

    edges.forEach((edge, index) => {
      const active = index === Number(nested);
      edge.classList.toggle('is-linked', active);
      const direction = active && step.direction;
      edge.dataset.direction = direction || '';
      if (!moved) return;
      const token = edge.firstElementChild;
      token.getAnimations().forEach(animation => animation.cancel());
      if (direction && !reducedMotion.matches) {
        const [from, to] = direction === 'call' ? ['0%', '100%'] : ['100%', '0%'];
        token.animate([{ left: from, opacity: 0.4 }, { left: to, opacity: 1 }],
          { duration: 520, easing: 'cubic-bezier(.15,.7,.35,1)' });
      }
    });
  }

  function renderMemory(step, moved) {
    const activeFrame = step.frame === 'allocated' || step.frame === 'saved';
    const hasFp = trace.useFramePointer && step.frame === 'saved';
    frameRole.textContent = hasFp ? 'fp' : 's0';
    fp.hidden = !hasFp;
    sp.style.setProperty('--position', (entrySp - step.registers.sp) / slotSize);

    for (const slot of slots) {
      const inFrame = activeFrame && slot.address >= trace.frameSp;
      const save = trace.saves.find(saved => saved.address === slot.address);
      const hasValue = save && (step.frame === 'saved' || step.frame === 'released');
      slot.row.classList.toggle('is-allocated', inFrame);
      slot.row.classList.toggle('is-written', Boolean(hasValue && inFrame));
      slot.row.classList.toggle('is-released', Boolean(hasValue && !inFrame));
      slot.name.textContent = hasValue ? `保存的 ${save.name}`
        : inFrame ? (save ? '待写入' : '对齐留白') : '帧外';
      slot.value.textContent = hasValue ? save.value : '';
      slot.value.hidden = !hasValue;
      if (hasValue && moved && step.stackEvent && (stepIndex === 3 || stepIndex === 9) && !reducedMotion.matches) {
        slot.content.animate([{ outlineColor: 'transparent' }, { outlineColor: '#a35a23' }, { outlineColor: 'transparent' }],
          { duration: 640, delay: slots.indexOf(slot) * 65 });
      }
    }
    stackCaption.textContent = activeFrame ? `outer · ${trace.frameSize} B`
      : step.frame === 'released' ? '栈帧已归还' : '尚未分配栈帧';
    stackEvent.textContent = step.stackEvent ?? (step.frame === 'released' ? 'sp 回到入口' : 'sp 保持 16 B 对齐');
  }

  function render() {
    const step = trace.snapshots[stepIndex];
    const old = trace.snapshots[stepIndex - 1]?.registers ?? initial;
    const last = trace.snapshots.length - 1;
    const moved = lastStep !== stepIndex || lastFrame !== trace.useFramePointer;

    const position = `${String(stepIndex + 1).padStart(2, '0')} / ${last + 1}`;
    counter.textContent = position;
    memoryCounter.textContent = position;
    progress.value = stepIndex;
    progress.setAttribute('aria-valuetext', `第 ${stepIndex + 1} 步，共 ${last + 1} 步，${step.title}`);
    buttons.previous.disabled = stepIndex === 0;
    buttons.next.disabled = stepIndex === last;
    for (const button of memoryButtons) button.disabled = buttons[button.dataset.memoryStep].disabled;
    buttons.play.textContent = timer !== null ? 'Ⅱ 暂停' : stepIndex === last ? '↺ 重播' : '▶ 播放';

    title.textContent = step.title;
    explanation.textContent = step.note;
    transfer.textContent = step.effect;
    assembly.textContent = step.instructions.join('\n');
    sourceLines.forEach(line => line.classList.toggle('is-current', line.dataset.line === step.source));

    renderFlow(step, moved);
    renderMemory(step, moved);
    markRegisters(step.touched);
    for (const cell of liveRegisters) {
      const name = cell.dataset.register;
      cell.textContent = name === 'sp' ? hex(step.registers.sp) : step.registers[name];
      cell.closest('div').classList.toggle('is-changed', step.registers[name] !== old[name]);
    }

    lastStep = stepIndex;
    lastFrame = trace.useFramePointer;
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
    fullAssembly.textContent = trace.listing;
    render();
  }

  buttons.reset.addEventListener('click', () => goTo(0));
  buttons.previous.addEventListener('click', () => goTo(stepIndex - 1));
  buttons.next.addEventListener('click', () => goTo(stepIndex + 1));
  for (const button of memoryButtons) {
    button.addEventListener('click', () => buttons[button.dataset.memoryStep].click());
  }
  buttons.play.addEventListener('click', togglePlayback);
  progress.addEventListener('input', () => goTo(progress.valueAsNumber));
  for (const input of all('input[name="callabi-frame"]')) {
    input.addEventListener('change', () => { if (input.checked) changeMode(input.value); });
  }

  const currentTouches = () => trace.snapshots[stepIndex].touched;
  for (const button of bankButtons) {
    button.addEventListener('click', () => {
      if (button.dataset.bank === bank) return;
      bank = button.dataset.bank;
      selected = { integer: 'x1', float: 'f10', vector: 'v0' }[bank];
      renderBank(currentTouches());
    });
  }
  [floatAbi, vectorAbi].forEach(select => select.addEventListener('change', () => renderBank(currentTouches())));

  changeMode(find('input[name="callabi-frame"]:checked').value);
  renderBank(currentTouches());
  app.hidden = false;
})();
