'use strict';
/* Demo without a key: a scripted speaker and a scripted model, run through the real pipeline
   (the same agent loop, tools, document, engine and panel). Labelled as a demo in the interface. */
const Demo = (() => {
  const SPEECH = [
    '我想做一个 AMM 资金池，里面 100 个 ETH、30 万 USDC，手续费千分之三，',
    '外面有个市场价格，从 3000 开始，每个 tick 随机波动大概百分之一，',
    '然后有套利者，池子价格和市场价格差得比手续费还多的时候，就把池子价格拉回到手续费的边界上，',
    '最后记录 LP 相对单纯持有的收益、手续费收入和套利利润，画张图。',
  ];
  const tool = (name, input) => ({ tool: name, input });
  /* while the person speaks, nothing is built: the agent says what it understood and asks where the story is open */
  const REPLIES = [
    ['资金池：100 ETH、30 万 USDC，手续费 0.3%，记下了。'],
    ['市场价从 3000 开始，每个 tick 随机波动大约 1%。'],
    [tool('askHow', { about: 'ambiguity', question: '“把池子价格拉回到手续费的边界上”，是每个 tick 最多拉一次，还是价差一出现就立刻拉回？', why: '这决定套利者能赚多少、LP 收多少手续费。',
      options: [{ label: '每个 tick 看一次', builds: '每个 tick 结束时检查一次价差，超了就交易到边界' }, { label: '价差一出现就拉回', builds: '市场价每动一下都立刻交易到边界' }] }),
     '套利者在价差超过手续费时出手；“拉回”的时机有两种理解，旁边问你一下。'],
    ['好。'],
    ['要记的三项和图也记下了。你说完，我先把结构给你看。'],
  ];
  /* after the person agrees the structure: the model, built in one go */
  const BUILD = [
    [tool('updateOrCreateGlobalVariable', { name: 'Pool', valueType: 'dict', value: "{'eth': 100, 'usdc': 300000, 'fee': 0.003, 'lp_fees': 0}", desc: '资金池储备、手续费率、LP 累计手续费' })],
    [tool('updateOrCreateGlobalVariable', { name: 'Market', valueType: 'dict', value: "{'price': 3000, 'vol': 0.01}", desc: '外部市场价格与每个 tick 的波动率' }),
     tool('createProcess', { name: '价格游走' }),
     tool('createCompute', { process: '价格游走', name: '价格变动', formulas: ["Market['price'] = Market['price'] * exp(Market['vol'] * gauss())"] })],
    [tool('updateOrCreateGlobalVariable', { name: 'Arb', valueType: 'dict', value: "{'profit': 0}", desc: '套利者累计利润' }),
     tool('createProcess', { name: '套利' }),
     tool('createCompute', { process: '套利', name: '测量价差', formulas: ["price = Pool['usdc'] / Pool['eth']", "gap = price / Market['price'] - 1"] }),
     tool('createExclusiveConditionGateway', { process: '套利', name: '价差超过手续费？' }),
     tool('createCompute', { process: '套利', name: '交易到手续费边界', after: '价差超过手续费？', when: "max(gap, -gap) > Pool['fee']", formulas: [
       "target = Market['price'] * (1 + Pool['fee'] if gap > 0 else 1 - Pool['fee'])",
       "k = Pool['eth'] * Pool['usdc']",
       "new_eth = sqrt(k / target)",
       "d_usdc = k / new_eth - Pool['usdc']",
       "Arb['profit'] = Arb['profit'] - (new_eth - Pool['eth']) * Market['price'] - d_usdc - max(d_usdc, -d_usdc) * Pool['fee']",
       "Pool['lp_fees'] = Pool['lp_fees'] + max(d_usdc, -d_usdc) * Pool['fee']",
       "Pool['eth'] = new_eth",
       "Pool['usdc'] = k / new_eth"] })],
    [tool('updateOrCreateGlobalVariable', { name: 'Hold', valueType: 'dict', value: "{'eth': 100, 'usdc': 300000}", desc: '单纯持有的对照组合' }),
     tool('updateOrCreateGlobalVariable', { name: 'Metrics', valueType: 'dict', value: "{'pool_price': 3000, 'market_price': 3000, 'lp_vs_hold_bps': 0, 'lp_fees': 0, 'arb_profit': 0}" }),
     tool('createProcess', { name: '记录指标' }),
     tool('createCompute', { process: '记录指标', name: '与持有对比', formulas: [
       "Metrics['pool_price'] = Pool['usdc'] / Pool['eth']",
       "Metrics['market_price'] = Market['price']",
       "Metrics['lp_vs_hold_bps'] = 10000 * ((Pool['eth'] * Market['price'] + Pool['usdc'] + Pool['lp_fees']) / (Hold['eth'] * Market['price'] + Hold['usdc']) - 1)",
       "Metrics['lp_fees'] = Pool['lp_fees']",
       "Metrics['arb_profit'] = Arb['profit']"] }),
     tool('createChart', { name: '收益对比', items: [{ variable: 'Metrics', field: 'lp_vs_hold_bps' }, { variable: 'Metrics', field: 'lp_fees' }, { variable: 'Metrics', field: 'arb_profit' }, { variable: 'Metrics', field: 'market_price' }] })],
    ['按确认的结构搭好了。'],
  ];
  const STRUCTURE = tool('proposeStructure', { summary: 'AMM 资金池、外部市场和套利者，比较做 LP 和单纯持有',
    actors: [{ name: '套利者', count: '1', each: '看池子价格和市场价格的差，差得比手续费多就交易到手续费边界' }],
    quantities: [{ name: '资金池', start: '100 ETH、30 万 USDC，手续费 0.3%' }, { name: '市场价格', start: '3000' }, { name: '单纯持有的对照组合', start: '100 ETH + 30 万 USDC，一直不动', filled: true }],
    steps: [{ who: '市场', does: '价格按 1% 的波动率随机走一步' }, { who: '套利者', does: '价差超过手续费时，把池子价格拉回到手续费边界；手续费归 LP' }, { who: '记录', does: '算 LP 相对单纯持有的收益、手续费收入和套利利润', filled: true }],
    time: '一期 = 一个 tick，共 100 期', results: ['LP 相对持有的收益', '手续费收入', '套利利润'] });
  /* after the person has finished: the review the real agent goes through, scripted */
  const W = ["Metrics['lp_vs_hold_bps']", "Metrics['lp_fees']"];
  const STEPS = [
    ['Answer to your question', ['好，按你的回答来。']],
    ['first the two of you agree the structure', ['我先把结构理一遍。']],
    ['Before building: call proposeStructure', [STRUCTURE], ['结构在上面：对的话我就开始搭，要改就直接说。']],
    ['The person agreed the structure', ...BUILD],
    ['have not tested where your results come from', [tool('runModel', { watch: W, compare: [{ label: '没有套利者', role: 'mechanism', skip: ['交易到手续费边界'] }] })], ['检验：关掉套利者，LP 相对持有的收益和手续费收入都变了，结果来自套利。']],
    ['call findDecidingSettings', [tool('findDecidingSettings', { watch: W, stated: ["Pool['eth']", "Pool['usdc']", "Pool['fee']", "Market['price']", "Market['vol']", "Hold['eth']", "Hold['usdc']"] })], ['决定结果的数都是你给的，没有要问你的。']],
    ['call proposeModel', [tool('proposeModel', { summary: 'AMM 资金池、外部市场和套利者，比较做 LP 和单纯持有', points: [
      { said: '池子里 100 个 ETH、30 万 USDC，手续费千分之三', built: '资金池按这些数开始，每笔交易收 0.3% 手续费，手续费归 LP' },
      { said: '市场价格从 3000 开始，每个 tick 随机波动大概百分之一', built: '市场价每个 tick 按 1% 的波动率随机游走' },
      { said: '价差超过手续费时，套利者把池子价格拉回手续费边界', built: '套利者每个 tick 看一次价差，超过 0.3% 就交易到边界为止' },
      { said: '记录 LP 相对持有的收益、手续费收入和套利利润，画张图', built: '每个 tick 记下这三项，画在“收益对比”图上' }],
      assumptions: [{ what: '运行时长', value: '100 个 tick', decides: false }, { what: '对照组合', value: '100 ETH + 30 万 USDC 一直不动', decides: false }] })], ['模型在上面，没问题就开始运行。']],
    ['The person confirmed', [tool('runModel', {})], ['跑完 100 个 tick，结果在右边的“收益对比”图里；关掉套利者，这三项都会变。']],
  ];
  const CHECK = [tool('reportFindings', { summary: '模型和你说的一致，没有发现问题。', findings: [] })];
  let r = 0, pend = [];
  const wait = ms => new Promise(res => setTimeout(res, ms));
  /* a scripted model reply, streamed in small pieces like the real one */
  async function* transport(msgs, opt = {}) {
    const last = JSON.stringify(msgs[msgs.length - 1].content);
    const step = !opt.role && STEPS.find(([cue]) => last.includes(cue)); if (step) pend = step.slice(1);
    const reply = opt.role === 'checker' ? CHECK : pend.length ? pend.shift() : REPLIES[Math.min(r++, REPLIES.length - 1)];
    yield { type: 'message_start', message: { usage: { input_tokens: 0, output_tokens: 0 } } };
    await wait(450);
    let i = 0, tools = 0;
    for (const part of reply) {
      if (typeof part === 'string') {
        yield { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } };
        for (let j = 0; j < part.length; j += 3) { await wait(28); yield { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: part.slice(j, j + 3) } }; }
      } else {
        tools++;
        yield { type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: 'demo_' + r + '_' + i, name: part.tool, input: {} } };
        const s = JSON.stringify(part.input);
        for (let j = 0; j < s.length; j += 14) { await wait(22); yield { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: s.slice(j, j + 14) } }; }
      }
      yield { type: 'content_block_stop', index: i }; i++;
    }
    yield { type: 'message_delta', delta: { stop_reason: tools ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 0 } };
    yield { type: 'message_stop' };
  }
  /* the scripted speaker: types each line out as interim text, then hands it on, without waiting for the agent */
  async function speak(ui) {
    r = 0; pend = [];
    for (const line of SPEECH) {
      for (let j = 1; j <= line.length; j++) { ui.interim(line.slice(0, j)); await wait(95); }
      ui.interim(''); ui.heard(line); Agent.hear(line); await wait(500);
    }
    await wait(900); ui.note('说完了。Agent 先和你对一下结构，再动手搭。'); Agent.hear('', { done: true });
  }
  return { transport, speak };
})();
